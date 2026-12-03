# Containers over SSH (Phase 3, step 1): design

## Intent

People who look after servers now run much of their software in containers. Today they leave Setu for a terminal to see why a container stopped, read its logs or restart it. Step 1 brings the everyday part of that into the Server view, with the same care as services: agentless, through the saved host's login, read first, every change shown and asked.

## Goals

- A **Containers** tab in the Server view, for Docker or Podman on the selected saved host (whichever the server has; Docker first when both are there).
- The list: name, image, state (running, exited, paused, restarting, created, dead), health when the image has a health check, status text, ports, filters (all, running, stopped, unhealthy) and a search box.
- One container's status: id, image, state, started and finished times, exit code, restart count and policy, Compose project and service, networks and mounts.
- Its newest log lines (50 to 5000), stdout and stderr together, with timestamps.
- Start, stop and restart, each showing the exact command and asking first; stop and restart warn when the container belongs to a Compose project.
- `Use sudo` works as for services (`sudo -n` only).

## Non-goals (later steps)

Compose project grouping and actions, live stats, a shell inside a container, images and clean-up, removing containers, Kubernetes.

## Anti-goals

- Never read a container's environment (`Config.Env`) or command line: both often hold passwords. The list and status commands use fixed `--format` templates that name only the fields above.
- Nothing typed by the window reaches a shell: the runtime is one of two fixed words, a container is an id or a name checked against Docker's own name rule, line counts are clamped.
- Nothing installed on the server, nothing sent anywhere but that server.

## Approaches considered

1. **Tab in the Server view, commands over the existing kept SSH connection (chosen).** Reuses host picker, sudo, kept connections, the two-step change (`*_command` then the action), policy check and audit (`server.change`, `CommandOrigin::Server { tool: "containers" }`). Enterprise gets access rules, signed policy and audit with no new hooks.
2. A separate Containers view in the side navigation. More room later (Kubernetes could sit beside it), but duplicates the host picker and session handling now. Can be split out later if the tab grows.
3. Talk to the Docker API through a tunnelled socket. Richer data, but needs an HTTP client for the socket, exposes the full API (root-equivalent) to Setu, and does not cover Podman as simply. Rejected.

## How

- `crates/setu-server/src/containers.rs`: `Runtime` (docker, podman), `check_container`, `LIST_COMMAND` (detects the runtime, lists with a tab-separated template), `parse_list`, `details_command` / `parse_details` (`inspect --type container` with a key=value-per-line template, free-text fields last), `logs_command`, `ContainerAction` (start, stop, restart), `action_command`, `action_result` with plain hints (daemon permission, no such container, sudo).
- `apps/desktop/src-tauri/src/server.rs`: `server_containers`, `server_container_details`, `server_container_logs`, `server_container_command`, `server_container_action` (policy, audit through the existing `change`).
- UI: `server-containers.ts` (the pane) and `containers-model.ts` (pure: state, filters, counts, facts, actions, confirm text) with Vitest tests. Flag `containers` (beta, on by default in nightly like other new features; hides the tab when off).
- Docs: `docs/user/server-management.md` gets a Containers section; `docs/developer/ipc-commands.md`, `docs/security/threat-model.md`, `docs/developer/feature-flags.md`, CHANGELOG.

## Calls made without the owner (say so in the PR)

- Tab in the Server view rather than a new navigation item.
- Docker preferred over Podman when a server has both.
- No remove action in step 1.
