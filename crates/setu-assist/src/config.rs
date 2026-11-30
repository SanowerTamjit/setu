//! Which model the assistant talks to, kept in `assistant.json` in Setu's
//! config folder.
//!
//! ```json
//! { "version": 1, "provider": { "kind": "openAi", "baseUrl": "http://localhost:11434/v1", "model": "llama3.2" }, "hideHosts": true }
//! ```
//!
//! The file never holds the API key: that is in the vault, saved for the
//! provider's origin (scheme, host and port), so a key typed for one
//! server is never sent to another one if the address changes. It is
//! written atomically and is 0600 on Unix. A broken file counts as "not
//! set up", which means nothing is ever sent.

use serde::{Deserialize, Serialize};
use std::io::Write;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use url::Url;

pub const FILE: &str = "assistant.json";
const VERSION: u32 = 1;
/// Longest base URL or model name accepted.
const MAX_URL: usize = 300;
const MAX_MODEL: usize = 120;

/// The two protocols Setu speaks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// The chat completions API that OpenAI made and most others copied:
    /// OpenAI, Ollama, LM Studio, llama.cpp's server, vLLM, OpenRouter,
    /// Groq, Mistral, Azure-style gateways and so on.
    OpenAi,
    /// Anthropic's Messages API.
    Anthropic,
}

/// A model to talk to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    pub kind: Kind,
    /// e.g. `https://api.openai.com/v1`, `http://localhost:11434/v1`,
    /// `https://api.anthropic.com`.
    pub base_url: String,
    pub model: String,
}

/// The assistant's settings. No provider means the assistant is not set
/// up and sends nothing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub provider: Option<Provider>,
    /// Replace saved host names and IP addresses with `[host-1]` and so on
    /// before sending (on by default).
    pub hide_hosts: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            provider: None,
            hide_hosts: true,
        }
    }
}

/// Where requests go, after checking.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoint {
    pub kind: Kind,
    pub tls: bool,
    pub host: String,
    pub port: u16,
    /// The request path, e.g. `/v1/chat/completions`.
    pub path: String,
    /// `https://api.openai.com:443`: what the vault saves the key for.
    pub origin: String,
    pub model: String,
}

impl Endpoint {
    /// The vault target for this endpoint's API key.
    pub fn key_target(&self) -> String {
        format!("assistant:{}", self.origin)
    }

    /// Whether it is this computer (no key needed, nothing leaves it).
    pub fn is_local(&self) -> bool {
        is_loopback(&self.host)
    }
}

fn is_loopback(host: &str) -> bool {
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    host.eq_ignore_ascii_case("localhost")
        || bare
            .parse::<IpAddr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false)
}

