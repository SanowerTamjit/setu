import { describe, expect, it } from "vitest";

// The web gateway serves this UI under `require-trusted-types-for 'script'`,
// which blocks innerHTML and similar sinks. Build DOM with createElement,
// textContent or el() instead.
describe("UI sources and Trusted Types", () => {
  it("never write HTML strings into the page", () => {
    const sources = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(20);
    const sink = /\.(innerHTML|outerHTML)\s*[+]?=|insertAdjacentHTML|document\.write|\.srcdoc\s*=|createContextualFragment|DOMParser/;
    const offenders = Object.entries(sources)
      .filter(([, text]) => sink.test(text))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });
});
