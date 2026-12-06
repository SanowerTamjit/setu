# Nightly builds, releases and signing

Every night at 02:17 UTC, the [Nightly workflow](../../.github/workflows/nightly.yml) builds `master` for macOS, Linux and Windows. It replaces the **`nightly`** pre-release on the [Releases page](https://github.com/SanowerTamjit/setu/releases/tag/nightly). If nothing changed since the last nightly, it skips the build. A maintainer can also run it by hand: **Actions → Nightly and releases → Run workflow**. The same workflow builds a version release when a `v…` tag is pushed (see [Versioned releases](#versioned-releases-and-release-notes)).

Nightlies are untested snapshots for trying new work. They are not for production machines.

## What is published

| Platform | Desktop app | CLI |
|----------|-------------|-----|
| Linux x86_64 (glibc 2.35+, e.g. Ubuntu 22.04, Debian 12, Fedora 36) | `.AppImage`, `.deb`, `.rpm` | `setu-cli-…-linux-x86_64.tar.gz` |
| macOS (Intel 10.13+; Apple silicon 11+; one universal build) | `.dmg` | `setu-cli-…-macos-universal.tar.gz` |
| Windows 10/11 x64 | `.msi`, `-setup.exe` | `setu-cli-…-windows-x86_64.zip` |

There is also `SHA256SUMS`, a checksum for every file. The release notes say how each platform was signed.

Names look like `Setu-nightly-20261120-ab12cd3-linux-x86_64.deb`, where the date and short commit say exactly what you have.

## Checking a download

```sh
sha256sum -c SHA256SUMS --ignore-missing                       # the file is intact
gh attestation verify Setu-nightly-…-linux-x86_64.deb --repo SanowerTamjit/setu   # it was built by this repo's workflow
```

Every file has a [build provenance attestation](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations). It is signed with GitHub's keyless Sigstore signing, so it works today without any certificate. It proves the file came from this repository's Nightly workflow at that commit. The signed attestation for the whole release is also attached as `setu-<version>.intoto.jsonl`, so it can be checked without reaching GitHub (`gh attestation verify <file> --bundle setu-<version>.intoto.jsonl --repo SanowerTamjit/setu`). It does not replace OS code signing, which is what makes macOS and Windows open the app without warnings.

## Installing an unsigned nightly

Until the certificates below are added:

- **macOS:** the app is ad-hoc signed, not notarized. After dragging Setu to Applications, right-click it and choose **Open**, then **Open** again (only the first time). On macOS 15 and later, use **System Settings → Privacy & Security → Open Anyway**. For the CLI, run `xattr -d com.apple.quarantine setu` after unpacking.
- **Windows:** SmartScreen shows "Windows protected your PC". Choose **More info → Run anyway**.
- **Linux:** nothing extra. For the AppImage, run `chmod +x` on the file and start it.

## Turning on signing (for the maintainer)

The workflow checks for these repository secrets (**Settings → Secrets and variables → Actions → New repository secret**). Each platform switches to real signing as soon as its secrets exist. Nothing else needs to change, and missing secrets never fail the build.

### macOS: Developer ID signing and notarization

Needs a paid [Apple Developer Program](https://developer.apple.com/programs/) membership.

| Secret | What to put in it |
|--------|-------------------|
| `APPLE_CERTIFICATE` | Your **Developer ID Application** certificate and its private key, exported from Keychain Access as `.p12`, then base64-encoded: `base64 -i cert.p12 \| pbcopy` |
| `APPLE_CERTIFICATE_PASSWORD` | The password you set when exporting the `.p12` |
| `APPLE_SIGNING_IDENTITY` | The certificate's name, e.g. `Developer ID Application: Your Name (TEAMID1234)` (from `security find-identity -v -p codesigning`) |
| `APPLE_ID` | The Apple ID email of the developer account (for notarization) |
| `APPLE_PASSWORD` | An [app-specific password](https://support.apple.com/102654) for that Apple ID, not the account password |
| `APPLE_TEAM_ID` | The 10-character team ID from the Apple Developer membership page |

With the first three, builds are signed. With all six, they are also notarized, so they open without any warning. Notarization adds a few minutes per build.

### Windows: Authenticode

| Secret | What to put in it |
|--------|-------------------|
| `WINDOWS_CERTIFICATE` | A code-signing certificate with its private key as `.pfx`, base64-encoded: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx"))` |
| `WINDOWS_CERTIFICATE_PASSWORD` | The `.pfx` password |

The app, both installers and `setu.exe` are signed with SHA-256 and a DigiCert timestamp.

Since June 2023, certificate authorities issue new OV and EV code-signing keys only on hardware tokens or cloud HSMs, so most new certificates **cannot be exported as `.pfx`**. If that is your case, two options fit an open-source project better:

- [SignPath Foundation](https://signpath.org/): free code signing for open-source projects, through a GitHub Actions integration.
- [Azure Trusted Signing](https://learn.microsoft.com/azure/trusted-signing/): a low-cost monthly service, also driven from Actions.

Either one replaces the "Import the Windows code-signing certificate" step with that service's action. Ask for that change once you have picked one.

### Updates: the updater key (all platforms)

Installed copies update themselves from the stable channel (`docs/user/updates.md`). They trust an update only if it is signed with the **updater key**, a minisign key pair that is separate from OS code signing and works without it.

One-time setup, on your own computer (the private key never goes into the repository or a chat):

```sh
cd apps/desktop
pnpm tauri signer generate -w ~/.tauri/setu-updater.key   # asks for a password; keep both safe, offline
```

| Secret | What to put in it |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | The contents of `~/.tauri/setu-updater.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Its password |

Then put the contents of `~/.tauri/setu-updater.key.pub` (one line of base64) in `plugins.updater.pubkey` in `apps/desktop/src-tauri/tauri.conf.json`, in a normal pull request. Only releases built after that change can check updates, so the first release with the key is installed by hand; every later one can update.

With the secret set, each package gets a `.sig` file, bound to its version by the Tauri CLI, and a version release also gets `latest.json` (written by `scripts/release/updater_manifest.py`). Before writing it, the script checks every signature against the key in `tauri.conf.json` and fails the release if one does not match, so a wrong key can never publish an update nobody can install. Without the secret, releases are published as before, with no `latest.json`, and installed copies are simply not offered them.

**Never lose the private key.** Copies in the field only accept updates signed with it. Moving to a new key takes one release signed with the old key that carries the new public key.

### Linux

Nothing to add. Linux packages are verified with `SHA256SUMS` and the provenance attestation. Signing the `.deb`/`.rpm` repositories with GPG comes with real package repositories, after Phase 1.

## Testing changes to the pipeline

A pull request that changes `.github/workflows/nightly.yml`, `scripts/release/` or `tauri.conf.json` runs the three builds and uploads their files as workflow artifacts (kept 7 days). It never publishes. Only scheduled or manual runs on `master` publish the nightly, and only a pushed version tag publishes a version release.

## Versioned releases and release notes

Nightlies are snapshots; a versioned release (`v0.1.0`, …) is a promise. Versions follow [Semantic Versioning](https://semver.org/). Until 1.0, a minor version (`0.2.0`) can change how things work; a patch version (`0.1.1`) only fixes.

### Preparing it (a normal pull request)

1. Move everything under **Unreleased** in `CHANGELOG.md` to a new `## [X.Y.Z] - YYYY-MM-DD` heading, and update the link references at the bottom. Sections, in this order: **Security**, **Added**, **Changed**, **Fixed**, **Removed**. Each line says what changed for users, in plain words. A short paragraph under the heading can say what to know before upgrading.
2. Set the same version in `Cargo.toml` (`[workspace.package]` and the `setu-*` entries under `[workspace.dependencies]`) and `apps/desktop/package.json`, then run `cargo metadata --format-version 1 > /dev/null` to update `Cargo.lock`. The desktop app takes its version from Cargo (`tauri.conf.json` has none).
3. Run `just release-check` (CI runs it too). It fails unless the version has a dated changelog section, or if `@tauri-apps/api` and the `tauri` crate are on different minor versions (`tauri build` refuses to build then, so a dependency update that moves only one of them would break the release).
4. Check that `audit.yml` (advisories) is green, and that flags due to retire are removed (`docs/developer/feature-flags.md`).

### Publishing it (the maintainer)

Once that pull request is merged, tag the merge commit on `master` and push the tag:

```sh
git switch master && git pull
git tag -s v0.1.0 -m "Setu 0.1.0"    # -s signs the tag; use -a if you have no signing key
git push origin v0.1.0
```

The tag starts **Nightly and releases**. Before building, it checks that the tag is `vX.Y.Z` (or `-alpha.N`, `-beta.N`, `-rc.N`), that `Cargo.toml`, `package.json` and `CHANGELOG.md` agree with it, and that the commit is on `master`; otherwise nothing is built. It then builds the same files as a nightly, named `Setu-0.1.0-<platform>.<ext>`, and publishes a release for the tag. Its notes are the version's `CHANGELOG.md` section, how each platform was signed, and GitHub's generated list of pull requests, grouped by label (`.github/release.yml`: `security`, `feature`, `bug`, `documentation`, `dependencies`; `no-changelog` hides a PR). A version with `-` in it is marked as a pre-release; any other becomes the **Latest** release.

An existing release is never replaced. If a build fails for a passing reason (a runner hiccup), re-run the failed jobs. If the code needs a fix, merge it and release a new version (`v0.1.1`) rather than moving the tag.

Security fixes get a GitHub security advisory (Security → Advisories) published with the release, crediting the reporter.

Once the release is published, it is **Latest**, and installed copies on the stable channel are offered it (they read `releases/latest/download/latest.json`). A pre-release (`-rc.N`) is never Latest, so it is never offered.

Every release ships the same proofs as nightlies: `SHA256SUMS`, a Sigstore provenance attestation for each file, and an SPDX SBOM (`*.spdx.json`) listing every dependency.

## Keeping signing secrets safe

Signing secrets are only given to builds of `master`, manual runs and pushed version tags (only people with write access can push a tag, and the build refuses a tag that is not on `master`), never to pull-request builds. For one more layer, create a `release` environment (**Settings → Environments → New environment**) that only `master` may use, move the `APPLE_*` and `WINDOWS_*` secrets into it, and add `environment: release` to the `build` job of `nightly.yml`.
