//! Host-key verification against an OpenSSH `known_hosts` file.
//!
//! Setu shares `~/.ssh/known_hosts` with OpenSSH, so a host trusted in one is
//! trusted in the other and nobody has to re-verify their fleet.

use crate::SshError;
use russh::keys::{Certificate, HashAlg, PublicKey};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// A server's public key, in a form that is safe to show and to send to the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostKeyInfo {
    pub host: String,
    pub port: u16,
    /// For example `ssh-ed25519`.
    pub algorithm: String,
    /// `SHA256:...`, as printed by `ssh-keygen -lf`.
    pub fingerprint: String,
    /// The key in OpenSSH format (`ssh-ed25519 AAAA...`), used by [`trust`].
    pub openssh: String,
}

impl HostKeyInfo {
    pub(crate) fn new(host: &str, port: u16, key: &PublicKey) -> Self {
        HostKeyInfo {
            host: host.to_string(),
            port,
            algorithm: key.algorithm().as_str().to_string(),
            fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
            openssh: key.to_openssh().unwrap_or_default(),
        }
    }

    /// `host` for port 22, `[host]:port` otherwise, as OpenSSH writes it.
    pub fn host_label(&self) -> String {
        if self.port == 22 {
            self.host.clone()
        } else {
            format!("[{}]:{}", self.host, self.port)
        }
    }
}

/// The result of checking a key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Trusted,
    Unknown,
    Changed {
        line: usize,
    },
    /// A `@revoked` line at `line` lists the key or the CA that signed it.
    Revoked {
        line: usize,
    },
}

/// The default `known_hosts` path (`~/.ssh/known_hosts`).
pub fn default_path() -> Option<PathBuf> {
    setu_core::paths::ssh_dir(
        &setu_core::paths::ProcessEnv,
        setu_core::paths::Os::current(),
    )
    .ok()
    .map(|d| d.join("known_hosts"))
}

/// Checks `key` for `host:port` against the file at `path`. A missing file
/// means every host is unknown. A `@revoked` line for this host that lists
/// the key gives `Revoked`, even when the key is also pinned, as in OpenSSH.
pub fn check(path: &Path, host: &str, port: u16, key: &PublicKey) -> Result<Verdict, SshError> {
    let Some(text) = read(path)? else {
        return Ok(Verdict::Unknown);
    };
    if let Some(line) = revoked_line(&text, host, port, &[key.key_data()])? {
        return Ok(Verdict::Revoked { line });
    }
    match russh::keys::check_known_hosts_path(host, port, key, path) {
        Ok(true) => Ok(Verdict::Trusted),
        Ok(false) => Ok(Verdict::Unknown),
        Err(russh::keys::Error::KeyChanged { line }) => Ok(Verdict::Changed { line }),
        Err(e) => Err(SshError::KnownHosts(e.to_string())),
    }
}

/// The text of the file at `path`, or `None` when there is no file.
fn read(path: &Path) -> Result<Option<String>, SshError> {
    match std::fs::read_to_string(path) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(SshError::KnownHosts(e.to_string())),
    }
}

/// The first `@revoked` line of `text` that applies to `host:port` and lists
/// one of `keys`. Host names are matched in lower case, as OpenSSH does.
fn revoked_line(
    text: &str,
    host: &str,
    port: u16,
    keys: &[&russh::keys::ssh_key::public::KeyData],
) -> Result<Option<usize>, SshError> {
    let revoked: Vec<MarkedLine> = marked_lines(text)
        .into_iter()
        .filter(|l| l.revoked)
        .collect();
    if revoked.is_empty() {
        return Ok(None);
    }
    Ok(applicable(revoked, &host.to_ascii_lowercase(), port)?
        .iter()
        .find(|l| keys.contains(&l.key.key_data()))
        .map(|l| l.line))
}

/// A `@cert-authority` or `@revoked` line, with its key already parsed.
struct MarkedLine {
    line: usize,
    revoked: bool,
    patterns: String,
    key: PublicKey,
}

/// The marked lines of a `known_hosts` text. Lines that do not parse (unknown
/// marker, missing or invalid key) are skipped, as OpenSSH skips them.
fn marked_lines(text: &str) -> Vec<MarkedLine> {
    let mut out = Vec::new();
    for (i, raw) in text.lines().enumerate() {
        let mut fields = raw.split_whitespace();
        let revoked = match fields.next() {
            Some("@cert-authority") => false,
            Some("@revoked") => true,
            _ => continue,
        };
        let (Some(patterns), Some(algorithm), Some(blob)) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let Ok(key) = PublicKey::from_openssh(&format!("{algorithm} {blob}")) else {
            continue;
        };
        // A name field starting with `#` is a comment to OpenSSH, and russh's
        // reader does not count such lines, which would shift line numbers.
        if patterns.starts_with('#') {
            continue;
        }
        out.push(MarkedLine {
            line: i + 1,
            revoked,
            patterns: patterns.to_string(),
            key,
        });
    }
    out
}

