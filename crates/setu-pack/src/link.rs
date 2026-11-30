//! `setu://install` links: a web page's way to offer a pack.
//!
//! `setu://install?url=https%3A%2F%2Fexample.com%2Facme.tools-1.2.0.setupack`
//!
//! The link only names where the pack is. Setu downloads it, checks the
//! signature (links accept signed packs only) and shows the same preview as
//! installing from a file. Nothing is installed without the person's click.

use url::Url;

/// Longest link accepted.
pub const MAX_LINK: usize = 4096;

/// The pack address inside a `setu://install` link. The address itself is
/// checked again (https only) by whoever downloads it.
pub fn pack_url(link: &str) -> Result<String, String> {
    let link = link.trim();
    if link.len() > MAX_LINK {
        return Err("the link is too long".into());
    }
    let url = Url::parse(link).map_err(|_| "not a Setu link".to_string())?;
    if url.scheme() != "setu" {
        return Err("not a Setu link".into());
    }
    // `setu://install?…` puts `install` in the host; `setu:install?…` in the path.
    let action = url
        .host_str()
        .filter(|h| !h.is_empty())
        .unwrap_or_else(|| url.path().trim_matches('/'));
    if action != "install" {
        return Err(format!(
            "Setu does not know links of the kind `{}`",
            action.chars().take(40).collect::<String>()
        ));
    }
    let mut found = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "url" if found.is_none() => found = Some(value.into_owned()),
            "url" => return Err("the link names more than one pack".into()),
            // Unknown parameters are refused, so a link means only one thing.
            other => {
                return Err(format!(
                    "the link has an unknown part `{}`",
                    other.chars().take(40).collect::<String>()
                ))
            }
        }
    }
    let target = found.ok_or("the link does not say where the pack is")?;
    if target.chars().any(char::is_control) {
        return Err("the pack address contains control characters".into());
    }
    Ok(target)
}

/// The link that installs the pack at `pack_url`, for publishers.
pub fn make(pack_url: &str) -> String {
    let encoded: String = url::form_urlencoded::byte_serialize(pack_url.as_bytes()).collect();
    format!("setu://install?url={encoded}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_install_links() {
        let link = make("https://example.com/acme.tools-1.2.0.setupack?x=1&y=2");
        assert!(
            link.starts_with("setu://install?url=https%3A%2F%2F"),
            "{link}"
        );
        assert_eq!(
            pack_url(&link).expect("parse"),
            "https://example.com/acme.tools-1.2.0.setupack?x=1&y=2"
        );
        assert_eq!(
            pack_url("setu:install?url=https://e.com/a").expect("parse"),
            "https://e.com/a"
        );
    }

    #[test]
    fn refuses_other_links() {
        for bad in [
            "https://example.com/?url=https://e.com/a",
            "setu://run?url=https://e.com/a",
            "setu://install",
            "setu://install?url=https://e.com/a&url=https://f.com/b",
            "setu://install?url=https://e.com/a&then=rm",
            "setu://install?url=https://e.com/%0Aa",
            "not a link",
        ] {
            assert!(pack_url(bad).is_err(), "{bad}");
        }
        assert!(pack_url(&format!("setu://install?url={}", "a".repeat(MAX_LINK))).is_err());
    }
}
