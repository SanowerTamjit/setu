//! What is taken out of text before it is sent to a model.
//!
//! Every piece of text in a request (the question, terminal output, earlier
//! turns) goes through one [`Scrubber`], line by line:
//!
//! 1. Terminal escapes and control characters are dropped.
//! 2. Private key blocks (`-----BEGIN … PRIVATE KEY-----` to `-----END`)
//!    are replaced by one line saying a key was removed.
//! 3. Secrets are masked with the same rules work memory uses
//!    ([`setu_memory::redact`]): `NAME=value` and `--flag value` where the
//!    name is about a password, token, secret or key; `user:pass@` in URLs;
//!    `Authorization: Bearer …`; words shaped like tokens.
//! 4. Config lines like `password: hunter2` or `api_key = abc` have their
//!    value masked.
//! 5. With "hide host names" on, saved host names and addresses and any
//!    IP address become `[host-1]`, `[host-2]`… The same name gets the same
//!    placeholder in the whole request, and the window puts the real names
//!    back in the answer, so suggested commands still work.
//!
//! It masks too much rather than too little. The window shows the result
//! (exactly what will be sent) before the first question goes.

use serde::Serialize;
use setu_memory::redact::{looks_like_token, sensitive_name, MASK};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// What stands in for a private key block.
pub const KEY_REMOVED: &str = "[private key removed]";

/// A host name or address that was replaced, so the window can put it back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Alias {
    pub placeholder: String,
    pub real: String,
}

/// Masks text for one request.
#[derive(Debug, Default)]
pub struct Scrubber {
    hide_hosts: bool,
    /// Saved host names and addresses, longest first.
    names: Vec<String>,
    aliases: Vec<Alias>,
    /// How many secrets were masked.
    masked: usize,
}

impl Scrubber {
    /// `names` are the saved hosts' names and addresses (used only with
    /// `hide_hosts`).
    pub fn new(hide_hosts: bool, names: impl IntoIterator<Item = String>) -> Self {
        let mut names: Vec<String> = names
            .into_iter()
            .map(|n| n.trim().to_string())
            // Very short names ("db", "a") would hit ordinary words.
            .filter(|n| n.chars().count() >= 3 && !n.chars().any(char::is_whitespace))
            .collect();
        names.sort_by_key(|n| std::cmp::Reverse(n.len()));
        names.dedup();
        Scrubber {
            hide_hosts,
            names,
            aliases: Vec::new(),
            masked: 0,
        }
    }

    pub fn aliases(&self) -> &[Alias] {
        &self.aliases
    }

    /// How many secrets have been masked so far.
    pub fn masked(&self) -> usize {
        self.masked
    }

    /// Masks `text` (any number of lines).
    pub fn scrub(&mut self, text: &str) -> String {
        let clean = setu_server::plain_text(text);
        let mut out = String::with_capacity(clean.len());
        let mut in_key = false;
        for (i, line) in clean.split('\n').enumerate() {
            if i > 0 && !in_key {
                out.push('\n');
            }
            if in_key {
                if line.contains("-----END") {
                    in_key = false;
                }
                continue;
            }
            if line.contains("PRIVATE KEY-----") || line.contains("-----BEGIN") {
                out.push_str(KEY_REMOVED);
                self.masked += 1;
                in_key = !line.contains("-----END");
                continue;
            }
            let line = self.secrets(line);
            let line = if self.hide_hosts {
                self.hosts(&line)
            } else {
                line
            };
            out.push_str(&line);
        }
        out
    }

    fn secrets(&mut self, line: &str) -> String {
        let mut text = match setu_memory::redact(line) {
            Some(r) => r.text,
            None => {
                self.masked += 1;
                return KEY_REMOVED.to_string();
            }
        };
        if let Some(masked) = config_value(&text) {
            text = masked;
        }
        let before = line.matches(MASK).count();
        let after = text.matches(MASK).count();
        self.masked += after.saturating_sub(before);
        text
    }

    fn alias(&mut self, real: &str) -> String {
        if let Some(a) = self
            .aliases
            .iter()
            .find(|a| a.real.eq_ignore_ascii_case(real))
        {
            return a.placeholder.clone();
        }
        let placeholder = format!("[host-{}]", self.aliases.len() + 1);
        self.aliases.push(Alias {
            placeholder: placeholder.clone(),
            real: real.to_string(),
        });
        placeholder
    }

