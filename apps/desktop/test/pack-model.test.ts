import { describe, expect, it } from "vitest";
import { installNotes, shortKey, sourcePlace } from "../src/pack-model";
import type { PackInspected, PackManifest } from "../src/ipc";

const KEY = "ed25519:q83vEjRWeJASNFZ4kBI0VniQEjRWeJASNFZ4kBI0Vng=";
const manifest: PackManifest = {
  format: 1,
  id: "acme.tools",
  name: "Acme tools",
  version: "1.1.0",
  description: "",
  kind: "snippets",
  roles: [],
  os: [],
  permissions: [],
  contributes: { snippets: [] },
};
const inspected = (over: Partial<PackInspected>): PackInspected => ({ manifest, publisher: null, replaces: null, ...over });

describe("shortKey", () => {
  it("keeps the start and end of the key", () => {
    expect(shortKey(KEY)).toBe("ed25519:q83vEj…Vng=");
    expect(shortKey("ed25519:abc")).toBe("ed25519:abc");
  });
});

describe("installNotes", () => {
  it("warns about unsigned packs", () => {
    const n = installNotes(inspected({}));
    expect(n.action).toBe("Install");
    expect(n.source).toBe("Unsigned.");
    expect(n.warnings[0]).toMatch(/not signed/);
  });

  it("says a first signed install pins the publisher", () => {
    const n = installNotes(inspected({ publisher: KEY }));
    expect(n.warnings).toEqual([]);
    expect(n.source).toMatch(/only accept later versions signed with the same key/);
  });

  it("names the version replaced and flags downgrades", () => {
    const n = installNotes(inspected({ publisher: KEY, replaces: { version: "2.0.0", publisher: KEY, older: true } }));
    expect(n.action).toBe("Replace version 2.0.0");
    expect(n.source).toMatch(/same publisher/);
    expect(n.warnings.join(" ")).toMatch(/older version/);
  });

  it("says a signed file will pin an unsigned install", () => {
    const n = installNotes(inspected({ publisher: KEY, replaces: { version: "1.0.0", publisher: null, older: false } }));
    expect(n.warnings.join(" ")).toMatch(/only packs signed by this publisher/);
  });
});

describe("sourcePlace", () => {
  it("names the server", () => {
    expect(sourcePlace("https://packs.example.com:8443/a.setupack")).toBe("packs.example.com:8443");
    expect(sourcePlace("not a url")).toBe("not a url");
  });
});
