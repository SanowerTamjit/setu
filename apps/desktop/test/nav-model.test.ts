import { describe, expect, it } from "vitest";
import { collapsedFrom, navGroups, nextFocus, type NavFeatures } from "../src/nav-model";

const ALL_ON: NavFeatures = {
  workflows: true,
  tunnels: true,
  networkTools: true,
  monitoring: true,
  serverManagement: true,
  problems: true,
  assistant: true,
};
const ALL_OFF: NavFeatures = Object.fromEntries(Object.keys(ALL_ON).map((k) => [k, false])) as unknown as NavFeatures;

describe("navGroups", () => {
  it("groups every screen by what it is for", () => {
    const groups = navGroups(ALL_ON);
    expect(groups.map((g) => g.title)).toEqual(["", "Operate", "Tools", "Library"]);
    expect(groups.map((g) => g.items.map((i) => i.id))).toEqual([
      ["terminals", "hosts"],
      ["monitor", "server", "problems", "workflows"],
      ["tunnels", "network", "assistant"],
      ["keys", "snippets", "vault"],
    ]);
  });

  it("leaves out screens that are turned off, and groups left empty", () => {
    const groups = navGroups(ALL_OFF);
    expect(groups.map((g) => g.title)).toEqual(["", "Library"]);
    expect(navGroups({ ...ALL_OFF, tunnels: true }).map((g) => g.title)).toEqual(["", "Tools", "Library"]);
  });

  it("marks screens and dialogs apart, each with its palette command", () => {
    const items = navGroups(ALL_ON).flatMap((g) => g.items);
    expect(items.filter((i) => i.kind === "action").map((i) => i.id)).toEqual(["keys", "snippets", "vault"]);
    for (const i of items) {
      if (i.kind === "view") expect(i.command).toMatch(/^view\./);
      expect(i.label).not.toBe("");
    }
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
  });
});

describe("platform", () => {
  const ids = (p?: "desktop" | "web") => navGroups(ALL_ON, p).flatMap((g) => g.items.map((i) => i.id));

  it("desktop_platform_unchanged", () => {
    expect(ids("desktop")).toEqual(ids());
    expect(ids("desktop")).toEqual(["terminals", "hosts", "monitor", "server", "problems", "workflows", "tunnels", "network", "assistant", "keys", "snippets", "vault"]);
  });

  it("web_platform_hides_desktop_only_screens", () => {
    const web = ids("web");
    for (const hidden of ["assistant", "keys", "vault"]) expect(web).not.toContain(hidden);
    expect(web).toEqual(["terminals", "hosts", "monitor", "server", "problems", "workflows", "tunnels", "network", "snippets"]);
  });
});

describe("nextFocus", () => {
  it("moves with the arrows and wraps around", () => {
    expect(nextFocus(0, 5, "ArrowDown")).toBe(1);
    expect(nextFocus(4, 5, "ArrowDown")).toBe(0);
    expect(nextFocus(0, 5, "ArrowUp")).toBe(4);
  });

  it("jumps with Home and End", () => {
    expect(nextFocus(2, 5, "Home")).toBe(0);
    expect(nextFocus(2, 5, "End")).toBe(4);
  });

  it("ignores other keys and empty lists", () => {
    expect(nextFocus(2, 5, "Enter")).toBeNull();
    expect(nextFocus(2, 5, "ArrowRight")).toBeNull();
    expect(nextFocus(0, 0, "ArrowDown")).toBeNull();
  });
});

describe("collapsedFrom", () => {
  it("keeps what the person chose", () => {
    expect(collapsedFrom("collapsed", "classic")).toBe(true);
    expect(collapsedFrom("expanded", "studio")).toBe(false);
  });

  it("shows names in Classic and icons in Studio by default", () => {
    expect(collapsedFrom(null, "classic")).toBe(false);
    expect(collapsedFrom(null, "studio")).toBe(true);
    expect(collapsedFrom("something else", "classic")).toBe(false);
  });
});
