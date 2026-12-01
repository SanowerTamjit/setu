//! `setu pack`: make a signing key, sign a pack, check a signed pack.

use setu_pack::package::{self, SigningKeyFile};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

fn read_capped(path: &Path) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if meta.len() > package::MAX_PACKAGE_BYTES as u64 {
        return Err(format!("{}: the file is over 2 MB", path.display()));
    }
    std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))
}

/// Writes a new file only: never replaces one (a signing key above all).
fn write_new(path: &Path, data: &[u8], private: bool) -> Result<(), String> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    if private {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    #[cfg(not(unix))]
    let _ = private;
    let mut file = options.open(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => {
            format!("{} already exists; choose another name", path.display())
        }
        _ => format!("{}: {e}", path.display()),
    })?;
    file.write_all(data)
        .and_then(|()| file.sync_all())
        .map_err(|e| format!("{}: {e}", path.display()))
}

pub fn keygen(out: &Path) -> Result<ExitCode, String> {
    let key = SigningKeyFile::generate()?;
    let text = key.to_file_text()?;
    write_new(out, text.as_bytes(), true)?;
    println!("Signing key written to {}", out.display());
    println!("Public key (share this): {}", key.public_key());
    println!(
        "Keep the key file secret and out of any repository. Anyone with it can sign packs as you."
    );
    Ok(ExitCode::SUCCESS)
}

pub fn sign(key: &Path, manifest: &Path, out: Option<PathBuf>) -> Result<ExitCode, String> {
    let key_text = zeroize::Zeroizing::new(read_capped(key)?);
    let key = SigningKeyFile::from_file_text(&key_text)?;
    let manifest_text = read_capped(manifest)?;
    let package = key.sign(&manifest_text)?;
    let parsed = setu_pack::parse(&manifest_text)?;
    let out = out.unwrap_or_else(|| {
        PathBuf::from(format!(
            "{}-{}.{}",
            parsed.id,
            parsed.version,
            package::EXTENSION
        ))
    });
    write_new(&out, package.as_bytes(), false)?;
    println!(
        "Signed {} {} as {}",
        parsed.id,
        parsed.version,
        key.public_key()
    );
    println!("Package: {}", out.display());
    Ok(ExitCode::SUCCESS)
}

pub fn verify(file: &Path, json: bool) -> Result<ExitCode, String> {
    let text = read_capped(file)?;
    let opened = setu_pack::open(&text)?;
    let m = &opened.manifest;
    if json {
        let report = serde_json::json!({
            "id": m.id,
            "name": m.name,
            "version": m.version,
            "signed": opened.publisher.is_some(),
            "publisher": opened.publisher.map(|p| p.to_string()),
            "snippets": m.contributes.snippets.len(),
            "permissions": m.permissions,
        });
        println!(
            "{}",
            serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?
        );
    } else {
        println!("{} {} ({})", m.name, m.version, m.id);
        match opened.publisher {
            Some(p) => println!("Signature: good, by {p}"),
            None => println!("Signature: none (a plain manifest)"),
        }
        println!("Snippets: {}", m.contributes.snippets.len());
        if m.permissions.is_empty() {
            println!("Permissions: none");
        } else {
            println!("Permissions: {}", m.permissions.join(", "));
        }
    }
    Ok(ExitCode::SUCCESS)
}

/// The install link for a published package. The address is checked the
/// way Setu checks it when the link is opened.
pub fn link(url: &str) -> Result<ExitCode, String> {
    let checked = setu_net::fetch::check_url(url)?;
    println!("{}", setu_pack::link::make(checked.url.as_str()));
    Ok(ExitCode::SUCCESS)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFEST: &str = r#"{"format":1,"id":"acme.tools","name":"Acme tools","version":"1.2.0","kind":"snippets",
"contributes":{"snippets":[{"id":"ps","title":"Containers","command":"docker ps"}]}}"#;

    #[test]
    fn links_only_for_https() {
        assert!(link("https://example.com/a.setupack").is_ok());
        assert!(link("http://example.com/a.setupack").is_err());
    }

    #[test]
    fn keygen_sign_verify() {
        let dir = tempfile::tempdir().expect("tempdir");
        let key = dir.path().join("acme.key");
        let _ = keygen(&key).expect("keygen");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&key).expect("meta").permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert!(keygen(&key).is_err(), "never overwrites a key");
        let manifest = dir.path().join("pack.json");
        std::fs::write(&manifest, MANIFEST).expect("write");
        let out = dir.path().join("acme.setupack");
        let _ = sign(&key, &manifest, Some(out.clone())).expect("sign");
        let _ = verify(&out, true).expect("verify");
        let opened = setu_pack::open(&std::fs::read_to_string(&out).expect("read")).expect("open");
        let key_file =
            SigningKeyFile::from_file_text(&std::fs::read_to_string(&key).expect("read"))
                .expect("key");
        assert_eq!(opened.publisher, Some(key_file.public_key()));
        // A changed package fails verification.
        let tampered = dir.path().join("bad.setupack");
        let text = std::fs::read_to_string(&out).expect("read");
        std::fs::write(&tampered, text.replace("docker ps", "docker rm")).expect("write");
        assert!(verify(&tampered, false).is_err());
    }
}
