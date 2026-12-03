# Roadmap

Setu is built in five phases. Each phase closes with a **gate** that must pass before the next phase gets full effort. If a gate is missed, the phase is extended rather than the next one started early.

| Phase | Name | Gate |
| --- | --- | --- |
| P0 | Foundation | Repo, CI, community files, shell decision recorded |
| P1 | MVP (done) | A new user connects to a real host, opens tabs and uploads a file in under 2 minutes, on macOS, Linux and Windows |
| **P2** | **Public 1.0 (current: all nine steps built, 1.0 waits on signed builds)** | Stable releases, package format v1, tunnels, server management, basic monitoring, AI assistant (opt-in) |
| P3 | Enterprise beta | Containers/Kubernetes, cloud, role workspaces, agents (levels 0–2) |
| P4 | Enterprise GA | Governance features (Enterprise edition, separate repo) |

Setu is currently maintained part-time, so the dates are intentionally left out. Progress is tracked in pull requests and the milestone for each phase.

## Where things stand (December 2026)

- **Phase 1 (MVP) is done**, with more than its core scope (see [below](#also-delivered-in-p1)).
- **Phase 2 (Public 1.0): all nine steps are built and on `master`.** [Setu 0.1.0](https://github.com/SanowerTamjit/setu/releases/tag/v0.1.0), the first versioned release, came out on 1 December 2026 with steps 1 to 8; step 9 (stable channel and auto-update) landed the day after.
- **What 1.0 still needs** is listed in [The road to 1.0](#the-road-to-10): mostly signed builds, plus a short in-app guide for first launch.
- **Phase 3** is not planned in detail yet. The modules it covers are in [docs/README.md](docs/README.md#modules-and-phases).

## Phase 2: Public 1.0

Phase 2 turns the MVP into a 1.0 that people can run every day: the networking, server and monitoring tools ops people reach for next, an opt-in assistant, and stable releases. It was built in small pull requests, in this order, each behind a feature flag until it has had some use.

| # | Deliverable | Module | Status |
| --- | --- | --- | --- |
| 1 | Tunnel engine: local (`-L`), remote (`-R`) and dynamic SOCKS5 (`-D`) forwarding in `setu-ssh` | 5 | **Built** ([#38](https://github.com/SanowerTamjit/setu/pull/38)). Tested against a real `sshd` |
| 2 | Tunnels screen: saved tunnel profiles per host, start and stop, live connection counts, auto-reconnect | 5 | **Built** ([#38](https://github.com/SanowerTamjit/setu/pull/38)). Loopback only unless you choose otherwise |
| 3 | Network tools: ping, DNS lookup, port check, TLS certificate check, Wake-on-LAN | 5 | **Built** ([#39](https://github.com/SanowerTamjit/setu/pull/39), [#41](https://github.com/SanowerTamjit/setu/pull/41)). Run from this computer or through a host |
| 4 | Monitoring: agentless live CPU, memory, disk and network for an SSH session, with threshold alerts | 8 | **Built** ([#40](https://github.com/SanowerTamjit/setu/pull/40), [#42](https://github.com/SanowerTamjit/setu/pull/42)–[#44](https://github.com/SanowerTamjit/setu/pull/44)). Reads `/proc` and standard tools; nothing installed on the server. Also: per-process, per-core, per-interface and per-disk details, alerts with desktop notifications, and up to 24 hosts in one table |
| 5 | Server management: services (systemd) with logs, processes, disk usage, `authorized_keys` | 7 | **Built** ([#45](https://github.com/SanowerTamjit/setu/pull/45)–[#47](https://github.com/SanowerTamjit/setu/pull/47)). Every change shows the exact command and asks first |
| 6 | Problems and health panel: findings from checks across hosts in one list | 20 | **Built** ([#48](https://github.com/SanowerTamjit/setu/pull/48)). Built on monitoring and workflow checks; read-only check over SSH |
| 7 | AI assistant (opt-in, off by default, bring your own model) with secret redaction | 23 | **Built, experimental** ([#53](https://github.com/SanowerTamjit/setu/pull/53)). Never runs a command without you. Assistant view, local models (Ollama, LM Studio), OpenAI-compatible and Anthropic providers, scrubbing with a preview of what is sent, risk labels |
| 8 | Package format v1 and `setu://install` links for packs | 21, 24 | **Built** ([#55](https://github.com/SanowerTamjit/setu/pull/55), [#56](https://github.com/SanowerTamjit/setu/pull/56)). Data only, signed: signed packages (`.setupack`), publisher pinning, `setu pack`, `setu://install` links (experimental) |
| 9 | Stable release channel and auto-update | — | **Built, waiting on the signing key** ([#62](https://github.com/SanowerTamjit/setu/pull/62)). Versioned releases since 0.1.0; Settings → Updates (automatic checks off unless you turn them on), signed update packages checked against a key built into the app, `latest.json` on each release. Updates switch on once the release signing key is set up |

The P2 gate: a stable, signed 1.0 on macOS, Linux and Windows, with tunnels, monitoring and server management usable without reading the docs.

### Also delivered in P2 so far

- A **project website** with downloads, a video tour, a try-it terminal and the full user and developer guides ([#63](https://github.com/SanowerTamjit/setu/pull/63)–[#68](https://github.com/SanowerTamjit/setu/pull/68)).
- Versioned releases with installers, the `setu` CLI, `SHA256SUMS`, provenance attestations and an SBOM, next to the rolling nightly.

### The road to 1.0

| Item | State |
| --- | --- |
| A short **Get started** guide inside the app, so a first-time user finds tunnels, monitoring and server management without reading the docs | In progress |
| **macOS:** Apple Developer ID signing and notarization | Waiting on the certificate |
| **Windows:** Authenticode code signing | Waiting on the certificate |
| **Update signing key** set up for releases, so Settings → Updates can install new versions | Waiting on the key |
| Features graduating from beta to on by default once they have had some use | Ongoing |
| The 1.0 release on the stable channel | After the items above |

## Phase 1: MVP

The MVP is deliberately small: **terminal, SSH, SFTP, vault and host list.** Anything else waits.

### Core scope (must ship for the P1 gate)

| # | Deliverable | Module | Notes |
| --- | --- | --- | --- |
| 1 | Foundation: community files, Cargo/pnpm monorepo, CI on 3 OSes | — | Done |
| 2 | `setu-pty`: local shells via `portable-pty` (bash, zsh, fish, PowerShell, cmd, WSL detection) | 2 | Rust, tested headless |
| 3 | Desktop shell: Tauri 2 app, xterm.js (WebGL) terminal, tabs, opens a local shell on first launch | 1 | See ADR 0002 |
| 4 | `setu-ssh`: SSH via `russh`: keys, agent, password, ProxyJump, strict `known_hosts` verification | 3 | Integration tests against a containerised `sshd` |
| 5 | Host inventory: hosts file (TOML), folders and tags, import from `~/.ssh/config` | 6 | Plain file, Git-friendly |
| 6 | `setu-vault`: encrypted local vault, Argon2id + XChaCha20-Poly1305, auto-lock, OS keychain option | 13 | Security review before merge |
| 7 | Files: dual-pane SFTP browser, upload/download queue | 4 | Built on `russh-sftp` |
| 8 | `setu` CLI with `setu doctor` (key permissions, ssh-agent, config checks) | 9, 24 | Same core as the app |
| 9 | Release pipeline: nightly builds for macOS, Linux, Windows | — | Done, with checksums, provenance and an SBOM. OS code signing (notarization, Authenticode) moved to the 1.0 gate |

### Stretch scope (P1 if time allows, otherwise early P2)

These are tagged P1 in the plan but are not required for the gate:

- Split panes, scrollback search, session restore, themes, command palette.
- Workspace shell with a basic editor (syntax highlighting, remote file edit).
- Basic Git panel (status, diff, commit).
- Import from PuTTY, MobaXterm, Termius, Tabby, Windows Terminal, Ansible inventory.
- Role picker with the system-administrator pack; install a package from a local file.

### Also delivered in P1

- GPU-rendered terminal with ligatures, resumable transfer queue (pause, resume, retry), editing a remote file in a local editor, a remote permissions editor, and YubiKey/FIDO2 SSH keys.
- Visual workflows (moved forward from module 9, automation): a canvas of steps that run commands on saved hosts in order or in parallel, with approvals, failure branches, a live run view and run history (`crates/setu-workflow`, `docs/user/workflows.md`). Scheduled runs, variables and fleet-wide jobs with dry-run stay in P2–P3.

### Explicitly not in P1

Tunnels GUI, RDP/VNC/serial/Mosh, monitoring, server management, sync, plugins/WASM, AI features, anything from the Enterprise edition. (Tunnels, monitoring, server management and the assistant are Phase 2, above.)

## Later phases

Phase 3 has not been planned step by step yet; that happens once 1.0 is out. From the module plan, it covers containers and Kubernetes, cloud integration, database access, more connection types (Mosh, Telnet, serial, RDP, VNC), self-hosted sync, role workspaces and agents, and workflows with schedules, variables and fleet-wide dry runs.

See [docs/README.md](docs/README.md) for the full module list and phase tags. Each module lands in the phase shown there; requests for later-phase features are welcome as issues and will be labelled with their phase.
