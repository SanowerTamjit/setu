#!/usr/bin/env node
// Builds the project website (website/) into a folder ready for GitHub Pages
// and checks it. No dependencies: `node scripts/website/build.mjs [out-dir]`.
//
// The site reuses the user guide's screenshots (docs/user/images) instead of
// keeping copies, so they are copied in here, and docs/ itself is turned into
// the site's docs pages (scripts/website/docs.mjs). Checks, each a hard failure:
// - every local href/src in every page points at a file in the output, and
//   a link to #section of another page names a heading that is there;
// - no inline <script> or style="" (the pages' Content-Security-Policy
//   allows only files from the site itself);
// - no placeholder is left in a page;
// - every page has a title, a description, a viewport and the CSP.

import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDocs } from "./docs.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const src = join(repo, "website");
const out = resolve(process.argv[2] ?? join(repo, "target", "website"));

// The output folder is deleted first, so never let it be the repository, the
// sources or a folder that holds them.
if ([repo, src].some((p) => p === out || p.startsWith(out + sep))) {
  throw new Error(`refusing to build into ${out}`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(src, out, { recursive: true });
cpSync(join(repo, "docs", "user", "images"), join(out, "images"), { recursive: true });
const docPages = buildDocs({ repo, out, indexHtml: readFileSync(join(src, "index.html"), "utf8") });

const errors = [];
const pages = readdirSync(out, { recursive: true })
  .map((f) => f.split(sep).join("/"))
  .filter((f) => f.endsWith(".html"));

for (const page of pages) {
  const html = readFileSync(join(out, page), "utf8");
  const where = (msg) => errors.push(`${page}: ${msg}`);

  for (const need of [
    /<title>[^<]+<\/title>/,
    /<meta name="description" content="[^"]+">/,
    /<meta name="viewport"/,
    /<meta http-equiv="Content-Security-Policy"/,
    /<html lang="en">/,
  ]) {
    if (!need.test(html)) where(`missing ${need}`);
  }

  if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) where("inline <script> (blocked by the CSP)");
  if (/\sstyle="/i.test(html)) where('inline style="" (blocked by the CSP)');
  // Generated docs pages quote the docs, which may say "todo" on purpose.
  if (!docPages.includes(page) && /CONTACT_EMAIL|TODO|lorem ipsum/i.test(html)) where("placeholder left in the page");

  // The task tour names its screenshots in data-img (relative to images/).
  const refs = [...html.matchAll(/\s(href|src|poster)="([^"]*)"/g)].map((m) => [m[1], m[2]]);
  for (const [, img] of html.matchAll(/\sdata-img="([^"]*)"/g)) refs.push(["data-img", `images/${img}`]);
  for (const [attr, value] of refs) {
    if (/^(https?:|mailto:|#)/.test(value)) continue;
    if (/^(javascript:|data:|\/\/)/i.test(value)) {
      where(`${attr}="${value}" is not allowed`);
      continue;
    }
    const path = value.split("#")[0].split("?")[0];
    const base = join(out, dirname(page));
    const target = normalize(join(base, path === "" || path.endsWith("/") ? path + "index.html" : path));
    if (!target.startsWith(out)) {
      where(`${attr}="${value}" leaves the site`);
      continue;
    }
    // Read the target once: it must be a file and, for a link to a section of
    // another page, hold a heading with that id.
    let body;
    try {
      body = readFileSync(target, target.endsWith(".html") ? "utf8" : undefined);
    } catch {
      where(`${attr}="${value}" not found`);
      continue;
    }
    const hash = value.includes("#") ? value.split("#")[1] : "";
    if (hash && target.endsWith(".html") && !body.includes(` id="${hash}"`)) {
      where(`${attr}="${value}": no #${hash} on that page`);
    }
  }
}

if (!pages.includes("index.html") || !pages.includes("404.html")) {
  errors.push("index.html and 404.html are both needed");
}

if (errors.length) {
  console.error(errors.map((e) => `website: ${e}`).join("\n"));
  process.exit(1);
}
console.log(`website: built ${pages.length} pages (${docPages.length} of them docs) into ${relative(process.cwd(), out) || "."}`);