/// `*` and `?` wildcards, ASCII case-insensitive, no recursion.
fn glob(pattern: &str, text: &str) -> bool {
    let p = pattern.to_ascii_lowercase().into_bytes();
    let t = text.to_ascii_lowercase().into_bytes();
    let (mut pi, mut ti) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while ti < t.len() {
        match p.get(pi) {
            Some(b'*') => {
                star = Some((pi, ti));
                pi += 1;
            }
            Some(&c) if c == b'?' || c == t[ti] => {
                pi += 1;
                ti += 1;
            }
            _ => match star {
                Some((sp, st)) => {
                    pi = sp + 1;
                    ti = st + 1;
                    star = Some((sp, st + 1));
                }
                None => return false,
            },
        }
    }
    p[pi..].iter().all(|&c| c == b'*')
}

/// OpenSSH's pattern list for the entries that are not hashed: a `!` entry
/// that matches rules the line out; otherwise one plain match is enough.
fn patterns_match(patterns: &str, host_port: &str) -> bool {
    let mut matched = false;
    for entry in patterns.split(',') {
        if entry.starts_with("|1|") {
            continue;
        }
        if let Some(negated) = entry.strip_prefix('!') {
            if glob(negated, host_port) {
                return false;
            }
        } else if glob(entry, host_port) {
            matched = true;
        }
    }
    matched
}

/// The marked lines that apply to `host:port`. Hashed (`|1|`) names are
/// matched by russh's own matcher, so they behave as in `check`; everything
/// else supports `[host]:port`, `*`, `?` and `!`.
fn applicable(lines: Vec<MarkedLine>, host: &str, port: u16) -> Result<Vec<MarkedLine>, SshError> {
    let host_port = if port == 22 {
        host.to_string()
    } else {
        format!("[{host}]:{port}")
    };
    let mut hashed_hits = HashSet::new();
    if lines.iter().any(|l| l.patterns.contains("|1|")) {
        // A file shaped like known_hosts, with only the hashed marked lines
        // (marker removed) at their own line numbers.
        let last = lines.iter().map(|l| l.line).max().unwrap_or(0);
        let mut text = vec![String::new(); last];
        for l in lines.iter().filter(|l| l.patterns.contains("|1|")) {
            text[l.line - 1] = format!(
                "{} {}",
                l.patterns,
                l.key
                    .to_openssh()
                    .map_err(|e| SshError::KnownHosts(e.to_string()))?
            );
        }
        let mut tmp =
            tempfile::NamedTempFile::new().map_err(|e| SshError::KnownHosts(e.to_string()))?;
        {
            use std::io::Write;
            tmp.write_all(text.join("\n").as_bytes())
                .and_then(|()| tmp.flush())
                .map_err(|e| SshError::KnownHosts(e.to_string()))?;
        }
        let hits = russh::keys::known_hosts::known_host_keys_path(host, port, tmp.path())
            .map_err(|e| SshError::KnownHosts(e.to_string()))?;
        hashed_hits.extend(hits.into_iter().map(|(line, _)| line));
    }
    Ok(lines
        .into_iter()
        .filter(|l| hashed_hits.contains(&l.line) || patterns_match(&l.patterns, &host_port))
        .collect())
}

fn refuse(msg: impl Into<String>) -> SshError {
    SshError::KnownHosts(msg.into())
}

