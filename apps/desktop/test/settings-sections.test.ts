import { describe, expect, it, vi } from "vitest";
import type { SettingsSection } from "../src/settings-dialog";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
// The terminal pulls in xterm addons that do not load in Node.
vi.mock("../src/terminal-tab", () => ({ terminalFont: vi.fn() }));
const registered: SettingsSection[] = [];
vi.mock("../src/settings-dialog", () => ({
  registerSettingsSection: (s: SettingsSection) => registered.push(s),
  openSettings: vi.fn(),
}));

describe("settings sections", () => {
  it("prompt_themes_section_is_desktop_only", async () => {
    // feature-flags.md: prompt themes are not in the web build.
    await import("../src/settings-prompts");
    const prompts = registered.find((s) => s.id === "prompts");
    expect(prompts).toBeDefined();
    expect(prompts?.desktopOnly).toBe(true);
  });
});
