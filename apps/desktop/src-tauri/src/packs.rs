//! Packs in the app: the built-in packs that ship inside Setu, and the
//! installed ones in `packs/` in Setu's config folder. The format, the
//! signature check and publisher pinning are in `setu-pack`; these commands
//! only find the folder and keep built-in ids from being replaced.

use serde::Serialize;
use setu_core::paths::{self, Os, ProcessEnv};
use setu_pack::{Inspected, Manifest, PublisherKey, Store};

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn built_in_packs_are_valid() {
        for text in BUILT_IN {
            let m = setu_pack::parse(text).expect("built-in pack parses");
            assert!(m.contributes.snippets.len() >= 20);
        }
    }
}
