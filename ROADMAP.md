# Roadmap

Setu is built in five phases. Each phase closes with a **gate** that must pass before the next phase gets full effort. If a gate is missed, the phase is extended rather than the next one started early.

| Phase | Name | Gate |
| --- | --- | --- |
| P0 | Foundation | Repo, CI, community files, shell decision recorded |
| P1 | MVP (done) | A new user connects to a real host, opens tabs and uploads a file in under 2 minutes, on macOS, Linux and Windows |
| **P2** | **Public 1.0 (current: all nine steps built, 1.0 waits on signed builds)** | Stable releases, package format v1, tunnels, server management, basic monitoring, AI assistant (opt-in) |
| **P3** | **Containers, Kubernetes and reach (in progress: steps 1 to 4 of 9 built, step 5 next)** | Containers and Kubernetes usable day to day without the docs, one fleet-wide workflow with a dry run, every step also under Enterprise's rules |
| P4 | Enterprise GA (early access now) | Governance features generally available (Enterprise edition, separate repo) |

Setu is currently maintained part-time, so the dates are intentionally left out. Progress is tracked in pull requests and the milestone for each phase.

## Where things stand (December 2026)

- **Phase 1 (MVP) is done**, with more than its core scope (see [below](#also-delivered-in-p1)).
- **Phase 2 (Public 1.0): all nine steps are built and on `master`.** [Setu 0.1.0](https://github.com/SanowerTamjit/setu/releases/tag/v0.1.0), the first versioned release, came out on 1 December 2026 with steps 1 to 8; step 9 (stable channel and auto-update) landed the day after. [Setu 0.2.0](https://github.com/SanowerTamjit/setu/releases/tag/v0.2.0) followed on 6 December 2026 with step 9, the Get started guide and Phase 3 steps 1 and 2 (containers); it could not update itself, because the update signing key was not set up. [Setu 0.2.2](https://github.com/SanowerTamjit/setu/releases/tag/v0.2.2) (22 December 2026) carries the key, so it and every later version can.
- **What 1.0 still needs** is listed in [The road to 1.0](#the-road-to-10): signed builds for macOS and Windows.
- **Phase 3 is in progress** ([below](#phase-3-containers-kubernetes-and-reach)): four of nine steps are built. Steps 1 and 2 are in Setu 0.2.0 and later: containers over SSH ([#74](https://github.com/SanowerTamjit/setu/pull/74)), then Compose groups, live stats, images and a shell inside a container ([#75](https://github.com/SanowerTamjit/setu/pull/75)-[#79](https://github.com/SanowerTamjit/setu/pull/79)). Step 3, Kubernetes read-only, ([#102](https://github.com/SanowerTamjit/setu/pull/102)) and step 4, Kubernetes changes and port-forward ([#108](https://github.com/SanowerTamjit/setu/pull/108)), come with the release after 0.2.2. **Step 5, workflows with schedules, variables and fleet runs, is next.**
- **SSH certificates and revoked keys** ([#81](https://github.com/SanowerTamjit/setu/pull/81)): login with an OpenSSH user certificate, host certificates from a `@cert-authority` line in `known_hosts`, and `@revoked` keys refused. The same PR adds a small UI transport layer and a web build check, the public groundwork for Setu Enterprise's self-hosted web gateway; the desktop app works as before.
- **Web gateway**: the self-hosted web gateway for Setu Enterprise is now built, in the private Enterprise repository and off by default. This repository carries only its public groundwork: the transport layer, the web build, and a UI that writes no HTML strings, so it can be served under a strict Content-Security-Policy with Trusted Types. The desktop app is unchanged.

## Phase 3: containers, Kubernetes and reach

Phase 3 takes Setu from single servers to what runs on them: containers, then Kubernetes, then the fleet-wide automation, data and sync that teams ask for next. It starts while 1.0 waits on signing certificates, because none of it touches the 1.0 gate.

The same principles hold as in Phase 2:

- **Agentless and local-first.** Setu works through the SSH logins you already have and the tools already on the server (`docker`, `podman`, `kubectl`). Nothing is installed on servers, and nothing contacts a Setu service.
- **Read first, change with consent.** Each area ships read-only first. Every change shows the exact command, asks, goes through the command policy and lands in the audit trail.
- **Untrusted output.** Everything a server, container or cluster sends back is cleaned and capped before it is shown, and never run.
- **Small steps.** Each step is one to three pull requests that fit a part-time week or two, behind a feature flag until it has had some use. Each also reaches Setu Enterprise (access rules, signed policy, audit) in a matching pull request.

| # | Deliverable | Module | Status |
| --- | --- | --- | --- |
| 1 | **Containers over SSH**: a Containers tab in the Server view for Docker or Podman on a saved host: list, status, logs, start, stop and restart | 10 | **Built**, in 0.2.0 ([#74](https://github.com/SanowerTamjit/setu/pull/74)). Beta flag `containers`; never reads a container's environment or command line |
| 2 | Containers, more: Compose projects grouped together, live CPU and memory per container, a shell inside a container in a terminal tab, images with a careful clean-up | 10 | **Built**, in 0.2.0 ([#75](https://github.com/SanowerTamjit/setu/pull/75), [#78](https://github.com/SanowerTamjit/setu/pull/78), [#79](https://github.com/SanowerTamjit/setu/pull/79)): Compose grouping, live CPU and memory, images with a careful clean-up, and a shell inside a container (experimental flag `containerShell`, off by default) ([design and threat model](docs/superpowers/specs/2026-12-03-containers-more-design.md)) |
| 3 | **Kubernetes, read-only**: `kubectl` on a saved host (or a bastion) over SSH: namespaces, workloads, pods, logs and events, with no cluster credentials copied to this computer | 10 | **Built**, in the release after 0.2.2 ([#102](https://github.com/SanowerTamjit/setu/pull/102)). Beta flag `kubernetes`; never reads Secrets or a container's environment ([design and threat model](docs/superpowers/specs/2026-12-23-kubernetes-read-only-design.md)) |
| 4 | **Kubernetes changes**: restart a rollout, scale, delete a pod, and a port-forward as a tunnel, each shown and asked first | 10, 5 | **Built**, in the release after 0.2.2 ([#108](https://github.com/SanowerTamjit/setu/pull/108)). Experimental flag `kubernetesChanges`, off by default ([design and threat model](docs/superpowers/specs/2026-12-27-kubernetes-changes-design.md)) |
| 5 | Workflows, grown up: schedules on this computer, variables, and fleet-wide runs with a dry run first | 9 | **Next** |
| 6 | Database access through a tunnel: connect to PostgreSQL or MySQL through a saved host, browse tables, read-only queries by default (a pack) | 12 | Planned |
| 7 | Self-hosted sync: hosts, snippets and workflows encrypted on this computer and synced through a folder or Git remote you own; no Setu cloud | 14 | Planned |
| 8 | Cloud inventory: hosts from AWS, Google Cloud and Azure inventories (exported files first, read-only APIs with vault-held keys after a design review) | 11 | Planned |
| 9 | More connection types: Mosh and serial first, then Telnet; RDP and VNC are researched, not promised | 2, 3 | Planned |

Role workspaces and assistant agents (levels 0 to 2) follow once the steps above have settled; they need their own design because agents act on their own.

The P3 gate: containers and Kubernetes usable day to day without the docs, at least one fleet-wide workflow with a dry run, and Enterprise covering every Phase 3 change with access rules, signed policy and audit.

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
| 9 | Stable release channel and auto-update | — | **Built** ([#62](https://github.com/SanowerTamjit/setu/pull/62)). Versioned releases since 0.1.0 (latest 0.2.2); Settings → Updates (automatic checks off unless you turn them on), signed update packages checked against a key built into the app, `latest.json` on each release. The update key is set up since 0.2.2 ([#98](https://github.com/SanowerTamjit/setu/pull/98)) |

The P2 gate: a stable, signed 1.0 on macOS, Linux and Windows, with tunnels, monitoring and server management usable without reading the docs.

### Also delivered in P2

- A **project website** with downloads, a video tour, a try-it terminal and the full user and developer guides ([#63](https://github.com/SanowerTamjit/setu/pull/63)–[#68](https://github.com/SanowerTamjit/setu/pull/68)).
- Versioned releases with installers, the `setu` CLI, `SHA256SUMS`, provenance attestations and an SBOM, next to the rolling nightly.

### The road to 1.0

| Item | State |
| --- | --- |
| A short **Get started** guide inside the app, so a first-time user finds tunnels, monitoring and server management without reading the docs | **Built** ([#70](https://github.com/SanowerTamjit/setu/pull/70)) |
| **macOS:** Apple Developer ID signing and notarization | Waiting on the certificate |
| **Windows:** Authenticode code signing | Waiting on the certificate |
| **Update signing key** set up for releases, so Settings → Updates can install new versions | **Done** in 0.2.2 ([#98](https://github.com/SanowerTamjit/setu/pull/98)) |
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
- Visual workflows (moved forward from module 9, automation): a canvas of steps that run commands on saved hosts in order or in parallel, with approvals, failure branches, a live run view and run history (`crates/setu-workflow`, `docs/user/workflows.md`). Scheduled runs, variables and fleet-wide jobs with a dry run are Phase 3, step 5.

### Explicitly not in P1

Tunnels GUI, RDP/VNC/serial/Mosh, monitoring, server management, sync, plugins/WASM, AI features, anything from the Enterprise edition. (Tunnels, monitoring, server management and the assistant are Phase 2, above.)

## Later phases

Phase 4 (Enterprise GA) covers the governance features of the Enterprise edition, in its own repository. That edition ([free vs paid](EDITIONS.md)) is in early access today; Phase 4 is when it becomes generally available.

See [docs/README.md](docs/README.md) for the full module list and phase tags. Each module lands in the phase shown there; requests for later-phase features are welcome as issues and will be labelled with their phase.
