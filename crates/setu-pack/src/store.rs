//! Installed packs: one file per pack in `packs/` in Setu's config folder,
//! `<id>.setupack` for a signed pack (kept as signed, so it can be checked
//! again) or `<id>.json` for an unsigned one.
//!
//! **Publisher pinning.** The first signed install of a pack id pins it to
//! that publisher's key, as SSH pins a host key: later versions must be
//! signed by the same key, and an unsigned file cannot replace a signed
//! pack. To move a pack to a new key, remove it and install it again, which
//! is a choice made by hand.

use crate::manifest::{compare_versions, valid_id, Manifest};
use crate::package::{self, Opened, PublisherKey};
use serde::Serialize;
use std::io::Write as _;
use std::path::{Path, PathBuf};

/// A pack in the store.
#[derive(Debug, Clone)]
pub struct Installed {
    pub manifest: Manifest,
    pub publisher: Option<PublisherKey>,
}

/// What installing a file would do, shown before anything is written.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspected {
    pub manifest: Manifest,
    /// Who signed it; `None` when it is unsigned.
    pub publisher: Option<PublisherKey>,
    /// The installed pack this would replace.
    pub replaces: Option<Replaces>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Replaces {
    pub version: String,
    pub publisher: Option<PublisherKey>,
    /// The file is an older version than the one installed.
    pub older: bool,
}

#[derive(Debug)]
pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    fn file(&self, id: &str, signed: bool) -> PathBuf {
        let ext = if signed { package::EXTENSION } else { "json" };
        self.dir.join(format!("{id}.{ext}"))
    }

    fn read(path: &Path) -> Option<Installed> {
        let meta = std::fs::metadata(path).ok()?;
        if !meta.is_file() || meta.len() > package::MAX_PACKAGE_BYTES as u64 {
            return None;
        }
        let text = std::fs::read_to_string(path).ok()?;
        let opened = package::open(&text).ok()?;
        let signed_file = path.extension().is_some_and(|x| x == package::EXTENSION);
        // The file name must match what is inside: `<id>.setupack` must be
        // signed and `<id>.json` unsigned, so a file cannot pose as another
        // pack or drop its pin by being renamed.
        let stem_ok = path
            .file_stem()
            .is_some_and(|s| s.to_string_lossy() == opened.manifest.id);
        if !stem_ok || signed_file != opened.publisher.is_some() {
            return None;
        }
        Some(Installed {
            manifest: opened.manifest,
            publisher: opened.publisher,
        })
    }

    /// Installed packs, sorted by name. Broken or mismatched files are
    /// skipped, not fatal.
    pub fn list(&self) -> Vec<Installed> {
        let Ok(entries) = std::fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        let mut out: Vec<Installed> = Vec::new();
        for entry in entries.filter_map(Result::ok) {
            let path = entry.path();
            let ext_ok = path
                .extension()
                .is_some_and(|x| x == "json" || x == package::EXTENSION);
            if !ext_ok {
                continue;
            }
            let Some(pack) = Self::read(&path) else {
                continue;
            };
            match out.iter_mut().find(|p| p.manifest.id == pack.manifest.id) {
                // Both files for one id (an interrupted upgrade): the signed
                // one wins, so a pin is never lost.
                Some(existing) => {
                    if existing.publisher.is_none() {
                        *existing = pack;
                    }
                }
                None => out.push(pack),
            }
        }
        out.sort_by(|a, b| a.manifest.name.cmp(&b.manifest.name));
        out
    }

    pub fn find(&self, id: &str) -> Option<Installed> {
        if !valid_id(id) {
            return None;
        }
        Self::read(&self.file(id, true)).or_else(|| Self::read(&self.file(id, false)))
    }

    /// Checks a pack file against what is installed, without writing.
    /// `reserved` are ids of built-in packs, which cannot be replaced.
    pub fn inspect(&self, text: &str, reserved: &[String]) -> Result<Inspected, String> {
        self.check(text, reserved).map(|(_, inspected)| inspected)
    }

    fn check(&self, text: &str, reserved: &[String]) -> Result<(Opened, Inspected), String> {
        let opened = package::open(text)?;
        let id = &opened.manifest.id;
        if reserved.iter().any(|r| r == id) {
            return Err(format!("`{id}` is built into Setu and cannot be replaced"));
        }
        let current = self.find(id);
        if let Some(Installed {
            publisher: Some(pinned),
            ..
        }) = &current
        {
            match opened.publisher {
                Some(key) if key == *pinned => {}
                Some(key) => {
                    return Err(format!(
                        "`{id}` is installed from publisher {pinned}, but this file is signed by {key}. \
                         If you trust the new publisher, remove the pack first, then install this file."
                    ))
                }
                None => {
                    return Err(format!(
                        "the installed `{id}` is signed by {pinned}; this file is not signed, so it cannot replace it"
                    ))
                }
            }
        }
        let replaces = current.map(|c| Replaces {
            older: compare_versions(&opened.manifest.version, &c.manifest.version).is_lt(),
            version: c.manifest.version,
            publisher: c.publisher,
        });
        let inspected = Inspected {
            manifest: opened.manifest.clone(),
            publisher: opened.publisher,
            replaces,
        };
        Ok((opened, inspected))
    }

    /// Installs or upgrades a pack, with the same checks as `inspect`.
    pub fn install(&self, text: &str, reserved: &[String]) -> Result<Installed, String> {
        let (opened, _) = self.check(text, reserved)?;
        let signed = opened.publisher.is_some();
        let id = opened.manifest.id.clone();
        write_atomic(&self.file(&id, signed), opened.stored.as_bytes())?;
        // Signed replaces unsigned here; the reverse was refused above.
        let other = self.file(&id, !signed);
        if other.exists() {
            std::fs::remove_file(&other).map_err(|e| e.to_string())?;
        }
        Ok(Installed {
            manifest: opened.manifest,
            publisher: opened.publisher,
        })
    }

    /// Removes a pack and with it its pinned publisher.
    pub fn remove(&self, id: &str) -> Result<(), String> {
        if !valid_id(id) {
            return Err("not a pack id".into());
        }
        let mut found = false;
        for signed in [true, false] {
            let path = self.file(id, signed);
            if path.exists() {
                std::fs::remove_file(&path).map_err(|e| e.to_string())?;
                found = true;
            }
        }
        if found {
            Ok(())
        } else {
            Err(format!("`{id}` is not installed"))
        }
    }
}

