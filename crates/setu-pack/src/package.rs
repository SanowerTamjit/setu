//! Signed packages: a pack manifest with an Ed25519 signature from its
//! publisher, in one `.setupack` file.
//!
//! ```json
//! {
//!   "setuPackage": 1,
//!   "manifest": "{\"format\":1,\"id\":\"acme.tools\", ...}",
//!   "signature": { "algorithm": "ed25519", "publicKey": "…", "value": "…" }
//! }
//! ```
//!
//! The manifest is kept as the exact text that was signed, so checking the
//! signature never depends on how JSON is re-encoded. The signature covers
//! `setu-package-v1\0` followed by that text, so a signature made for
//! something else can never pass as a package signature. A publisher is
//! known by their public key alone: there is no certificate authority, and
//! who to trust is decided by pinning (see `store`).

use crate::manifest::{self, Manifest};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use ed25519_dalek::{Signature, Signer as _, SigningKey, VerifyingKey};
use serde::{Deserialize, Serialize};
use std::fmt;
use zeroize::Zeroizing;

/// File extension of a signed package.
pub const EXTENSION: &str = "setupack";
/// What a signature covers, before the manifest text.
const CONTEXT: &[u8] = b"setu-package-v1\0";
/// Largest package file read: the manifest limit plus room for the envelope
/// and the JSON escaping of the manifest text.
pub const MAX_PACKAGE_BYTES: usize = manifest::MAX_BYTES * 2;
const KEY_PREFIX: &str = "ed25519:";

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Envelope {
    setu_package: u32,
    manifest: String,
    signature: SignatureBlock,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SignatureBlock {
    algorithm: String,
    public_key: String,
    value: String,
}

/// A publisher's public key, written `ed25519:<base64>`.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct PublisherKey([u8; 32]);

impl PublisherKey {
    /// Reads `ed25519:<base64>` (the prefix is optional).
    pub fn parse(text: &str) -> Result<Self, String> {
        let b64 = text.trim();
        let b64 = b64.strip_prefix(KEY_PREFIX).unwrap_or(b64);
        let bytes = B64
            .decode(b64)
            .map_err(|_| "the publisher key is not valid base64".to_string())?;
        let bytes: [u8; 32] = bytes
            .try_into()
            .map_err(|_| "a publisher key is 32 bytes".to_string())?;
        // Refuses keys that are not points on the curve.
        VerifyingKey::from_bytes(&bytes).map_err(|_| "not an Ed25519 public key".to_string())?;
        Ok(Self(bytes))
    }

    fn verifying_key(&self) -> Result<VerifyingKey, String> {
        VerifyingKey::from_bytes(&self.0).map_err(|_| "not an Ed25519 public key".to_string())
    }
}

impl fmt::Display for PublisherKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{KEY_PREFIX}{}", B64.encode(self.0))
    }
}

impl fmt::Debug for PublisherKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "PublisherKey({self})")
    }
}

impl Serialize for PublisherKey {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}

/// A pack file that was read and checked: a signed package whose signature
/// is good, or a plain manifest (unsigned).
#[derive(Debug, Clone)]
pub struct Opened {
    pub manifest: Manifest,
    /// Who signed it; `None` for a plain, unsigned manifest.
    pub publisher: Option<PublisherKey>,
    /// The file as it should be stored: the package for a signed pack, the
    /// checked manifest re-encoded for an unsigned one.
    pub stored: String,
}

fn is_package(text: &str) -> bool {
    // Cheap test first, then a real one: a manifest never has this key.
    text.contains("\"setuPackage\"")
        && serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(text)
            .is_ok_and(|m| m.contains_key("setuPackage"))
}

/// Reads a pack file: a signed package (`.setupack`) or a plain manifest.
/// A package with a bad signature is refused, never read as unsigned.
pub fn open(text: &str) -> Result<Opened, String> {
    if text.len() > MAX_PACKAGE_BYTES {
        return Err("the pack is over 2 MB".into());
    }
    if !is_package(text) {
        let manifest = manifest::parse(text)?;
        let stored = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
        return Ok(Opened {
            manifest,
            publisher: None,
            stored,
        });
    }
    let envelope: Envelope =
        serde_json::from_str(text).map_err(|e| format!("not a Setu package: {e}"))?;
    if envelope.setu_package != 1 {
        return Err(format!(
            "this package uses format {}, which this version of Setu does not read",
            envelope.setu_package
        ));
    }
    let sig = &envelope.signature;
    if sig.algorithm != "ed25519" {
        return Err(format!(
            "this package is signed with `{}`, which Setu does not check",
            sig.algorithm
        ));
    }
    let publisher = PublisherKey::parse(&sig.public_key)?;
    let value: [u8; 64] = B64
        .decode(&sig.value)
        .ok()
        .and_then(|b| b.try_into().ok())
        .ok_or("the signature is not 64 bytes of base64")?;
    let mut message = CONTEXT.to_vec();
    message.extend_from_slice(envelope.manifest.as_bytes());
    publisher
        .verifying_key()?
        .verify_strict(&message, &Signature::from_bytes(&value))
        .map_err(|_| {
            "the signature does not match: the package was changed after it was signed, or was not signed with this key".to_string()
        })?;
    let manifest = manifest::parse(&envelope.manifest)?;
    let stored = serde_json::to_string_pretty(&envelope).map_err(|e| e.to_string())?;
    Ok(Opened {
        manifest,
        publisher: Some(publisher),
        stored,
    })
}