/// Checks a host certificate for `host:port` against the `@cert-authority`
/// and `@revoked` lines of the file at `path`.
///
/// `Trusted` only when a `@cert-authority` line for this host lists the key
/// that signed the certificate, the signature verifies, the certificate is a
/// host certificate valid at `now`, and `host` is one of its principals (an
/// empty list is refused, never "any host"). `Unknown` when no matching
/// `@cert-authority` line lists the signing key. A `@revoked` line for the CA
/// or for the certificate's own key gives `Revoked`. A certificate from a
/// trusted CA that is expired, for another host, a user certificate, wrongly
/// signed or carrying critical options (OpenSSH defines none for host
/// certificates and refuses them) is an error: it is never offered for the
/// user to trust.
pub fn check_certificate(
    path: &Path,
    host: &str,
    port: u16,
    cert: &Certificate,
    now: SystemTime,
) -> Result<Verdict, SshError> {
    let Some(text) = read(path)? else {
        return Ok(Verdict::Unknown);
    };
    // Names are matched, hashed and compared to principals in lower case.
    let host = host.to_ascii_lowercase();
    let host = host.as_str();
    let (ca, own) = (cert.signature_key(), cert.public_key());
    if let Some(line) = revoked_line(&text, host, port, &[ca, own])? {
        return Ok(Verdict::Revoked { line });
    }
    let lines = applicable(marked_lines(&text), host, port)?;
    let fingerprints: Vec<_> = lines
        .iter()
        .filter(|l| !l.revoked && l.key.key_data() == ca)
        .map(|l| l.key.fingerprint(HashAlg::Sha256))
        .collect();
    if fingerprints.is_empty() {
        return Ok(Verdict::Unknown);
    }
    let secs = now
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_err(|_| refuse("the system clock is before 1970"))?
        .as_secs();
    if cert.validate_at(secs, fingerprints.iter()).is_err() {
        return Err(refuse(if secs < cert.valid_after() {
            "the host certificate is not valid yet"
        } else if secs >= cert.valid_before() {
            "the host certificate has expired"
        } else {
            "the host certificate's signature is not valid"
        }));
    }
    if cert.cert_type() != russh::keys::ssh_key::certificate::CertType::Host {
        return Err(refuse("the certificate is not a host certificate"));
    }
    if !cert.critical_options().is_empty() {
        return Err(refuse("the host certificate has critical options"));
    }
    if !cert
        .valid_principals()
        .iter()
        .any(|p| p.to_ascii_lowercase() == host)
    {
        return Err(refuse(format!(
            "the host certificate is not valid for {}",
            host.escape_debug()
        )));
    }
    Ok(Verdict::Trusted)
}

/// Rejects host names that could not be a real address and would mean
/// something else in a `known_hosts` line: whitespace or a newline (a second
/// entry), commas (more hosts), and OpenSSH's pattern and marker characters
/// (`*`, `?`, `!`, `|`, `@`, `[`, `]`, `#`). Without this, a host name taken
/// from an imported file could turn "trust this host" into "trust this key for
/// every host".
pub fn check_host(host: &str) -> Result<(), SshError> {
    let bad = host.is_empty()
        || host.len() > 255
        || host.chars().any(|c| {
            c.is_whitespace()
                || c.is_control()
                || matches!(
                    c,
                    ',' | '*' | '?' | '!' | '|' | '@' | '[' | ']' | '#' | '/' | '\\'
                )
        });
    if bad {
        return Err(SshError::KnownHosts(format!(
            "`{}` is not a valid host name or address",
            host.escape_debug()
        )));
    }
    Ok(())
}

/// Records a key the user has explicitly accepted. Refuses to overwrite a
/// different key already recorded for the host: that must be fixed by hand.
/// Refuses a key a `@revoked` line lists for the host.
pub fn trust(path: &Path, info: &HostKeyInfo) -> Result<(), SshError> {
    check_host(&info.host)?;
    let key = PublicKey::from_openssh(info.openssh.trim())
        .map_err(|e| SshError::KnownHosts(format!("invalid host key: {e}")))?;
    // Write the key as parsed, never the text we were given, so nothing
    // after the key (a newline and a second entry, say) reaches the file.
    let info = &HostKeyInfo::new(&info.host, info.port, &key);
    match check(path, &info.host, info.port, &key)? {
        Verdict::Trusted => Ok(()),
        Verdict::Changed { line } => Err(SshError::HostKeyChanged {
            key: Box::new(info.clone()),
            known_hosts: path.to_path_buf(),
            line,
        }),
        // A revoked key can never be saved, whatever the UI asks.
        Verdict::Revoked { line } => Err(SshError::HostKeyRevoked {
            key: Box::new(info.clone()),
            known_hosts: path.to_path_buf(),
            line,
        }),
        Verdict::Unknown => append(path, info).map_err(|e| SshError::KnownHosts(e.to_string())),
    }
}

/// Appends `[host]:port key` in OpenSSH's format, creating the file (0600 on
/// Unix) and its directory if needed.
fn append(path: &Path, info: &HostKeyInfo) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let existing = std::fs::read(path).unwrap_or_default();
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(path)?;
    if !existing.is_empty() && !existing.ends_with(b"\n") {
        file.write_all(b"\n")?;
    }
    writeln!(file, "{} {}", info.host_label(), info.openssh)
}

