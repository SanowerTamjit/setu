// Tests for the docs pages generator: `node --test scripts/website/*.test.mjs`.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { blurbsFromReadme, buildDocs, navFromReadme, outputPath, rewriteLink, rootLinks, shellFrom, toText } from "./docs.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("each Markdown file has its page", () => {
  assert.equal(outputPath("docs/README.md"), "docs/overview.html");
  assert.equal(outputPath("docs/user/README.md"), "docs/user/index.html");
  assert.equal(outputPath("docs/user/ssh.md"), "docs/user/ssh.html");
  assert.equal(outputPath("docs/security/threat-model.md"), "docs/security/threat-model.html");
});

test("the sidebar follows the README: its sections, its order, each page once, same folder only", () => {
  const md = [
    "# Guide",
    "[Ignored](a.md) before any section",
    "## Start here",
    "- **[Getting started](getting-started.md)**: install.",
    "## Using it",
    "| [Terminal](terminal.md) | Tabs |",
    "| [Again](getting-started.md#x) | dupe |",
    "| [Elsewhere](../security/threat-model.md) | other folder |",
    "## Empty",
    "Nothing here.",
  ].join("\n");
  assert.deepEqual(navFromReadme(md, "docs/user"), [
    { title: "Start here", items: [{ label: "Getting started", src: "docs/user/getting-started.md" }] },
    { title: "Using it", items: [{ label: "Terminal", src: "docs/user/terminal.md" }] },
  ]);
  assert.equal(blurbsFromReadme(md, "docs/user").get("docs/user/terminal.md"), "Tabs");
});

test("links: docs pages stay on the site, images go to images/, the rest to GitHub", () => {
  const pages = new Map([
    ["docs/user/ssh.md", "docs/user/ssh.html"],
    ["docs/user/README.md", "docs/user/index.html"],
    ["docs/developer/README.md", "docs/developer/index.html"],
    ["docs/security/threat-model.md", "docs/security/threat-model.html"],
    ["docs/README.md", "docs/overview.html"],
  ]);
  const at = (href) => rewriteLink(href, "docs/user/hosts.md", "docs/user/hosts.html", pages);
  assert.equal(at("ssh.md#jump-hosts"), "ssh.html#jump-hosts");
  assert.equal(at("README.md"), "index.html");
  assert.equal(at("../developer/README.md"), "../developer/index.html");
  assert.equal(at("../security/threat-model.md"), "../security/threat-model.html");
  assert.equal(at("../README.md#modules-and-phases"), "../overview.html#modules-and-phases");
  assert.equal(at("images/hosts-view.png"), "../../images/hosts-view.png");
  assert.equal(at("../../CHANGELOG.md"), "https://github.com/SanowerTamjit/setu/blob/master/CHANGELOG.md");
  assert.equal(at("../adr/"), "https://github.com/SanowerTamjit/setu/tree/master/docs/adr");
  assert.equal(at("../user/images/"), "https://github.com/SanowerTamjit/setu/tree/master/docs/user/images");
  assert.equal(at("https://example.com/x"), "https://example.com/x");
  assert.equal(at("#format"), "#format");
});

test("plain text from HTML: tags gone, entities decoded once, no tag can be rebuilt", () => {
  assert.equal(toText("<p>Use <code>ssh</code> &amp; <b>scp</b></p><li>x</li>"), "Use ssh & scp x");
  assert.equal(toText("&amp;lt;script&amp;gt;"), "&lt;script&gt;");
  assert.equal(toText("<scr<script>ipt>alert(1)"), "alert(1)");
  assert.equal(toText("a <pre><code>skip me</code></pre> b"), "a b");
});

test("the shared header and footer point back at the site's root", () => {
  const html = '<a href="./">Home</a><a href="#tour">Tour</a><a href="download.html">D</a><img src="assets/i.png"><a href="https://x.test/">X</a>';
  assert.equal(
    rootLinks(html, "../../"),
    '<a href="../../">Home</a><a href="../../#tour">Tour</a><a href="../../download.html">D</a><img src="../../assets/i.png"><a href="https://x.test/">X</a>',
  );
});

test("the real docs build: every Markdown page is in the sidebar, and the search index is sound", () => {
  const out = mkdtempSync(join(tmpdir(), "setu-docs-"));
  try {
    const indexHtml = readFileSync(join(repo, "website", "index.html"), "utf8");
    shellFrom(indexHtml); // throws if the home page lost its header, footer or search box
    const written = buildDocs({ repo, out, indexHtml });
    for (const dir of ["user", "developer"]) {
      for (const f of readdirSync(join(repo, "docs", dir)).filter((f) => f.endsWith(".md"))) {
        assert.ok(written.includes(outputPath(`docs/${dir}/${f}`)), `docs/${dir}/${f} has no page`);
      }
    }
    const page = readFileSync(join(out, "docs", "user", "getting-started.html"), "utf8");
    assert.match(page, /<body class="docs-body" data-root="..\/..\/">/);
    assert.match(page, /<a href="getting-started.html" aria-current="page">Getting started<\/a>/);
    assert.match(page, /class="pager-next" href="terminal.html"/);
    assert.ok(!/<script(?![^>]*\bsrc=)/.test(page), "no inline script");

    const js = readFileSync(join(out, "docs", "search-index.js"), "utf8");
    const m = js.match(/^window\.SETU_DOCS = (\[.*\]);\n$/s);
    assert.ok(m, "search index is one assignment");
    const index = JSON.parse(m[1]);
    assert.ok(index.length > 100);
    for (const e of index) assert.match(e.u, /^docs\/[a-z0-9/._-]+(#[\w-]+)?$/);
    assert.ok(index.some((e) => e.t === "Connecting with SSH" && /jump/i.test(e.h)));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