/// A publisher's signing key, loaded from its key file.
pub struct SigningKeyFile {
    key: SigningKey,
}

impl fmt::Debug for SigningKeyFile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SigningKeyFile")
            .field("public_key", &self.public_key())
            .finish_non_exhaustive()
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct KeyFileJson {
    setu_signing_key: u32,
    algorithm: String,
    secret_key: String,
    public_key: String,
}

impl SigningKeyFile {
    /// A new random key.
    pub fn generate() -> Result<Self, String> {
        let mut seed = Zeroizing::new([0u8; 32]);
        getrandom::fill(seed.as_mut_slice()).map_err(|e| format!("no random numbers: {e}"))?;
        Ok(Self {
            key: SigningKey::from_bytes(&seed),
        })
    }

    pub fn public_key(&self) -> PublisherKey {
        PublisherKey(self.key.verifying_key().to_bytes())
    }

    /// The key file's text. It holds the secret key: write it 0600 and keep
    /// it out of the repository.
    pub fn to_file_text(&self) -> Result<Zeroizing<String>, String> {
        let secret = Zeroizing::new(self.key.to_bytes());
        let json = KeyFileJson {
            setu_signing_key: 1,
            algorithm: "ed25519".into(),
            secret_key: B64.encode(secret.as_slice()),
            public_key: self.public_key().to_string(),
        };
        let text = serde_json::to_string_pretty(&json).map_err(|e| e.to_string())?;
        // The base64 copy of the secret inside `json` is dropped here; wipe it.
        let mut secret_b64 = json.secret_key;
        zeroize::Zeroize::zeroize(&mut secret_b64);
        Ok(Zeroizing::new(text + "\n"))
    }

    /// Reads a key file written by `to_file_text`.
    pub fn from_file_text(text: &str) -> Result<Self, String> {
        let mut json: KeyFileJson =
            serde_json::from_str(text).map_err(|_| "not a Setu signing key file".to_string())?;
        let decoded = Zeroizing::new(B64.decode(&json.secret_key).unwrap_or_default());
        zeroize::Zeroize::zeroize(&mut json.secret_key);
        if json.setu_signing_key != 1 || json.algorithm != "ed25519" {
            return Err("this signing key file is in a format Setu does not read".into());
        }
        let seed: Zeroizing<[u8; 32]> = Zeroizing::new(
            decoded
                .as_slice()
                .try_into()
                .map_err(|_| "the signing key file is damaged".to_string())?,
        );
        let file = Self {
            key: SigningKey::from_bytes(&seed),
        };
        if PublisherKey::parse(&json.public_key)? != file.public_key() {
            return Err("the signing key file is damaged (its two keys do not match)".into());
        }
        Ok(file)
    }

    /// Signs a manifest, after checking it, into the text of a `.setupack`.
    pub fn sign(&self, manifest_text: &str) -> Result<String, String> {
        manifest::parse(manifest_text)?;
        let mut message = CONTEXT.to_vec();
        message.extend_from_slice(manifest_text.as_bytes());
        let signature = self.key.sign(&message);
        let envelope = Envelope {
            setu_package: 1,
            manifest: manifest_text.to_string(),
            signature: SignatureBlock {
                algorithm: "ed25519".into(),
                public_key: self.public_key().to_string(),
                value: B64.encode(signature.to_bytes()),
            },
        };
        serde_json::to_string_pretty(&envelope)
            .map(|t| t + "\n")
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFEST: &str = r#"{"format":1,"id":"acme.tools","name":"Acme tools","version":"1.0.0","kind":"snippets",
"contributes":{"snippets":[{"id":"ps","title":"Containers","command":"docker ps"}]}}"#;

