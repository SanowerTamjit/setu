//! Updates for the desktop app: the stable channel.
//!
//! Every version release on GitHub carries `latest.json`, a manifest naming
//! the version and, for each kind of package (AppImage, .deb, .rpm, macOS
//! app, .msi, setup .exe), its download address and a minisign signature made
//! by the release workflow. The stable channel reads the manifest of the
//! *Latest* release, so pre-releases and nightlies are never offered.
//!
//! Trust does not depend on OS code signing (macOS and Windows builds are not
//! code-signed yet): the public key is built into the app (`plugins.updater`
//! in `tauri.conf.json`), the signature covers the package bytes *and* the
//! version it was made for (`requireSignedVersion`), and nothing is installed
//! unless both check out. On top of the plugin's checks, Setu:
//!
//! - offers only versions newer than this one, and no pre-release to someone
//!   on a release ([`is_update`]);
//! - downloads only from the manifest's own origin ([`download_allowed`]), so
//!   a manifest cannot send the app to another server;
//! - keeps the update it found here, so the web view can only say "install
//!   it", never what to install or from where;
//! - checks only when asked (the Check button, or the daily check the person
//!   turned on), and installs only when the person presses Install.
//!
//! `.deb` and `.rpm` packages are installed with `pkexec dpkg -i` /
//! `pkexec rpm -U` and nothing else (no password prompts of our own, no
//! `sudo`). Without pkexec, the verified package is saved to Downloads.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::utils::config::BundleType;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};
use url::Url;

/// Sent to the window while a download runs: `{ received, total }`.
pub const PROGRESS_EVENT: &str = "update-progress";
const CHECK_LIMIT: Duration = Duration::from_secs(30);
const DOWNLOAD_LIMIT: Duration = Duration::from_secs(15 * 60);
/// Release notes longer than this are cut (they are shown as plain text).
const MAX_NOTES: usize = 20_000;
/// The only channel for now. Nightlies are snapshots and do not update.
const CHANNEL: &str = "stable";

#[derive(Default)]
pub struct Updates {
    /// The update the last check found; `update_install` installs this one.
    found: Mutex<Option<Update>>,
    /// A download or install is running.
    busy: AtomicBool,
}

/// How this copy of Setu was installed, as far as updating goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Installer {
    AppImage,
    Deb,
    Rpm,
    App,
    Msi,
    Nsis,
}

impl Installer {
    fn from_bundle(bundle: Option<BundleType>) -> Option<Self> {
        Some(match bundle? {
            BundleType::AppImage => Self::AppImage,
            BundleType::Deb => Self::Deb,
            BundleType::Rpm => Self::Rpm,
            BundleType::App | BundleType::Dmg => Self::App,
            BundleType::Msi => Self::Msi,
            BundleType::Nsis => Self::Nsis,
        })
    }

    fn extension(self) -> &'static str {
        match self {
            Self::AppImage => "AppImage",
            Self::Deb => "deb",
            Self::Rpm => "rpm",
            Self::App => "app.tar.gz",
            Self::Msi => "msi",
            Self::Nsis => "exe",
        }
    }
}

/// Whether this copy can update itself, and if not, why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Support {
    Ready {
        installer: Installer,
    },
    /// Built without the release public key (a development or local build,
    /// or a release made before the key existed, such as 0.2.0).
    NoKey,
    /// Not started from a release package (`cargo run`, a copied binary).
    NotPackaged,
}

/// Decides [`Support`] from the facts; separate so it can be tested.
pub fn support(bundle: Option<BundleType>, exe: &Path, pubkey: &str) -> Support {
    if pubkey.trim().is_empty() {
        return Support::NoKey;
    }
    let Some(installer) = Installer::from_bundle(bundle) else {
        return Support::NotPackaged;
    };
    // On macOS every build reports "app"; only one inside a .app bundle is.
    if installer == Installer::App {
        let inside_bundle = exe
            .parent()
            .filter(|p| p.ends_with("Contents/MacOS"))
            .and_then(|p| p.parent()?.parent())
            .is_some_and(|app| app.extension().is_some_and(|e| e == "app"));
        if !inside_bundle {
            return Support::NotPackaged;
        }
    }
    Support::Ready { installer }
}

/// Whether `remote` should be offered to someone running `current`: it must
/// be newer, and a pre-release is never offered to someone on a release.
pub fn is_update(current: &semver::Version, remote: &semver::Version) -> bool {
    remote > current && (remote.pre.is_empty() || !current.pre.is_empty())
}

