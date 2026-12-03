//! Container images: the images on a server, which containers use each,
//! and a careful clean-up. One unused image is removed by its full id, and
//! "dangling" images (untagged layers no container uses) are pruned. Never
//! `--force`, never `prune -a`, never a system, volume or network prune.
//!
//! As with containers, the runtime is one of two fixed words and the only
//! free input, an image id, must be 64 hex digits, so it cannot become a
//! second command or an option.

use crate::containers::{check_container, explain, sudo, Runtime};
use crate::{field, plain_text, tail};
use serde::Serialize;

/// Output kept from the list command.
pub const MAX_LIST_OUTPUT: usize = 1024 * 1024;
/// Output kept from a change.
pub const MAX_ACTION_OUTPUT: usize = 16 * 1024;
/// Most images (and container rows) read.
pub const MAX_IMAGES: usize = 1000;
const MAX_TEXT: usize = 600;

/// The `images` template: only the fields shown.
const IMAGES_FORMAT: &str =
    r#"{{.ID}}{{"\t"}}{{.Repository}}{{"\t"}}{{.Tag}}{{"\t"}}{{.Size}}{{"\t"}}{{.CreatedAt}}"#;
/// Which image each container (running or not) uses: image id and name.
const USED_FORMAT: &str = r#"{{.Image}}{{"\t"}}{{.Name}}"#;

/// Lists images, then (after `@@dangling`) the runtime's own list of
/// dangling images (newer Docker leaves them out of the plain list), then
/// (after `@@used`) the image id and name of every container. Container ids
/// come from the runtime itself and are hex; they are passed to `inspect`
/// as words, never run.
pub fn list_command(runtime: Runtime, use_sudo: bool) -> String {
    let r = format!("{}{}", sudo(use_sudo), runtime.binary());
    format!(
        "export LC_ALL=C; {r} images --no-trunc --format '{IMAGES_FORMAT}' 2>&1 | head -n {n}; \
echo @@dangling; {r} images --no-trunc --filter dangling=true --format '{IMAGES_FORMAT}' 2>/dev/null | head -n {n}; \
echo @@used; ids=$({r} ps -aq --no-trunc 2>/dev/null | head -n {n}); \
[ -n \"$ids\" ] && {r} inspect --type container --format '{USED_FORMAT}' $ids 2>&1 | head -n {n}; true",
        n = MAX_IMAGES + 1
    )
}

/// Checks an image id: 64 hex digits, with or without `sha256:`. Returns
/// the bare lowercase hex, which both runtimes accept.
pub fn check_image_id(id: &str) -> Result<String, String> {
    let t = id.trim();
    let hex = t.strip_prefix("sha256:").unwrap_or(t);
    if hex.len() == 64 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        Ok(hex.to_ascii_lowercase())
    } else {
        Err(format!("{:?} is not a full image id", field(id, 80)))
    }
}

/// One image.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Image {
    /// The full id, 64 hex digits.
    pub id: String,
    /// None for `<none>`.
    pub repository: Option<String>,
    pub tag: Option<String>,
    /// The runtime's words, like "187MB".
    pub size: String,
    pub created: String,
    /// Names of the containers (running or not) that use it.
    pub used_by: Vec<String>,
    /// Untagged and used by no container: what "Remove dangling" removes.
    pub dangling: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageList {
    pub images: Vec<Image>,
    pub truncated: bool,
}

fn named(s: &str, max: usize) -> Option<String> {
    let t = field(s, max);
    (!t.is_empty() && t != "<none>").then_some(t)
}

/// Reads the output of [`list_command`].
pub fn parse_list(output: &str, use_sudo: bool) -> Result<ImageList, String> {
    let (listed, used_part) = output.split_once("@@used").unwrap_or((output, ""));
    let (images_part, dangling_part) = listed.split_once("@@dangling").unwrap_or((listed, ""));
    let dangling_ids: Vec<String> = dangling_part
        .lines()
        .filter_map(|l| l.split('\t').next().and_then(|id| check_image_id(id).ok()))
        .take(MAX_IMAGES)
        .collect();
    let mut used: Vec<(String, String)> = Vec::new();
    for line in used_part.lines().take(MAX_IMAGES) {
        let Some((image, name)) = line.split_once('\t') else {
            continue;
        };
        if let (Ok(id), Ok(name)) = (check_image_id(image), check_container(name)) {
            used.push((id, name.to_string()));
        }
    }
    let mut images: Vec<Image> = Vec::new();
    let mut truncated = false;
    let mut other = String::new();
    // Dangling rows come after the plain list; a row already listed is
    // skipped below.
    for line in images_part.lines().chain(dangling_part.lines()) {
        let parts: Vec<&str> = line.split('\t').collect();
        let id = match (parts.len(), parts.first().map(|p| check_image_id(p))) {
            (5, Some(Ok(id))) => id,
            _ => {
                if other.len() < MAX_TEXT && !line.trim().is_empty() {
                    other.push_str(line);
                    other.push('\n');
                }
                continue;
            }
        };
        let repository = named(parts[1], 200);
        let tag = named(parts[2], 128);
        // One image with several tags is listed once per tag: keep the
        // first row and do not count it twice.
        if images.iter().any(|i| i.id == id) {
            continue;
        }
        if images.len() >= MAX_IMAGES {
            truncated = true;
            continue;
        }
        let mut used_by: Vec<String> = used
            .iter()
            .filter(|(i, _)| *i == id)
            .map(|(_, n)| n.clone())
            .collect();
        used_by.sort();
        used_by.dedup();
        // The runtime's own word for it (so `prune` removes exactly
        // these), and never one a container uses.
        let dangling = dangling_ids.contains(&id) && used_by.is_empty();
        images.push(Image {
            id,
            repository,
            tag,
            size: field(parts[3], 20),
            created: field(parts[4], 40),
            used_by,
            dangling,
        });
    }
    if images.is_empty() && !other.trim().is_empty() {
        let said = field(&other, 300);
        return Err(match explain(&said, use_sudo) {
            Some(hint) => format!("{hint} ({said})"),
            None => format!("could not list images: {said}"),
        });
    }
    Ok(ImageList { images, truncated })
}

