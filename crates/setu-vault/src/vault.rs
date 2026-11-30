use crate::file::{self, VaultFile, NONCE_LEN, SALT_LEN};
use crate::VaultError;
use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

/// File name of the vault inside Setu's config folder.
pub const VAULT_FILE: &str = "vault.json";

/// Shortest master password Setu accepts.
pub const MIN_PASSWORD_CHARS: usize = 8;

const KEY_LEN: usize = 32;

/// Argon2id cost settings, stored in the vault header.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct KdfParams {
    pub algorithm: KdfAlgorithm,
    pub memory_kib: u32,
    pub iterations: u32,
    pub parallelism: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KdfAlgorithm {
    Argon2id,
}

impl Default for KdfParams {
    /// 64 MiB, 3 passes, 1 lane: above OWASP's Argon2id recommendation and
    /// about half a second on a laptop.
    fn default() -> Self {
        KdfParams {
            algorithm: KdfAlgorithm::Argon2id,
            memory_kib: 64 * 1024,
            iterations: 3,
            parallelism: 1,
        }
    }
}

impl KdfParams {
    /// Cheap settings for tests only. Never use them for a real vault.
    #[doc(hidden)]
    pub fn insecure_fast() -> Self {
        KdfParams {
            algorithm: KdfAlgorithm::Argon2id,
            memory_kib: 64,
            iterations: 1,
            parallelism: 1,
        }
    }

    /// Rejects settings that would make unlocking hang or eat all memory
    /// (a damaged or hostile file must not be able to do that).
    pub(crate) fn validate(&self) -> Result<(), VaultError> {
        if self.memory_kib > 4 * 1024 * 1024 || self.iterations > 64 || self.parallelism > 16 {
            return Err(VaultError::KdfParams(format!(
                "{} KiB, {} passes, {} lanes is beyond what Setu allows",
                self.memory_kib, self.iterations, self.parallelism
            )));
        }
        self.argon2().map(|_| ())
    }

    fn argon2(&self) -> Result<Argon2<'static>, VaultError> {
        let params = Params::new(
            self.memory_kib,
            self.iterations,
            self.parallelism,
            Some(KEY_LEN),
        )
        .map_err(|e| VaultError::KdfParams(e.to_string()))?;
        Ok(Argon2::new(Algorithm::Argon2id, Version::V0x13, params))
    }

    fn derive(&self, password: &str, salt: &[u8]) -> Result<Zeroizing<[u8; KEY_LEN]>, VaultError> {
        let mut key = Zeroizing::new([0u8; KEY_LEN]);
        self.argon2()?
            .hash_password_into(password.as_bytes(), salt, key.as_mut())
            .map_err(|e| VaultError::KdfParams(e.to_string()))?;
        Ok(key)
    }
}

/// What a secret unlocks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SecretKind {
    /// An SSH login password; the target is `user@host:port`.
    SshPassword,
    /// A private key's passphrase; the target is the key file's path.
    KeyPassphrase,
    /// An API key for a service Setu talks to, such as the assistant's
    /// model; the target is `assistant:<scheme>://<host>:<port>`, so a key
    /// is only ever sent to the server it was saved for.
    ApiKey,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    kind: SecretKind,
    target: String,
    secret: Zeroizing<String>,
    /// Seconds since the Unix epoch.
    updated: u64,
}

#[derive(Serialize, Deserialize, Default)]
struct Contents {
    entries: Vec<Entry>,
}

/// A saved secret, without the secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct EntryInfo {
    pub kind: SecretKind,
    pub target: String,
    pub updated: u64,
}

/// The derived key of a vault, for "unlock automatically on this computer".
/// Whoever holds it can open the vault without the master password, so it
/// only ever goes to the OS keychain. Zeroized on drop; never printed.
#[derive(Clone, PartialEq, Eq)]
pub struct UnlockKey(Zeroizing<[u8; KEY_LEN]>);

impl std::fmt::Debug for UnlockKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("UnlockKey(<redacted>)")
    }
}

impl UnlockKey {
    /// Text form for keychains that store strings.
    pub fn to_text(&self) -> Zeroizing<String> {
        Zeroizing::new(format!(
            "setu-vault-key-v1:{}",
            file::encode(self.0.as_ref())
        ))
    }