/// A download must come from the manifest's own origin (same scheme, host
/// and port), over HTTPS (plain HTTP only on this computer, for testing).
pub fn download_allowed(endpoint: &Url, download: &Url) -> bool {
    let secure = match download.scheme() {
        "https" => true,
        "http" => {
            matches!(
                download.host(),
                Some(url::Host::Ipv4(ip)) if ip.is_loopback()
            ) || matches!(download.host(), Some(url::Host::Ipv6(ip)) if ip.is_loopback())
        }
        _ => false,
    };
    secure
        && download.scheme() == endpoint.scheme()
        && download.host_str() == endpoint.host_str()
        && download.port_or_known_default() == endpoint.port_or_known_default()
        && download.username().is_empty()
        && download.password().is_none()
}

/// The command that installs a downloaded Linux package: pkexec only, so
/// the system asks for permission and Setu never sees a password.
pub fn package_command(
    installer: Installer,
    package: &Path,
) -> Option<(&'static str, Vec<String>)> {
    let (tool, arg) = match installer {
        Installer::Deb => ("dpkg", "-i"),
        Installer::Rpm => ("rpm", "-U"),
        _ => return None,
    };
    Some((
        "pkexec",
        vec![
            tool.into(),
            arg.into(),
            package.to_string_lossy().into_owned(),
        ],
    ))
}

fn cut_notes(notes: Option<String>) -> Option<String> {
    let notes = notes?.trim().to_string();
    if notes.is_empty() {
        return None;
    }
    if notes.chars().count() <= MAX_NOTES {
        return Some(notes);
    }
    let mut cut: String = notes.chars().take(MAX_NOTES).collect();
    cut.push_str("\n…");
    Some(cut)
}

/// The updater settings built into this app.
struct Built {
    pubkey: String,
    endpoints: Vec<Url>,
}

fn built<R: Runtime>(app: &AppHandle<R>) -> Built {
    let conf = app.config().plugins.0.get("updater");
    let pubkey = conf
        .and_then(|c| c.get("pubkey"))
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let endpoints = conf
        .and_then(|c| c.get("endpoints"))
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str()?.parse().ok()).collect())
        .unwrap_or_default();
    Built { pubkey, endpoints }
}

fn current_support<R: Runtime>(app: &AppHandle<R>) -> Support {
    let exe = std::env::current_exe().unwrap_or_default();
    support(
        tauri::utils::platform::bundle_type(),
        &exe,
        &built(app).pubkey,
    )
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    version: &'static str,
    channel: &'static str,
    support: Support,
    /// Where the manifest is read from, shown so people know what is contacted.
    source: Option<String>,
}

#[tauri::command]
pub fn update_status<R: Runtime>(app: AppHandle<R>) -> UpdateStatus {
    UpdateStatus {
        version: setu_core::VERSION,
        channel: CHANNEL,
        support: current_support(&app),
        source: built(&app).endpoints.first().map(|u| u.to_string()),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    current: String,
    /// RFC 3339, when the manifest says.
    date: Option<String>,
    notes: Option<String>,
}

fn support_error(support: &Support) -> Option<String> {
    match support {
        Support::Ready { .. } => None,
        Support::NoKey => Some("this build of Setu was made without an update key, so it cannot check for updates. Download new versions from the Releases page".into()),
        Support::NotPackaged => Some("this copy of Setu was not installed from a release package, so it cannot update itself. Download new versions from the Releases page".into()),
    }
}

/// Reads the stable channel's manifest. `None` means Setu is up to date.
#[tauri::command]
pub async fn update_check<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, Updates>,
) -> Result<Option<UpdateInfo>, String> {
    if let Some(e) = support_error(&current_support(&app)) {
        return Err(e);
    }
    if state.busy.load(Ordering::SeqCst) {
        return Err("an update is already being installed".into());
    }
    let updater = app
        .updater_builder()
        .timeout(CHECK_LIMIT)
        .version_comparator(|current, remote| is_update(&current, &remote.version))
        .build()
        .map_err(|e| format!("could not set up the update check: {e}"))?;
    let found = updater
        .check()
        .await
        .map_err(|e| format!("could not check for updates: {e}"))?;
    let info = found.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current: u.current_version.clone(),
        date: u.raw_json["pub_date"]
            .as_str()
            .map(|d| d.chars().take(40).collect()),
        notes: cut_notes(u.body.clone()),
    });
    if let Some(update) = &found {
        let endpoint_ok = built(&app)
            .endpoints
            .iter()
            .any(|e| download_allowed(e, &update.download_url));
        if !endpoint_ok {
            *lock(&state.found) = None;
            return Err("the update manifest points somewhere other than the release server, so it was ignored".into());
        }
    }
    *lock(&state.found) = found;
    Ok(info)
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    version: String,
    /// Restart Setu to use the new version.
    restart: bool,
    /// Set when the package could not be installed here and was saved instead.
    saved_to: Option<String>,
}

