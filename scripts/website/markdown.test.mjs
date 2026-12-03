// Tests for the docs Markdown renderer: `node --test scripts/website/`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeHtml, renderMarkdown, slugify } from "./markdown.mjs";

const html = (md, opts) => renderMarkdown(md, opts).html;

test("slugs match GitHub's heading ids", () => {
  assert.equal(slugify("Signing in with a security key"), "signing-in-with-a-security-key");
  assert.equal(slugify("The `setu` command line"), "the-setu-command-line");
  assert.equal(slugify("Security checklist (check every change against it)"), "security-checklist-check-every-change-against-it");
  assert.equal(slugify("Files (SFTP)"), "files-sftp");
  assert.equal(slugify("Work memory & automation"), "work-memory--automation");
});

test("headings get ids, the first h1 is the title, duplicates are numbered", () => {
  const r = renderMarkdown("# Title\n\n## Setup\n\n### Setup\n\n## Setup");
  assert.equal(r.title, "Title");
  assert.deepEqual(
    r.headings.map((h) => [h.level, h.id]),
    [
      [2, "setup"],
      [3, "setup-1"],
      [2, "setup-2"],
    ],
  );
  assert.match(r.html, /<h2 id="setup">Setup<a class="anchor" href="#setup"/);
});

test("text is always escaped: raw HTML never reaches the page", () => {
  const out = html('Run <script>alert(1)</script> and <img src=x onerror="y">\n\n`<host>`');
  assert.ok(!out.includes("<script"));
  assert.ok(!out.includes("<img src=x"));
  assert.match(out, /&lt;script&gt;/);
  assert.match(out, /<code>&lt;host&gt;<\/code>/);
});

test("inline marks: bold, italic, code, and code keeps its stars", () => {
  assert.equal(html("**Bold** and *it* and `a*b*c`"), "<p><strong>Bold</strong> and <em>it</em> and <code>a*b*c</code></p>");
  assert.equal(html("the button becomes **Check *host***"), "<p>the button becomes <strong>Check <em>host</em></strong></p>");
  // snake_case and globs are not italics
  assert.equal(html("id_ed25519_sk and Host *"), "<p>id_ed25519_sk and Host *</p>");
});

test("links and images go through the rewriters; unsafe schemes are dropped", () => {
  const out = html("[Guide](ssh.md#keys) ![Shot](images/a.png) [x](javascript:alert(1))", {
    link: (h) => h.replace(/\.md/, ".html"),
    image: (s) => "../../" + s,
  });
  assert.match(out, /<a href="ssh.html#keys">Guide<\/a>/);
  assert.match(out, /<img src="..\/..\/images\/a.png" alt="Shot" loading="lazy">/);
  assert.ok(!out.includes("javascript:"));
  assert.match(html("[a](https://x.test)"), /<a href="https:\/\/x.test" rel="noopener">a<\/a>/);
});

test("a link with code in its text", () => {
  assert.equal(html("See [`CLAUDE.md`](../../CLAUDE.md)."), '<p>See <a href="../../CLAUDE.md"><code>CLAUDE.md</code></a>.</p>');
});

test("an image on its own line becomes a figure", () => {
  assert.equal(html("![Alt](images/x.png)"), '<figure><img src="images/x.png" alt="Alt" loading="lazy"></figure>');
});

test("tables, with code that contains a pipe and escaped pipes", () => {
  const out = html("| A | B |\n|---|:---:|\n| `x|y` | 1 \\| 2 |\n| **b** | |");
  assert.match(out, /<thead><tr><th>A<\/th><th class="al-center">B<\/th><\/tr><\/thead>/);
  assert.match(out, /<td><code>x\|y<\/code><\/td><td class="al-center">1 \| 2<\/td>/);
  assert.match(out, /<td><strong>b<\/strong><\/td><td class="al-center"><\/td>/);
});

test("a table with an empty header row has no thead", () => {
  assert.ok(!html("| | |\n|---|---|\n| a | b |").includes("<thead>"));
});

test("nested lists, and a fenced block inside a list item", () => {
  const md = [
    "- one",
    "  - inner **a**",
    "  - inner b",
    "- two",
    "",
    "1. first",
    "2. second",
    "   ```sh",
    "   echo hi",
    "   ```",
    "3. third",
  ].join("\n");
  const out = html(md);
  assert.match(out, /<ul><li>one<ul><li>inner <strong>a<\/strong><\/li><li>inner b<\/li><\/ul><\/li><li>two<\/li><\/ul>/);
  assert.match(out, /<ol><li>first<\/li><li>second<pre data-lang="sh"><code class="language-sh">echo hi<\/code><\/pre><\/li><li>third<\/li><\/ol>/);
});

test("an ordered list keeps its start number", () => {
  assert.match(html("3. three\n4. four"), /<ol start="3">/);
});

test("fenced code is escaped and keeps its indentation", () => {
  const out = html("```rust\nfn main() {\n    let a = 1 < 2;\n}\n```");
  assert.equal(out, '<pre data-lang="rust"><code class="language-rust">fn main() {\n    let a = 1 &lt; 2;\n}</code></pre>');
});

test("block quotes hold Markdown", () => {
  assert.equal(html("> Setu is **pre-1.0**.\n> Still changing."), "<blockquote><p>Setu is <strong>pre-1.0</strong>. Still changing.</p></blockquote>");
});

test("paragraph lines join, and a paragraph stops at a list or heading", () => {
  assert.equal(html("a\nb\n- c\n## D"), '<p>a b</p>\n<ul><li>c</li></ul>\n<h2 id="d">D<a class="anchor" href="#d" aria-label="Link to this section"></a></h2>');
});

test("escapeHtml covers quotes", () => {
  assert.equal(escapeHtml(`<a href="x" title='y'>&`), "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;");
});
