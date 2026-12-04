import { describe, expect, it } from "vitest";
import { forgetTitle, hostKeyWarning } from "../src/host-key-warning";
import type { HostKeyInfo } from "../src/ipc";

const key: HostKeyInfo = {
  host: "web.corp",
  port: 22,
  algorithm: "ssh-ed25519",
  fingerprint: "SHA256:abc",
  openssh: "ssh-ed25519 AAAA",
};

describe("hostKeyWarning", () => {
  it("says a changed key may be expected, and how to fix it", () => {
    const w = hostKeyWarning({ kind: "hostKeyChanged", key, knownHosts: "/k", line: 3 });
    expect(w.title).toMatch(/changed/i);
    expect(w.body).toContain("/k (line 3)");
    expect(w.advice).toMatch(/remove that line/);
  });

  it("says a revoked key was revoked on purpose, and never suggests removing the line", () => {
    const w = hostKeyWarning({ kind: "hostKeyRevoked", key, knownHosts: "/k", line: 9 });
    expect(w.title).toMatch(/revoked/i);
    expect(w.body).toContain("/k (line 9)");
    expect(w.body).toMatch(/on purpose/);
    const all = `${w.title} ${w.body} ${w.advice}`;
    expect(all).not.toMatch(/remove|delete|forget|changed/i);
    expect(w.fingerprint).toBe("ssh-ed25519  SHA256:abc");
  });
});

describe("forgetTitle", () => {
  it("warns that forgetting a @revoked line lets the key back in", () => {
    expect(forgetTitle(null)).toMatch(/check the key again/);
    expect(forgetTitle("@cert-authority")).toMatch(/check the key again/);
    expect(forgetTitle("@revoked")).toMatch(/trusted again/);
  });
});