    /// Replaces saved names and IP addresses, left to right, so
    /// placeholders are numbered in reading order.
    fn hosts(&mut self, text: &str) -> String {
        let lower = text.to_ascii_lowercase();
        let mut out = String::with_capacity(text.len());
        let mut i = 0;
        while let Some(c) = text[i..].chars().next() {
            let glued = text[..i].chars().last().is_some_and(word_char);
            if !glued {
                // A saved name (longest first; they may contain dots).
                let name = self
                    .names
                    .iter()
                    .find(|n| {
                        lower[i..].starts_with(&n.to_ascii_lowercase())
                            && (ends_word(text, i + n.len())
                                || text[i + n.len()..].starts_with('.'))
                    })
                    .map(String::len);
                if let Some(mut len) = name {
                    // `db1.corp.example` when `db1` is saved: the whole name
                    // is that host's, so it goes too.
                    if text[i + len..].starts_with('.')
                        && text[i + len + 1..].starts_with(|c: char| c.is_ascii_alphanumeric())
                    {
                        let rest = &text[i + len..];
                        let more = rest
                            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '.' || c == '-'))
                            .unwrap_or(rest.len());
                        len += rest[..more].trim_end_matches('.').len();
                    }
                    let placeholder = self.alias(&text[i..i + len]);
                    out.push_str(&placeholder);
                    i += len;
                    continue;
                }
                if c.is_ascii_hexdigit() || c == ':' {
                    let tail = &text[i..];
                    let len = tail
                        .find(|c: char| !(c.is_ascii_hexdigit() || c == '.' || c == ':'))
                        .unwrap_or(tail.len());
                    let word = &tail[..len];
                    let after_ok = tail[len..]
                        .chars()
                        .next()
                        .is_none_or(|c| !c.is_alphanumeric());
                    match address(word).filter(|_| after_ok) {
                        Some(addr) => {
                            let placeholder = self.alias(addr);
                            out.push_str(&placeholder);
                            out.push_str(&word[addr.len()..]);
                        }
                        None => out.push_str(word),
                    }
                    i += len;
                    continue;
                }
            }
            out.push(c);
            i += c.len_utf8();
        }
        out
    }
}

fn word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '-' || c == '.'
}

/// Whether a word ending at `end` really ends there. A dot followed by a
/// space or the end of the line ends a sentence, so it does not glue.
fn ends_word(text: &str, end: usize) -> bool {
    if !text.is_char_boundary(end) {
        return false;
    }
    let mut rest = text[end..].chars();
    match rest.next() {
        None => true,
        Some('.') => rest.next().is_none_or(|c| !c.is_alphanumeric()),
        Some(c) => !word_char(c),
    }
}

/// The IP address at the start of `word`, if it is one worth hiding.
/// Loopback and unspecified addresses tell nothing about anyone's network
/// and are kept.
fn address(word: &str) -> Option<&str> {
    let trimmed = word.trim_end_matches(['.', ':']);
    // IPv4, possibly followed by :port.
    let v4 = trimmed.split(':').next().unwrap_or("");
    if let Ok(ip) = v4.parse::<Ipv4Addr>() {
        if ip.is_loopback() || ip.is_unspecified() || v4.split('.').count() != 4 {
            return None;
        }
        return Some(v4);
    }
    if trimmed.matches(':').count() >= 2 {
        if let Ok(ip) = trimmed.parse::<Ipv6Addr>() {
            if IpAddr::V6(ip).is_loopback() || ip.is_unspecified() {
                return None;
            }
            return Some(trimmed);
        }
    }
    None
}

/// `password: hunter2`, `api_key = "abc"`, `"token": "abc"` → value masked.
fn config_value(line: &str) -> Option<String> {
    let sep = line.find([':', '='])?;
    let key = line[..sep]
        .trim()
        .trim_start_matches(['-', ' '])
        .trim_matches(['"', '\'']);
    if key.is_empty()
        || key.len() > 60
        || key.contains(char::is_whitespace)
        || key.contains("//")
        || !sensitive_name(key)
    {
        return None;
    }
    let value = line[sep + 1..].trim();
    let bare = value.trim_matches(['"', '\'', ',', ' ']);
    if bare.is_empty() || bare.starts_with(MASK) || bare == "null" || bare == "~" {
        return None;
    }
    // Only one value on the line: keep the trailing comma of JSON.
    let comma = if value.ends_with(',') { "," } else { "" };
    let quote = if value.starts_with('"') { "\"" } else { "" };
    Some(format!(
        "{}{} {quote}{MASK}{quote}{comma}",
        &line[..sep],
        &line[sep..=sep]
    ))
}

