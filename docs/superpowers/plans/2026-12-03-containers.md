# Containers over SSH Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Containers tab in the Server view: Docker or Podman containers on a saved host, their status and logs, and start, stop, restart with the exact command shown first.

**Architecture:** Fixed commands built in `setu-server::containers` from checked inputs; Tauri commands in `server.rs` reuse the kept SSH connection, the policy check and the audit record of the other Server tabs; a pane in the UI with its logic in a pure model file.

**Tech Stack:** Rust (setu-server, Tauri 2), TypeScript (no framework), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-containers-design.md`

## Global Constraints

- No new dependency.
- Never read `Config.Env`, `Config.Cmd`, `Args` or `Path` of a container.
- `sudo` only as `sudo -n`.
- Log lines clamped to 50..5000; most containers listed: 1000.
- Flag id `containers`, stage beta, default on, since `0.2.0`.
- Audit: `AuditAction::ServerChange`, origin `CommandOrigin::Server { tool: "containers" }`.

## Review Focus

- A server with neither docker nor podman: a plain message, not an empty list.
- Docker present but the user cannot reach the daemon socket: hint to turn on Use sudo or join the docker group.
- A container name with shell characters arriving from the window (`web; reboot`): refused before any command is built.
- Escapes and control characters in names, images, status and logs: removed.
- A container removed between listing and acting (`No such container`): a plain hint.

---

### Task 1: `setu-server::containers`

**Files:** Create `crates/setu-server/src/containers.rs`; modify `crates/setu-server/src/lib.rs` (add `pub mod containers;`).

**Produces:** `Runtime::{Docker, Podman}` with `parse(&str)`, `binary()`; `check_container(&str) -> Result<&str, String>`; `LIST_COMMAND`, `parse_list(&str) -> Result<ContainerList, String>` (`ContainerList { runtime: Option<String>, containers: Vec<Container>, truncated }`, `Container { id, name, image, state, status, health, ports, created }`); `details_command(Runtime, &str, bool)`, `parse_details(&str, &str) -> Result<ContainerDetails, String>`; `logs_command(Runtime, &str, u32, bool)`; `ContainerAction::{Start, Stop, Restart}` with `parse`, `verb`; `action_command(ContainerAction, Runtime, &str, bool)`; `action_result(String, &str, Option<u32>, bool) -> ActionResult`; `explain(&str, bool) -> Option<String>`.

- [ ] Tests: list parsing (docker and podman sample output, `@@none`, permission denied text → Err with "sudo" hint, cap at 1000, escapes stripped, health from status "(healthy)", "(unhealthy)", "(health: starting)"); `check_container` accepts `web`, `my_app-1.x`, 12- and 64-char hex ids, refuses `""`, `-x`, `web; reboot`, `a b`, `$(id)`, 200-char names; exact commands (`docker stop web`, `sudo -n podman restart web`, logs `docker logs --tail 200 --timestamps web 2>&1`, lines clamped); details parse picks first occurrence of each key and keeps mounts/labels last; no command contains `Env`.
- [ ] Run `cargo test -p setu-server containers` → fail, implement, pass, commit.

### Task 2: Tauri commands

**Files:** `apps/desktop/src-tauri/src/server.rs`, `apps/desktop/src-tauri/src/lib.rs`.

**Produces:** `server_containers(host) -> ContainerList`, `server_container_details(host, runtime, container, sudo)`, `server_container_logs(host, runtime, container, lines, sudo) -> ServiceLogs`, `server_container_command(action, runtime, container, sudo) -> String`, `server_container_action(host, action, runtime, container, sudo) -> ActionResult` through `change(..., "containers", ...)` with a result builder argument.

- [ ] `cargo clippy -p setu-desktop` clean; commit.

### Task 3: UI

**Files:** Create `apps/desktop/src/containers-model.ts`, `apps/desktop/src/server-containers.ts`, `apps/desktop/test/containers-model.test.ts`; modify `ipc.ts`, `server-view.ts` (tab `containers` when flag on), `features.ts`, `styles.css` if needed.

**Produces (model):** `containerState(c)`, `filterContainers(list, query, filter)`, `containerCounts(list)`, `containerActions(c)`, `containerConfirm(action, c, host)`, `containerFacts(d)`.

- [ ] Vitest tests first for each model function; `pnpm --filter @setu/desktop test` pass; typecheck; commit.

### Task 4: Docs, screenshots, PR

- [ ] `docs/user/server-management.md` Containers section; `docs/developer/ipc-commands.md`; `docs/developer/feature-flags.md`; `docs/security/threat-model.md`; CHANGELOG Added.
- [ ] Real run: test sshd with docker on the host; screenshots in dark, light, high contrast.
- [ ] `just check` equivalent; commit; push; PR.