/// One line of a `known_hosts` file, for showing and removing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// 1-based line number.
    pub line: usize,
    /// Host patterns as written (`web-01`, `[10.0.0.5]:2222`, …). Empty
    /// when the names are hashed.
    pub hosts: Vec<String>,
    /// The names are hashed (`|1|…`), so they cannot be shown.
    pub hashed: bool,
    /// `@cert-authority` or `@revoked`, when present.
    pub marker: Option<String>,
    pub algorithm: String,
    /// `SHA256:…`, or empty when the key could not be read.
    pub fingerprint: String,
    pub comment: String,
    /// The whole line, used to check nothing changed before removing it.
    pub raw: String,
}

fn parse_line(line: usize, raw: &str) -> Option<Entry> {
    let text = raw.trim();
    if text.is_empty() || text.starts_with('#') {
        return None;
    }
    let mut fields = text.split_whitespace();
    let mut first = fields.next()?;
    let mut marker = None;
    if first.starts_with('@') {
        marker = Some(first.to_string());
        first = fields.next()?;
    }
    let algorithm = fields.next()?.to_string();
    let blob = fields.next().unwrap_or_default();
    let comment = fields.collect::<Vec<_>>().join(" ");
    let fingerprint = PublicKey::from_openssh(&format!("{algorithm} {blob}"))
        .map(|k| k.fingerprint(HashAlg::Sha256).to_string())
        .unwrap_or_default();
    let hashed = first.starts_with("|1|");
    Some(Entry {
        line,
        hosts: if hashed {
            Vec::new()
        } else {
            first.split(',').map(str::to_string).collect()
        },
        hashed,
        marker,
        algorithm,
        fingerprint,
        comment,
        raw: raw.to_string(),
    })
}

/// Every entry in the file at `path`. A missing file has none.
pub fn entries(path: &Path) -> Result<Vec<Entry>, SshError> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(SshError::KnownHosts(e.to_string())),
    };
    Ok(text
        .lines()
        .enumerate()
        .filter_map(|(i, raw)| parse_line(i + 1, raw))
        .collect())
}