    #[test]
    fn signs_and_verifies() {
        let key = SigningKeyFile::generate().expect("key");
        let package = key.sign(MANIFEST).expect("sign");
        let opened = open(&package).expect("open");
        assert_eq!(opened.manifest.id, "acme.tools");
        assert_eq!(opened.publisher, Some(key.public_key()));
        // What is stored opens again, with the same publisher.
        let again = open(&opened.stored).expect("reopen");
        assert_eq!(again.publisher, Some(key.public_key()));
    }

    #[test]
    fn a_plain_manifest_is_unsigned() {
        let opened = open(MANIFEST).expect("open");
        assert_eq!(opened.publisher, None);
        assert!(open(&opened.stored).expect("reopen").publisher.is_none());
    }

    #[test]
    fn a_changed_package_is_refused() {
        let key = SigningKeyFile::generate().expect("key");
        let package = key.sign(MANIFEST).expect("sign");
        let changed = package.replace("docker ps", "docker rm -f");
        assert_ne!(changed, package);
        assert!(open(&changed)
            .expect_err("changed")
            .contains("does not match"));
    }

    #[test]
    fn another_key_cannot_take_over_a_signature() {
        let real = SigningKeyFile::generate().expect("key");
        let other = SigningKeyFile::generate().expect("key");
        let mut env: serde_json::Value =
            serde_json::from_str(&real.sign(MANIFEST).expect("sign")).expect("json");
        env["signature"]["publicKey"] = other.public_key().to_string().into();
        assert!(open(&env.to_string()).is_err());
    }

    #[test]
    fn a_signature_without_context_does_not_count() {
        // A signature over the bare manifest (no `setu-package-v1` prefix),
        // as another tool might make, is not a package signature.
        let key = SigningKeyFile::generate().expect("key");
        let bare = key.key.sign(MANIFEST.as_bytes());
        let env = serde_json::json!({
            "setuPackage": 1,
            "manifest": MANIFEST,
            "signature": {
                "algorithm": "ed25519",
                "publicKey": key.public_key().to_string(),
                "value": B64.encode(bare.to_bytes()),
            }
        });
        assert!(open(&env.to_string()).is_err());
    }

    #[test]
    fn broken_packages_are_refused_not_read_as_unsigned() {
        let key = SigningKeyFile::generate().expect("key");
        let mut env: serde_json::Value =
            serde_json::from_str(&key.sign(MANIFEST).expect("sign")).expect("json");
        let mut no_sig = env.clone();
        no_sig.as_object_mut().expect("object").remove("signature");
        assert!(open(&no_sig.to_string()).is_err(), "missing signature");
        env["signature"]["algorithm"] = "rsa".into();
        assert!(open(&env.to_string()).is_err(), "unknown algorithm");
        let mut v2: serde_json::Value =
            serde_json::from_str(&key.sign(MANIFEST).expect("sign")).expect("json");
        v2["setuPackage"] = 2.into();
        assert!(open(&v2.to_string()).is_err(), "format 2");
        let mut extra: serde_json::Value =
            serde_json::from_str(&key.sign(MANIFEST).expect("sign")).expect("json");
        extra["run"] = "x".into();
        assert!(open(&extra.to_string()).is_err(), "unknown fields");
    }

    #[test]
    fn signing_checks_the_manifest_first() {
        let key = SigningKeyFile::generate().expect("key");
        assert!(key
            .sign(r#"{"format":1,"id":"nodot","name":"N","version":"1.0.0","kind":"snippets"}"#)
            .is_err());
    }

    #[test]
    fn key_files_round_trip_and_hide_the_secret() {
        let key = SigningKeyFile::generate().expect("key");
        let text = key.to_file_text().expect("text");
        let back = SigningKeyFile::from_file_text(&text).expect("read");
        assert_eq!(back.public_key(), key.public_key());
        let debug = format!("{key:?}");
        let secret = B64.encode(key.key.to_bytes());
        assert!(!debug.contains(&secret));
        assert!(text.contains(&secret));
        // A file whose public key was swapped is refused.
        let other = SigningKeyFile::generate().expect("key");
        let swapped = text.replace(
            &key.public_key().to_string(),
            &other.public_key().to_string(),
        );
        assert!(SigningKeyFile::from_file_text(&swapped).is_err());
    }

    #[test]
    fn publisher_keys_parse_strictly() {
        let key = SigningKeyFile::generate().expect("key").public_key();
        assert_eq!(PublisherKey::parse(&key.to_string()).expect("parse"), key);
        assert!(PublisherKey::parse("ed25519:AAAA").is_err());
        assert!(PublisherKey::parse("not base64!").is_err());
    }
}