#[derive(Clone, Serialize)]
struct Progress {
    received: u64,
    total: Option<u64>,
}

struct Busy<'a>(&'a AtomicBool);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Downloads, verifies and installs the update the last check found.
#[tauri::command]
pub async fn update_install<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, Updates>,
) -> Result<Installed, String> {
    let Support::Ready { installer } = current_support(&app) else {
        return Err(support_error(&current_support(&app)).unwrap_or_default());
    };
    let update = lock(&state.found)
        .clone()
        .ok_or("check for updates first")?;
    if state.busy.swap(true, Ordering::SeqCst) {
        return Err("an update is already being installed".into());
    }
    let _busy = Busy(&state.busy);

    let mut received: u64 = 0;
    let progress = app.clone();
    let mut download = update.clone();
    download.timeout = Some(DOWNLOAD_LIMIT);
    let bytes = download
        .download(
            move |chunk, total| {
                received += chunk as u64;
                let _ = progress.emit(PROGRESS_EVENT, Progress { received, total });
            },
            || {},
        )
        .await
        // `download` checks the signature and the signed version.
        .map_err(|e| format!("the update did not download or did not pass the signature check, so nothing was installed: {e}"))?;

    let version = update.version.clone();
    match installer {
        Installer::Deb | Installer::Rpm => install_package(&app, installer, &version, &bytes),
        _ => {
            update
                .install(&bytes)
                .map_err(|e| format!("could not install the update: {e}"))?;
            *lock(&state.found) = None;
            Ok(Installed {
                version,
                restart: true,
                saved_to: None,
            })
        }
    }
}

fn install_package<R: Runtime>(
    app: &AppHandle<R>,
    installer: Installer,
    version: &str,
    bytes: &[u8],
) -> Result<Installed, String> {
    let dir = tempfile::Builder::new()
        .prefix("setu-update-")
        .tempdir()
        .map_err(|e| format!("could not make a folder for the update: {e}"))?;
    let package = dir.path().join(format!("setu.{}", installer.extension()));
    std::fs::write(&package, bytes).map_err(|e| format!("could not save the update: {e}"))?;
    let installed = package_command(installer, &package).is_some_and(|(program, args)| {
        std::process::Command::new(program)
            .args(&args)
            .status()
            .is_ok_and(|s| s.success())
    });
    if installed {
        return Ok(Installed {
            version: version.into(),
            restart: true,
            saved_to: None,
        });
    }
    // No pkexec, or permission refused: keep the verified package for the
    // person to install with their package manager.
    let saved = save_package(app, installer, version, bytes)?;
    Ok(Installed {
        version: version.into(),
        restart: false,
        saved_to: Some(saved.to_string_lossy().into_owned()),
    })
}

fn save_package<R: Runtime>(
    app: &AppHandle<R>,
    installer: Installer,
    version: &str,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    let downloads = app.path().download_dir().map_err(|_| {
        "Setu could not install the package and found no Downloads folder to save it in".to_string()
    })?;
    let safe_version: String = version
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
        .take(40)
        .collect();
    let target = downloads.join(format!("Setu-{safe_version}.{}", installer.extension()));
    let mut tmp = tempfile::NamedTempFile::new_in(&downloads)
        .map_err(|e| format!("could not save the package to Downloads: {e}"))?;
    std::io::Write::write_all(&mut tmp, bytes)
        .map_err(|e| format!("could not save the package to Downloads: {e}"))?;
    tmp.persist(&target)
        .map_err(|e| format!("could not save the package to Downloads: {e}"))?;
    Ok(target)
}

