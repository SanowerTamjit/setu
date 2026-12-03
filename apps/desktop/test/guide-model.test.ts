import { describe, expect, it, vi } from "vitest";

const saved: string[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: { json?: string }) => {
    if (cmd === "settings_save" && args?.json) saved.push(args.json);
    return null;
  }),
}));

const { GUIDE_STEPS, cleanDone, guideHost, guideState, guideSteps, progressWords, withDone } = await import("../src/guide-model");
const { sanitize, settings, updateSettings } = await import("../src/settings");
const { guideVisible, markGuideStep, showGuide } = await import("../src/guide");

const all = () => true;

describe("guide steps", () => {
  it("leave out steps whose feature is off", () => {
    expect(guideSteps(all).map((s) => s.id)).toEqual(["host", "connect", "files", "tunnel", "monitor", "server", "problems"]);
    const ids = guideSteps((f) => f !== "tunnels" && f !== "problems").map((s) => s.id);
    expect(ids).toEqual(["host", "connect", "files", "monitor", "server"]);
  });

  it("every step but the first needs a saved host", () => {
    expect(GUIDE_STEPS.filter((s) => !s.needsHost).map((s) => s.id)).toEqual(["host"]);
  });
});

describe("guide state", () => {
  const steps = guideSteps(all);

  it("starts at saving a host, with the rest waiting for one", () => {
    const s = guideState(steps, [], null);
    expect(s.next).toBe("host");
    expect(s.doneCount).toBe(0);
    expect(s.items.filter((i) => i.ready).map((i) => i.step.id)).toEqual(["host"]);
    expect(progressWords(s)).toBe("0 of 7 done");
  });

  it("counts a host saved before the guide existed", () => {
    const s = guideState(steps, [], "web-1");
    expect(s.items[0].done).toBe(true);
    expect(s.next).toBe("connect");
    expect(s.items.every((i) => i.ready)).toBe(true);
  });

  it("names the host on the buttons", () => {
    const s = guideState(steps, [], "web-1");
    expect(s.items.find((i) => i.step.id === "connect")?.action).toBe("Connect to web-1");
    expect(s.items.find((i) => i.step.id === "tunnel")?.action).toBe("Open Tunnels");
  });

  it("points at the first step not done, in any order", () => {
    const s = guideState(steps, ["monitor", "connect"], "web-1");
    expect(s.next).toBe("files");
    expect(s.doneCount).toBe(3);
  });

  it("is complete when every shown step is done", () => {
    const done = cleanDone(["connect", "files", "tunnel", "monitor", "server", "problems"]);
    const s = guideState(steps, done, "web-1");
    expect(s.complete).toBe(true);
    expect(s.next).toBeNull();
    expect(progressWords(s)).toBe("All done");
    // Turning a feature off does not undo it.
    expect(guideState(guideSteps((f) => f !== "tunnels"), done, "web-1").complete).toBe(true);
  });
});

describe("saved steps", () => {
  it("keep known ids only, each once", () => {
    expect(cleanDone(["connect", "connect", "rm -rf", 3, null, "files"])).toEqual(["connect", "files"]);
    expect(cleanDone("connect")).toEqual([]);
    expect(withDone(["connect"], "connect")).toEqual(["connect"]);
    expect(withDone(["connect"], "files")).toEqual(["connect", "files"]);
  });

  it("are read safely from settings.json", () => {
    expect(sanitize({}).guide).toEqual({ done: [], hidden: false });
    expect(sanitize({ guide: { done: ["files", "nope"], hidden: true } }).guide).toEqual({ done: ["files"], hidden: true });
    expect(sanitize({ guide: { done: "files", hidden: "yes" } }).guide).toEqual({ done: [], hidden: false });
    expect(sanitize({ guide: null }).guide).toEqual({ done: [], hidden: false });
  });
});

describe("guide host", () => {
  it("uses the host connected last, else the first by name", () => {
    expect(guideHost([], null)).toBeNull();
    expect(guideHost(["web-2", "db-1"], null)).toBe("db-1");
    expect(guideHost(["web-2", "db-1"], "web-2")).toBe("web-2");
    expect(guideHost(["web-2", "db-1"], "gone")).toBe("db-1");
  });
});

describe("ticking steps off", () => {
  it("saves a step once", () => {
    updateSettings({ guide: { done: [], hidden: false } });
    saved.length = 0;
    markGuideStep("connect", "web-1");
    markGuideStep("connect", "web-1");
    expect(settings().guide.done).toEqual(["connect"]);
    expect(saved).toHaveLength(1);
  });

  it("can be hidden and shown again", () => {
    expect(guideVisible()).toBe(true);
    updateSettings({ guide: { ...settings().guide, hidden: true } });
    expect(guideVisible()).toBe(false);
    showGuide();
    expect(guideVisible()).toBe(true);
    expect(settings().guide.done).toEqual(["connect"]);
  });

  it("is off with its feature flag", () => {
    updateSettings({ features: { gettingStarted: false } });
    expect(guideVisible()).toBe(false);
    updateSettings({ features: {} });
  });
});
