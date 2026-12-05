// @ts-expect-error plain ESM helper without types
import { makeTree, removeTree } from "./helpers/tmp-tree.mjs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { checkDir, checkHtml, checkJs, checkText, INERT_URLS } from "../scripts/check-web-bundle.mjs";

const GOOD_HTML = `<!doctype html><html><head><meta charset="UTF-8"><script type="module" crossorigin src="/assets/index-abc.js"></script><link rel="stylesheet" href="/assets/index-abc.css"></head><body><div id="app"></div></body></html>`;

describe("web bundle checker", () => {
  it("accepts_an_html_page_with_only_external_script_files", () => {
    expect(checkHtml(GOOD_HTML)).toEqual([]);
  });

  it("rejects_inline_script_bodies", () => {
    expect(checkHtml(`<script>alert(1)</script>`)).toContain("inline <script> body");
    expect(checkHtml(`<script type="module">import "x"</script>`)).toContain("inline <script> body");
  });

  it("fails_closed_on_odd_script_end_tags_and_unclosed_scripts", () => {
    expect(checkHtml(`<script>alert(1)</script\t\n bar>`)).toContain("inline <script> body");
    expect(checkHtml(`<script src="/a.js">x</script >`)).toContain("inline <script> body");
    expect(checkHtml(`<SCRIPT>x</SCRIPT>`)).toContain("inline <script> body");
    expect(checkHtml(`<script type="module" crossorigin src="/assets/i.js"></script>`)).toEqual([]);
    expect(checkHtml(`<script src="/a.js">`).length).toBeGreaterThan(0);
    expect(checkHtml(`<script>`).length).toBeGreaterThan(0);
    expect(checkHtml(`<script>alert(1)`).length).toBeGreaterThan(0);
  });

  it("rejects_inline_event_handlers_and_style_attributes", () => {
    expect(checkHtml(`<button onclick="go()">x</button>`).length).toBe(1);
    expect(checkHtml(`<div ONLOAD = 'x'></div>`).length).toBe(1);
    expect(checkHtml(`<div style="color:red"></div>`).length).toBe(1);
    expect(checkHtml(`<style>a{}</style>`).length).toBe(1);
  });

  it("rejects_http_and_https_origins_in_any_file", () => {
    expect(checkText("a.js", `fetch("https://example.com/x")`).length).toBe(1);
    expect(checkText("a.css", `@font-face{src:url(http://x.test/f.woff2)}`).length).toBe(1);
    expect(checkText("a.js", `const s = "no urls here"; const w = "localhost"`)).toEqual([]);
  });

  it("allows_only_the_listed_inert_url_strings", () => {
    expect(checkText("a.js", `createElementNS("http://www.w3.org/2000/svg","svg")`)).toEqual([]);
    expect(checkText("a.js", `"http://www.w3.org/2000/svg.evil.test/x"`).length).toBe(1);
    expect(checkText("a.js", `"https://cdn.example.com/lib.js"`).length).toBe(1);
    expect(INERT_URLS.size).toBeLessThan(15);
  });

  it("rejects_data_urls_in_css_and_html", () => {
    expect(checkText("a.css", `a{background:url(data:image/png;base64,AAAA)}`).length).toBe(1);
  });

  it("rejects_code_that_builds_script_from_strings", () => {
    expect(checkJs("a.js", `new Function("return 1")`).length).toBe(1);
    expect(checkJs("a.js", `const x = 1 + 2;`)).toEqual([]);
  });
});

describe("web bundle checker, more schemes", () => {
  it("rejects_websocket_protocol_relative_and_javascript_urls", () => {
    expect(checkText("a.js", `new WebSocket("wss://x.test/ws")`).length).toBe(1);
    expect(checkText("a.js", `new WebSocket("ws://x.test/ws")`).length).toBe(1);
    expect(checkText("a.js", `import("//cdn.test/x.js")`).length).toBe(1);
    expect(checkText("a.css", `a{background:url(//cdn.test/i.png)}`).length).toBe(1);
    expect(checkText("a.html", `<img src=//cdn.test/i.png>`).length).toBe(1);
    expect(checkText("a.js", `a.href = "javascript:alert(1)"`).length).toBe(1);
    expect(checkText("a.js", `// a comment\nconst r = a / b // c\nconst p = "a//b"`)).toEqual([]);
  });
});

describe("checkDir", () => {
  const make = (files: Record<string, string>): string => makeTree(files);

  it("accepts_a_clean_bundle", () => {
    const dir = make({ "index.html": GOOD_HTML, "assets/a.js": `console.log(1)`, "assets/deep/b.css": `a{color:red}` });
    try {
      expect(checkDir(dir)).toEqual([]);
    } finally {
      removeTree(dir);
    }
  });

  it("finds_problems_in_nested_files", () => {
    const dir = make({
      "index.html": `<script>x()</script>`,
      "assets/a.js": `fetch("https://evil.test/x")`,
      "assets/deep/b.css": `a{background:url(data:image/png;base64,AA)}`,
      "assets/deep/page.html": `<p onclick="x()">`,
      "assets/font.woff2": `https://ignored.test`,
    });
    try {
      const out: string[] = checkDir(dir);
      expect(out.some((p) => p.startsWith("index.html"))).toBe(true);
      expect(out.some((p) => p.includes("assets/a.js") && p.includes("evil.test"))).toBe(true);
      expect(out.some((p) => p.includes("assets/deep/b.css"))).toBe(true);
      expect(out.some((p) => p.includes("assets/deep/page.html"))).toBe(true);
      expect(out.some((p) => p.includes("font.woff2"))).toBe(false);
    } finally {
      removeTree(dir);
    }
  });
});
