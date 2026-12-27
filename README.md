# Setu

[![Latest release](https://img.shields.io/github/v/release/SanowerTamjit/setu?label=release)](https://github.com/SanowerTamjit/setu/releases/latest)
[![CI](https://github.com/SanowerTamjit/setu/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/SanowerTamjit/setu/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**Setu** (সেতু, "bridge") is a free, open-source terminal, SSH client and ops workbench for macOS, Linux and Windows. It is built for the people who look after servers: system engineers, administrators, DevOps/SRE, SecOps, NetOps and IT operations.

It aims to replace the toolbox most operators juggle every day (a terminal, an SFTP client, a tunnel manager, a password vault, a monitoring tab, a folder of scripts and a wiki of runbooks) with one fast, local-first workbench. No account, no telemetry, no cloud required.

![Setu in the Studio layout](docs/user/images/layout-studio.png)

> **Setu 0.2.2 is out**: it can now update itself, and it fixes two security advisories in a library Setu uses. Containers, host certificates and the Get started guide came with 0.2.0. [Download it](https://github.com/SanowerTamjit/setu/releases/latest) for macOS, Linux or Windows, and see [what's in it](CHANGELOG.md#022---2026-12-22).
>
> Setu is still pre-1.0: ready to try, not yet for production machines. All nine steps of Phase 2 (Public 1.0) are built, including the stable channel, in-app updates and the Get started guide; 1.0 waits on signed builds for macOS and Windows. Phase 3 (containers and Kubernetes) is under way. See [what's next](#whats-next).

## Install

**[Download the latest release](https://github.com/SanowerTamjit/setu/releases/latest)** (currently 0.2.2) and pick the file for your system. Files are named `Setu-<version>-<platform>.<ext>`.

| System | Download |
|---|---|
| Windows 10/11 (x64) | `.msi` or `-setup.exe` |
| macOS (Intel 10.13+; Apple silicon 11+) | `.dmg` |
| Linux x86_64 (Ubuntu 22.04, Debian 12, Fedora 36 or newer) | `.deb`, `.rpm` or `.AppImage` |

Want the very latest changes instead? The rolling [`nightly`](https://github.com/SanowerTamjit/setu/releases/tag/nightly) pre-release is rebuilt from `master` every night; it may be less stable than a release.

Each release also has the `setu` command-line tool (`setu-cli-…` archives), a `SHA256SUMS` file, build-provenance attestations and an SBOM, so you can check that a download is the one this repository built ([how](docs/developer/releasing.md)).

> **The macOS and Windows builds are not code-signed yet**, so your system warns you the first time you open Setu. This is expected until signed builds arrive with 1.0.
>
> - **macOS:** drag Setu to Applications, then right-click it and choose **Open**, then **Open** again. On macOS 15 and later, use **System Settings → Privacy & Security → Open Anyway**. For the CLI, run `xattr -d com.apple.quarantine setu` after unpacking.
> - **Windows:** SmartScreen shows "Windows protected your PC". Choose **More info → Run anyway**.
> - **Linux:** nothing extra. For the AppImage, `chmod +x` the file and run it.

## What Setu does today

Everything below is in the Community edition and stays free. Newer features sit behind a switch in **Settings → Features** while they settle (marked *beta* or *experimental*).

### Terminal

- A local terminal on first launch, with tabs for every detected shell (bash, zsh, fish, PowerShell, cmd, WSL), shell profiles, and tabs that move to their own window.
- Split panes, find in scrollback, a command palette (Ctrl+Shift+P), Default, Vim and Emacs keybindings, and tabs that come back after a restart.
- GPU-rendered terminal with font ligatures.
- Secrets in terminal output (cloud keys, tokens, passwords in URLs, private keys) are covered with a bar; copying still gives the real text.
- Paste guard: pasting several lines into a shell asks first.

### SSH, files and keys

- SSH with keys, ssh-agent, passwords, OpenSSH certificates, ProxyJump chains and **strict host-key checking** (a fingerprint prompt for new hosts, a hard stop on changed keys, host certificates from a `@cert-authority` you trust, and a refusal for any key marked `@revoked`).
- A dual-pane SFTP file browser: drag and drop, a transfer queue with pause, resume and retry, edit a remote file in your own editor, and a permissions editor.
- A key manager (Ed25519, ECDSA, RSA), YubiKey and other FIDO2 security keys, ssh-agent and a `known_hosts` manager.
- An encrypted local vault (Argon2id + XChaCha20-Poly1305) for passwords and passphrases, with auto-lock and an optional OS-keychain unlock.

### Hosts

- Saved hosts with folders and tags in a plain `hosts.toml`, a card view with search and filters, and a jump-host map.
- Import from `~/.ssh/config`, PuTTY, MobaXterm, Termius or CSV, and Ansible inventories. Passwords are never read.

### Ops tools

- **Tunnels** *(beta)*: saved local (`-L`), remote (`-R`) and SOCKS (`-D`) forwards, started with one click, with live connection counts and reconnect after a drop.
- **Network tools** *(beta)*: port check, TLS certificate check, DNS lookup, ping and Wake-on-LAN, run from your computer or through a saved host.
- **Monitoring** *(beta)*: live CPU, memory, network and disk for up to 24 Linux hosts, per-process, per-core and per-disk details, alerts with desktop notifications, and nothing installed on the server.
- **Server management** *(beta)*: systemd services with their logs, Docker or Podman containers with their logs, grouped by Compose project with live CPU and memory, images with a careful clean-up, an optional shell inside a container (experimental, off by default), the Kubernetes clusters the host can reach (workloads, pods, logs, events; restart, scale, delete a pod and port-forward are experimental, off by default), processes, what fills the disks, and which SSH keys may log in (`authorized_keys`). Every change shows the exact command and asks first.
- **Problems** *(beta)*: one list of failed services, full disks, pending restarts, clock drift, monitoring alerts and failed workflows across your hosts, with snoozing.
- **Workflows and the task board** *(beta)*: a visual builder for jobs that run commands on many servers, with approvals, failure branches, a live run view and run history, plus a To do / Doing / Done board.
- **Work memory** *(beta, off until you turn it on)*: Setu notices work you repeat and suggests workflows and snippets. Secrets are masked and nothing leaves your device.

### Packs and the assistant

- **Snippets and packs**: a first-launch role picker with a built-in system administrator pack. Packs are data only, never run, and can be **signed** (`.setupack`): Setu remembers the publisher and refuses a later version signed by anyone else.
- **`setu://install` links** *(experimental)*: a web page can offer a signed pack; Setu downloads it over HTTPS and shows what it adds before you install it.
- **Assistant** *(experimental, off by default)*: ask about an error, a log or a command, answered by a model you choose (Ollama or LM Studio locally, or an OpenAI-compatible or Anthropic API with your own key). Secrets and host names are removed before anything is sent, you see exactly what is sent, and suggested commands are typed for you, never run.

### Look and feel

- Two layouts, **Classic** and **Studio**, and seven themes (Dark, Light, High contrast, Ember, Sandstone, Ocean, Paper).
- Powerlevel10k, Oh My Zsh, Starship and Oh My Posh prompts look right with any font (the icons are built in), and you can import colour schemes from other terminals.

### Updates

- **Settings → Updates** *(beta)* checks for a new stable release and installs it when you say so. Every update is signed, and Setu checks the signature against a key built into the app before installing. Automatic daily checks are off until you turn them on. See [updates](docs/user/updates.md).

### Command line

The `setu` CLI shares Setu's core: `setu doctor` checks your SSH setup (key permissions, agent, config, `known_hosts`) and suggests fixes, plus `setu hosts`, `setu hosts import`, `setu pack` and `setu paths`. See [the command line](docs/user/cli.md).

## User guide

The **[user guide](docs/user/README.md)** covers every feature with screenshots. Good places to start:

- [Getting started](docs/user/getting-started.md): install, connect to a server and copy a file in a few minutes.
- [Connecting with SSH](docs/user/ssh.md), [Saved hosts](docs/user/hosts.md) and [Files](docs/user/files.md).
- [Tunnels](docs/user/tunnels.md), [Monitoring](docs/user/monitoring.md), [Server management](docs/user/server-management.md) and [Problems](docs/user/problems.md).
- [Keyboard shortcuts](docs/user/keyboard-shortcuts.md), [Settings and your files](docs/user/settings.md) and [Troubleshooting](docs/user/troubleshooting.md).
- [What's new](CHANGELOG.md).

## Building and contributing

Contributions are welcome. Read **[CONTRIBUTING.md](CONTRIBUTING.md)** first, and look for issues labelled `good first issue`. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

Setu is a Rust core (`crates/`) with a Tauri 2 desktop app (`apps/desktop`) whose UI is plain TypeScript with xterm.js. The **[developer guide](docs/developer/README.md)** explains the [build](docs/developer/setup.md), the [architecture](docs/developer/architecture.md), [testing](docs/developer/testing.md), [feature flags](docs/developer/feature-flags.md) and [releases](docs/developer/releasing.md).

You need Rust (stable, 1.89 or newer), Node.js `^22.12.0 || ^24.0.0 || >=26.0.0` with pnpm, [`just`](https://github.com/casey/just), and on Linux `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev`.

```sh
just setup            # install UI packages and build the UI (do this first)
just app              # run the desktop app
just quick            # format check, UI typecheck and unit tests (seconds)
just check            # everything CI runs
just install-hooks    # pre-commit and sign-off hooks

cargo install --path crates/setu-cli   # the `setu` command
```

The short version of the rules: small pull requests on `master`, commits signed off (`git commit -s`), tests with every change, a `CHANGELOG.md` line and updated docs for anything users see, and new features behind a flag. Setu holds people's server credentials, so every change is checked against the [security checklist](CLAUDE.md#security-checklist-check-every-change-against-it).

Found a security problem? Please do not open a public issue; follow [SECURITY.md](SECURITY.md).

### Repository layout

```
apps/desktop/src          TypeScript UI (no framework), xterm.js
apps/desktop/src-tauri    Tauri commands: the only bridge between the UI and Rust
crates/                   Rust core: setu-core, setu-pty, setu-ssh, setu-hosts, setu-vault,
                          setu-net, setu-monitor, setu-server, setu-health, setu-workflow,
                          setu-memory, setu-assist, setu-pack, setu-cli
docs/                     User guide, developer guide, ADRs and security docs
scripts/                  Release and git-hook scripts
```

## What's next

Setu is built in phases, each closing with a gate ([ROADMAP.md](ROADMAP.md) has the detail).

| Phase | Name | State |
|---|---|---|
| P1 | MVP: terminal, SSH, SFTP, vault, host list | Done |
| **P2** | **Public 1.0** | **All 9 steps built; 1.0 waits on signed builds** |
| P3 | Containers and Kubernetes, fleet workflows, databases, sync, cloud inventory | In progress: 4 of 9 steps built (containers in 0.2.0, Kubernetes in the release after 0.2.2); step 5 (workflows with schedules, variables and fleet runs) next |
| P4 | Enterprise governance (separate edition) | Early access; the self-hosted web gateway is built in the Enterprise repository (off by default) |

**Next, to reach 1.0:**

- **Signed builds** for macOS and Windows (Apple notarization and Windows Authenticode), so the first-launch warnings go away. Both wait on certificates.
- Features graduating from beta to on-by-default once they have had some use.

The 1.0 gate: a stable, signed release on macOS, Linux and Windows, with tunnels, monitoring and server management usable without reading the docs.

**Phase 3** is under way, [step by step](ROADMAP.md#phase-3-containers-kubernetes-and-reach): containers over SSH (Docker and Podman, with Compose groups, live stats, images and a container shell, built), Kubernetes through `kubectl` on a host you already reach (reading, changes and port-forward, built), workflows with schedules, variables and fleet-wide dry runs (next), database access through a tunnel, self-hosted sync, cloud inventory and more connection types. Later, from the [module plan](docs/README.md#modules-and-phases): a fuller ops editor and Git panel, network-device and security-operations workspaces, and more role packs.

Ideas and requests for later features are welcome as issues; they are labelled with their phase.

## Principles

- **Works on first launch.** No setup wizard, sensible defaults, a working terminal immediately.
- **Keep existing habits.** Reads your SSH config, keys and shells; nothing to migrate.
- **Local-first and plain files.** Settings, hosts and workflows are files you can keep in Git.
- **Security is the product.** Setu holds server credentials, so it verifies host keys strictly, encrypts secrets at rest, never logs them and never runs a command you did not ask for.
- **Open core, stable line.** Everything an individual needs is free and stays free. See [EDITIONS.md](EDITIONS.md).

## License

Setu Community is licensed under the [Apache License 2.0](LICENSE). "Setu" and the Setu logo are trademarks of the project; see [GOVERNANCE.md](GOVERNANCE.md#trademark).
