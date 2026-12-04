// Settings → Updates and the "Update available" button in the status bar.
//
// Nothing is contacted until the person presses Check, or turns on daily
// checks. Installing always waits for a press of Install. The download, the
// signature check and the install are done in Rust (updates.rs); this file
// only shows them. Logic that can be tested is in update-model.ts.

import { transport } from "./transport";
import { confirmDialog, el, errorText } from "./dom";
import { enabled, isWeb } from "./features";
import { updateCheck, updateInstall, updateRestart, updateStatus, type UpdateInfo, type UpdateInstalled, type UpdateProgress, type UpdateStatus } from "./ipc";
import { openSettings, registerSettingsSection } from "./settings-dialog";
import { settings, updateSettings } from "./settings";
import { dueForCheck, installedText, installNote, lastCheckText, progressText, releaseDay, shouldAnnounce, supportProblem } from "./update-model";

type Phase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "downloading"; progress: UpdateProgress | null }
  | { kind: "installed"; result: UpdateInstalled }
  | { kind: "error"; text: string };

let status: UpdateStatus | null = null;
let found: UpdateInfo | null = null;
/** True once a check finished without finding anything. */
let upToDate = false;
let phase: Phase = { kind: "idle" };
const listeners = new Set<() => void>();

function changed() {
  // A copy: a listener that redraws Settings adds a new listener as it goes.
  for (const l of [...listeners]) l();
}

async function loadStatus(): Promise<UpdateStatus> {
  status ??= await updateStatus();
  return status;
}

/** Checks the stable channel; errors go to the Settings section, not a dialog. */
export async function checkNow(): Promise<void> {
  if (phase.kind === "checking" || phase.kind === "downloading") return;
  phase = { kind: "checking" };
  changed();
  try {
    found = await updateCheck();
    upToDate = !found;
    phase = { kind: "idle" };
  } catch (e) {
    // Rust forgets what it found when a check fails; so does the window.
    found = null;
    upToDate = false;
    phase = { kind: "error", text: errorText(e) };
  }
  updateSettings({ updateLastCheck: Date.now() });
  changed();
}

async function install() {
  if (!found) return;
  const s = await loadStatus();
  const ok = await confirmDialog(
    `Install Setu ${found.version}?`,
    `Setu downloads the update, checks its signature against the key built into this copy, and installs it only if it matches. ${installNote(s.support)}`,
    "Download and install",
  );
  if (!ok) return;
  phase = { kind: "downloading", progress: null };
  changed();
  try {
    const result = await updateInstall();
    phase = { kind: "installed", result };
    if (!result.savedTo) found = null;
  } catch (e) {
    phase = { kind: "error", text: errorText(e) };
  }
  changed();
}

async function restart() {
  const ok = await confirmDialog(
    "Restart Setu now?",
    "Open terminals, file transfers and tunnels close. Saved hosts, settings and the vault are kept.",
    "Restart now",
    false,
    true,
  );
  if (ok) await updateRestart();
}

function skip() {
  if (!found) return;
  updateSettings({ updateSkipped: found.version });
  changed();
}

let progressBound = false;
/** Listens for download progress; once, from `bindStatusButton`, so importing this module never touches the transport. */
function bindProgress() {
  if (progressBound || isWeb()) return;
  progressBound = true;
  void transport().listen<UpdateProgress>("update-progress", (progress) => {
    if (phase.kind !== "downloading") return;
    phase = { kind: "downloading", progress };
    changed();
  });
}

// ---- Status bar ----------------------------------------------------------

/** Shows "Update available" in the status bar while there is one to announce. */
export function bindStatusButton(button: HTMLButtonElement) {
  bindProgress();
  const render = () => {
    const show = enabled("updates") && (phase.kind === "installed" ? !phase.result.savedTo : shouldAnnounce(found, settings().updateSkipped));
    button.hidden = !show;
    if (!show) return;
    if (phase.kind === "installed") {
      button.textContent = "↻ Restart to update";
      button.title = `Setu ${phase.result.version} is installed. Restart to use it.`;
    } else if (found) {
      button.textContent = `↑ Setu ${found.version}`;
      button.title = `Setu ${found.version} is out. Open Settings → Updates.`;
    }
  };
  button.onclick = () => void openSettings("updates");
  listeners.add(render);
  render();
}

// ---- Daily checks --------------------------------------------------------

