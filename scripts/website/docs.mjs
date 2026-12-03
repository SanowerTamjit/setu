// Turns docs/ (the user guide, the developer guide and the security docs)
// into pages of the website, in the site's own design. No dependencies.
//
// The Markdown in docs/ stays the single source: these pages are generated
// into the build output on every build and never committed. The sidebar order
// comes from each guide's README (its sections and the links in them), so a
// new page shows up where the README lists it.

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { escapeHtml, renderMarkdown } from "./markdown.mjs";

const REPO_URL = "https://github.com/SanowerTamjit/setu";
const CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src https://api.github.com; media-src 'self'; base-uri 'none'; form-action 'none'";

// ------------------------------------------------------------------ the plan

// Which Markdown file becomes which page (paths are repo-relative, "/").
export function outputPath(src) {
  if (src === "docs/README.md") return "docs/overview.html";
  if (/^docs\/[a-z]+\/README\.md$/.test(src)) return src.replace(/README\.md$/, "index.html");
  return src.replace(/\.md$/, ".html");
}

// The pages a guide's README links to, grouped under its "## " headings, in
// order. Each page appears once.
export function navFromReadme(readmeSrc, dir) {
  const groups = [];
  const seen = new Set([`${dir}/README.md`]);
  let group = null;
  for (const line of readmeSrc.split("\n")) {
    const h = line.match(/^##\s+(.*)$/);
    if (h) {
      group = { title: h[1].trim(), items: [] };
      groups.push(group);
      continue;
    }
    if (!group) continue;
    for (const m of line.matchAll(/\[([^\]]+)\]\(([^)#\s]+\.md)(#[^)]*)?\)/g)) {
      if (m[2].includes("/")) continue; // another folder
      const file = `${dir}/${m[2]}`;
      if (seen.has(file)) continue;
      seen.add(file);
      group.items.push({ label: m[1].replace(/\*\*|`/g, ""), src: file });
    }
  }
  return groups.filter((g) => g.items.length);
}

// A guide README's table rows: page file → "What it covers" (for the landing).
export function blurbsFromReadme(readmeSrc, dir) {
  const out = new Map();
  for (const line of readmeSrc.split("\n")) {
    const m = line.match(/^\|\s*\[[^\]]+\]\(([^)\s/]+\.md)\)\s*\|\s*(.+?)\s*\|\s*$/);
    if (m) out.set(`${dir}/${m[1]}`, m[2]);
  }
  return out;
}

function plan(repo) {
  const read = (p) => readFileSync(join(repo, p), "utf8");
  const sections = [];
  for (const [key, title] of [
    ["user", "User guide"],
    ["developer", "Developer guide"],
  ]) {
    const dir = `docs/${key}`;
    const readme = read(`${dir}/README.md`);
    const groups = [{ title: "", items: [{ label: "Overview", src: `${dir}/README.md` }] }, ...navFromReadme(readme, dir)];
    const listed = new Set(groups.flatMap((g) => g.items.map((i) => i.src)));
    const rest = readdirSync(join(repo, dir))
      .filter((f) => f.endsWith(".md") && !listed.has(`${dir}/${f}`))
      .sort()
      .map((f) => ({ label: titleOf(read(`${dir}/${f}`)) ?? f, src: `${dir}/${f}` }));
    if (rest.length) groups.push({ title: "More", items: rest });
    sections.push({ key, title, groups, blurbs: blurbsFromReadme(readme, dir) });
  }
  sections.push({
    key: "project",
    title: "Project and security",
    groups: [
      {
        title: "",
        items: [
          { label: "Overview and modules", src: "docs/README.md" },
          { label: "Threat model", src: "docs/security/threat-model.md" },
          { label: "Phase 1 security review", src: "docs/security/phase1-review.md" },
        ],
      },
    ],
    blurbs: new Map(),
  });
  return sections;
}

function titleOf(md) {
  const m = md.match(/^#\s+(.*)$/m);
  return m ? m[1].replace(/`/g, "").trim() : null;
}

// ------------------------------------------------------------------ links

function rel(fromPage, toPath) {
  const r = posix.relative(posix.dirname(fromPage), toPath);
  return r === "" ? posix.basename(toPath) : r;
}

// Rewrites a link in `src` (a docs Markdown file) for the page `out`.
export function rewriteLink(href, src, out, pages) {
  if (/^(https?:|mailto:|#)/i.test(href)) return href;
  const [path, hash = ""] = href.split(/(?=#)/);
  const target = posix.normalize(posix.join(posix.dirname(src), path));
  if (pages.has(target)) return rel(out, pages.get(target)) + hash;
  if (target.startsWith("docs/user/images/") && /\.[a-z0-9]+$/i.test(target)) return rel(out, target.replace("docs/user/", ""));
  if (target.startsWith("..")) return href; // outside the repository: leave it
  const isDir = path.endsWith("/") || !/\.[a-z0-9]+$/i.test(target);
  return `${REPO_URL}/${isDir ? "tree" : "blob"}/master/${target.replace(/\/$/, "")}${hash}`;
}

// ------------------------------------------------------------------ the shell

// The header, footer and search box of the home page, reused on every docs
// page with their links pointed back at the site's root.
export function shellFrom(indexHtml) {
  const cut = (start, end) => {
    const a = indexHtml.indexOf(start);
    const b = indexHtml.indexOf(end, a);
    if (a < 0 || b < 0) throw new Error(`docs: index.html has no ${start}…${end}`);
    return indexHtml.slice(a, b + end.length);
  };
  return {
    header: cut('<header class="nav"', "</header>"),
    footer: cut('<footer class="footer"', "</footer>"),
    palette: cut('<div class="palette"', "</div>\n  </div>"),
  };
}

export function rootLinks(html, root) {
  return html.replace(/\s(href|src)="([^"]*)"/g, (all, attr, v) => {
    if (/^(https?:|mailto:)/i.test(v)) return all;
    if (v.startsWith("#")) return ` ${attr}="${root}${v}"`;
    if (v === "./") return ` ${attr}="${root || "./"}"`;
    return ` ${attr}="${root}${v.replace(/^\.\//, "")}"`;
  });
}

function head({ title, description, root }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="${CSP}">
  <meta name="referrer" content="strict-origin-when-cross-origin">
  <meta name="theme-color" content="#07080a">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:image" content="${root}media/hero-poster.jpg">
  <meta property="og:type" content="article">
  <link rel="icon" href="${root}assets/icon-128.png" type="image/png">
  <link rel="preload" href="${root}assets/fonts/inter-extrabold.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="${root}assets/site.css">
  <link rel="stylesheet" href="${root}assets/docs.css">
  <script src="${root}assets/theme.js"></script>
  <script src="${root}assets/site.js" defer></script>
  <script src="${root}assets/docs.js" defer></script>
  <script src="${root}docs/search-index.js" defer></script>
</head>`;
}

function chrome(shell, root) {
  const header = rootLinks(shell.header, root).replace(
    /<a href="[^"]*docs\/">Docs<\/a>/,
    (a) => a.replace("<a ", '<a aria-current="page" '),
  );
  return { header, footer: rootLinks(shell.footer, root), palette: shell.palette };
}

const ICON = {
  search:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
  menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h10"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 17l6-5-6-5M12 19h8"/></svg>',
  developer:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 6l-6 6 6 6M16 6l6 6-6 6"/></svg>',
  project:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/></svg>',
  arrow:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
};

function sidebar(sections, currentOut, pages) {
  return sections
    .map((sec) => {
      const open = sec.groups.some((g) => g.items.some((i) => pages.get(i.src) === currentOut));
      const groups = sec.groups
        .map((g) => {
          const items = g.items
            .map((i) => {
              const href = rel(currentOut, pages.get(i.src));
              const cur = pages.get(i.src) === currentOut ? ' aria-current="page"' : "";
              return `<li><a href="${href}"${cur}>${escapeHtml(i.label)}</a></li>`;
            })
            .join("");
          const t = g.title ? `<p class="docs-nav-group">${escapeHtml(g.title)}</p>` : "";
          return `${t}<ul>${items}</ul>`;
        })
        .join("");
      return `<details class="docs-nav-sec"${open ? " open" : ""}><summary><i class="ico">${ICON[sec.key]}</i>${escapeHtml(sec.title)}</summary>${groups}</details>`;
    })
    .join("\n");
}

// Plain text from rendered HTML (for descriptions and the search index).
// Tags are removed until none are left, then entities are decoded in one
// pass, so "&amp;lt;" becomes "&lt;" and never "<". The result is always
// escaped again (or written with textContent) wherever it is shown.
const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
export function toText(html) {
  let s = String(html)
    .replace(/<pre[\s\S]*?<\/pre>/g, " ")
    .replace(/<\/(p|li|td|th|h\d|tr|blockquote|figure)>|<br>/g, " ");
  let prev;
  do {
    prev = s;
    s = s.replace(/<[^<>]*>/g, "");
  } while (s !== prev);
  s = s.replace(/[<>]/g, "");
  return s.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e]).replace(/\s+/g, " ").trim();
}

function description(html, fallback) {
  const m = html.match(/<p>([\s\S]*?)<\/p>/);
  const text = m ? toText(m[1]) : fallback;
  return text.length > 158 ? text.slice(0, 155).replace(/\s+\S*$/, "") + "…" : text;
}

const stripTags = toText;

// ------------------------------------------------------------------ build

export function buildDocs({ repo, out, indexHtml }) {
  const sections = plan(repo);
  const order = sections.flatMap((s) => s.groups.flatMap((g) => g.items.map((i) => ({ ...i, section: s }))));
  const pages = new Map(order.map((i) => [i.src, outputPath(i.src)]));
  const shell = shellFrom(indexHtml);
  const index = [];
  const written = [];

  order.forEach((item, n) => {
    const outPath = pages.get(item.src);
    const root = "../".repeat(outPath.split("/").length - 1);
    const md = readFileSync(join(repo, item.src), "utf8");
    const r = renderMarkdown(md, {
      link: (h) => rewriteLink(h, item.src, outPath, pages),
      image: (s) => rewriteLink(s, item.src, outPath, pages),
    });
    const title = r.title ?? item.label;
    const { header, footer, palette } = chrome(shell, root);
    const words = stripTags(r.html).split(" ").length;
    const minutes = Math.max(1, Math.round(words / 220));
    // The page's own h1 goes in the header block, with the kicker and reading time.
    const body = r.html.replace(/^<h1 id="[^"]*">[\s\S]*?<\/h1>\n?/, "");
    const toc = r.headings
      .filter((h) => h.level <= 3)
      .map((h) => `<li class="l${h.level}"><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`)
      .join("");
    const prev = order[n - 1];
    const next = order[n + 1];
    const pager = (it, dir) =>
      it
        ? `<a class="pager-${dir}" href="${rel(outPath, pages.get(it.src))}"><small>${dir === "prev" ? "Previous" : "Next"}</small><b>${escapeHtml(it.label)}</b></a>`
        : "<span></span>";
    const crumbs = `<a href="${rel(outPath, "docs/index.html")}">Docs</a><span aria-hidden="true">/</span><a href="${rel(outPath, pages.get(order.find((o) => o.section === item.section).src))}">${escapeHtml(item.section.title)}</a>`;

    const html = `${head({ title: `${title} · Setu docs`, description: description(body, title), root })}
<body class="docs-body" data-root="${root}">
  <a class="skip" href="#main">Skip to content</a>
  <div class="docs-progress" data-progress aria-hidden="true"></div>

  ${header}

  <div class="docs-shell">
    <aside class="docs-side" id="docs-side" data-docs-side aria-label="All docs">
      <button class="docs-search" type="button" data-palette-open>${ICON.search}<span>Search the docs</span><kbd data-kbd>Ctrl K</kbd></button>
      <nav class="docs-nav">
${sidebar(sections, outPath, pages)}
      </nav>
    </aside>
    <div class="docs-scrim" data-docs-scrim></div>

    <main id="main" class="docs-main">
      <div class="docs-topbar">
        <button class="docs-menu" type="button" data-docs-menu aria-expanded="false" aria-controls="docs-side">${ICON.menu}<span>Menu</span></button>
        <nav class="crumbs" aria-label="Breadcrumb">${crumbs}</nav>
      </div>
      <article class="prose" data-prose>
        <header class="docs-head">
          <h1 id="top">${r.titleHtml ?? escapeHtml(title)}</h1>
          <p class="docs-meta"><span>${minutes} min read</span><a href="${REPO_URL}/blob/master/${item.src}">${ICON.edit}Edit this page on GitHub</a></p>
        </header>
${body}
      </article>
      <nav class="docs-pager" aria-label="Previous and next page">${pager(prev, "prev")}${pager(next, "next")}</nav>
    </main>

    <aside class="docs-toc" aria-label="On this page">
      ${toc ? `<p>On this page</p><ul data-toc>${toc}</ul>` : ""}
      <a class="toc-top" href="#top">Back to top</a>
    </aside>
  </div>

  <div class="lightbox" data-lightbox role="dialog" aria-modal="true" aria-label="Screenshot, full size"><img alt="" data-lightbox-img src="${root}assets/icon-128.png"></div>

  ${footer}

  ${palette}
</body>
</html>
`;
    const dest = join(out, outPath);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, html);
    written.push(outPath);

    // Search: one entry for the page and one for each section of it.
    const parts = body.split(/(?=<h[23] id=")/);
    parts.forEach((part, k) => {
      const hm = part.match(/^<h([23]) id="([^"]+)">([\s\S]*?)<\/h\1>/);
      const text = stripTags(hm ? part.slice(hm[0].length) : part);
      index.push({
        t: title,
        h: hm ? stripTags(hm[3]) : "",
        u: outPath + (hm ? `#${hm[2]}` : ""),
        g: item.section.title,
        x: text.slice(0, k === 0 ? 260 : 200),
      });
    });
  });

  // The landing page.
  const landing = landingPage({ sections, pages, shell });
  writeFileSync(join(out, "docs", "index.html"), landing);
  written.push("docs/index.html");

  // The search index is a script (the CSP allows scripts from the site, not
  // fetch), read by the search box on every page.
  writeFileSync(join(out, "docs", "search-index.js"), `window.SETU_DOCS = ${JSON.stringify(index)};\n`);
  return written;
}

function landingPage({ sections, pages, shell }) {
  const outPath = "docs/index.html";
  const root = "../";
  const { header, footer, palette } = chrome(shell, root);
  const card = (sec, lead) => {
    const first = pages.get(sec.groups[0].items[0].src);
    const count = sec.groups.reduce((n, g) => n + g.items.length, 0);
    return `<a class="card doc-card reveal" href="${rel(outPath, first)}">
            <i class="ico">${ICON[sec.key]}</i>
            <h2>${escapeHtml(sec.title)}</h2>
            <p>${lead}</p>
            <span class="doc-card-foot">Open the guide · ${count} pages ${ICON.arrow}</span>
          </a>`;
  };
  const user = sections.find((s) => s.key === "user");
  const popular = [
    "getting-started",
    "ssh",
    "hosts",
    "files",
    "vault",
    "workflows",
    "monitoring",
    "server-management",
    "tunnels",
  ]
    .map((n) => user.groups.flatMap((g) => g.items).find((i) => i.src === `docs/user/${n}.md`))
    .filter(Boolean)
    .map((i) => {
      const blurb = user.blurbs.get(i.src) ?? (i.src.endsWith("getting-started.md") ? "Install, first launch, connect to a server and copy a file in a few minutes." : "");
      return `<a class="card topic reveal" href="${rel(outPath, pages.get(i.src))}"><b>${escapeHtml(i.label)}</b><span>${escapeHtml(blurb.replace(/`/g, ""))}</span></a>`;
    })
    .join("\n          ");
  const all = sections
    .map(
      (sec) => `<div class="all-col reveal"><h3>${escapeHtml(sec.title)}</h3>${sec.groups
        .map(
          (g) =>
            `${g.title ? `<p class="docs-nav-group">${escapeHtml(g.title)}</p>` : ""}<ul>${g.items
              .map((i) => `<li><a href="${rel(outPath, pages.get(i.src))}">${escapeHtml(i.label)}</a></li>`)
              .join("")}</ul>`,
        )
        .join("")}</div>`,
    )
    .join("\n        ");

  return `${head({
    title: "Setu documentation: user guide and developer guide",
    description: "Learn Setu: install it, connect to servers, manage hosts, copy files, keep passwords in the vault and automate with workflows. Plus the developer guide and the threat model.",
    root,
  })}
<body class="docs-body docs-landing" data-root="${root}">
  <a class="skip" href="#main">Skip to content</a>

  ${header}

  <main id="main">
    <section class="page-hero docs-hero">
      <div class="bg-grid" aria-hidden="true"></div>
      <div class="glow a" aria-hidden="true"></div>
      <div class="glow b" aria-hidden="true"></div>
      <div class="container">
        <span class="kicker reveal">Documentation</span>
        <h1 class="display reveal">Learn Setu, <span class="grad">step by step.</span></h1>
        <p class="lead reveal">Guides for using Setu every day, for building and changing it, and for how it keeps your servers safe.</p>
        <button class="docs-bigsearch reveal" type="button" data-palette-open>${ICON.search}<span>Search the docs, for example “jump host” or “vault”</span><kbd data-kbd>Ctrl K</kbd></button>
      </div>
    </section>

    <section class="tight-top">
      <div class="container">
        <div class="doc-cards">
          ${card(user, "Install Setu, connect to servers, manage hosts, copy files, keep passwords in the vault, watch servers and automate with workflows.")}
          ${card(sections.find((s) => s.key === "developer"), "Build and run Setu, how it is put together, testing, recipes for common changes and releases.")}
          ${card(sections.find((s) => s.key === "project"), "The modules and phases, the threat model, and the security review: what Setu protects, from whom, and how.")}
        </div>

        <div class="docs-sec-head reveal">
          <span class="kicker teal">Popular</span>
          <h2>Jump straight to a task</h2>
        </div>
        <div class="topics">
          ${popular}
        </div>

        <div class="docs-sec-head reveal">
          <span class="kicker">Everything</span>
          <h2>All the pages</h2>
        </div>
        <div class="all-pages">
        ${all}
        </div>
      </div>
    </section>
  </main>

  ${footer}

  ${palette}
</body>
</html>
`;
}
