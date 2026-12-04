# Containers, more (Phase 3 step 2): design

Date: 2026-12-03. Builds on step 1 (`2026-12-03-containers-design.md`, PR #74).

## Why

Step 1 lets people see containers on a saved host, read logs and start, stop or restart one. Step 2 finishes the everyday Docker loop so people don't drop back to a terminal for it: see a Compose app as one thing, see which container is eating CPU or memory, get a shell inside a container, and clean up old images without fear of deleting something in use.

The owner's standing rule is **security first** (2026-12-03). Two parts of this step can change a server or hand out wide access (the container shell and image removal), so each gets a threat model below and a security review before its PR opens.

## Goals

1. **Compose grouping:** containers that belong to a Compose project are listed under that project, with a count of running and stopped containers per project. Containers outside a project stay in their own group.
2. **Live CPU and memory:** CPU %, memory used / limit and memory % per running container, read every 5 seconds while the Containers tab is showing, paused when it isn't.
3. **Container shell:** "Open shell" on a running container opens a terminal tab running `docker exec -it <container> <shell>` over the existing SSH connection.
4. **Images:** a list of images (repository, tag, short id, size, created, and which containers use each), a way to remove one image that no container uses, and "Remove dangling images" (untagged layers left behind by builds).

## Non-goals

- No pulling, building, pushing or tagging images (pulls fetch code from the internet onto a server; that's a different, bigger decision).
- No `docker compose up/down/pull`, no editing Compose files, no acting on a whole project at once. Grouping is view-only in this step.
- No `docker system prune`, no `image prune -a`, no volume or network removal, no `--force` anywhere.
- No Docker API over a forwarded socket (`docker -H ssh://`), no installing anything on the server.
- No reading container environment, command line or `inspect` fields beyond what step 1 already reads.

## Anti-goals (a failure even if it works)

- A removal that takes out an image a container still uses.
- A shell opening without the person seeing the exact command and saying yes.
- Any secret (env values, sudo password) reaching a log, an error, an audit record or the screen without the person typing it.
- An Enterprise user getting a container shell or removing an image that their organization's signed policy forbids, or doing it without an audit record.

## Approaches

**Container shell** (the only part with real alternatives):

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | New SSH channel with a PTY that runs one fixed command, `docker exec -it <name> <shell>`, through the same terminal plumbing as SSH tabs | Exact command is known before it runs, so it can be shown, policy-checked and audited; Enterprise session recording applies for free. Needs one small new function in `setu-ssh` (`open_exec_pty`), so the code owner reviews it |
| B | Open a normal SSH shell and type `docker exec …` into it | Fragile (prompt, aliases, shell state), and what actually runs can't be checked or audited. Rejected |
| C | Forward the Docker socket and talk to the API | Hands the local machine root-equivalent control of the server's daemon for as long as it's open. Rejected |

Images, stats and grouping have one sensible way each: fixed `docker` commands with fixed `--format` templates, like step 1.

## Design

### Pull requests (one topic each, each with a matching Enterprise PR)

1. **2a: Compose grouping + live stats** (read-only, lowest risk).
2. **2b: Images + careful clean-up.**
3. **2c: Container shell** (touches `crates/setu-ssh`: flagged for code-owner review).

### 2a. Compose grouping and stats

- `LIST_FORMAT` gains `{{.Label "com.docker.compose.project"}}` and `{{.Label "com.docker.compose.service"}}`. Podman's `podman-compose` sets the same labels. Label text is untrusted: trimmed, capped at 128 characters and control characters stripped (`plain_text`).
- UI groups rows by project (a small header row with the name and "3 running · 1 stopped"), collapsible, remembered per host in memory only. Search and the filter chips work across groups.
- Stats: `<runtime> stats --no-stream --format '{{.ID}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}'` (Podman takes the same template). Output is parsed into numbers; anything that doesn't parse is dropped, not shown raw. Capped at 1000 rows and 256 KiB.
- Polling: every 5 s only while the Containers tab is visible and the window is focused; stops on host change. One request in flight at a time.

### 2b. Images

- List: `<runtime> images --no-trunc --format '{{.ID}}\t{{.Repository}}\t{{.Tag}}\t{{.Size}}\t{{.CreatedAt}}'`, plus the container list Setu already has (its image ids come from a second fixed `ps -a --format '{{.ImageID}}'` read) to mark images **in use**. Capped at 1000 images.
- Remove one image: offered only when no container (running or stopped) uses it. Command: `<runtime> image rm <sha256 id>` — by full id, never by name, never `-f`. Rust re-checks the id is `sha256:` + 64 hex (or 64 hex), and Docker itself refuses to remove an image a container uses without `-f`, so there are two locks.
- Remove dangling images: `<runtime> image prune -f` (the `-f` only skips Docker's own y/N prompt; without `-a` it removes only untagged, unreferenced layers). Setu shows the count and total size it found first.
- Both go through `change()` with tool `"images"`: confirm dialog with the exact command, Enterprise policy check, audit `server.change`.

### 2c. Container shell

- `setu-ssh`: `SshClient::open_exec_pty(command, size, on_output, on_exit)`: same as `open_shell`, but `channel.exec(command)` after `request_pty` instead of `request_shell`. The command string is built only by `setu-server`.
- `setu-server::containers::shell_command(runtime, name, shell, sudo)`: shell from a fixed list `["sh", "bash", "ash"]` (default `sh`, which every image with a shell has); the name passes `check_container`. Result: `docker exec -it -- <name> sh` (with `sudo -n` in front when **Use sudo** is on, like every other server command, so Setu never types a password into sudo).
- Tauri `server_container_shell(host, runtime, name, shell, sudo, cols, rows)`: on a connection of its own (kept server connections close after 5 idle minutes, which would end the shell); access check, policy check (`CommandOrigin::Server { tool: "containers" }`), audit `server.change` with the command (never output), then opens a terminal tab through the same path as SSH tabs (`start_recording` applies, so Enterprise session recording covers it).
- UI: "Open shell" button on a running container → confirm dialog with the exact command and a warning ("You'll be inside the container as its default user, often root. Anything you type runs there.") → new terminal tab titled `<container> on <host>`.

### Threat model (all three parts)

| Threat | Where | Closed by |
|---|---|---|
| Command injection through a container name, image id or shell | 2b, 2c | Names pass `check_container` (no shell metacharacters); image ids must be hex; shell from a fixed list; `--` before the name; commands only built in Rust |
| Server output faking a field (labels with tabs/newlines, crafted image names) | 2a, 2b | Fixed templates; one record per line; fields counted and capped; control characters stripped; numbers parsed, never shown raw |
| Secrets in env or command lines | all | Never read: no `Config.Env`, `Cmd`, `Args`; `stats` and `images` templates name only the shown fields |
| Removing something in use | 2b | Remove offered only for unused images, by full id, never `-f`; Docker refuses in-use removal; no `-a`, no system/volume prune |
| A shell opening by accident | 2c | Running containers only; confirm dialog with the exact command every time |
| Wide access from the shell (often root inside the container) | 2c | Same SSH user and sudo rule as everything else; nothing beyond what `docker exec` on the server already allows; Enterprise policy can deny `*docker exec*` per host; session recording in Enterprise |
| Terminal escape sequences from the container | 2c | Same xterm.js handling as SSH tabs (no new terminal features) |
| sudo password exposure | 2c | `sudo -n` as everywhere else: sudo never asks, Setu never types a password |
| Resource use from polling | 2a | 5 s interval, visible tab only, one in flight, output capped |
| Enterprise bypass | all | Every change and the shell go through `change()` / the same policy + audit call; reads go through the access check like step 1 |

### Enterprise (matching PRs)

- Pin bump to each OSS merge.
- Policy tests: `docker exec` and `docker image rm` / `image prune` are checked like service changes (deny rule blocks, audit records `command.blocked`).
- Audit: `server.change` with the command; the shell also records the session when recording is on.
- Docs: `docs/policy.md` examples (`deny *docker exec* on prod-*`, `deny *image prune*`), `docs/audit.md`.

## Calls made by Claude (owner can change)

- Shell default `sh`, with a picker for `bash`/`ash`.
- Grouping view-only; no project-wide actions.
- Container shell ships behind its own flag `containerShell`, **off by default** while it's beta (security first): people turn it on in Settings → Features. **Owner confirmed 2026-12-03.** Stats and images follow the existing `containers` flag.

## Left to the builder

Exact UI spacing, the stats column layout, how a group header looks in each theme, and the error wording (follow step 1's `explain`).