/// Puts the real names back in place of their placeholders (in the answer,
/// on this computer only).
pub fn restore(text: &str, aliases: &[Alias]) -> String {
    let mut out = text.to_string();
    // [host-12] before [host-1].
    let mut sorted: Vec<&Alias> = aliases.iter().collect();
    sorted.sort_by_key(|a| std::cmp::Reverse(a.placeholder.len()));
    for a in sorted {
        out = out.replace(&a.placeholder, &a.real);
    }
    out
}

/// Also masks words shaped like tokens that the line rules missed (used
/// on error messages a server sends back).
pub fn tokens(text: &str) -> String {
    text.split(' ')
        .map(|w| if looks_like_token(w) { MASK } else { w })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scrub(text: &str) -> String {
        Scrubber::new(false, Vec::new()).scrub(text)
    }

    #[test]
    fn ordinary_output_is_kept() {
        let out = "nginx.service - A high performance web server\n   Active: failed (Result: exit-code)\n\nMar 03 10:00:01 nginx[811]: bind() to [::]:80 failed";
        assert_eq!(scrub(out), out);
    }

    #[test]
    fn secrets_are_masked_and_counted() {
        let mut s = Scrubber::new(false, Vec::new());
        let out = s.scrub(
            "export DB_PASSWORD=hunter2\npassword: hunter2\n  \"api_key\": \"abc123\",\ncurl -u bob:pw https://x\nhost: db.internal",
        );
        assert_eq!(
            out,
            "export DB_PASSWORD=[redacted]\npassword: [redacted]\n  \"api_key\": \"[redacted]\",\ncurl -u bob:[redacted] https://x\nhost: db.internal"
        );
        assert_eq!(s.masked(), 4);
        assert!(!out.contains("hunter2"));
    }

    #[test]
    fn private_keys_go_entirely() {
        let text = "before\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\nAAAAbm9uZQAAAA\n-----END OPENSSH PRIVATE KEY-----\nafter";
        assert_eq!(scrub(text), "before\n[private key removed]\nafter");
    }

    #[test]
    fn escapes_are_dropped() {
        assert_eq!(scrub("\u{1b}[31mred\u{1b}[0m ok\u{7}"), "red ok");
    }

    #[test]
    fn hosts_and_addresses_become_placeholders() {
        let mut s = Scrubber::new(
            true,
            [
                "web1".to_string(),
                "db1.corp.example".into(),
                "10.0.4.7".into(),
                "a".into(),
            ],
        );
        let out = s.scrub(
            "ssh ops@web1 'ping 10.0.4.7'\nconnect to db1.corp.example:5432 from 192.168.1.20\nweb1. web10 myweb1 127.0.0.1 ::1 fe80::1 v1.2.3.4 2001:db8::7:22",
        );
        assert_eq!(
            out,
            "ssh ops@[host-1] 'ping [host-2]'\nconnect to [host-3]:5432 from [host-4]\n[host-1]. web10 myweb1 127.0.0.1 ::1 [host-5] v1.2.3.4 [host-6]"
        );
        let real: Vec<&str> = s.aliases().iter().map(|a| a.real.as_str()).collect();
        assert_eq!(
            real,
            [
                "web1",
                "10.0.4.7",
                "db1.corp.example",
                "192.168.1.20",
                "fe80::1",
                "2001:db8::7:22"
            ]
        );
        assert_eq!(
            restore("ssh ops@[host-1] && ping [host-2]", s.aliases()),
            "ssh ops@web1 && ping 10.0.4.7"
        );
        // A saved short name with a domain after it is that host's full name.
        let mut t = Scrubber::new(true, ["db1".to_string()]);
        assert_eq!(
            t.scrub("host: db1.internal, db1. db1x db1-old"),
            "host: [host-1], [host-2]. db1x db1-old"
        );
        // The same name keeps its placeholder across texts in one request.
        assert_eq!(s.scrub("WEB1 is down"), "[host-1] is down");
    }

    #[test]
    fn hosts_stay_when_not_hidden() {
        let mut s = Scrubber::new(false, ["web1".to_string()]);
        assert_eq!(s.scrub("ssh web1 10.0.0.1"), "ssh web1 10.0.0.1");
        assert!(s.aliases().is_empty());
    }

    #[test]
    fn times_and_versions_are_not_addresses() {
        let mut s = Scrubber::new(true, Vec::new());
        let line = "10:00:01 up 3 days, load 0.10 version 1.24.0 sha a1b2c3:";
        assert_eq!(s.scrub(line), line);
    }

    #[test]
    fn error_messages_lose_tokens() {
        let key = format!("sk-{}", "aB3".repeat(15));
        assert_eq!(
            tokens(&format!("Incorrect API key provided: {key} ok")),
            "Incorrect API key provided: [redacted] ok"
        );
    }
}