/// A clean-up Setu can do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageAction {
    /// Remove one image by id. Never forced: the runtime refuses an image
    /// a container uses, or one with several tags.
    Remove,
    /// Remove dangling images only (`prune` without `-a`).
    PruneDangling,
}

impl ImageAction {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "remove" => Ok(ImageAction::Remove),
            "prune-dangling" => Ok(ImageAction::PruneDangling),
            _ => Err(format!(
                "{:?} is not something Setu can do to images",
                field(s, 20)
            )),
        }
    }
}

/// The exact command for a clean-up, as shown before it runs and as run
/// after the person agrees. `image` is needed for [`ImageAction::Remove`].
pub fn action_command(
    action: ImageAction,
    runtime: Runtime,
    image: Option<&str>,
    use_sudo: bool,
) -> Result<String, String> {
    let r = format!("{}{}", sudo(use_sudo), runtime.binary());
    match action {
        ImageAction::Remove => {
            let id = check_image_id(image.ok_or("no image named")?)?;
            Ok(format!("{r} image rm {id}"))
        }
        // -f only skips the runtime's own yes/no question; without -a only
        // dangling images go.
        ImageAction::PruneDangling => Ok(format!("{r} image prune -f")),
    }
}

/// Puts image failures in plain words, then the container ones.
pub fn explain_image(output: &str, use_sudo: bool) -> Option<String> {
    let lower = output.to_ascii_lowercase();
    if lower.contains("is being used by") || lower.contains("image is in use") {
        return Some("A container still uses this image, so it was kept. Remove that container first if you no longer need it.".into());
    }
    if lower.contains("referenced in multiple repositories")
        || lower.contains("has dependent child images")
        || lower.contains("multiple tags")
    {
        return Some("This image has more than one name or other images build on it, so it was kept. Setu never forces a removal.".into());
    }
    if lower.contains("no such image") || lower.contains("image not known") {
        return Some(
            "This image is gone (it was removed since the list was read). Read the list again."
                .into(),
        );
    }
    explain(output, use_sudo)
}

