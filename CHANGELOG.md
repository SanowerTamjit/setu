# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Kubernetes, read-only** (beta). A new **Kubernetes** tab in the Server view shows the clusters a saved host can reach with `kubectl` or k3s: workloads and how many pods are ready, pods with their containers, logs (also from before the last restart) and events. Cluster credentials stay on that host, and Setu never reads Secrets, ConfigMaps or a container's environment. It is read-only unless you turn on the next item. See `docs/user/server-management.md`.
- **Kubernetes changes and port-forward** (experimental, off by default: Settings → Features). Restart or scale a workload, delete a pod, and open a pod's port on this computer, all from the Kubernetes tab. Each shows the exact `kubectl` command and asks first; scaling is refused if the number of pods changed since you looked, and nothing is ever force-deleted. A port-forward is saved with your other tunnels: it starts, stops and reconnects from the Tunnels view, and only this computer can use it. An older Setu cannot read a tunnels file that holds one; it says so and leaves the file alone. See `docs/user/server-management.md` and `docs/user/tunnels.md`.

### Security

- Updated `zbus`, the library Setu talks to the Linux desktop with, to 5.19.1 and 6.9.0. Before, one message from another program on the same computer could cut Setu off from the keychain and notifications until it was restarted (RUSTSEC-2026-0724). Nothing leaked, and macOS and Windows are not affected.
- Updated the SSH library (russh 0.67). Session keys are renewed during a long connection, and the server's own key is now compared with the one you trusted each time; a server that shows a different one is disconnected. Before, it was checked only when connecting. The same key exchanges are offered as before.
- Updated `field-offset`, used by the Linux window toolkit, to 0.3.8: its author withdrew the older versions, and the new one fixes memory-safety mistakes in them.

## [0.2.2] - 2026-12-22

Setu can now update itself, and the libraries it is built on have their security updates. Everything else works as before, and your hosts, settings and vault are kept as they are.

There is no 0.2.1 release: its build was stopped before publishing, because the update check found the wrong file in place of the Linux AppImage. No one could download it.

