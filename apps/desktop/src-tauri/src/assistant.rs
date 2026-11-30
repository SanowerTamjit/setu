//! The assistant: questions about terminal output and commands, answered
//! by a model the person chooses (see `setu-assist`).
//!
//! Nothing is sent until a provider is set up, and every request is built
//! here, not in the web view: the text is capped and scrubbed (secrets,
//! private keys, and by default host names and addresses) by
//! `setu_assist::prepare`, and the window can ask for a preview of exactly
//! what would go. The API key comes from the vault, saved for the
//! provider's origin, and never reaches the web view. Answers are only
//! shown: a suggested command is typed into a terminal (without Enter)
//! only when the person clicks Insert.

use crate::hosts::Hosts;
use crate::vault::{Availability, VaultState};
use serde::Serialize;
use setu_assist::scrub::restore;
use setu_assist::{
    commands, http, prepare, prompt, Alias, Endpoint, InTurn, Scrubber, Settings, Store,
    Suggestion, Turn,
};
use setu_core::paths::{self, Os, ProcessEnv};
use setu_vault::SecretKind;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tauri::State;
use tokio::sync::Notify;
use zeroize::Zeroizing;

/// Most questions in flight at once.
const MAX_RUNNING: usize = 4;

pub struct Assistant {
    store: Result<Store, String>,
    running: Mutex<HashMap<u32, Arc<Notify>>>,
}

impl std::fmt::Debug for Assistant {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Assistant").finish_non_exhaustive()
    }
}

impl Assistant {
    pub fn from_env() -> Self {
        Assistant {
            store: paths::config_dir(&ProcessEnv, Os::current())
                .map(|dir| Store::in_dir(&dir))
                .map_err(|e| e.to_string()),
            running: Mutex::default(),
        }
    }

    fn store(&self) -> Result<&Store, String> {
        self.store.as_ref().map_err(Clone::clone)
    }

    fn settings(&self) -> Settings {
        self.store().map(Store::load).unwrap_or_default()
    }
}

/// What the window shows about the set-up. Never the key itself.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    settings: Settings,
    /// Whether a key is saved for the current provider's address (false
    /// when the vault is locked and it cannot tell).
    key_saved: bool,
    /// The provider is on this computer: nothing leaves it.
    local: bool,
    vault: Availability,
    /// `https://api.openai.com:443`, for "sent to …".
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<String>,
}

fn status(assistant: &Assistant, vault: &VaultState) -> Status {
    let settings = assistant.settings();
    let endpoint = settings.provider.as_ref().and_then(|p| p.endpoint().ok());
    let key_saved = endpoint
        .as_ref()
        .is_some_and(|e| vault.get(SecretKind::ApiKey, &e.key_target()).is_some());
    Status {
        local: endpoint.as_ref().is_some_and(Endpoint::is_local),
        origin: endpoint.as_ref().map(|e| e.origin.clone()),
        vault: vault.availability(),
        key_saved,
        settings,
    }
}

#[tauri::command]
pub fn assistant_status(assistant: State<'_, Assistant>, vault: State<'_, VaultState>) -> Status {
    status(&assistant, &vault)
}

/// Saves the provider and options (the key is saved apart, in the vault).
#[tauri::command]
pub fn assistant_save(
    assistant: State<'_, Assistant>,
    vault: State<'_, VaultState>,
    settings: Settings,
) -> Result<Status, String> {
    assistant.store()?.save(&settings)?;
    Ok(status(&assistant, &vault))
}

/// Saves (or with `None`, removes) the API key for the saved provider's
/// address. Needs the vault unlocked.
#[tauri::command]
pub fn assistant_set_key(
    assistant: State<'_, Assistant>,
    vault: State<'_, VaultState>,
    key: Option<String>,
) -> Result<Status, String> {
    let key = key.map(Zeroizing::new);
    let endpoint = assistant
        .settings()
        .provider
        .ok_or("save the provider first")?
        .endpoint()?;
    let target = endpoint.key_target();
    let done = match key {
        Some(k) => {
            let k = Zeroizing::new(http::check_key(&k)?.to_string());
            vault.save(SecretKind::ApiKey, &target, k)?
        }
        None => vault.remove(SecretKind::ApiKey, &target)?,
    };
    if !done {
        return Err("unlock the vault first: the API key is kept there".into());
    }
    Ok(status(&assistant, &vault))
}

fn host_names(hosts: &Hosts) -> Vec<String> {
    hosts
        .inventory()
        .map(|i| i.hosts.into_iter().flat_map(|h| [h.name, h.host]).collect())
        .unwrap_or_default()
}

/// Exactly what would be sent for `turns`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    turns: Vec<Turn>,
    system: &'static str,
    masked: usize,
    aliases: Vec<Alias>,
}

fn build(
    turns: &[InTurn],
    settings: &Settings,
    hosts: &Hosts,
) -> Result<(Vec<Turn>, Scrubber), String> {
    let names = if settings.hide_hosts {
        host_names(hosts)
    } else {
        Vec::new()
    };
    let mut scrubber = Scrubber::new(settings.hide_hosts, names);
    let turns = prepare(turns, &mut scrubber)?;
    Ok((turns, scrubber))
}