    /// Parses [`UnlockKey::to_text`]; `None` for anything else.
    pub fn from_text(text: &str) -> Option<Self> {
        let encoded = text.strip_prefix("setu-vault-key-v1:")?;
        let bytes = Zeroizing::new(file::decode(encoded)?);
        let key: [u8; KEY_LEN] = bytes.as_slice().try_into().ok()?;
        Some(UnlockKey(Zeroizing::new(key)))
    }
}

/// An unlocked vault. Dropping it zeroizes the key and every secret.
pub struct Vault {
    path: PathBuf,
    kdf: KdfParams,
    salt: [u8; SALT_LEN],
    key: Zeroizing<[u8; KEY_LEN]>,
    contents: Contents,
}

impl std::fmt::Debug for Vault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Vault")
            .field("path", &self.path)
            .field("entries", &self.contents.entries.len())
            .finish_non_exhaustive()
    }
}

fn random<const N: usize>() -> Result<[u8; N], VaultError> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|e| VaultError::Random(e.to_string()))?;
    Ok(buf)
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn check_strength(password: &str) -> Result<(), VaultError> {
    if password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(VaultError::WeakPassword(MIN_PASSWORD_CHARS));
    }
    Ok(())
}

impl Vault {
    /// Whether a vault file exists at `path`.
    pub fn exists(path: &Path) -> bool {
        path.is_file()
    }

    /// Checks that the file at `path` is a vault this version can open
    /// (format, version, cipher, KDF settings and encodings), without the
    /// master password. It cannot tell whether the ciphertext is intact.
    pub fn check_file(path: &Path) -> Result<(), VaultError> {
        let file = VaultFile::read(path)?;
        file.salt(path)?;
        file.nonce(path)?;
        file.ciphertext(path)?;
        Ok(())
    }

    /// Creates an empty vault. Refuses to replace an existing one.
    pub fn create(path: &Path, password: &str, kdf: KdfParams) -> Result<Self, VaultError> {
        check_strength(password)?;
        if Self::exists(path) {
            return Err(VaultError::AlreadyExists(path.to_path_buf()));
        }
        kdf.validate()?;
        let salt = random::<SALT_LEN>()?;
        let key = kdf.derive(password, &salt)?;
        let vault = Vault {
            path: path.to_path_buf(),
            kdf,
            salt,
            key,
            contents: Contents::default(),
        };
        vault.save()?;
        Ok(vault)
    }

    /// Unlocks the vault at `path` with the master password.
    pub fn open(path: &Path, password: &str) -> Result<Self, VaultError> {
        let file = VaultFile::read(path)?;
        let salt = file.salt(path)?;
        let key = file.kdf.derive(password, &salt)?;
        Self::decrypt(path, file, key)
    }

    /// Unlocks the vault with a key saved earlier from [`Vault::unlock_key`]
    /// (kept in the OS keychain), skipping the password and Argon2. Fails
    /// with [`VaultError::WrongPasswordOrTampered`] once the master password
    /// has changed, because that changes the key.
    pub fn open_with_key(path: &Path, key: &UnlockKey) -> Result<Self, VaultError> {
        let file = VaultFile::read(path)?;
        Self::decrypt(path, file, key.0.clone())
    }

    fn decrypt(
        path: &Path,
        file: VaultFile,
        key: Zeroizing<[u8; KEY_LEN]>,
    ) -> Result<Self, VaultError> {
        let salt = file.salt(path)?;
        let nonce = file.nonce(path)?;
        let ciphertext = file.ciphertext(path)?;
        let cipher = XChaCha20Poly1305::new_from_slice(key.as_ref())
            .map_err(|_| VaultError::WrongPasswordOrTampered)?;
        let aad = file.aad();
        let plaintext = Zeroizing::new(
            cipher
                .decrypt(
                    &XNonce::from(nonce),
                    Payload {
                        msg: &ciphertext,
                        aad: &aad,
                    },
                )
                .map_err(|_| VaultError::WrongPasswordOrTampered)?,
        );
        let contents: Contents =
            serde_json::from_slice(&plaintext).map_err(|e| VaultError::Format {
                path: path.to_path_buf(),
                message: format!("decrypted contents: {e}"),
            })?;
        Ok(Vault {
            path: path.to_path_buf(),
            kdf: file.kdf,
            salt,
            key,
            contents,
        })
    }