/// What a clean-up did.
pub fn action_result(
    command: String,
    output: &str,
    code: Option<u32>,
    use_sudo: bool,
) -> crate::services::ActionResult {
    let (output, _) = tail(plain_text(output).trim(), MAX_ACTION_OUTPUT);
    let ok = code == Some(0);
    let hint = if ok {
        None
    } else {
        explain_image(&output, use_sudo)
    };
    crate::services::ActionResult {
        command,
        ok,
        code,
        output,
        hint,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "3f4a9c1e2b7d8a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f";
    const B: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const C: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    #[test]
    fn images_and_their_containers_are_read() {
        let out = format!(
            "sha256:{A}\tnginx\talpine\t52.4MB\t2026-11-01 10:00:00 +0000 UTC\n\
sha256:{A}\tmy/nginx\tv1\t52.4MB\t2026-11-01 10:00:00 +0000 UTC\n\
sha256:{B}\t<none>\t<none>\t4.3MB\t2026-10-01 10:00:00 +0000 UTC\n\
{C}\tbusybox\tlatest\t4.3MB\t2026-09-01 10:00:00 +0000 UTC\n\
nothex\tx\ty\t1MB\tz\n\
@@dangling\n\
sha256:{B}\t<none>\t<none>\t4.3MB\t2026-10-01 10:00:00 +0000 UTC\n\
@@used\n\
sha256:{A}\t/shop-web-1\n\
sha256:{A}\t/web; reboot\n\
sha256:{C}\t/backup\n"
        );
        let l = parse_list(&out, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(l.images.len(), 3);
        let nginx = &l.images[0];
        assert_eq!(nginx.id, A);
        assert_eq!(nginx.repository.as_deref(), Some("nginx"));
        assert_eq!(nginx.tag.as_deref(), Some("alpine"));
        // A name that is not a container name is left out.
        assert_eq!(nginx.used_by, vec!["shop-web-1".to_string()]);
        assert!(!nginx.dangling);
        let none = &l.images[1];
        assert_eq!((none.repository.clone(), none.tag.clone()), (None, None));
        assert!(none.dangling);
        assert_eq!(l.images[2].used_by, vec!["backup".to_string()]);
        // An untagged image a container still uses is not dangling.
        let used_untagged = format!("@@dangling\n{B}\t<none>\t<none>\t1MB\tx\n@@used\n{B}\t/old\n");
        let l = parse_list(&used_untagged, false).unwrap_or_else(|e| panic!("{e}"));
        assert!(!l.images[0].dangling);
        // Newer Docker lists dangling images only under the filter: they
        // still show, once.
        let hidden = format!(
            "{A}\tnginx\talpine\t1MB\tx\n@@dangling\n{B}\t<none>\t<none>\t1MB\tx\n@@used\n"
        );
        let l = parse_list(&hidden, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(l.images.len(), 2);
        assert!(l.images[1].dangling);
        // An untagged image the runtime does not call dangling (an
        // intermediate layer) is not offered to prune.
        let layer = format!("{B}\t<none>\t<none>\t1MB\tx\n@@dangling\n@@used\n");
        let l = parse_list(&layer, false).unwrap_or_else(|e| panic!("{e}"));
        assert!(!l.images[0].dangling);
    }

    #[test]
    fn no_images_and_errors() {
        assert!(parse_list("@@used\n", false).is_ok_and(|l| l.images.is_empty()));
        let e = parse_list(
            "permission denied while trying to connect to the Docker daemon socket\n@@used\n",
            false,
        )
        .err()
        .unwrap_or_default();
        assert!(e.contains("Use sudo"), "{e}");
    }

    #[test]
    fn the_list_is_capped() {
        let mut out = String::new();
        for i in 0..MAX_IMAGES + 2 {
            out.push_str(&format!("{i:064x}\tr{i}\tt\t1MB\tx\n"));
        }
        out.push_str("@@used\n");
        let l = parse_list(&out, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(l.images.len(), MAX_IMAGES);
        assert!(l.truncated);
    }

    #[test]
    fn image_ids_are_checked() {
        assert_eq!(check_image_id(&format!("sha256:{A}")).as_deref(), Ok(A));
        assert_eq!(check_image_id(&A.to_uppercase()).as_deref(), Ok(A));
        for bad in [
            "",
            "nginx",
            "nginx:alpine",
            &A[..12],
            &format!("{A}0"),
            &format!("{}; reboot", &A[..55]),
            &format!("-f {}", &A[..61]),
            &format!("sha512:{A}"),
            "$(id)",
        ] {
            assert!(check_image_id(bad).is_err(), "{bad:?}");
        }
        assert!(ImageAction::parse("prune-all").is_err());
        assert!(ImageAction::parse("rm -f").is_err());
    }

    #[test]
    fn commands_are_exact_and_never_forced() {
        assert_eq!(
            action_command(
                ImageAction::Remove,
                Runtime::Docker,
                Some(&format!("sha256:{A}")),
                false
            )
            .as_deref(),
            Ok(format!("docker image rm {A}").as_str())
        );
        assert_eq!(
            action_command(ImageAction::PruneDangling, Runtime::Podman, None, true).as_deref(),
            Ok("sudo -n podman image prune -f")
        );
        assert!(action_command(ImageAction::Remove, Runtime::Docker, None, false).is_err());
        assert!(
            action_command(ImageAction::Remove, Runtime::Docker, Some("nginx"), false).is_err()
        );
        for a in [ImageAction::Remove, ImageAction::PruneDangling] {
            let c = action_command(a, Runtime::Docker, Some(A), false).unwrap_or_default();
            for f in [
                " -a", "--all", "--force", "rm -f", "system", "volume", "network", "builder",
            ] {
                assert!(!c.contains(f), "{f} in {c}");
            }
        }
        let list = list_command(Runtime::Docker, true);
        assert!(list.contains("sudo -n docker images --no-trunc"));
        for f in [".Env", ".Cmd", ".Args", ".Labels", ".Config", "{{json"] {
            assert!(!list.contains(f), "{f} in {list}");
        }
    }

    #[test]
    fn failures_are_explained() {
        let r = action_result(
            format!("docker image rm {A}"),
            "Error response from daemon: conflict: unable to delete 3f4a9c1e2b7d (cannot be forced) - image is being used by running container 1a2b3c",
            Some(1),
            false,
        );
        assert!(!r.ok);
        assert!(r.hint.unwrap_or_default().contains("still uses"));
        let r = action_result("x".into(), "conflict: unable to delete 3f4a (must be forced) - image is referenced in multiple repositories", Some(1), false);
        assert!(r.hint.unwrap_or_default().contains("never forces"));
        let r = action_result("x".into(), "Error: No such image: 3f4a", Some(1), false);
        assert!(r.hint.unwrap_or_default().contains("gone"));
    }
}
