import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { checkHtml, checkJs, checkText, INERT_URLS } from "../scripts/check-web-bundle.mjs";

const GOOD_HTML = `<!doctype html><html><head><meta charset="UTF-8"><script type="module" crossorigin src="/assets/index-abc.js"></script><link rel="stylesheet" href="/assets/index-abc.css"></head><body><div id="app"></div></body></html>`;

describe("web bundle checker", () => {
  it("accepts_an_html_page_with_only_external_script_files", () => {
    expect(checkHtml(GOOD_HTML)).toEqual([]);
  });

  it("rejects_inline_script_bodies", () => {
    expect(checkHtml(`<script>alert(1)</script>`).length).toBe(1);
    expect(checkHtml(`<script type="module">import "x"</script>`).length).toBe(1);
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
    expect(checkText("a.js", `const s = "no urls here"; const w = "ws://localhost"`)).toEqual([]);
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
