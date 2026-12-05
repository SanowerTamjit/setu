import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { enabled, isWeb } from "../src/features";

describe("platform", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is_desktop_when_unset_or_anything_else", () => {
    expect(isWeb()).toBe(false);
    vi.stubEnv("VITE_SETU_PLATFORM", "desktop");
    expect(isWeb()).toBe(false);
    vi.stubEnv("VITE_SETU_PLATFORM", "WEB ");
    expect(isWeb()).toBe(false);
  });

  it("is_web_only_for_exactly_web", () => {
    vi.stubEnv("VITE_SETU_PLATFORM", "web");
    expect(isWeb()).toBe(true);
  });

  it("web_turns_desktop_only_features_off_even_if_chosen", () => {
    vi.stubEnv("VITE_SETU_PLATFORM", "web");
    expect(enabled("assistant")).toBe(false);
    expect(enabled("updates")).toBe(false);
    expect(enabled("workflows")).toBe(true);
  });
});
