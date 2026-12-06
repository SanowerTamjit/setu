import { describe, expect, it } from "vitest";
import { DAY_MS, dueForCheck, installedText, installNote, lastCheckText, progressText, releaseDay, shouldAnnounce, supportProblem } from "../src/update-model";

const info = { version: "0.2.0", current: "0.1.0", date: "2026-12-02T10:00:00Z", notes: null };

describe("daily checks", () => {
  const now = 10 * DAY_MS;
  it("never check unless turned on", () => {
    expect(dueForCheck(false, 0, now)).toBe(false);
  });
  it("check once a day", () => {
    expect(dueForCheck(true, 0, now)).toBe(true);
    expect(dueForCheck(true, now - DAY_MS + 60_000, now)).toBe(false);
    expect(dueForCheck(true, now - DAY_MS, now)).toBe(true);
  });
  it("check again when the clock went back", () => {
    expect(dueForCheck(true, now + 5000, now)).toBe(true);
  });
});

describe("announcing", () => {
  it("skipped versions are not announced", () => {
    expect(shouldAnnounce(null, "")).toBe(false);
    expect(shouldAnnounce(info, "")).toBe(true);
    expect(shouldAnnounce(info, "0.2.0")).toBe(false);
    expect(shouldAnnounce({ ...info, version: "0.2.1" }, "0.2.0")).toBe(true);
  });
});

describe("texts", () => {
  it("explain why a copy cannot update", () => {
    expect(supportProblem({ kind: "ready", installer: "deb" })).toBeNull();
    expect(supportProblem({ kind: "noKey" })).toMatch(/without an update key/);
    // Releases made before the update key existed (0.2.0) are not development builds.
    expect(supportProblem({ kind: "noKey" })).not.toMatch(/development/);
    expect(supportProblem({ kind: "notPackaged" })).toMatch(/release package/);
  });
  it("say what Install does on each system", () => {
    expect(installNote({ kind: "ready", installer: "deb" })).toMatch(/pkexec/);
    expect(installNote({ kind: "ready", installer: "nsis" })).toMatch(/closes/);
    expect(installNote({ kind: "noKey" })).toBe("");
  });
  it("show download progress", () => {
    expect(progressText({ received: 5 * 1024 * 1024, total: 20 * 1024 * 1024 })).toBe("Downloaded 5.0 of 20.0 MB (25%)…");
    expect(progressText({ received: 1024 * 1024, total: null })).toBe("Downloaded 1.0 MB…");
  });
  it("say where a package was saved when it could not be installed", () => {
    expect(installedText({ version: "0.2.0", restart: true, savedTo: null })).toMatch(/Restart Setu/);
    expect(installedText({ version: "0.2.0", restart: false, savedTo: "/home/me/Downloads/Setu-0.2.0.deb" })).toMatch(/Downloads\/Setu-0.2.0.deb/);
  });
  it("read the release day and the last check", () => {
    expect(releaseDay("2026-12-02T10:00:00Z")).toBe("2026-12-02");
    expect(releaseDay("<b>")).toBe("");
    expect(lastCheckText(0, 1000)).toBe("Never checked.");
    expect(lastCheckText(1000, 1000 + 5 * 60000)).toBe("Checked 5 min ago.");
    expect(lastCheckText(1000, 1000 + 3 * DAY_MS)).toBe("Checked 3 days ago.");
  });
});
