# Feature flags

Setu ships newer features behind flags, so a feature that misbehaves on someone's system can be turned off in **Settings → Features** without waiting for a release, and features that are not ready can ship turned off.

## Stages

| Stage | Default | Meaning |
|---|---|---|
| `experimental` | off | Being built. May change or be removed. Turn it on to try it. |
| `beta` | on | Done, but tested on fewer systems. Tell us if it breaks. |
| `stable` | on | The flag stays for one release so people can still turn it off, then it is removed and the feature is always on. |

## Current flags

| Flag | Stage | What it controls |
|---|---|---|
| `securityKeys` | beta | Making keys on a YubiKey or other FIDO2 key, and loading keys stored on one, in the Keys view. |
| `remoteEdit` | beta | The Files tab's **Edit** button (F4): edit a remote file in a local editor. |
| `pasteGuard` | beta | Ask before pasting several lines into a shell without bracketed paste, where each line would run at once. |
| `workflows` | beta | The Workflows view: steps that run commands on saved hosts, with approvals, failure branches and run history, plus the task board. See `docs/user/workflows.md`. |
| `tunnels` | beta | The Tunnels view (side navigation, `Go to tunnels`). Tunnels marked *start when Setu opens* still start, since only people who saw the view can have made them. See `docs/user/tunnels.md`. |
| `networkTools` | beta | The Network tools view (side navigation, `Go to network tools`): port check, DNS lookup, ping and Wake-on-LAN. See `docs/user/network-tools.md`. |
| `serverManagement` | beta | The Server view (side navigation, `Go to server management`): systemd services with their status and logs, processes, disk usage and `authorized_keys`, and changes that show the exact command first. See `docs/user/server-management.md`. |
| `containerShell` | experimental (off) | **Open shell** on running containers: a terminal tab running `docker exec -it -- NAME sh` (or `bash`, `ash`). Off by default by the owner's choice, because a shell inside a container is often root there. See `docs/user/server-management.md#a-shell-inside-a-container`. |
| `containers` | beta | The Containers tab in the Server view: Docker or Podman containers over SSH, status, logs, start, stop and restart. See `docs/user/server-management.md#containers`. |
| `kubernetes` | beta | The Kubernetes tab in the Server view: workloads, pods, logs and events through the `kubectl` on a saved host. Read-only on its own. See `docs/user/server-management.md#kubernetes`. |
| `kubernetesChanges` | experimental (off) | Restart, scale, delete a pod and **Forward a port…** in the Kubernetes tab (needs `kubernetes`). Off by default because it changes a cluster. It hides buttons only: saved Kubernetes tunnels keep working in the Tunnels view. See `docs/user/server-management.md#changing-a-workload-and-forwarding-a-port`. |
| `packLinks` | experimental | `setu://install` links: when on, a link that reaches Setu downloads the signed pack it names (`pack_fetch`) and shows the install preview; when off, a note says links are off and nothing is downloaded. The OS registration of the `setu:` scheme (bundle config) does not depend on the flag. See `docs/user/packs.md`. |
| `updates` | beta | Settings → Updates, the status-bar button when a version is out, and daily checks (themselves off until the person turns them on). Off hides the section and stops daily checks; the Rust commands only act when the window calls them. See `docs/user/updates.md`. |
| `assistant` | experimental | The Assistant view (side navigation, `Go to the assistant`, `Ask the assistant about this terminal's output or selection`), the panel beside the terminals (Ctrl+Shift+A, status-bar **✦ Assistant**, `Show or hide the assistant beside the terminal`) and Settings → Assistant: questions answered by a model the person sets up (OpenAI-compatible or Anthropic), scrubbed in Rust before sending; commands are only typed, never run. Off by default; nothing is sent until a provider is saved. See `docs/user/assistant.md`. |
| `gettingStarted` | beta | The Get started checklist on the Hosts screen (`guide.ts`, `guide-model.ts`) and the palette command `Show the get started guide`. Steps are ticked off from the views when the person does them (`markGuideStep`) and saved in settings.json under `guide`; nothing new is read, run or sent. Off hides the card; the saved progress stays. See `docs/user/getting-started.md`. |
| `problems` | beta | The Problems view (side navigation with a count of errors and warnings, `Go to problems`): health checks of saved hosts, Monitoring alerts and failed workflows in one list, with snoozing. See `docs/user/problems.md`. |
| `monitoring` | beta | The Monitoring view (side navigation, `Go to monitoring`): live CPU, memory, network and disk use with alerts. See `docs/user/monitoring.md`. |
| `promptThemes` | beta | The built-in Nerd Font symbols, Unicode 11 character widths (new tabs) and imported terminal colour schemes in Settings → Prompts. Off gives terminals your font as it is and the app theme's colours. See `docs/user/appearance.md`. |
| `workMemory` | beta | The Memory tab in Workflows and the terminal's command capture. Remembering itself is off until you turn it on there; turning the flag off hides the tab and stops all remembering. See `docs/user/work-memory.md`. |

Your choices are saved in `settings.json` under `"features"`; a flag you never changed follows its default, so a new release can change the default for you. **Use the defaults** in Settings → Features clears your choices.

## Platform: desktop or web

Besides flags, the UI is built for one platform. `vite build --mode web` (`pnpm --filter @setu/desktop build:web`) writes the web build to `apps/desktop/dist-web/` for a gateway that serves it under a strict Content-Security-Policy (`default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; require-trusted-types-for 'script'`). In that build `isWeb()` in `features.ts` is true (`import.meta.env.VITE_SETU_PLATFORM === "web"`; anything else, including unset, is desktop), and the gateway calls `setTransport` with its own transport before loading the UI. Because of `require-trusted-types-for 'script'`, UI code must not use `innerHTML` or other HTML-string sinks (a test checks this); build DOM with `createElement`/`textContent`.

Not in the web build, because they need this computer: local shells (the new-tab button, `New tab`, shell profiles), the vault and keychain, SSH key files, updates, packs and role choice, work memory, prompt themes and the assistant. Saved local panes are dropped when a session is restored. They are left out of the navigation data (`navGroups(on, "web")` in `nav-model.ts`), the command palette and shortcuts (`when: () => !isWeb()`), Settings sections (`desktopOnly: true`), startup (no local first tab, no pack links, no update checks), and `enabled()` returns false for `assistant`, `updates` and `packLinks` whatever was chosen. Add a new desktop-only screen the same way, with a test in `test/nav-model.test.ts`.

`build:web` ends with `scripts/check-web-bundle.mjs`, which fails on an inline `<script>`, `<style>` or event handler, a `style=` attribute, a `data:` URL, `eval`, or any `http(s)://` string not in its short list of inert ones (the SVG namespace and text in desktop-only code). The page and its assets use absolute paths (`/assets/…`), so serve `dist-web/` at the root.

## Adding a flag (for contributors)

1. Add an entry to `FLAGS` in `apps/desktop/src/features.ts` with an `id` (camelCase), a title and description people understand, a `stage`, a `default` and the release it arrived in (`since`).
2. Check it where the feature starts: `if (enabled("myFeature")) …`. Hide the entry point (button, menu item, shortcut, palette command) rather than half the feature.
3. Add it to the table above and mention it in `CHANGELOG.md`.
4. Move it to `stable` once it has been on by default for a release without problems, and delete it (and every `enabled("…")` check) one release later.

Flags are for features, not for security fixes: a fix is never behind a flag that could turn it off.