Before upgrading: 0.2.0 cannot update itself, so download this version from the [Releases page](https://github.com/SanowerTamjit/setu/releases) and install it over the old one. It is the last time you need to: this version has the update key built in, so Settings → Updates can install the versions after it. The macOS and Windows downloads are still not code-signed, so the first launch shows a warning; `docs/developer/releasing.md` says how to open them.

### Security

- Updated `serde_json`, the library Setu reads and writes JSON with, to 1.0.157. The version in 0.2.0 had two security advisories (RUSTSEC-2026-0649 and RUSTSEC-2026-0650). `serde` moved to 1.0.230 with it, because the previous version had been withdrawn by its authors.
- The UI no longer writes HTML strings into the page anywhere (`innerHTML`), and a test now keeps it that way. Before, it did so only for Setu's own fixed icons and menus, never for text from a server; this is an extra safeguard. It also lets the web build run under a strict Content-Security-Policy with Trusted Types (`require-trusted-types-for 'script'`), the groundwork for Setu Enterprise's self-hosted web gateway.

### Added

- **Setu can now update itself.** Settings → **Updates** (or **Check for updates** in the command palette) finds and installs versions newer than this one. Every update must be signed with Setu's update key, which is built into this version; one that is not, or was made for another version, is refused. Setu still checks only when you ask, or once a day if you turn that on. See `docs/user/updates.md`.

### Changed

- Updated the SSH library (russh 0.66 and ssh-key 0.7). The same ciphers and key exchanges are enabled as before, and logging in with a certificate still uses the strongest RSA signature the server accepts (SHA-512 or SHA-256, never SHA-1).
- New SSH keys with a passphrase are protected with twice as many bcrypt-pbkdf rounds as before (32 instead of 16), still with AES-256. Keys you already have keep working, and OpenSSH reads the new ones.
- The shell menu and the file-type icons in the Files tab are built differently inside. They look and work exactly as before.

### Fixed

- Opening the SSH connection dialog no longer leaves an unhandled error behind when the vault status cannot be read.
- The release build can no longer pick up a packaging tool in place of the Linux AppImage, and stops if two files would get the same name.

## [0.2.0] - 2026-12-06

Containers, images and a shell inside a container; host certificates and stricter handling of revoked host keys; a Get started guide; the assistant beside the terminal; a clearer side navigation; and the documentation on the website.

Before upgrading: Settings → Updates is in this release, but it cannot install updates yet, because the update signing key is not set up. Get the next version from the [Releases page](https://github.com/SanowerTamjit/setu/releases) as you did this one; the release after the key is set up can update itself. The macOS and Windows downloads are still not code-signed, so the first launch shows a warning; `docs/developer/releasing.md` says how to open them.

### Security

- A server key listed on a `@revoked` line in `known_hosts` is now always refused, even when it was trusted before or the server shows it as a plain key instead of a certificate, and the trust prompt can no longer save it. The warning says the key was revoked on purpose instead of suggesting you remove the line. Host certificates that carry critical options are refused, as OpenSSH does.

### Added

- **Host certificates** (`@cert-authority`): Setu now trusts a server whose host certificate is signed by a CA listed in `known_hosts`, for the hosts the line covers, after checking the signature, that it is a host certificate, that it has not expired and that it names the host. A `@revoked` line for the CA or the server's key refuses the connection with a "host key is revoked" warning. For a CA that is not listed, the server's own key is shown for you to check; nothing is ever accepted automatically.
- **Log in with an OpenSSH certificate** (for developers building on `setu-ssh`): `Auth::Certificate` signs in with a user certificate and its private key held in memory only, so a service can use a short-lived key and a certificate from a CA the server trusts instead of a long-lived key file. Setu itself does not yet offer it in the app.
- **A shell inside a container** (experimental, off by default): turn on **Shell inside a container** in Settings → Features, and running containers in the Containers tab get **Open shell** (with `sh`, `bash` or `ash`). Setu shows the exact command (`docker exec -it -- web sh`), warns that you'll often be root inside the container, asks every time, and then opens a terminal tab inside the container. It is off by default because a shell inside a container can change or break what it serves.
- **Images, with a careful clean-up**: the Server view has an **Images** tab next to Containers. See every Docker or Podman image on the host, its size, and which containers (running or stopped) use it. **Remove image** is offered only for an image no container uses, and **Remove dangling images** removes only untagged images left over from builds. Setu shows the exact command and asks first, never forces a removal, and never prunes tagged images, volumes or networks.
- **Containers grouped by Compose project, with live CPU and memory**: in the Server view's Containers tab, containers from one Docker Compose project are listed together under the project's name, with how many are running and stopped (click the name to fold it away). Running containers show their CPU and memory, refreshed every 5 seconds while the tab is on screen, and the open container shows its memory against its limit. Reading them changes nothing on the server.
- **Containers** (beta): the Server view has a **Containers** tab for Docker or Podman on a saved host. See which containers are running, which stopped or are unhealthy, open one for its image, ports, exit code, restarts, Compose project, networks and mounts, read its newest log lines, and start, stop or restart it. Like every server change, Setu shows the exact command and asks first. It uses the `docker` or `podman` command already on the server, installs nothing, and never reads a container's environment or command line. You can turn it off in Settings → Features.
- **Assistant beside the terminal** (experimental, with the assistant turned on): press **Ctrl+Shift+A** or click **✦ Assistant** in the status bar to keep the assistant open next to your terminal. It reads the terminal you are looking at ("Use output from db-1"), and **Insert** types a suggested command into it without running it. Drag its edge to resize it; Setu remembers whether it was open.
- **Get started guide**: the Hosts screen now starts with a short checklist for someone new to Setu: save a host, connect, browse its files, forward a port, watch its CPU and memory, check its services and run a health check. Each step has a button that takes you there and ticks itself off when you have done it. Hide it when you are done; **Show the get started guide** in the command palette brings it back. You can turn it off in Settings → Features.
- **Updates (stable channel)**: Settings → **Updates** checks for a new Setu release and installs it when you press **Download and install**. Every update is signed by Setu's release workflow, and your copy checks that signature (and the version it was made for) before installing anything, so it works the same on macOS and Windows before those builds are code-signed. Setu checks only when you ask, or once a day if you turn that on; when a version is out, the status bar shows it. Linux `.deb`/`.rpm` updates ask for your password through your system (pkexec), never through Setu. Nightly builds do not update themselves. **Not active in 0.2.0:** the update signing key is not set up yet, so 0.2.0 says it cannot check for updates; install the next release by hand once, and it will update itself from then on.
- A project website with the features, downloads for every system, and a page about Setu Enterprise. It is published from the repository to GitHub Pages.
- The website has a one-minute video of the real app, a try-it terminal you can play with in the browser, and a step-by-step tour of what you can do with Setu.
- A redesigned website: the app in motion in the hero, live feature cards, missions in the try-it terminal, a tour that plays on its own, a search box (Ctrl+K or ⌘K), and new Enterprise and Download pages that work on phones and in light and dark.
- A new video tour on the website: sharper, in five chapters, with the app framed and the camera zooming in on each step.
- The website's try-it terminal and tour work better: the next mission is highlighted and can be clicked, the terminal no longer jumps around, the tour has back, next and pause buttons, every job fits on screen, screenshots are no longer cropped and open full size, and the step numbers draw correctly.
- The documentation is now part of the website, instead of links to files on GitHub: the user guide, the developer guide and the security docs, with a sidebar, search across every page (Ctrl+K or ⌘K), "On this page", copy buttons on code, screenshots that open full size, previous and next links, and a menu on phones. It is made from the same files in the repository, so it is always up to date.

### Changed

- **A clearer side navigation in both layouts.** The row of unnamed icons on the left is now a navigation with names, grouped into **Operate** (Monitoring, Servers, Problems, Workflows), **Tools** (Tunnels, Network tools, Assistant) and **Library** (SSH keys, Snippets, Vault), with Commands, the layout switch and Settings at the bottom. **Hide names** folds it to icons and each layout remembers your choice. The arrow keys move through it. In Studio it replaces the row of view buttons in the title bar, which ran out of room and lost its names in smaller windows, so the search box has space again.
- The roadmap, the README and the website now show where Setu stands: all nine Phase 2 steps and the first-launch guide are built, 1.0 waits on signed builds and the update signing key, and Phase 3 (containers, Kubernetes, fleet workflows, databases, sync and cloud inventory) is planned step by step.

### Fixed

- The assistant labelled `journalctl --vacuum-time` (and `--vacuum-size`, `--rotate`), `dmesg --clear` and `visudo` as **Only reads**. They delete or change logs and the sudo rules, so they are now labelled **Makes changes**.

## [0.1.0] - 2026-12-01

The first versioned release. Everything Setu does so far is listed here; earlier builds were nightly snapshots only.

Upgrading from a nightly built before 1 December 2026: this version opens vaults made by any earlier build, but once you save an assistant API key in the vault, those older nightlies can no longer open it. Go back to an older nightly only before saving an API key.

The macOS and Windows downloads are not code-signed yet, so the first launch shows a warning; `docs/developer/releasing.md` says how to open them.

### Security

- Updated the curve25519-dalek library used for SSH keys to 5.1.0, which fixes a wrong-result bug (RUSTSEC-2026-0620) in a fast code path for some newer processors.
- Host names that could not be real addresses (with spaces, commas or `*`, `?`, `!`, `|`, `@`, `[`, `]`, `#`) are refused when importing, connecting and trusting a host key. Before, a crafted name in an imported file could make "trust this host" add a key trusted for every host.
- Only a host key that a server actually presented can be trusted from the trust prompt.
- On Windows, file names from a server like `C:name` or `name:stream` are refused, so a download cannot land outside the chosen folder.
- Files edited in a local editor are copied to a private per-user folder (`$XDG_RUNTIME_DIR` or `~/.cache/setu/edit` on Linux) instead of the shared `/tmp`, and with no editor set, file types that would run instead of open (`.bat`, `.exe`, `.desktop`, `.command`, …) are refused.
- Pack snippets must be one line, so picking one can never run a command before you press Enter.
- Nightly releases now include their signed build-provenance attestation (`setu-<version>.intoto.jsonl`), so a download can be verified offline.
- Release builds: GitHub Actions pinned to commit SHAs, signing secrets never given to pull-request builds, an SBOM with every nightly, and daily dependency advisory checks. See `docs/security/phase1-review.md`.

### Added

- **Versioned releases**: each version (starting with this one) is published on the Releases page with installers for macOS, Linux and Windows, the `setu` CLI, and the same `SHA256SUMS`, provenance attestations and SBOM as the nightlies. Its notes are this changelog's section for that version.
- **Pack install links** (experimental, off by default): a web page can offer a signed pack with a `setu://install` link. Setu downloads it over HTTPS, refuses it unless it is signed, and shows who signed it and what it adds before you press Install. `setu pack link` makes the link. See `docs/user/packs.md`.
- **Signed packs**: install a pack signed by its publisher (`.setupack`). Setu checks the signature first, shows who signed it, and remembers that publisher, so a later version signed by anyone else, or not signed at all, is refused, the way SSH remembers a server's key. Settings → Packs marks each pack Signed or Unsigned and warns before an unsigned or older version is installed. `setu pack keygen`, `setu pack sign` and `setu pack verify` let you publish your own. See `docs/user/packs.md`.
- **Assistant** (experimental, off by default): ask about an error, a log or a command and get an answer from a model you choose: Ollama or LM Studio on your own computer, or an OpenAI-compatible or Anthropic API with your own key, kept in the vault for that address only. **Use terminal output** attaches the selection or the last lines of the active terminal. Secrets, private keys and (unless you turn it off) host names and IP addresses are removed before anything is sent, and **Preview what is sent** shows exactly what goes. Suggested commands are labelled *Only reads*, *Makes changes* or *Dangerous*; **Insert** types one into the terminal without pressing Enter, and nothing is ever run for you. Turn it on in Settings → Features or Settings → Assistant. See `docs/user/assistant.md`.
- **Problems**: one list of what needs attention across your saved hosts: failed services, disks or inodes filling up, a restart needed after updates and clocks out of sync, found by a read-only check of each host, together with Monitoring alerts and workflows whose last run failed. Filter by severity, host or words, open what each problem is about in one click, and snooze the ones you already know about. The rail shows how many errors and warnings there are. See `docs/user/problems.md`.
- **Server management**: see a Linux server's systemd services (running, failed, stopped), open one to see its status and newest logs, and start, stop, restart, reload it or choose whether it starts at boot. Every change shows the exact command and asks first; **Use sudo** works where sudo needs no password, because Setu never types one into it. Stopping the service you log in with warns you first. See `docs/user/server-management.md`.
- **Server processes and disks**: in the Server view, see a server's processes (busiest or biggest first) and stop one, gently or at once, after seeing the exact command; see how full each disk is and find the folders that fill it.
- **Server keys**: in the Server view, see which SSH keys may log in to a server (`authorized_keys`), with fingerprints you can compare with `ssh-keygen -l`; add a public key or remove one after confirming. Setu checks a pasted key first, clears a private key pasted by mistake, keeps every other line as written, and swaps the new file in only after reading it back, so a dropped connection never leaves a broken file.
- **Monitoring**: watch servers' CPU, memory, network traffic and disks live, with a two-minute history and alerts when a reading passes the limits you set. Setu reads Linux's own figures over SSH, so nothing is installed on the server. See `docs/user/monitoring.md`.
- **Monitoring many hosts**: watch up to 24 hosts, start them all with **Watch all**, see them in one table with a health colour for each, and choose hosts that Setu starts watching each time it opens.
- **Monitoring alerts that reach you**: an alert only once a reading has stayed over its limit for a while you choose (2 minutes by default), so short spikes stay quiet; a desktop notification when an alert starts and when it clears; and a chart of CPU and memory over the last hour.
- **Monitoring details**: a watched host's busiest processes (CPU and memory), a bar for each CPU core, traffic on each network interface, and read and write speed for each disk.
- **Network tools**: check a port (with timings, even where ping is blocked), see a server's TLS certificate (trusted or not and why, when it expires, the whole chain), look up a name, ping a host and wake a computer with Wake-on-LAN. Run a check from your computer or through a saved host, to see a server's network the way the server does. See `docs/user/network-tools.md`.
- **Tunnels**: save SSH port forwards and start them with one click: a local port that reaches a database or admin page inside a server's network (like `ssh -L`), a SOCKS proxy for browsing through a host (like `ssh -D`), or a port on the server that reaches your computer (like `ssh -R`). Each tunnel shows whether it is running and how many connections it carries, can start when Setu opens, and reconnects by itself when the connection drops. Tunnels listen only on your own computer unless you choose otherwise. See `docs/user/tunnels.md`.
- Documentation: a **user guide** (`docs/user/`: getting started, every feature, keyboard shortcuts, settings and files, troubleshooting, with screenshots) and a **developer guide** (`docs/developer/`: building, architecture, IPC commands, testing, how-to recipes and how to keep the docs current). Start at `docs/README.md`.
- Extension points for builds of Setu that add their own hooks: an audit trail (SSH logins, file copies, finished workflow runs, refused commands), a command policy checked before each workflow step runs on a host, an access policy checked before every SSH login, a session recorder for SSH terminals (the terminal always says when a session is recorded, and keystrokes are never given to it), and a settings page of their own that can open a sign-in page in your browser. The open-source app ships with none, so nothing changes for you. See `docs/developer/extending.md`.
- **Prompt themes from other terminals**: Powerlevel10k, Oh My Zsh, Starship and Oh My Posh prompts now look right in Setu with any font. The Nerd Font icons and Powerline arrows are built in (no patched font to install), character widths follow Unicode 11 like zsh and bash so right-hand prompts and emoji line up, and SSH sessions ask the server for 24-bit colour. Settings → **Prompts** imports colour schemes from iTerm2 (`.itermcolors`), Windows Terminal (a scheme or a whole `settings.json`), Alacritty (`.toml`), base16/base24 (`.yaml`), kitty, Ghostty and Xresources, shows which prompt tools this computer already uses with lines to copy for the rest, and the palette's **Prompt check** draws every kind of glyph in a terminal. Turn it off in Settings → Features. See `docs/user/appearance.md`.
- **Work memory**: Setu can remember the commands you run (only on this device, off until you turn it on) and suggest automating work you repeat: the same commands in the same order become a workflow draft, one command run on several servers becomes a workflow for all of them (or their shared tag), and long commands you keep typing become snippets in the palette. Nothing typed at a password prompt is kept and secrets in commands are masked. Pause, delete single commands or wipe it at any time; **Copy summary** gives a Markdown summary of your routine work for a teammate or an AI assistant. Find it in Workflows → Memory; turn it off in Settings → Features. See `docs/user/work-memory.md`.
- Two more themes for the app and the terminal: **Ocean** (deep blue-green with a teal accent) and **Paper** (warm off-white with an amber accent), in the Classic and Studio layouts.
- Two new themes, Ember (warm charcoal with an amber accent) and Sandstone (soft paper tones with a teal accent), each with its own terminal palette and Studio skin. Pick them in Settings → Appearance or from the palette (`Theme`).
- **Workflows**: a visual builder for the jobs you run on servers. Draw steps that run a command on saved hosts (by name or `tag:`), wait for your approval, or pause; link them to run on success, on failure or always, and unlinked steps run at the same time. Run it to see each step light up, approve from the canvas, stop it, and read every host's output; past runs stay in history. Starts from templates (health check, rolling restart with approval, database backup). Workflows are TOML files you can keep in Git. Works in the Classic and Studio layouts; turn it off in Settings → Features. See `docs/user/workflows.md`.
- **Task board**: a **Board** tab in Workflows with To do, Doing and Done columns for ops work. Cards hold notes, a priority, a due date, the hosts they are about and the workflow that does the job, showing its last run; drag them between columns or move them with Alt+arrow keys. Saved to `board.toml` as you go. See `docs/user/workflows.md`.
- A second window layout, **Studio**, with a futuristic look (glass panels, neon edges, HUD-style labels), next to the current one (now called **Classic**): open sessions listed on the left with their connection state, a search box for hosts, commands and snippets in a new title bar, and a header over the terminal with Files, split, find and new-window buttons. Pick it in Settings → Appearance → **Layout**, from the command palette, or with the layout button; switching keeps your sessions running. See `docs/user/appearance.md`.
- Settings → **Features**: turn newer features (security keys, remote edit, paste guard) off or on. See `docs/developer/feature-flags.md`.
- Paste guard: pasting several lines into a shell that would run each line at once shows them and asks first.
- GPU-rendered terminal (WebGL) with font ligatures: a Renderer setting (Automatic, GPU, DOM), a Font setting, and ligatures on by default for fonts that have them; the status bar shows which renderer is in use. See `docs/user/appearance.md`.
- Files: **Pause**, **Resume** and **Retry** copies (one or all). Each file is written as `name.setu-part` and renamed when complete; resuming continues from the byte where it stopped, like `rsync --partial`. See `docs/user/files.md`.
- Files: edit a remote file in your own editor (**Edit** or F4). Every save is written back in place, keeping owner and permissions, and a save is refused if the server's copy changed meanwhile. See `docs/user/files.md`.
- Files: a permissions editor for remote items: read, write and execute for owner, group and others, the special bits, octal mode, user and group, optionally for everything inside a folder, with the matching `chmod`/`chown` shown. See `docs/user/files.md`.
- YubiKey and other FIDO2 security keys: make `ed25519-sk` and `ecdsa-sk` keys (optionally stored on the device or requiring the PIN each time), load keys stored on the device, and sign in with them through ssh-agent. See `docs/user/ssh-keys.md`.
- Hosts view: every saved host as a card with name, address, jump host, folder, tags and how many panes are open, grouped by folder, with search, tag filters, one-click Connect and Files, and keyboard control (Enter connects, E or F2 edits, arrow keys move). Open it from the rail or with "Go to hosts" in the palette. See `docs/user/hosts.md`.
- Command palette (Ctrl+Shift+P): one fuzzy search over commands, saved hosts, shells and profiles, open tabs, themes, keybinding profiles and snippets, with recent commands first and shortcuts shown. See `docs/user/terminal.md`.
- Themes: Dark, Light and High contrast for the whole app and the terminal, plus the terminal font size, in a new Settings dialog (Ctrl+,). Preferences are saved in `settings.json`.
- Keybinding profiles: Default, Vim (Ctrl+Space prefix, h j k l between panes) and Emacs (Ctrl+X 2, 3, o, 0; Alt+X for commands), with the pending prefix shown in the status bar. See `docs/user/terminal.md`.
- Tabs in their own window: drag a tab out of the window, or press Ctrl+Shift+N, and it moves to a new window with its running shells and scrollback.
- Shell profiles: a detected shell (including a WSL distro) with its own starting folder, arguments and environment variables, and a choice of shell for new tabs, in Settings → Shells.
- SSH key manager: lists keys in `~/.ssh` with fingerprint, passphrase and agent state; makes Ed25519, ECDSA or RSA keys (mode 0600, never overwriting); copies public keys; adds keys to ssh-agent. See `docs/user/ssh-keys.md`.
- Known hosts manager: lists, filters and forgets `known_hosts` entries, keeping `known_hosts.old`. See `docs/user/ssh-keys.md`.
- Secrets in terminal output are covered with a bar (cloud keys, tokens, JWTs, passwords in URLs and assignments, private key blocks), also in `less` and `vim`; copying still gives the real text. On by default. See `docs/user/terminal.md`.
- Copy and paste in the terminal with Ctrl+Shift+C and Ctrl+Shift+V.
- Host import from PuTTY (`.reg` export), MobaXterm (`.mxtsessions`), Termius or any CSV, and Ansible inventories (INI and YAML), keeping folders; passwords are never read. A jump-host map shows which hosts are reached through which bastions. See `docs/user/hosts.md`.
- Roles and packs: a first-launch role picker turns on the built-in system administrator pack of 25 snippets; snippets are typed into the terminal from the palette, never run. Settings → Packs installs a pack from a local `.json` file after showing what it asks for. See `docs/user/packs.md`.
- Tabs come back after a restart: Setu reopens your tabs with their splits, divider positions and focused pane. Local panes start a fresh shell; SSH panes wait for Enter, then reconnect without the dialog unless a password, passphrase or host-key check needs you, and split SSH panes log in once. Saved in `session.json` (no secrets; mode 0600 on Unix), which `setu paths` now lists. See `docs/user/terminal.md`.
- Split panes: split a terminal tab side by side (Ctrl+Shift+D) or stacked (Ctrl+Alt+Shift+D), as often as you like; drag the dividers to resize, move focus with Alt+Arrow keys, and close a pane with Ctrl+Shift+W. Splitting an SSH pane opens another shell over the same connection, with no new login. See `docs/user/terminal.md`.
- Find in a terminal's scrollback (Ctrl+Shift+F): matches highlighted as you type, a match counter, next and previous, and match case, whole word and regular expression options. See `docs/user/terminal.md`.
- Vault: **Unlock automatically on this computer** keeps the vault key in the macOS Keychain, Windows Credential Manager or the Linux Secret Service, so the vault opens at start-up and after the idle timeout without the master password. Off by default; **Lock now** still requires the password, and turning it off deletes the stored key. See `docs/user/vault.md`.
- Nightly builds: a scheduled workflow builds the desktop app (`.dmg`, `.msi`, `-setup.exe`, `.AppImage`, `.deb`, `.rpm`) and the `setu` CLI for macOS (universal), Windows and Linux, and publishes them as the rolling `nightly` pre-release with `SHA256SUMS` and GitHub build-provenance attestations. macOS signing and notarization and Windows Authenticode switch on when their secrets are added; until then macOS builds are ad-hoc signed. See `docs/developer/releasing.md`.
- `setu` command line (`setu-cli`): `setu doctor` checks private-key permissions and passphrases, ssh-agent and the keys it holds, `~/.ssh/config` permissions and missing `IdentityFile`s, `known_hosts`, and Setu's saved hosts and vault file, with a fix for each problem (`--json` for scripts; exit code 1 when something blocks SSH). `setu hosts` lists and searches saved hosts, and `setu hosts import` previews or saves hosts from `~/.ssh/config`. See `docs/user/cli.md`.
- Files tabs (SFTP): two panes, your computer and an SSH host, with upload and download by button or drag and drop, folder copies, a transfer queue with progress, speed and cancel, and new folder, rename and delete on the host. Opens from an SSH tab (Ctrl+Shift+E) or from a host's ⇅ button, reusing that connection. See `docs/user/files.md`.
- Encrypted vault (`setu-vault`): saves SSH passwords and key passphrases under a master password (Argon2id + XChaCha20-Poly1305), locks itself after 15 minutes idle, and fills them in when you connect, so saved hosts connect without asking. "Save in vault" in the connect dialog, a vault indicator in the status bar, and a vault dialog to remove secrets, lock, or change the master password. See `docs/user/vault.md`.
- Saved hosts (`setu-hosts`): a hosts sidebar with folders, tags and search; double-click (or Enter) to connect; add, edit and delete hosts. Hosts are stored in a plain `hosts.toml` without secrets (see `docs/user/hosts.md`). **Import** brings in hosts from `~/.ssh/config`, following `Include` and OpenSSH's matching rules. Ctrl+Shift+H shows the sidebar and focuses search.
- SSH connections accept a ProxyJump chain (`a,b`), and an empty user means your local user name, as in OpenSSH.
- SSH connections (`setu-ssh`, built on russh): strict host-key checking against `~/.ssh/known_hosts` with a fingerprint trust prompt and a hard stop on changed keys; ssh-agent, default `~/.ssh` keys, key files with passphrase, and password auth; ProxyJump through a bastion; interactive shells with resize. The desktop app adds a "New SSH connection" dialog (Ctrl+Shift+O) and SSH tabs.
- Desktop app (Tauri 2 + xterm.js): opens your default shell on first launch, terminal tabs for any detected shell (shell picker), close/switch tabs with Ctrl+Shift+T, Ctrl+Shift+W and Ctrl+Tab, resizing that follows the window, and a status bar with shell and size.
- `setu-pty`: detects local shells (bash, zsh, fish, sh, PowerShell, Windows PowerShell, cmd and WSL distros) and runs them in a pseudo-terminal with input, output streaming, resize and exit status.
- Project foundation: community files, Cargo workspace with `setu-core`, CI on macOS, Linux and Windows, and the first architecture decision records.

### Changed

- Turning a view on or off in Settings → Features (Workflows, Tunnels, Monitoring, the assistant…) now shows or hides it at once, without restarting Setu. In the Studio layout, the title bar makes room on narrower windows: the shortcut hint goes first, then the names of views other than the current one (their icons stay, with the name on hover).
- Development: unit tests for the desktop UI (Vitest, run in CI), a `justfile` with one command for each everyday task (`just check` runs everything CI runs), and git hooks (`just install-hooks`) that refuse commits with private keys or tokens, unformatted Rust, failing UI tests or a missing sign-off.
- A more restrained look: the Dark and Light themes now use neutral graphite and white surfaces with a blue accent instead of amber, and host cards, avatars, tags and buttons are quieter (one neutral avatar style, Connect as a secondary button, flat cards, smaller corners). High contrast is unchanged.
- A new look: a side rail for Hosts, Terminals, Keys, Snippets and the Vault; a slimmer host sidebar; rounded tabs; and one dialog layout (spacing, type sizes, a close button in the corner) for every dialog, built on shared design tokens across the Dark, Light and High contrast themes.
- The hosts sidebar's **Import** now offers PuTTY, MobaXterm, CSV and Ansible as well as `~/.ssh/config`.
- Files (SFTP) opens with Ctrl+Shift+E instead of Ctrl+Shift+F, which is now find, as in most terminals.
- Minimum supported Rust version is now 1.89 (needed by russh 0.65, which fixes RUSTSEC-2026-0495).
- The desktop app picks the terminal renderer itself (GPU on Windows and macOS, DOM on Linux, where WebGL showed new output one frame late under WebKitGTK); Settings → Terminal → **Renderer** can force either.
- The Files tab's server-side buttons are now icons (Edit, Permissions, New folder, Rename, Delete) with tooltips.

[Unreleased]: https://github.com/SanowerTamjit/setu/compare/v0.2.2...HEAD
[0.2.2]: https://github.com/SanowerTamjit/setu/compare/v0.2.0...v0.2.2
[0.2.0]: https://github.com/SanowerTamjit/setu/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/SanowerTamjit/setu/releases/tag/v0.1.0
