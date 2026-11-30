//! Packs in the app: the built-in packs that ship inside Setu, and the
//! installed ones in `packs/` in Setu's config folder. The format, the
//! signature check and publisher pinning are in `setu-pack`; these commands
//! only find the folder and keep built-in ids from being replaced.
//!
//! `setu://install` links arrive from the OS (the deep-link plugin, and the
//! single-instance plugin when Setu is already open). They are queued here
//! and the window is told; the window takes them, and `pack_fetch` downloads
//! and checks the pack for the same preview as a file. Nothing is installed
//! until the person presses Install.

use serde::Serialize;
use setu_core::paths::{self, Os, ProcessEnv};
use setu_pack::{Inspected, Manifest, PublisherKey, Store};
use std::sync::Mutex;
use std::time::Duration;

/// Told to the window when a link arrives; it then calls `pack_links_take`.
pub const LINK_EVENT: &str = "pack-link";
/// Links waiting for the window (at most this many, newest kept).
const MAX_QUEUED: usize = 4;
const DOWNLOAD_LIMIT: Duration = Duration::from_secs(30);

const BUILT_IN: &[&str] = &[include_str!("../packs/sysadmin.json")];

fn store() -> Result<Store, String> {
    paths::config_dir(&ProcessEnv, Os::current())
        .map(|d| Store::new(d.join("packs")))
        .map_err(|e| e.to_string())
}

fn built_in() -> Vec<Manifest> {
    BUILT_IN
        .iter()
        .filter_map(|t| setu_pack::parse(t).ok())
        .collect()
}

fn reserved() -> Vec<String> {
    built_in().into_iter().map(|m| m.id).collect()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackView {
    #[serde(flatten)]
    manifest: Manifest,
    built_in: bool,
    /// Who signed it; `None` for unsigned and built-in packs.
    publisher: Option<PublisherKey>,
}

/// Built-in packs, then installed ones. A broken file is skipped, not fatal.
#[tauri::command]
pub fn packs_list() -> Vec<PackView> {
    let mut out: Vec<PackView> = built_in()
        .into_iter()
        .map(|manifest| PackView {
            manifest,
            built_in: true,
            publisher: None,
        })
        .collect();
    if let Ok(store) = store() {
        let installed: Vec<PackView> = store
            .list()
            .into_iter()
            .filter(|p| !out.iter().any(|b| b.manifest.id == p.manifest.id))
            .map(|p| PackView {
                manifest: p.manifest,
                built_in: false,
                publisher: p.publisher,
            })
            .collect();
        out.extend(installed);
    }
    out
}

/// Checks a pack file (a signed `.setupack` or a plain `.json` manifest)
/// before install, so its publisher and permissions can be shown.
#[tauri::command]
pub fn pack_inspect(text: String) -> Result<Inspected, String> {
    store()?.inspect(&text, &reserved())
}

/// Installs (or upgrades) a pack from the text of its file.
#[tauri::command]
pub fn pack_install(text: String) -> Result<Manifest, String> {
    store()?
        .install(&text, &reserved())
        .map(|installed| installed.manifest)
}

#[tauri::command]
pub fn pack_remove(id: String) -> Result<(), String> {
    if reserved().contains(&id) {
        return Err("built-in packs can be turned off, not removed".into());
    }
    store()?.remove(&id)
}

/// `setu://install` links that arrived before the window took them.
#[derive(Debug, Default)]
pub struct PackLinks(Mutex<Vec<String>>);

impl PackLinks {
    fn push(&self, links: impl IntoIterator<Item = String>) -> bool {
        let Ok(mut queue) = self.0.lock() else {
            return false;
        };
        let before = queue.len();
        queue.extend(
            links
                .into_iter()
                .filter(|l| l.len() <= setu_pack::link::MAX_LINK && l.starts_with("setu:")),
        );
        let excess = queue.len().saturating_sub(MAX_QUEUED);
        queue.drain(..excess);
        queue.len() != before || excess > 0
    }

    fn take(&self) -> Vec<String> {
        self.0
            .lock()
            .map(|mut q| std::mem::take(&mut *q))
            .unwrap_or_default()
    }
}

/// Queues links from the OS, tells the window and brings it to the front.
pub fn links_arrived(app: &tauri::AppHandle, links: Vec<String>) {
    use tauri::{Emitter, Manager};
    if app.state::<PackLinks>().push(links) {
        let _ = app.emit(LINK_EVENT, ());
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[tauri::command]
pub fn pack_links_take(links: tauri::State<'_, PackLinks>) -> Vec<String> {
    links.take()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fetched {
    /// The package, for `pack_install` after the person agrees.
    text: String,
    /// Where it came from, to show.
    source: String,
    inspected: Inspected,
}

/// Downloads the pack a `setu://install` link points at and checks it like
/// a file. Links accept signed packs only.
#[tauri::command]
pub async fn pack_fetch(link: String) -> Result<Fetched, String> {
    let target = setu_pack::link::pack_url(&link)?;
    let address = setu_net::fetch::check_url(&target)?;
    let bytes = setu_net::fetch::get(
        &address,
        setu_pack::package::MAX_PACKAGE_BYTES,
        DOWNLOAD_LIMIT,
    )
    .await?;
    let text = String::from_utf8(bytes)
        .map_err(|_| "the link does not lead to a pack (not a text file)".to_string())?;
    let inspected = store()?.inspect(&text, &reserved())?;
    if inspected.publisher.is_none() {
        return Err("install links only accept signed packs (.setupack). This one is not signed: if you trust it, download it and use Install from file".into());
    }
    Ok(Fetched {
        text,
        source: address.url.to_string(),
        inspected,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_queue_is_capped_and_only_holds_setu_links() {
        let q = PackLinks::default();
        assert!(!q.push(vec!["https://evil.example".to_string()]));
        assert!(q.push((0..10).map(|i| format!("setu://install?url=https://e.com/{i}"))));
        let taken = q.take();
        assert_eq!(taken.len(), MAX_QUEUED);
        assert!(taken[MAX_QUEUED - 1].ends_with("/9"), "newest kept");
        assert!(q.take().is_empty());
    }

    #[test]
    fn built_in_packs_are_valid() {
        for text in BUILT_IN {
            let m = setu_pack::parse(text).expect("built-in pack parses");
            assert!(m.contributes.snippets.len() >= 20);
        }
    }
}
