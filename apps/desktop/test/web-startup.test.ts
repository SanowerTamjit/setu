import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../src/session";

const invoke = vi.fn(async () => null);
const listen = vi.fn(async () => () => {});
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

const ssh = (label: string) => ({
  pane: { kind: "ssh" as const, connection: { host: "h", port: 22, user: "u", auth: "password" } as never, label, group: 0 },
});
const local = { pane: { kind: "local" as const, shellId: null } };
const session = (...layouts: Session["tabs"][number]["layout"][]): Session => ({
  version: 1,
  active: layouts.length - 1,
  tabs: layouts.map((layout) => ({ layout, focused: 1 })),
});

describe("web startup", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    invoke.mockClear();
    listen.mockClear();
  });

  it("importing_modules_does_not_touch_the_transport_on_web", async () => {
    vi.stubEnv("VITE_SETU_PLATFORM", "web");
    vi.resetModules();
    // A module that throws while it is imported fails this test.
    for (const m of ["../src/updates", "../src/packs", "../src/settings", "../src/session", "../src/features"]) {
      await import(m);
    }
    expect(listen).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    const { setTransport } = await import("../src/transport");
    expect(() => setTransport({ call: vi.fn(), stream: vi.fn(), listen: vi.fn() })).not.toThrow();
  });

  // Enough of a button for bindStatusButton in Node (no DOM here).
  const fakeButton = () => ({ hidden: false, textContent: "", title: "", onclick: null }) as unknown as HTMLButtonElement;

  it("binding_the_update_button_does_not_listen_on_web", async () => {
    vi.stubEnv("VITE_SETU_PLATFORM", "web");
    vi.resetModules();
    const { bindStatusButton } = await import("../src/updates");
    const button = fakeButton();
    bindStatusButton(button);
    expect(listen).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(button.hidden).toBe(true);
  });

  it("binding_the_update_button_listens_for_progress_on_desktop", async () => {
    // The check above would pass for nothing if binding never listened.
    vi.resetModules();
    const { bindStatusButton } = await import("../src/updates");
    bindStatusButton(fakeButton());
    expect(listen).toHaveBeenCalledWith("update-progress", expect.any(Function));
  });

  it("local_panes_are_not_restored_on_web", async () => {
    const { withoutLocalPanes } = await import("../src/session");
    const out = withoutLocalPanes(session(local, { split: "row", ratio: 0.5, a: local, b: ssh("web1") }))!;
    expect(out.tabs.length).toBe(1);
    expect(out.tabs[0].layout).toEqual(ssh("web1"));
    expect(out.active).toBe(0);
    expect(withoutLocalPanes(session(local, { split: "column", ratio: 0.5, a: local, b: local }))).toBeNull();
  });
});
