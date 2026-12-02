// Pure logic for updates (no DOM, no IPC), so it can be tested. The view is
// updates.ts; downloading, the signature check and installing are in Rust
// (updates.rs).

import type { UpdateInfo, UpdateInstalled, UpdateProgress, UpdateSupport } from "./ipc";

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether a daily check is due: turned on, and a day since the last one (or the clock went back). */
export function dueForCheck(autoCheck: boolean, lastCheck: number, now: number): boolean {
  if (!autoCheck) return false;
  return lastCheck <= 0 || now < lastCheck || now - lastCheck >= DAY_MS;
}

/** Whether to point at a found update outside Settings (not one the person skipped). */
export function shouldAnnounce(found: UpdateInfo | null, skipped: string): boolean {
  return !!found && found.version !== skipped;
}

/** Why this copy cannot update itself, or null when it can. */
export function supportProblem(support: UpdateSupport): string | null {
  switch (support.kind) {
    case "ready":
      return null;
    case "noKey":
      return "This build has no update key (it is a development or local build), so it cannot check for updates. Download new versions from the Releases page.";
    case "notPackaged":
      return "This copy of Setu was not installed from a release package (for example, it was started with cargo run), so it cannot update itself. Download new versions from the Releases page.";
  }
}

/** What happens when the person presses Install, for each kind of package. */
export function installNote(support: UpdateSupport): string {
  if (support.kind !== "ready") return "";
  switch (support.installer) {
    case "deb":
    case "rpm":
      return "Your system asks for your password to install the package (pkexec). Setu never sees it.";
    case "msi":
    case "nsis":
      return "Setu closes while the installer runs, then opens again.";
    case "appImage":
      return "The AppImage file is replaced with the new version.";
    case "app":
      return "Setu in your Applications folder is replaced with the new version.";
  }
}

const MB = 1024 * 1024;

export function progressText(p: UpdateProgress): string {
  const got = (p.received / MB).toFixed(1);
  if (!p.total) return `Downloaded ${got} MB…`;
  const pct = Math.min(100, Math.floor((p.received / p.total) * 100));
  return `Downloaded ${got} of ${(p.total / MB).toFixed(1)} MB (${pct}%)…`;
}

export function installedText(r: UpdateInstalled): string {
  if (r.savedTo) {
    return `Setu ${r.version} passed the signature check, but it could not be installed here (no permission prompt was available, or it was refused). The package was saved to ${r.savedTo}: install it with your package manager.`;
  }
  return `Setu ${r.version} passed the signature check and is installed. Restart Setu to use it.`;
}

/** “2026-12-02” from the manifest's date, or "" when it has none or it is not a date. */
export function releaseDay(date: string | null): string {
  if (!date) return "";
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(date);
  return m ? m[1] : "";
}

/** A short "checked …" note for the last check. */
export function lastCheckText(lastCheck: number, now: number): string {
  if (lastCheck <= 0) return "Never checked.";
  const mins = Math.max(0, Math.round((now - lastCheck) / 60000));
  if (mins < 1) return "Checked just now.";
  if (mins < 60) return `Checked ${mins} min ago.`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `Checked ${hours} h ago.`;
  return `Checked ${Math.round(hours / 24)} days ago.`;
}