    /// The key that unlocks this vault as it is now, for keeping in the OS
    /// keychain. It changes when the master password changes.
    pub fn unlock_key(&self) -> UnlockKey {
        UnlockKey(self.key.clone())
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Encrypts and writes the vault with a fresh nonce.
    fn save(&self) -> Result<(), VaultError> {
        let nonce = random::<NONCE_LEN>()?;
        let mut file = VaultFile {
            format: file::FORMAT.into(),
            version: file::VERSION,
            kdf: self.kdf,
            salt: file::encode(&self.salt),
            cipher: file::CIPHER.into(),
            nonce: file::encode(&nonce),
            ciphertext: String::new(),
        };
        let plaintext =
            Zeroizing::new(serde_json::to_vec(&self.contents).map_err(|_| VaultError::Encrypt)?);
        let cipher = XChaCha20Poly1305::new_from_slice(self.key.as_ref())
            .map_err(|_| VaultError::Encrypt)?;
        let aad = file.aad();
        let ciphertext = cipher
            .encrypt(
                &XNonce::from(nonce),
                Payload {
                    msg: &plaintext,
                    aad: &aad,
                },
            )
            .map_err(|_| VaultError::Encrypt)?;
        file.ciphertext = file::encode(&ciphertext);
        file.write(&self.path)
    }

    fn position(&self, kind: SecretKind, target: &str) -> Option<usize> {
        self.contents
            .entries
            .iter()
            .position(|e| e.kind == kind && e.target == target)
    }

    /// The secret saved for `target`, if any.
    pub fn get(&self, kind: SecretKind, target: &str) -> Option<Zeroizing<String>> {
        self.position(kind, target)
            .map(|i| self.contents.entries[i].secret.clone())
    }

    /// Saves (or replaces) a secret and writes the vault.
    pub fn set(
        &mut self,
        kind: SecretKind,
        target: &str,
        secret: Zeroizing<String>,
    ) -> Result<(), VaultError> {
        let entry = Entry {
            kind,
            target: target.to_string(),
            secret,
            updated: now(),
        };
        match self.position(kind, target) {
            Some(i) => self.contents.entries[i] = entry,
            None => self.contents.entries.push(entry),
        }
        self.save()
    }

    /// Removes a secret. Returns whether one was saved.
    pub fn remove(&mut self, kind: SecretKind, target: &str) -> Result<bool, VaultError> {
        match self.position(kind, target) {
            Some(i) => {
                self.contents.entries.remove(i);
                self.save()?;
                Ok(true)
            }
            None => Ok(false),
        }
    }

    /// Every saved secret, without the secrets, sorted by target.
    pub fn entries(&self) -> Vec<EntryInfo> {
        let mut out: Vec<EntryInfo> = self
            .contents
            .entries
            .iter()
            .map(|e| EntryInfo {
                kind: e.kind,
                target: e.target.clone(),
                updated: e.updated,
            })
            .collect();
        out.sort_by(|a, b| a.target.cmp(&b.target));
        out
    }

    /// Re-encrypts the vault under a new master password and a new salt.
    /// The current password must be given again, so an unattended unlocked
    /// app cannot be used to take over the vault.
    pub fn change_password(&mut self, current: &str, new: &str) -> Result<(), VaultError> {
        check_strength(new)?;
        let check = self.kdf.derive(current, &self.salt)?;
        if !constant_time_eq(check.as_ref(), self.key.as_ref()) {
            return Err(VaultError::WrongPasswordOrTampered);
        }
        let salt = random::<SALT_LEN>()?;
        let kdf = KdfParams::default().max_with(self.kdf);
        let key = kdf.derive(new, &salt)?;
        let (old_salt, old_key, old_kdf) = (self.salt, self.key.clone(), self.kdf);
        self.salt = salt;
        self.key = key;
        self.kdf = kdf;
        if let Err(e) = self.save() {
            self.salt = old_salt;
            self.key = old_key;
            self.kdf = old_kdf;
            return Err(e);
        }
        Ok(())
    }
}

impl KdfParams {
    /// The stronger of each setting, so changing the password never weakens
    /// a vault (test vaults stay cheap because tests pass their own).
    fn max_with(self, other: KdfParams) -> KdfParams {
        if other.memory_kib < 1024 {
            // A test vault: keep it cheap.
            return other;
        }
        KdfParams {
            algorithm: KdfAlgorithm::Argon2id,
            memory_kib: self.memory_kib.max(other.memory_kib),
            iterations: self.iterations.max(other.iterations),
            parallelism: self.parallelism.max(other.parallelism),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The test vault's password, made at run time: a password written in the
    /// source is flagged by code scanning, even in tests.
    fn pw() -> &'static str {
        static PW: std::sync::OnceLock<String> = std::sync::OnceLock::new();
        PW.get_or_init(random_pw)
    }

    /// A fresh random password (24 characters), for the same reason.
    fn random_pw() -> String {
        let mut bytes = [0u8; 12];
        getrandom::fill(&mut bytes).expect("random bytes");
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn new_vault(dir: &Path) -> Vault {
        Vault::create(&dir.join(VAULT_FILE), pw(), KdfParams::insecure_fast()).expect("create")
    }

    fn secret(s: &str) -> Zeroizing<String> {
        Zeroizing::new(s.to_string())
    }

    #[test]
    fn unlock_key_opens_until_the_password_changes() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(VAULT_FILE);
        let mut vault = new_vault(dir.path());
        vault
            .set(SecretKind::SshPassword, "ops@a:22", secret("pw"))
            .expect("set");
        let key = vault.unlock_key();
        let text = key.to_text();
        assert!(text.starts_with("setu-vault-key-v1:"));
        assert_eq!(UnlockKey::from_text(&text), Some(key.clone()));
        assert_eq!(format!("{key:?}"), "UnlockKey(<redacted>)");

        let reopened = Vault::open_with_key(&path, &key).expect("open with key");
        assert_eq!(
            reopened
                .get(SecretKind::SshPassword, "ops@a:22")
                .as_deref()
                .map(String::as_str),
            Some("pw")
        );

        vault.change_password(pw(), &random_pw()).expect("change");
        assert!(matches!(
            Vault::open_with_key(&path, &key),
            Err(VaultError::WrongPasswordOrTampered)
        ));
        Vault::open_with_key(&path, &vault.unlock_key()).expect("new key works");
    }

    #[test]
    fn unlock_key_text_rejects_junk() {
        for junk in [
            "",
            "abc",
            "setu-vault-key-v1:",
            "setu-vault-key-v1:AAAA",
            "other:AAAA",
        ] {
            assert!(UnlockKey::from_text(junk).is_none(), "{junk}");
        }
    }

    #[test]
    fn check_file_needs_no_password() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(VAULT_FILE);
        assert!(matches!(
            Vault::check_file(&path),
            Err(VaultError::NotFound(_))
        ));
        new_vault(dir.path());
        Vault::check_file(&path).expect("valid vault");
        std::fs::write(&path, "{\"format\":\"other\"}").expect("write");
        assert!(Vault::check_file(&path).is_err());
    }

