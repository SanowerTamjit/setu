# Containers: Compose grouping and live stats (2a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Group containers by Compose project and show live CPU and memory for running containers, read-only.

**Architecture:** `setu-server::containers` gains two label columns in the list template and a new `stats_command` / `parse_stats`; a Tauri command `server_container_stats` runs it; the UI groups rows (pure functions in `containers-model.ts`) and polls stats every 5 s while the pane is on screen.

**Tech Stack:** Rust (setu-server, Tauri 2), TypeScript (no framework), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-containers-more-design.md` (section 2a).

## Global Constraints

- Read-only: no new command changes anything on the server; no policy check needed, the access check (`sessions.run`) still applies.
- Never read `Config.Env`, `Cmd`, `Args` or `Path`; templates name only shown fields.
- Label text: `field(s, 128)` (control characters stripped, one line, capped).
- Stats: at most 1000 rows, output capped at 256 KiB; numbers that don't parse drop the row.
- Polling: 5 s, only while the pane is in the document and the page is visible; one request in flight; stops on host change.
- Behind the existing `containers` flag. CHANGELOG, user guide, IPC doc and threat model updated.

## Review Focus

- A label holding a tab or newline must not shift the other columns or hide the row → test in Task 1.
- Podman stats units are decimal (`MB`, `GB`), Docker's binary (`MiB`, `GiB`) → test in Task 2.
- `--` or empty values in stats (a container that just stopped prints `--`) → row dropped, no error (Task 2).
- Stats ids are short (12 hex) and must match the full id by prefix (Task 3).
- Switching host or tab while a stats read is in flight must not paint old numbers (Task 4, gen check).

---

### Task 1: Compose labels in the list

**Files:** Modify `crates/setu-server/src/containers.rs` (`LIST_FORMAT`, `list_command`, `Container`, `parse_list`, tests).

**Interfaces:** Produces `Container { …, project: Option<String>, service: Option<String> }` (serde camelCase).

- [ ] Test `compose_labels_are_read`: a row with project `shop` and service `web` gives `project == Some("shop")`, `service == Some("web")`; an empty label gives `None`; a project label of 300 chars is cut to 128; a label `"a\tb"` in the last column keeps the row (service becomes `"a b"` or the row is still listed with the right name/image).
- [ ] Run `cargo test -p setu-server containers` → fails.
- [ ] Docker template adds `{{"\t"}}{{.Label "com.docker.compose.project"}}{{"\t"}}{{.Label "com.docker.compose.service"}}`; Podman template uses `{{index .Labels "com.docker.compose.project"}}` (the shell picks the template by `$r`). Parse with `splitn(9, '\t')`, require 9 parts, fold tabs in the last part. Update `row()` helper and existing tests.
- [ ] Tests pass; `commands_are_exact` and `secrets_are_never_read` still pass.
- [ ] Commit `server: read Compose project and service labels`.

### Task 2: Stats command and parser

**Files:** Modify `crates/setu-server/src/containers.rs`.

**Interfaces:** Produces `stats_command(runtime: Runtime, use_sudo: bool) -> String`, `parse_stats(output: &str, use_sudo: bool) -> Result<ContainerStats, String>`, `ContainerStats { stats: Vec<ContainerStat>, truncated: bool }`, `ContainerStat { id: String, cpu: f64, mem_used: u64, mem_limit: u64, mem_percent: f64 }`, `MAX_STATS_OUTPUT = 256 * 1024`.

- [ ] Tests `stats_are_read` (Docker `0.15%`, `12.5MiB / 1.944GiB`, `0.63%` → 13107200, 2087354106 approx, Podman `12.5MB / 2.08GB` decimal), `stats_rows_that_do_not_parse_are_dropped` (`--`, missing fields, a non-hex id), `stats_are_capped` (1001 rows → 1000, truncated), `stats_command_is_exact` (`docker stats --no-stream --format '…'`, `sudo -n ` prefix with sudo), and daemon-permission text gives the `explain` hint as an error.
- [ ] Run → fails.
- [ ] Implement; id must be 12–64 hex; percents clamp to ≥ 0; units B, kB/KB/KiB, MB/MiB, GB/GiB, TB/TiB.
- [ ] Tests pass. Commit `server: read container CPU and memory`.

### Task 3: Tauri command + IPC + model

**Files:** `apps/desktop/src-tauri/src/server.rs` (+ register in `lib.rs`), `apps/desktop/src/ipc.ts`, `apps/desktop/src/containers-model.ts`, `apps/desktop/test/containers-model.test.ts`.

**Interfaces:** Tauri `server_container_stats(host: String, runtime: String, sudo: bool) -> ContainerStats` (saved host, `Runtime::parse`, `sessions.run`, `READ_TIMEOUT`). TS: `serverContainerStats(host, runtime, sudo)`, `ContainerStat`, `groupContainers(list: Container[]): ContainerGroup[]` with `ContainerGroup { project: string | null; containers: Container[]; running: number; stopped: number }` (projects A–Z, `null` group last), `statFor(id: string, stats: ContainerStat[]): ContainerStat | null` (prefix match), `formatBytes(n: number): string` (`"512 B"`, `"12.5 MiB"`, `"1.9 GiB"`), `statText(s): string` (`"3% · 120 MiB"`).

- [ ] Vitest: grouping order and counts; `statFor` prefix match and no match; `formatBytes` values above.
- [ ] Run `pnpm --filter @setu/desktop test` → fails; implement; passes.
- [ ] `cargo check -p setu-desktop` (or the crate's name) compiles. Commit `desktop: container stats command and grouping model`.

### Task 4: Pane

**Files:** `apps/desktop/src/server-containers.ts`, CSS where `.srv-row` lives.

- [ ] List renders a header row per group (`project` or "Other containers", "N running · M stopped", a toggle button with `aria-expanded`); collapsed groups remembered in a `Set` for this host. When no container has a project, no headers.
- [ ] Running rows show `statText` on the right under the state; detail facts add `CPU` and `Memory` (`120 MiB of 1.9 GiB (6%)`).
- [ ] Polling: `setInterval` 5 s started in `load`, cleared in `reset`; a tick skips when `!this.root.isConnected || document.visibilityState !== "visible"` or a read is in flight; result ignored if `gen` changed. First read right after the list loads.
- [ ] `pnpm --filter @setu/desktop typecheck && test` pass. Commit `desktop: group containers by Compose project and show live stats`.

### Task 5: Docs, verify, screenshots

- [ ] CHANGELOG (Added), `docs/user/server-management.md` (Containers: groups, CPU/memory), `docs/developer/ipc-commands.md` (`server_container_stats`), `docs/security/threat-model.md` (stats command, read-only), ROADMAP step 2 "In progress".
- [ ] `just quick`, `cargo clippy -p setu-server -p <desktop crate> -- -D warnings`, `cargo test -p setu-server`.
- [ ] Real app against Docker over SSH with a Compose project: screenshots in three themes to `/mnt/project-files/setu/screenshots/phase3-containers-2a/`.
- [ ] `/security-review`, then PR.