/// Restarts Setu after an update. Open terminals and tunnels close.
#[tauri::command]
pub fn update_restart<R: Runtime>(app: AppHandle<R>) {
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(s: &str) -> semver::Version {
        semver::Version::parse(s).expect("version")
    }

    #[test]
    fn only_newer_versions_are_offered() {
        assert!(is_update(&v("0.1.0"), &v("0.2.0")));
        assert!(is_update(&v("0.1.0"), &v("0.1.1")));
        assert!(!is_update(&v("0.2.0"), &v("0.2.0")), "same version");
        assert!(!is_update(&v("0.2.0"), &v("0.1.9")), "never a downgrade");
    }

    #[test]
    fn pre_releases_are_only_offered_to_pre_releases() {
        assert!(!is_update(&v("0.1.0"), &v("0.2.0-rc.1")));
        assert!(is_update(&v("0.2.0-rc.1"), &v("0.2.0-rc.2")));
        assert!(is_update(&v("0.2.0-rc.2"), &v("0.2.0")));
    }

    #[test]
    fn downloads_stay_on_the_manifest_origin() {
        let gh: Url = "https://github.com/SanowerTamjit/setu/releases/latest/download/latest.json"
            .parse()
            .expect("url");
        let ok: Url = "https://github.com/SanowerTamjit/setu/releases/download/v0.2.0/Setu.deb"
            .parse()
            .expect("url");
        assert!(download_allowed(&gh, &ok));
        for bad in [
            "https://evil.example/Setu.deb",
            "http://github.com/SanowerTamjit/setu/releases/download/v0.2.0/Setu.deb",
            "https://github.com:8443/x.deb",
            "https://user:pw@github.com/x.deb",
            "file:///tmp/x.deb",
        ] {
            let bad: Url = bad.parse().expect("url");
            assert!(!download_allowed(&gh, &bad), "{bad}");
        }
    }

    #[test]
    fn plain_http_only_on_loopback() {
        let local: Url = "http://127.0.0.1:8000/latest.json".parse().expect("url");
        let pkg: Url = "http://127.0.0.1:8000/Setu.deb".parse().expect("url");
        assert!(download_allowed(&local, &pkg));
        let lan: Url = "http://192.168.1.5:8000/latest.json".parse().expect("url");
        let lan_pkg: Url = "http://192.168.1.5:8000/Setu.deb".parse().expect("url");
        assert!(!download_allowed(&lan, &lan_pkg));
    }

    #[test]
    fn no_key_message_does_not_call_a_release_a_development_build() {
        // 0.2.0 is a real release made before the update key existed.
        let msg = support_error(&Support::NoKey).unwrap_or_default();
        assert!(msg.contains("without an update key"), "{msg}");
        assert!(!msg.contains("development"), "{msg}");
        assert_eq!(
            support_error(&Support::Ready {
                installer: Installer::Deb
            }),
            None
        );
    }

    #[test]
    fn support_needs_a_key_and_a_package() {
        let exe = Path::new("/usr/bin/setu-desktop");
        assert_eq!(support(Some(BundleType::Deb), exe, ""), Support::NoKey);
        assert_eq!(support(None, exe, "key"), Support::NotPackaged);
        assert_eq!(
            support(Some(BundleType::Deb), exe, "key"),
            Support::Ready {
                installer: Installer::Deb
            }
        );
    }

    #[test]
    fn macos_must_run_from_an_app_bundle() {
        let dev = Path::new("/Users/me/setu/target/debug/setu-desktop");
        assert_eq!(
            support(Some(BundleType::App), dev, "key"),
            Support::NotPackaged
        );
        let app = Path::new("/Applications/Setu.app/Contents/MacOS/setu-desktop");
        assert_eq!(
            support(Some(BundleType::App), app, "key"),
            Support::Ready {
                installer: Installer::App
            }
        );
    }

    #[test]
    fn linux_packages_use_pkexec_and_fixed_arguments() {
        let p = Path::new("/tmp/setu-update-x/setu.deb");
        let (program, args) = package_command(Installer::Deb, p).expect("deb");
        assert_eq!(program, "pkexec");
        assert_eq!(args, ["dpkg", "-i", "/tmp/setu-update-x/setu.deb"]);
        let (_, args) = package_command(Installer::Rpm, p).expect("rpm");
        assert_eq!(&args[..2], ["rpm", "-U"]);
        assert!(package_command(Installer::AppImage, p).is_none());
    }

    #[test]
    fn long_notes_are_cut() {
        assert_eq!(cut_notes(Some("  ".into())), None);
        let long = "x".repeat(MAX_NOTES + 10);
        let cut = cut_notes(Some(long)).expect("notes");
        assert!(cut.ends_with('…'));
        assert!(cut.chars().count() <= MAX_NOTES + 2);
    }

    #[test]
    fn the_release_config_pins_the_stable_manifest() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        let updater = &conf["plugins"]["updater"];
        assert_eq!(
            updater["endpoints"],
            serde_json::json!([
                "https://github.com/SanowerTamjit/setu/releases/latest/download/latest.json"
            ])
        );
        assert_eq!(updater["requireSignedVersion"], true);
        assert!(updater.get("dangerousInsecureTransportProtocol").is_none());
        assert!(updater.get("dangerousAcceptInvalidCerts").is_none());
        assert!(updater.get("allowDowngrades").is_none());
    }
}
