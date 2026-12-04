import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
class FakeChannel {
  onmessage: (m: unknown) => void = () => {};
}
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: FakeChannel }));

async function fresh() {
  vi.resetModules();
  return import("../src/transport");
}

describe("transport", () => {
  beforeEach(() => {
    invoke.mockReset();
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

  it("set_transport_routes_calls", async () => {
    const { setTransport, transport } = await fresh();
    const call = vi.fn().mockResolvedValue("x");
    setTransport({ call, stream: () => ({ onmessage: () => {} }) });
    await expect(transport().call("hosts_list", { b: 2 })).resolves.toBe("x");
    expect(call).toHaveBeenCalledWith("hosts_list", { b: 2 });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("set_transport_twice_throws", async () => {
    const { setTransport } = await fresh();
    const t = { call: vi.fn(), stream: () => ({ onmessage: () => {} }) };
    setTransport(t);
    expect(() => setTransport(t)).toThrow(/already/i);
  });

  it("set_transport_after_first_use_throws", async () => {
    const { setTransport, transport } = await fresh();
    transport();
    expect(() => setTransport({ call: vi.fn(), stream: () => ({ onmessage: () => {} }) })).toThrow(/first use|already/i);
  });
});

describe("seam", () => {
  it("no_module_imports_tauri_core_except_transport", () => {
    const sources = import.meta.glob("../src/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    const files = Object.keys(sources);
    expect(files.length).toBeGreaterThan(10);
    const offenders = files.filter((f) => !f.endsWith("/transport.ts") && /@tauri-apps\/api\/core/.test(sources[f]));
    expect(offenders).toEqual([]);
  });
});