/** Starts the daily check, if the person turned it on. Checks a minute after start, then hourly whether a day has passed. */
export function startDailyChecks() {
  const tick = () => {
    if (!enabled("updates")) return;
    const s = settings();
    if (!dueForCheck(s.updateAutoCheck, s.updateLastCheck, Date.now())) return;
    void loadStatus()
      .then((st) => (st.support.kind === "ready" ? checkNow() : undefined))
      .catch(() => {});
  };
  setTimeout(tick, 60_000);
  setInterval(tick, 60 * 60_000);
}

// ---- Settings → Updates --------------------------------------------------

registerSettingsSection({
  id: "updates",
  desktopOnly: true,
  title: "Updates",
  render(body, rerender) {
    const heading = el("h3", {}, "Updates");
    body.append(heading);
    if (!enabled("updates")) {
      body.append(el("p", { className: "muted" }, "Updates are turned off in Settings → Features. Download new versions from the Releases page."));
      return;
    }
    // Redraw while this drawing of the section is on screen; each drawing
    // has its own heading, so an old listener (another section, a closed
    // dialog, or a redraw since) removes itself.
    const redraw = () => {
      listeners.delete(redraw);
      if (heading.isConnected) rerender();
    };
    listeners.add(redraw);
    if (!status) {
      body.append(el("p", { className: "muted" }, "Loading…"));
      void loadStatus()
        .catch((e) => (phase = { kind: "error", text: errorText(e) }))
        .then(rerender);
      return;
    }
    const s = status;
    const problem = supportProblem(s.support);
    const busy = phase.kind === "checking" || phase.kind === "downloading";

    body.append(
      el(
        "p",
        { className: "muted" },
        `You have Setu ${s.version}, on the stable channel: version releases only, never nightlies or pre-releases. Every update is signed by Setu's release workflow, and this copy checks that signature (and the version it was made for) before installing anything.`,
      ),
    );

    if (problem) {
      body.append(el("div", { className: "dialog-message" }, problem));
      return;
    }

    const check = el("button", { type: "button", className: found ? "" : "primary", disabled: busy }, phase.kind === "checking" ? "Checking…" : "Check for updates");
    check.onclick = () => void checkNow();
    const auto = el("input", { type: "checkbox", checked: settings().updateAutoCheck });
    auto.onchange = () => {
      updateSettings({ updateAutoCheck: auto.checked });
      rerender();
    };
    body.append(
      el("div", { className: "update-row" }, check, el("span", { className: "muted" }, lastCheckText(settings().updateLastCheck, Date.now()))),
      el(
        "label",
        { className: "check-row" },
        auto,
        el(
          "span",
          {},
          "Check once a day",
          el("small", { className: "muted" }, ` Reads ${s.source ?? "the release manifest"}. Nothing about you or your hosts is sent; installing still waits for you.`),
        ),
      ),
    );

    if (phase.kind === "error") body.append(el("div", { className: "dialog-message error" }, phase.text));

    if (phase.kind === "installed") {
      const r = phase.result;
      const actions = el("div", { className: "actions-row" });
      if (r.restart) {
        const now = el("button", { type: "button", className: "primary" }, "Restart now");
        now.onclick = () => void restart();
        actions.append(now);
      }
      body.append(el("div", { className: `update-card ${r.savedTo ? "" : "ok"}` }, el("p", {}, installedText(r)), actions));
      return;
    }

    if (found) {
      const day = releaseDay(found.date);
      const card = el(
        "div",
        { className: "update-card" },
        el("h4", {}, `Setu ${found.version} is out`, ...(day ? [el("small", { className: "muted" }, ` · ${day}`)] : [])),
      );
      if (found.notes) {
        // Plain text only: notes come from the manifest.
        card.append(el("details", { open: true }, el("summary", {}, "What's new"), el("pre", { className: "update-notes" }, found.notes)));
      }
      if (phase.kind === "downloading") {
        card.append(el("p", { className: "muted" }, phase.progress ? progressText(phase.progress) : "Starting the download…"));
      } else {
        const go = el("button", { type: "button", className: "primary" }, "Download and install");
        go.onclick = () => void install();
        const later = el("button", { type: "button", disabled: settings().updateSkipped === found.version }, settings().updateSkipped === found.version ? "Skipped" : "Skip this version");
        later.title = "Stop pointing at this version in the status bar. A newer one is announced again.";
        later.onclick = skip;
        card.append(el("p", { className: "muted" }, installNote(s.support)), el("div", { className: "actions-row" }, go, later));
      }
      body.append(card);
    } else if (upToDate && phase.kind === "idle") {
      body.append(el("div", { className: "update-card ok" }, el("p", {}, `Setu ${s.version} is the newest stable version.`)));
    }
  },
});