impl Provider {
    /// Checks the provider and works out where requests go. Plain `http`
    /// is accepted only for this computer (a model running locally);
    /// anything else must be `https`, so a key or terminal output never
    /// crosses a network in the clear.
    pub fn endpoint(&self) -> Result<Endpoint, String> {
        let base = self.base_url.trim();
        if base.is_empty() {
            return Err("enter the address of the model's API".into());
        }
        if base.len() > MAX_URL || base.chars().any(char::is_control) {
            return Err("that address is too long or has odd characters".into());
        }
        let url = Url::parse(base).map_err(|_| format!("{base:?} is not a web address"))?;
        let tls = match url.scheme() {
            "https" => true,
            "http" => false,
            _ => return Err("the address must start with https://".into()),
        };
        if !url.username().is_empty() || url.password().is_some() {
            return Err(
                "leave the user name and password out of the address; put the key in the API key box"
                    .into(),
            );
        }
        if url.query().is_some() || url.fragment().is_some() {
            return Err("the address must not have ? or # in it".into());
        }
        let host = url
            .host_str()
            .filter(|h| !h.is_empty())
            .ok_or("the address has no host name")?
            .to_string();
        if !tls && !is_loopback(&host) {
            return Err(
                "use https:// for a model on another computer (http:// is only for one running on this computer)"
                    .into(),
            );
        }
        let port = url
            .port_or_known_default()
            .unwrap_or(if tls { 443 } else { 80 });
        let model = self.model.trim();
        if model.is_empty() {
            return Err("enter the name of the model".into());
        }
        if model.len() > MAX_MODEL || model.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return Err("the model name must be one word, without spaces".into());
        }
        let base_path = url.path().trim_end_matches('/');
        let path = match self.kind {
            Kind::OpenAi => format!("{base_path}/chat/completions"),
            Kind::Anthropic if base_path.ends_with("/v1") => format!("{base_path}/messages"),
            Kind::Anthropic => format!("{base_path}/v1/messages"),
        };
        Ok(Endpoint {
            kind: self.kind,
            tls,
            origin: format!("{}://{}:{port}", url.scheme(), host.to_ascii_lowercase()),
            host,
            port,
            path,
            model: model.to_string(),
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    version: u32,
    #[serde(flatten)]
    settings: Settings,
}

/// The settings file in one config folder.
#[derive(Debug, Clone)]
pub struct Store {
    path: PathBuf,
}

impl Store {
    pub fn in_dir(config_dir: &Path) -> Self {
        Store {
            path: config_dir.join(FILE),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The saved settings; the defaults (not set up) when there is no
    /// file or it cannot be read.
    pub fn load(&self) -> Settings {
        std::fs::read_to_string(&self.path)
            .ok()
            .and_then(|t| serde_json::from_str::<File>(&t).ok())
            .filter(|f| f.version <= VERSION)
            .map(|f| f.settings)
            .unwrap_or_default()
    }

    /// Checks and saves `settings`.
    pub fn save(&self, settings: &Settings) -> Result<(), String> {
        let mut settings = settings.clone();
        if let Some(p) = settings.provider.as_mut() {
            p.endpoint()?;
            p.base_url = p.base_url.trim().to_string();
            p.model = p.model.trim().to_string();
        }
        let text = serde_json::to_string_pretty(&File {
            version: VERSION,
            settings,
        })
        .map_err(|e| e.to_string())?;
        write_private(&self.path, text.as_bytes())
            .map_err(|e| format!("could not save {}: {e}", self.path.display()))
    }
}

fn write_private(path: &Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(dir)?;
    }
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let result = (|| {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&tmp)?;
        file.write_all(data)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(kind: Kind, url: &str) -> Provider {
        Provider {
            kind,
            base_url: url.into(),
            model: "m1".into(),
        }
    }

    #[test]
    fn endpoints_for_each_protocol() {
        let e = p(Kind::OpenAi, "https://api.openai.com/v1")
            .endpoint()
            .expect("ok");
        assert!(e.tls);
        assert_eq!(e.host, "api.openai.com");
        assert_eq!(e.port, 443);
        assert_eq!(e.path, "/v1/chat/completions");
        assert_eq!(e.key_target(), "assistant:https://api.openai.com:443");
        assert!(!e.is_local());

        let e = p(Kind::OpenAi, "http://localhost:11434/v1/")
            .endpoint()
            .expect("ok");
        assert!(!e.tls);
        assert_eq!((e.port, e.path.as_str()), (11434, "/v1/chat/completions"));
        assert!(e.is_local());

        let e = p(Kind::Anthropic, "https://api.anthropic.com")
            .endpoint()
            .expect("ok");
        assert_eq!(e.path, "/v1/messages");
        let e = p(Kind::Anthropic, "https://gw.example.com/anthropic/v1")
            .endpoint()
            .expect("ok");
        assert_eq!(e.path, "/anthropic/v1/messages");
        let e = p(Kind::OpenAi, "http://[::1]:8080").endpoint().expect("ok");
        assert!(e.is_local());
        assert_eq!(e.path, "/chat/completions");
    }

    #[test]
    fn unsafe_addresses_are_refused() {
        for bad in [
            "",
            "api.openai.com/v1",
            "ftp://x.example.com",
            "http://api.openai.com/v1",
            "http://192.168.1.20:11434/v1",
            "https://bob:pw@api.example.com/v1",
            "https://api.example.com/v1?key=abc",
            "https://api.example.com/v1#x",
            "https://api.example.com/\nv1",
        ] {
            assert!(p(Kind::OpenAi, bad).endpoint().is_err(), "{bad:?}");
        }
        let mut spaced = p(Kind::OpenAi, "https://api.example.com");
        spaced.model = "gpt 4".into();
        assert!(spaced.endpoint().is_err());
        spaced.model = " ".into();
        assert!(spaced.endpoint().is_err());
    }

    #[test]
    fn settings_round_trip_and_are_private() {
        let dir = tempfile::tempdir().expect("temp dir");
        let store = Store::in_dir(&dir.path().join("setu"));
        assert_eq!(store.load(), Settings::default());
        assert!(store.load().hide_hosts, "hidden by default");
        let s = Settings {
            provider: Some(Provider {
                kind: Kind::Anthropic,
                base_url: " https://api.anthropic.com ".into(),
                model: "claude-x".into(),
            }),
            hide_hosts: false,
        };
        store.save(&s).expect("save");
        let back = store.load();
        assert_eq!(
            back.provider.as_ref().map(|p| p.base_url.as_str()),
            Some("https://api.anthropic.com")
        );
        assert!(!back.hide_hosts);
        let text = std::fs::read_to_string(store.path()).expect("read");
        assert!(text.contains("\"kind\": \"anthropic\""));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(store.path())
                .map(|m| m.permissions().mode() & 0o777)
                .unwrap_or(0);
            assert_eq!(mode, 0o600);
        }
        let bad = Settings {
            provider: Some(p(Kind::OpenAi, "http://10.0.0.5/v1")),
            hide_hosts: true,
        };
        assert!(store.save(&bad).is_err());
        std::fs::write(store.path(), "{ broken").expect("write");
        assert_eq!(
            store.load(),
            Settings::default(),
            "broken counts as not set up"
        );
    }
}