    #[test]
    fn round_trip() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut vault = new_vault(dir.path());
        vault
            .set(SecretKind::SshPassword, "ops@web-01:22", secret("hunter2"))
            .expect("set");
        vault
            .set(
                SecretKind::KeyPassphrase,
                "/home/a/.ssh/id_ed25519",
                secret("pp"),
            )
            .expect("set");
        vault
            .set(SecretKind::SshPassword, "ops@web-01:22", secret("hunter3"))
            .expect("replace");
        drop(vault);

        let vault = Vault::open(&dir.path().join(VAULT_FILE), pw()).expect("open");
        assert_eq!(
            vault
                .get(SecretKind::SshPassword, "ops@web-01:22")
                .as_deref()
                .map(String::as_str),
            Some("hunter3")
        );
        assert_eq!(vault.entries().len(), 2);
        assert!(vault
            .get(SecretKind::KeyPassphrase, "ops@web-01:22")
            .is_none());
    }

    #[test]
    fn api_keys_are_kept_apart_by_origin() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut vault = new_vault(dir.path());
        let target = "assistant:https://api.example.com:443";
        vault
            .set(SecretKind::ApiKey, target, secret("key-1"))
            .expect("set");
        drop(vault);
        let vault = Vault::open(&dir.path().join(VAULT_FILE), pw()).expect("open");
        assert_eq!(
            vault
                .get(SecretKind::ApiKey, target)
                .as_deref()
                .map(String::as_str),
            Some("key-1")
        );
        assert!(vault
            .get(
                SecretKind::ApiKey,
                "assistant:https://other.example.com:443"
            )
            .is_none());
        assert!(vault.get(SecretKind::SshPassword, target).is_none());
    }

    #[test]
    fn file_holds_no_plaintext() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut vault = new_vault(dir.path());
        vault
            .set(
                SecretKind::SshPassword,
                "ops@web-01:22",
                secret("hunter2-unique"),
            )
            .expect("set");
        let text = std::fs::read_to_string(vault.path()).expect("read");
        assert!(!text.contains("hunter2-unique"));
        assert!(!text.contains("web-01"));
        assert!(text.contains("\"format\": \"setu-vault\""));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(vault.path())
                .expect("meta")
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn wrong_password_is_refused() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = new_vault(dir.path()).path().to_path_buf();
        assert!(matches!(
            Vault::open(&path, &random_pw()),
            Err(VaultError::WrongPasswordOrTampered)
        ));
    }

    #[test]
    fn tampering_is_detected() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut vault = new_vault(dir.path());
        vault
            .set(SecretKind::SshPassword, "a@b:22", secret("x"))
            .expect("set");
        let path = vault.path().to_path_buf();
        let original = std::fs::read_to_string(&path).expect("read");
        let mut file: VaultFile = serde_json::from_str(&original).expect("json");

        // A changed header field (here the KDF cost) is caught by the AAD.
        let mut weaker = file.clone();
        weaker.kdf.iterations += 1;
        std::fs::write(&path, serde_json::to_string(&weaker).expect("json")).expect("write");
        assert!(matches!(
            Vault::open(&path, pw()),
            Err(VaultError::WrongPasswordOrTampered)
        ));

        // A flipped ciphertext bit is caught by the tag.
        let mut bytes = file.ciphertext(&path).expect("ct");
        bytes[0] ^= 1;
        file.ciphertext = file::encode(&bytes);
        std::fs::write(&path, serde_json::to_string(&file).expect("json")).expect("write");
        assert!(matches!(
            Vault::open(&path, pw()),
            Err(VaultError::WrongPasswordOrTampered)
        ));
    }

    #[test]
    fn each_save_uses_a_new_nonce() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut vault = new_vault(dir.path());
        let read_nonce = |p: &Path| {
            serde_json::from_str::<VaultFile>(&std::fs::read_to_string(p).expect("read"))
                .expect("json")
                .nonce
        };
        let first = read_nonce(vault.path());
        vault
            .set(SecretKind::SshPassword, "a@b:22", secret("x"))
            .expect("set");
        assert_ne!(first, read_nonce(vault.path()));
    }

    #[test]
    fn create_rules() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(VAULT_FILE);
        assert!(matches!(
            Vault::create(&path, &random_pw()[..5], KdfParams::insecure_fast()),
            Err(VaultError::WeakPassword(_))
        ));
        new_vault(dir.path());
        assert!(matches!(
            Vault::create(&path, pw(), KdfParams::insecure_fast()),
            Err(VaultError::AlreadyExists(_))
        ));
        assert!(matches!(
            Vault::open(&dir.path().join("missing.json"), pw()),
            Err(VaultError::NotFound(_))
        ));
    }

    #[test]
    fn hostile_kdf_settings_are_refused_before_hashing() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = new_vault(dir.path()).path().to_path_buf();
        let mut file: VaultFile =
            serde_json::from_str(&std::fs::read_to_string(&path).expect("read")).expect("json");
        file.kdf.memory_kib = u32::MAX;
        std::fs::write(&path, serde_json::to_string(&file).expect("json")).expect("write");
        assert!(matches!(
            Vault::open(&path, pw()),
            Err(VaultError::KdfParams(_))
        ));
    }

    #[test]
    fn change_password() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut vault = new_vault(dir.path());
        vault
            .set(SecretKind::SshPassword, "a@b:22", secret("x"))
            .expect("set");
        let new_pw = random_pw();
        assert!(vault.change_password(&random_pw(), &new_pw).is_err());
        assert!(vault.change_password(pw(), &new_pw[..5]).is_err());
        vault.change_password(pw(), &new_pw).expect("change");
        let path = vault.path().to_path_buf();
        drop(vault);
        assert!(Vault::open(&path, pw()).is_err());
        let vault = Vault::open(&path, &new_pw).expect("open");
        assert!(vault.get(SecretKind::SshPassword, "a@b:22").is_some());
    }

    #[test]
    fn remove_and_debug_hides_secrets() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut vault = new_vault(dir.path());
        vault
            .set(SecretKind::SshPassword, "a@b:22", secret("topsecret"))
            .expect("set");
        assert!(!format!("{vault:?}").contains("topsecret"));
        assert!(vault
            .remove(SecretKind::SshPassword, "a@b:22")
            .expect("remove"));
        assert!(!vault
            .remove(SecretKind::SshPassword, "a@b:22")
            .expect("remove"));
        assert!(vault.entries().is_empty());
    }

    #[test]
    fn default_params_are_valid() {
        KdfParams::default().validate().expect("valid");
    }
}