/// Temp file + rename, folder 0700 and file 0600 on Unix.
fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(dir).map_err(|e| e.to_string())?;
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
        std::fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::package::SigningKeyFile;

    fn manifest(version: &str) -> String {
        format!(
            r#"{{"format":1,"id":"acme.tools","name":"Acme tools","version":"{version}","kind":"snippets",
"contributes":{{"snippets":[{{"id":"ps","title":"Containers","command":"docker ps"}}]}}}}"#
        )
    }

    fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = Store::new(dir.path().join("packs"));
        (dir, store)
    }

    #[test]
    fn first_signed_install_pins_the_publisher() {
        let (_d, store) = store();
        let alice = SigningKeyFile::generate().expect("key");
        let mallory = SigningKeyFile::generate().expect("key");
        store
            .install(&alice.sign(&manifest("1.0.0")).expect("sign"), &[])
            .expect("install");
        // Same publisher: an upgrade.
        let up = store
            .inspect(&alice.sign(&manifest("1.1.0")).expect("sign"), &[])
            .expect("inspect");
        let replaces = up.replaces.expect("replaces");
        assert_eq!(replaces.version, "1.0.0");
        assert!(!replaces.older);
        // Another key, or no signature: refused.
        let err = store
            .install(&mallory.sign(&manifest("9.0.0")).expect("sign"), &[])
            .expect_err("other key");
        assert!(err.contains("remove the pack first"), "{err}");
        assert!(store.install(&manifest("9.0.0"), &[]).is_err());
        assert_eq!(
            store
                .find("acme.tools")
                .expect("installed")
                .manifest
                .version,
            "1.0.0"
        );
        // Removing it drops the pin, by hand.
        store.remove("acme.tools").expect("remove");
        store
            .install(&mallory.sign(&manifest("9.0.0")).expect("sign"), &[])
            .expect("after removal");
        assert_eq!(
            store.find("acme.tools").expect("installed").publisher,
            Some(mallory.public_key())
        );
    }

    #[test]
    fn signed_replaces_unsigned_and_one_file_stays() {
        let (_d, store) = store();
        store.install(&manifest("1.0.0"), &[]).expect("unsigned");
        assert!(store.find("acme.tools").expect("found").publisher.is_none());
        let key = SigningKeyFile::generate().expect("key");
        store
            .install(&key.sign(&manifest("1.1.0")).expect("sign"), &[])
            .expect("signed");
        let names: Vec<String> = std::fs::read_dir(&store.dir)
            .expect("dir")
            .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["acme.tools.setupack".to_string()]);
        let listed = store.list();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].publisher, Some(key.public_key()));
    }

    #[test]
    fn older_versions_are_flagged() {
        let (_d, store) = store();
        store.install(&manifest("2.0.0"), &[]).expect("install");
        let down = store.inspect(&manifest("1.0.0"), &[]).expect("inspect");
        assert!(down.replaces.expect("replaces").older);
    }

    #[test]
    fn built_in_ids_are_reserved() {
        let (_d, store) = store();
        assert!(store
            .install(&manifest("1.0.0"), &["acme.tools".to_string()])
            .is_err());
    }

    #[test]
    fn renamed_or_tampered_files_are_skipped() {
        let (_d, store) = store();
        let key = SigningKeyFile::generate().expect("key");
        store
            .install(&key.sign(&manifest("1.0.0")).expect("sign"), &[])
            .expect("install");
        let signed = store.dir.join("acme.tools.setupack");
        // Renamed to another id: not listed under either name.
        std::fs::copy(&signed, store.dir.join("other.pack.setupack")).expect("copy");
        // A plain manifest dressed as a signed file: skipped, so the pin holds.
        std::fs::write(store.dir.join("plain.pack.setupack"), manifest("1.0.0")).expect("write");
        // Edited on disk: the signature fails, so it disappears.
        let text = std::fs::read_to_string(&signed).expect("read");
        let ids: Vec<String> = store.list().into_iter().map(|p| p.manifest.id).collect();
        assert_eq!(ids, vec!["acme.tools".to_string()]);
        std::fs::write(&signed, text.replace("docker ps", "docker rm")).expect("write");
        assert!(store.list().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn files_are_private() {
        use std::os::unix::fs::PermissionsExt;
        let (_d, store) = store();
        store.install(&manifest("1.0.0"), &[]).expect("install");
        let mode = |p: &Path| std::fs::metadata(p).expect("meta").permissions().mode() & 0o777;
        assert_eq!(mode(&store.dir), 0o700);
        assert_eq!(mode(&store.dir.join("acme.tools.json")), 0o600);
    }
}