/// Removes line `line` if it still reads `raw`, keeping the old file as
/// `known_hosts.old` the way `ssh-keygen -R` does.
pub fn remove(path: &Path, line: usize, raw: &str) -> Result<(), SshError> {
    let err = |e: std::io::Error| SshError::KnownHosts(e.to_string());
    let text = std::fs::read_to_string(path).map_err(err)?;
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    let current = line
        .checked_sub(1)
        .and_then(|i| lines.get(i))
        .map(|l| l.trim_end_matches(['\n', '\r']));
    if current != Some(raw) {
        return Err(SshError::KnownHosts(
            "the file changed since it was read; look again and retry".into(),
        ));
    }
    let kept: String = lines
        .iter()
        .enumerate()
        .filter(|(i, _)| i + 1 != line)
        .map(|(_, l)| *l)
        .collect();
    let mut backup = path.as_os_str().to_owned();
    backup.push(".old");
    std::fs::copy(path, &backup).map_err(err)?;
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".setu-tmp");
    let tmp = PathBuf::from(tmp);
    {
        use std::io::Write;
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            let mode = std::fs::metadata(path)
                .map(|m| m.permissions().mode() & 0o777)
                .unwrap_or(0o600);
            opts.mode(mode);
        }
        let mut file = opts.open(&tmp).map_err(err)?;
        file.write_all(kept.as_bytes())
            .and_then(|()| file.sync_all())
            .map_err(err)?;
    }
    std::fs::rename(&tmp, path).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY_A: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEnkv1WOdhQAC3pJI7A9/J86Oa07kSFN1vnFpLy8TsQt";
    const KEY_B: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINA/cLkKiSDVS2J0xog1wqk5C2Sck9dRPbPK21+RUqnZ";

    fn key(s: &str) -> PublicKey {
        PublicKey::from_openssh(s).expect("valid key")
    }

    #[test]
    fn missing_file_means_unknown() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("known_hosts");
        assert_eq!(
            check(&path, "h", 22, &key(KEY_A)).ok(),
            Some(Verdict::Unknown)
        );
    }

    #[test]
    fn trust_then_check_and_detect_change() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("ssh").join("known_hosts");
        let info = HostKeyInfo::new("server.example", 2222, &key(KEY_A));
        assert_eq!(info.host_label(), "[server.example]:2222");
        assert!(info.fingerprint.starts_with("SHA256:"));

        trust(&path, &info).expect("trust");
        assert_eq!(
            check(&path, "server.example", 2222, &key(KEY_A)).ok(),
            Some(Verdict::Trusted)
        );
        // Same host on another port is a different entry.
        assert_eq!(
            check(&path, "server.example", 22, &key(KEY_A)).ok(),
            Some(Verdict::Unknown)
        );
        // A different key of the same type is a change, and trust refuses it.
        assert!(matches!(
            check(&path, "server.example", 2222, &key(KEY_B)),
            Ok(Verdict::Changed { .. })
        ));
        let other = HostKeyInfo::new("server.example", 2222, &key(KEY_B));
        assert!(matches!(
            trust(&path, &other),
            Err(SshError::HostKeyChanged { .. })
        ));
    }

    #[test]
    fn host_names_cannot_inject_entries() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("known_hosts");
        for host in [
            "evil\n* ssh-ed25519 AAAA",
            "a b",
            "a,b",
            "*",
            "*.corp",
            "!x",
            "|1|abc",
            "@cert-authority",
            "[h]:22",
            "",
        ] {
            let info = HostKeyInfo::new(host, 22, &key(KEY_A));
            assert!(trust(&path, &info).is_err(), "{host:?}");
        }
        assert!(!path.exists());
        // Extra text after the key is dropped, not written.
        let mut info = HostKeyInfo::new("ok.example", 22, &key(KEY_A));
        info.openssh = format!("{KEY_A}\n* {KEY_B}");
        assert!(
            trust(&path, &info).is_err() || {
                let text = std::fs::read_to_string(&path).unwrap_or_default();
                text.lines().count() == 1 && !text.contains('*')
            }
        );
        // Real names and addresses still work.
        for host in ["web-01", "10.0.0.5", "2001:db8::1", "db.internal.example"] {
            trust(&path, &HostKeyInfo::new(host, 22, &key(KEY_A))).expect(host);
        }
    }

    #[test]
    fn trusting_twice_is_harmless() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("known_hosts");
        let info = HostKeyInfo::new("h", 22, &key(KEY_A));
        trust(&path, &info).expect("first");
        trust(&path, &info).expect("second");
        let text = std::fs::read_to_string(&path).expect("read");
        assert_eq!(text.lines().count(), 1);
    }

    #[test]
    fn lists_and_removes_entries() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("known_hosts");
        let text = format!(
            "# comment\nweb-01,10.0.0.5 {KEY_A}\n|1|abc=|def= {KEY_B}\n@cert-authority *.corp {KEY_A} ca\n[db]:2222 {KEY_B}\n"
        );
        std::fs::write(&path, &text).expect("write");
        let list = entries(&path).expect("entries");
        assert_eq!(list.len(), 4);
        assert_eq!(list[0].line, 2);
        assert_eq!(list[0].hosts, vec!["web-01", "10.0.0.5"]);
        assert!(list[0].fingerprint.starts_with("SHA256:"));
        assert!(list[1].hashed && list[1].hosts.is_empty());
        assert_eq!(list[2].marker.as_deref(), Some("@cert-authority"));
        assert_eq!(list[2].comment, "ca");

        // A stale view is refused.
        assert!(remove(&path, 2, "something else").is_err());
        remove(&path, 2, &list[0].raw).expect("remove");
        let after = entries(&path).expect("entries");
        assert_eq!(after.len(), 3);
        assert!(after
            .iter()
            .all(|e| !e.hosts.contains(&"web-01".to_string())));
        assert_eq!(
            std::fs::read_to_string(dir.path().join("known_hosts.old")).expect("old"),
            text
        );
        assert_eq!(
            entries(&dir.path().join("missing")).expect("missing").len(),
            0
        );
    }

    // --- host certificates ---

    use russh::keys::ssh_key::certificate::{Builder, CertType};
    use russh::keys::{Algorithm, PrivateKey};
    use std::time::{Duration, UNIX_EPOCH};

    const NOW: u64 = 1_800_000_000;

    fn at(secs: u64) -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(secs)
    }

    fn new_key() -> PrivateKey {
        PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).expect("key")
    }

    fn make_cert(
        ca: &PrivateKey,
        kind: CertType,
        principals: &[&str],
        after: u64,
        before: u64,
    ) -> Certificate {
        let host = new_key();
        let mut b =
            Builder::new_with_random_nonce(&mut rand::rng(), host.public_key(), after, before)
                .expect("builder");
        b.cert_type(kind).expect("type");
        b.key_id("test").expect("id");
        if principals.is_empty() {
            b.all_principals_valid().expect("all principals");
        }
        for p in principals {
            b.valid_principal(*p).expect("principal");
        }
        b.sign(ca).expect("sign")
    }

    fn host_cert(ca: &PrivateKey, principals: &[&str]) -> Certificate {
        make_cert(ca, CertType::Host, principals, NOW - 100, NOW + 100)
    }

    fn line(marker: &str, hosts: &str, key: &PrivateKey) -> String {
        format!(
            "{marker} {hosts} {}\n",
            key.public_key().to_openssh().expect("openssh")
        )
    }

    fn kh(content: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("known_hosts");
        std::fs::write(&path, content).expect("write");
        (dir, path)
    }

    #[test]
    fn host_cert_from_listed_ca_is_trusted() {
        let ca = new_key();
        let (_d, path) = kh(&line("@cert-authority", "web.corp", &ca));
        let cert = host_cert(&ca, &["web.corp"]);
        assert_eq!(
            check_certificate(&path, "web.corp", 22, &cert, at(NOW)).ok(),
            Some(Verdict::Trusted)
        );
        // DNS names are not case sensitive.
        assert_eq!(
            check_certificate(&path, "WEB.corp", 22, &cert, at(NOW)).ok(),
            Some(Verdict::Trusted)
        );
    }

    #[test]
    fn host_cert_from_unlisted_ca_is_unknown() {
        let (listed, other) = (new_key(), new_key());
        let (_d, path) = kh(&line("@cert-authority", "*", &listed));
        let cert = host_cert(&other, &["web.corp"]);
        assert_eq!(
            check_certificate(&path, "web.corp", 22, &cert, at(NOW)).ok(),
            Some(Verdict::Unknown)
        );
        // No file, no CA lines, and a plain key line for the CA are all unknown.
        let missing = path.with_file_name("missing");
        assert_eq!(
            check_certificate(&missing, "web.corp", 22, &cert, at(NOW)).ok(),
            Some(Verdict::Unknown)
        );
        let (_d, plain) = kh(&line("", "web.corp", &other));
        assert_eq!(
            check_certificate(&plain, "web.corp", 22, &cert, at(NOW)).ok(),
            Some(Verdict::Unknown)
        );
    }

    #[test]
    fn ca_line_for_another_host_does_not_trust() {
        let ca = new_key();
        let (_d, path) = kh(&line("@cert-authority", "*.other", &ca));
        let cert = host_cert(&ca, &["web.corp"]);
        assert_eq!(
            check_certificate(&path, "web.corp", 22, &cert, at(NOW)).ok(),
            Some(Verdict::Unknown)
        );
    }

    #[test]
    fn host_cert_for_other_host_is_refused() {
        let ca = new_key();
        let (_d, path) = kh(&line("@cert-authority", "*", &ca));
        let cert = host_cert(&ca, &["db.corp"]);
        assert!(check_certificate(&path, "web.corp", 22, &cert, at(NOW)).is_err());
        // An empty principal list means nobody, not everybody.
        let open = host_cert(&ca, &[]);
        assert!(check_certificate(&path, "web.corp", 22, &open, at(NOW)).is_err());
        // A wildcard principal is a literal name, not a pattern.
        let star = host_cert(&ca, &["*"]);
        assert!(check_certificate(&path, "web.corp", 22, &star, at(NOW)).is_err());
    }

    #[test]
    fn expired_host_cert_is_refused() {
        let ca = new_key();
        let (_d, path) = kh(&line("@cert-authority", "*", &ca));
        let cert = host_cert(&ca, &["web.corp"]);
        assert!(check_certificate(&path, "web.corp", 22, &cert, at(NOW + 100)).is_err());
        assert!(check_certificate(&path, "web.corp", 22, &cert, at(NOW - 101)).is_err());
        assert_eq!(
            check_certificate(&path, "web.corp", 22, &cert, at(NOW - 100)).ok(),
            Some(Verdict::Trusted)
        );
        // A clock before 1970 is refused, not trusted.
        assert!(check_certificate(
            &path,
            "web.corp",
            22,
            &cert,
            UNIX_EPOCH - Duration::from_secs(1)
        )
        .is_err());
    }

    #[test]
    fn user_cert_presented_as_host_cert_is_refused() {
        let ca = new_key();
        let (_d, path) = kh(&line("@cert-authority", "*", &ca));
        let cert = make_cert(&ca, CertType::User, &["web.corp"], NOW - 100, NOW + 100);
        assert!(check_certificate(&path, "web.corp", 22, &cert, at(NOW)).is_err());
    }

    #[test]
    fn revoked_ca_is_revoked() {
        let ca = new_key();
        let content = format!(
            "{}{}",
            line("@cert-authority", "*", &ca),
            line("@revoked", "*", &ca)
        );
        let (_d, path) = kh(&content);
        let cert = host_cert(&ca, &["web.corp"]);
        assert_eq!(
            check_certificate(&path, "web.corp", 22, &cert, at(NOW)).ok(),
            Some(Verdict::Revoked { line: 2 })
        );
    }

    #[test]
    fn revoked_host_key_in_a_certificate_is_revoked() {
        let ca = new_key();
        let cert = host_cert(&ca, &["web.corp"]);
        let revoked = format!(
            "@revoked web.corp {}\n",
            PublicKey::from(cert.public_key().clone())
                .to_openssh()
                .expect("openssh")
        );
        let content = format!("{revoked}{}", line("@cert-authority", "*", &ca));
        let (_d, path) = kh(&content);
        assert_eq!(
            check_certificate(&path, "web.corp", 22, &cert, at(NOW)).ok(),
            Some(Verdict::Revoked { line: 1 })
        );
    }

    #[test]
    fn host_patterns_wildcards_ports_hashes_and_negation() {
        let ca = new_key();
        let cert_for = |name: &str| host_cert(&ca, &[name]);
        let trusted = |content: &str, host: &str, port: u16| {
            let (_d, path) = kh(content);
            check_certificate(&path, host, port, &cert_for(host), at(NOW)).ok()
                == Some(Verdict::Trusted)
        };
        let l = |hosts: &str| line("@cert-authority", hosts, &ca);
        assert!(trusted(&l("*.corp"), "web.corp", 22));
        assert!(!trusted(&l("*.corp"), "web.other", 22));
        assert!(trusted(&l("*.corp,!db.corp"), "web.corp", 22));
        assert!(!trusted(&l("*.corp,!db.corp"), "db.corp", 22));
        assert!(trusted(&l("[web.corp]:2222"), "web.corp", 2222));
        assert!(!trusted(&l("[web.corp]:2222"), "web.corp", 22));
        assert!(!trusted(&l("web.corp"), "web.corp", 2222));
        assert!(trusted(&l("[*.corp]:2222"), "web.corp", 2222));
        assert!(trusted(&l("WEB.corp"), "web.corp", 22));
        // A hashed name (this one is example.com), and hashed next to plain.
        let hashed = "|1|O33ESRMWPVkMYIwJ1Uw+n877jTo=|nuuC5vEqXlEZ/8BXQR7m619W6Ak=";
        assert!(trusted(&l(hashed), "example.com", 22));
        assert!(!trusted(&l(hashed), "example.org", 22));
        let both = format!("# c\n{}{}", l("a.corp"), l(hashed));
        assert!(trusted(&both, "example.com", 22));
        assert!(trusted(&both, "a.corp", 22));
        assert!(!trusted(&both, "b.corp", 22));
    }

    #[test]
    fn hostile_known_hosts_lines_are_skipped() {
        let ca = new_key();
        let content = format!(
            "@cert-authority\n@cert-authority *\n@cert-authority * ssh-ed25519\n\
             @cert-authority * ssh-ed25519 !!!!\n@bogus * {KEY_A}\n|1|bad|bad {KEY_A}\n{}",
            line("@cert-authority", "web.corp", &ca)
        );
        let (_d, path) = kh(&content);
        let cert = host_cert(&ca, &["web.corp"]);
        assert_eq!(
            check_certificate(&path, "web.corp", 22, &cert, at(NOW)).ok(),
            Some(Verdict::Trusted)
        );
    }

    #[test]
    fn glob_matches_like_openssh() {
        assert!(glob("*", ""));
        assert!(glob("a*b*c", "aXXbYYc"));
        assert!(!glob("a*b*c", "aXXbYY"));
        assert!(glob("a?c", "abc") && !glob("a?c", "ac"));
        assert!(!glob("", "x") && glob("", ""));
    }

    #[test]
    fn hashed_revoked_line_applies_to_a_mixed_case_host() {
        let ca = new_key();
        // |1|...= is the hash of "example.com" (lower case), as OpenSSH writes it.
        let hashed = "|1|O33ESRMWPVkMYIwJ1Uw+n877jTo=|nuuC5vEqXlEZ/8BXQR7m619W6Ak=";
        let content = format!(
            "{}{}",
            line("@cert-authority", "*", &ca),
            line("@revoked", hashed, &ca)
        );
        let (_d, path) = kh(&content);
        let cert = host_cert(&ca, &["example.com"]);
        for name in ["example.com", "EXAMPLE.com"] {
            assert_eq!(
                check_certificate(&path, name, 22, &cert, at(NOW)).ok(),
                Some(Verdict::Revoked { line: 2 }),
                "{name}"
            );
        }
    }

    #[test]
    fn comment_like_name_field_does_not_shift_hashed_line_numbers() {
        let ca = new_key();
        let hashed = "|1|O33ESRMWPVkMYIwJ1Uw+n877jTo=|nuuC5vEqXlEZ/8BXQR7m619W6Ak=";
        let content = format!(
            "{}{}{}",
            line("@revoked", "#|1|x|y", &ca),
            line("@cert-authority", "*", &ca),
            line("@revoked", hashed, &ca)
        );
        let (_d, path) = kh(&content);
        let cert = host_cert(&ca, &["example.com"]);
        assert_eq!(
            check_certificate(&path, "example.com", 22, &cert, at(NOW)).ok(),
            Some(Verdict::Revoked { line: 3 })
        );
    }

    // --- revoked plain keys (OpenSSH refuses a revoked key however it is shown) ---

    #[test]
    fn revoked_plain_key_is_refused_even_when_pinned() {
        let (_d, path) = kh(&format!("web.corp {KEY_A}\n@revoked web.corp {KEY_A}\n"));
        assert_eq!(
            check(&path, "web.corp", 22, &key(KEY_A)).ok(),
            Some(Verdict::Revoked { line: 2 })
        );
        // The revocation applies whatever case the host name is typed in.
        assert_eq!(
            check(&path, "WEB.corp", 22, &key(KEY_A)).ok(),
            Some(Verdict::Revoked { line: 2 })
        );
        // Another key for the same host is not revoked by that line.
        assert!(matches!(
            check(&path, "web.corp", 22, &key(KEY_B)),
            Ok(Verdict::Changed { line: 1 })
        ));
    }

    #[test]
    fn revoked_plain_key_that_is_not_pinned_is_never_unknown() {
        let (_d, path) = kh(&format!("# c\n@revoked * {KEY_A}\n"));
        assert_eq!(
            check(&path, "web.corp", 2222, &key(KEY_A)).ok(),
            Some(Verdict::Revoked { line: 2 })
        );
        // A hashed name (this one is example.com).
        let hashed = "|1|O33ESRMWPVkMYIwJ1Uw+n877jTo=|nuuC5vEqXlEZ/8BXQR7m619W6Ak=";
        let (_d, path) = kh(&format!("@revoked {hashed} {KEY_A}\n"));
        assert_eq!(
            check(&path, "example.com", 22, &key(KEY_A)).ok(),
            Some(Verdict::Revoked { line: 1 })
        );
        assert_eq!(
            check(&path, "example.org", 22, &key(KEY_A)).ok(),
            Some(Verdict::Unknown)
        );
    }

    #[test]
    fn trust_refuses_a_revoked_key() {
        let content = format!("@revoked * {KEY_A}\n");
        let (_d, path) = kh(&content);
        let info = HostKeyInfo::new("web.corp", 22, &key(KEY_A));
        match trust(&path, &info) {
            Err(SshError::HostKeyRevoked { line, .. }) => assert_eq!(line, 1),
            _ => panic!("expected HostKeyRevoked"),
        }
        assert_eq!(std::fs::read_to_string(&path).expect("read"), content);
    }

    #[test]
    fn host_cert_with_critical_options_is_refused() {
        let ca = new_key();
        let (_d, path) = kh(&line("@cert-authority", "*", &ca));
        let host = new_key();
        let mut b = Builder::new_with_random_nonce(
            &mut rand::rng(),
            host.public_key(),
            NOW - 100,
            NOW + 100,
        )
        .expect("builder");
        b.cert_type(CertType::Host).expect("type");
        b.key_id("test").expect("id");
        b.valid_principal("web.corp").expect("principal");
        b.critical_option("force-command", "true").expect("option");
        let cert = b.sign(&ca).expect("sign");
        match check_certificate(&path, "web.corp", 22, &cert, at(NOW)) {
            Err(SshError::KnownHosts(msg)) => assert!(
                msg.contains("critical options"),
                "expected the critical options reason"
            ),
            _ => panic!("expected a refusal"),
        }
    }
}
