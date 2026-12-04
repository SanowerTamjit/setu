// Checks the web build (dist-web) against the gateway's Content-Security-Policy:
//   default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self';
//   frame-ancestors 'none'; require-trusted-types-for 'script'
// Nothing may need 'unsafe-inline', a data: URL or another origin. Run by
// `pnpm build:web` after vite; exits 1 and lists every problem.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Problems in index.html: inline scripts and styles, inline event handlers, style attributes. */
export function checkHtml(html) {
  const problems = [];
  // Look at every opening tag; never hunt for the closing tag with a regex (end tags
  // like "</script\t\n bar>" are valid HTML and would slip past it).
  for (const m of html.matchAll(/<script\b[^>]*>/gi)) {
    if (!/\bsrc\s*=/i.test(m[0])) problems.push("<script> without src");
    const rest = html.slice(m.index + m[0].length);
    const lt = rest.indexOf("<");
    const body = lt === -1 ? rest : rest.slice(0, lt);
    if (body.trim() !== "" || lt === -1 || !/^<\/script/i.test(rest.slice(lt, lt + 8))) problems.push("inline <script> body");
  }
  if (/<style\b/i.test(html)) problems.push("inline <style> element");
  if (/<[^>]+\sstyle\s*=/i.test(html)) problems.push("style= attribute");
  if (/<[^>]+\son[a-z]+\s*=/i.test(html)) problems.push("inline event-handler attribute (on…=)");
  return problems;
}

/**
 * URL strings that sit in the bundle as inert text and are never fetched, each
 * one exact. A new URL (a new fetch, a CDN, a font host) is not on this list and
 * fails the build, so it has to be looked at.
 */
export const INERT_URLS = new Set([
  "http://www.w3.org/2000/svg", // the SVG XML namespace used by createElementNS, not an address
  "https://rolldown.rs/in-depth/bundling-cjs#require-external-modules", // a docs link in the bundler's runtime error text
  "https://github.com/romkatv/powerlevel10k.git", // a hint in Prompt themes text (desktop only)
  "http://localhost:11434/v1", // Assistant presets, desktop only: Ollama
  "http://localhost:1234/v1", // Assistant presets, desktop only: LM Studio
  "https://api.openai.com/v1", // Assistant presets, desktop only
  "https://api.anthropic.com", // Assistant presets, desktop only
  "https://…/v1", // Assistant placeholder text, desktop only
  "http://localhost", // Assistant URL validation, desktop only
]);

/** Problems in any text file: http(s) origins and data: URLs. */
export function checkText(name, text) {
  const problems = [];
  for (const m of text.matchAll(/https?:\/\/[^\s"'`)<>\\]+/gi)) {
    if (!INERT_URLS.has(m[0])) problems.push(`${name}: external URL ${m[0]}`);
  }
  for (const m of text.matchAll(/\b(?:wss?):\/\/[^\s"'`)<>\\]+/gi)) problems.push(`${name}: WebSocket URL ${m[0]}`);
  // Protocol-relative URLs: "//host/path" in a string or url(), not a comment or a regex.
  for (const m of text.matchAll(/(?:["'`(]|=)\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+[^\s"'`)<>\\]*/gi)) problems.push(`${name}: protocol-relative URL ${m[0].slice(1)}`);
  if (/javascript:/i.test(text)) problems.push(`${name}: javascript: string`);
  if (/url\(\s*["']?data:/i.test(text) || (/\.html?$/.test(name) && /=\s*["']data:/i.test(text))) problems.push(`${name}: data: URL`);
  return problems;
}

/** Problems in JavaScript that a CSP without 'unsafe-eval' would break. */
export function checkJs(name, js) {
  const problems = [];
  if (/\bnew\s+Function\s*\(/.test(js)) problems.push(`${name}: new Function(...)`);
  if (/\beval\s*\(/.test(js)) problems.push(`${name}: eval(...)`);
  return problems;
}

function files(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

export function checkDir(dir) {
  const problems = [];
  for (const path of files(dir)) {
    const name = relative(dir, path);
    if (!/\.(html?|js|mjs|css|svg|json|webmanifest|map)$/.test(name)) continue;
    const text = readFileSync(path, "utf8");
    if (name === "index.html") problems.push(...checkHtml(text).map((p) => `index.html: ${p}`));
    if (/\.html?$/.test(name) && name !== "index.html") problems.push(...checkHtml(text).map((p) => `${name}: ${p}`));
    problems.push(...checkText(name, text));
    if (/\.m?js$/.test(name)) problems.push(...checkJs(name, text));
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "dist-web");
  const problems = checkDir(dir);
  if (problems.length > 0) {
    console.error(`dist-web does not fit the web Content-Security-Policy:\n${problems.map((p) => "  " + p).join("\n")}`);
    process.exit(1);
  }
  console.log("dist-web: no inline script, style or handler, no external URL, no data: URL");
}