#[tauri::command]
pub fn assistant_preview(
    assistant: State<'_, Assistant>,
    hosts: State<'_, Hosts>,
    turns: Vec<InTurn>,
) -> Result<Preview, String> {
    let (turns, scrubber) = build(&turns, &assistant.settings(), &hosts)?;
    Ok(Preview {
        turns,
        system: prompt::SYSTEM,
        masked: scrubber.masked(),
        aliases: scrubber.aliases().to_vec(),
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AskEvent {
    /// Sent before anything else: what was hidden, so the window can put
    /// real names back into the answer as it arrives.
    #[serde(rename_all = "camelCase")]
    Started {
        masked: usize,
        aliases: Vec<Alias>,
        origin: String,
        model: String,
    },
    Text {
        text: String,
    },
    /// The answer is complete; its commands, with real names put back.
    Done {
        commands: Vec<Suggestion>,
    },
}

/// The key for `endpoint`, if one is saved. A remote provider with the
/// vault locked is refused rather than sent without its key.
fn key_for(endpoint: &Endpoint, vault: &VaultState) -> Result<Option<Zeroizing<String>>, String> {
    let key = vault.get(SecretKind::ApiKey, &endpoint.key_target());
    if key.is_none() && !endpoint.is_local() && vault.availability() == Availability::Locked {
        return Err("unlock the vault first: the API key is kept there".into());
    }
    Ok(key)
}

/// Asks the model; the answer streams to `on_event`. `id` names the
/// question for [`assistant_cancel`].
#[tauri::command]
pub async fn assistant_ask(
    assistant: State<'_, Assistant>,
    vault: State<'_, VaultState>,
    hosts: State<'_, Hosts>,
    id: u32,
    turns: Vec<InTurn>,
    on_event: Channel<AskEvent>,
) -> Result<(), String> {
    let settings = assistant.settings();
    let endpoint = settings
        .provider
        .as_ref()
        .ok_or("set up the assistant first (Settings, Assistant)")?
        .endpoint()?;
    let key = key_for(&endpoint, &vault)?;
    let (turns, scrubber) = build(&turns, &settings, &hosts)?;
    let aliases = scrubber.aliases().to_vec();
    let body = prompt::body(endpoint.kind, &endpoint.model, &turns);
    let cancel = Arc::new(Notify::new());
    {
        let mut running = assistant
            .running
            .lock()
            .map_err(|_| "assistant lock poisoned")?;
        if running.len() >= MAX_RUNNING {
            return Err("wait for the other answers to finish".into());
        }
        running.insert(id, Arc::clone(&cancel));
    }
    let _ = on_event.send(AskEvent::Started {
        masked: scrubber.masked(),
        aliases: aliases.clone(),
        origin: endpoint.origin.clone(),
        model: endpoint.model.clone(),
    });
    let mut answer = String::new();
    let result = tokio::select! {
        r = http::ask(&endpoint, key.as_ref().map(|k| k.as_str()), &body, |t| {
            answer.push_str(t);
            let _ = on_event.send(AskEvent::Text { text: t.to_string() });
        }) => r,
        _ = cancel.notified() => Err("stopped".to_string()),
    };
    drop(key);
    if let Ok(mut running) = assistant.running.lock() {
        running.remove(&id);
    }
    result?;
    let commands = commands(&answer)
        .into_iter()
        .map(|mut s| {
            s.command = restore(&s.command, &aliases);
            s
        })
        .collect();
    let _ = on_event.send(AskEvent::Done { commands });
    Ok(())
}

/// Stops an answer that is still coming.
#[tauri::command]
pub fn assistant_cancel(assistant: State<'_, Assistant>, id: u32) {
    if let Ok(running) = assistant.running.lock() {
        if let Some(n) = running.get(&id) {
            n.notify_one();
        }
    }
}

/// Checks the set-up with a tiny question; returns the model's reply.
#[tauri::command]
pub async fn assistant_test(
    assistant: State<'_, Assistant>,
    vault: State<'_, VaultState>,
) -> Result<String, String> {
    let endpoint = assistant
        .settings()
        .provider
        .ok_or("save the provider first")?
        .endpoint()?;
    let key = key_for(&endpoint, &vault)?;
    let turns = [Turn {
        role: setu_assist::Role::User,
        text: "Reply with the single word OK.".into(),
    }];
    let body = prompt::body(endpoint.kind, &endpoint.model, &turns);
    let mut reply = String::new();
    http::ask(&endpoint, key.as_ref().map(|k| k.as_str()), &body, |t| {
        if reply.len() < 400 {
            reply.push_str(t);
        }
    })
    .await?;
    Ok(setu_server::field(&reply, 200))
}

#[cfg(test)]
mod tests {
    use super::*;
    use setu_assist::{Kind, Provider};

    #[test]
    fn previews_hide_saved_hosts() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = setu_hosts::HostStore::in_dir(dir.path());
        let mut inventory = setu_hosts::Inventory::default();
        inventory
            .hosts
            .push(setu_hosts::Host::new("web1", "10.9.8.7"));
        store.save(&inventory).expect("save host");
        let hosts = Hosts::with_store(store);
        let settings = Settings {
            provider: Some(Provider {
                kind: Kind::OpenAi,
                base_url: "http://localhost:11434/v1".into(),
                model: "m".into(),
            }),
            hide_hosts: true,
        };
        let turns = vec![InTurn {
            role: setu_assist::Role::User,
            text: "why does ssh to web1 (10.9.8.7) fail with password=hunter2".into(),
            context: None,
        }];
        let (sent, scrubber) = build(&turns, &settings, &hosts).expect("build");
        assert_eq!(
            sent[0].text,
            "why does ssh to [host-1] ([host-2]) fail with password=[redacted]"
        );
        assert_eq!(scrubber.masked(), 1);
        let shown = Settings {
            hide_hosts: false,
            ..settings
        };
        let (sent, _) = build(&turns, &shown, &hosts).expect("build");
        assert!(sent[0].text.contains("web1 (10.9.8.7)"));
    }
}
