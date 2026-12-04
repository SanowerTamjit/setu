import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
class FakeChannel {
  onmessage: (m: unknown) => void = () => {};
}
const listen = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: FakeChannel }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

async function fresh() {
  vi.resetModules();
  return import("../src/transport");
}

describe("transport", () => {
  beforeEach(() => {
    invoke.mockReset();
    listen.mockReset();
  });

  it("default_transport_calls_tauri_invoke", async () => {
    invoke.mockResolvedValue(42);
    const { transport } = await fresh();
    await expect(transport().call<number>("app_info", { a: 1 })).resolves.toBe(42);
    expect(invoke).toHaveBeenCalledWith("app_info", { a: 1 });
  });

  it("default_transport_stream_is_a_tauri_channel", async () => {
    const { transport } = await fresh();
    const s = transport().stream<number>();
    expect(s).toBeInstanceOf(FakeChannel);
    expect(typeof s.onmessage).toBe("function");
  });

  it("default_transport_listen_unwraps_the_event_payload", async () => {
    const stop = vi.fn();
    listen.mockImplementation(async (_name: string, cb: (e: { payload: unknown }) => void) => {
      cb({ payload: { n: 7 } });
      return stop;
    });
    const { transport } = await fresh();
    const seen: unknown[] = [];
    const un = await transport().listen<{ n: number }>("vault-status", (p) => seen.push(p));
    expect(listen).toHaveBeenCalledWith("vault-status", expect.any(Function));
    expect(seen).toEqual([{ n: 7 }]);
    expect(un).toBe(stop);
  });

  it("set_transport_routes_listen", async () => {
    const { setTransport, transport } = await fresh();
    const off = vi.fn();
    const l = vi.fn().mockResolvedValue(off);
    setTransport({ call: vi.fn(), stream: () => ({ onmessage: () => {} }), listen: l });
    const h = () => {};
    await expect(transport().listen("pack-link", h)).resolves.toBe(off);
    expect(l).toHaveBeenCalledWith("pack-link", h);
    expect(listen).not.toHaveBeenCalled();
  });

  it("set_transport_routes_calls", async () => {
    const { setTransport, transport } = await fresh();
    const call = vi.fn().mockResolvedValue("x");
    setTransport({ call, stream: () => ({ onmessage: () => {} }), listen: vi.fn() });
    await expect(transport().call("hosts_list", { b: 2 })).resolves.toBe("x");
    expect(call).toHaveBeenCalledWith("hosts_list", { b: 2 });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("set_transport_twice_throws", async () => {
    const { setTransport } = await fresh();
    const t = { call: vi.fn(), stream: () => ({ onmessage: () => {} }), listen: vi.fn() };
    setTransport(t);
    expect(() => setTransport(t)).toThrow(/already/i);
  });

  it("set_transport_after_first_use_throws", async () => {
    const { setTransport, transport } = await fresh();
    transport();
    expect(() => setTransport({ call: vi.fn(), stream: () => ({ onmessage: () => {} }), listen: vi.fn() })).toThrow(/first use|already/i);
  });
});

describe("seam", () => {
  it("no_module_imports_tauri_api_except_transport", () => {
    const sources = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    const files = Object.keys(sources);
    expect(files.length).toBeGreaterThan(10);
    const offenders = files.filter((f) => !f.endsWith("/transport.ts") && /@tauri-apps\/api/.test(sources[f]));
    expect(offenders).toEqual([]);
  });
});
