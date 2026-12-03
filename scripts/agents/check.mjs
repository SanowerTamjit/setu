// Checks the setup that AI coding assistants rely on in this repository:
//
//   node scripts/agents/check.mjs                 # .claude/settings.json and CLAUDE.md
//   node scripts/agents/check.mjs --changed A B   # docs/website reminder for the diff A..B
//
// The first form fails (exit 1) when the superpowers plugin is no longer
// enabled or a standing rule was dropped from CLAUDE.md. The second form only
// warns: it prints a GitHub Actions warning when app or crate code changed but
// no documentation or website file did.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PLUGIN = "superpowers@claude-plugins-official";
const MARKETPLACE = PLUGIN.split("@")[1];

// Headings CLAUDE.md must keep: the owner's standing rules.
const REQUIRED_HEADINGS = [
  "## How to work: the superpowers workflow",
  "## Every change reaches Enterprise",
  "## After a pull request merges",
];

export function checkSettings(settings) {
  const problems = [];
  if (settings?.enabledPlugins?.[PLUGIN] !== true) {
    problems.push(`.claude/settings.json must set enabledPlugins["${PLUGIN}"] to true (the superpowers workflow)`);
  } else if (!settings?.extraKnownMarketplaces?.[MARKETPLACE]?.source) {
    problems.push(`.claude/settings.json must list the "${MARKETPLACE}" marketplace in extraKnownMarketplaces`);
  }
  return problems;
}

export function checkClaudeMd(text) {
  const lines = new Set(text.split("\n").map((l) => l.trim()));
  return REQUIRED_HEADINGS.filter((h) => !lines.has(h)).map((h) => `CLAUDE.md lost the section "${h}"`);
}

const isCode = (f) => /^(apps|crates)\//.test(f);
const isDocs = (f) => /^(docs|website)\//.test(f) || ["README.md", "ROADMAP.md", "EDITIONS.md"].includes(f);

export function docsReminder(changed) {
  if (!changed.some(isCode) || changed.some(isDocs)) return [];
  return [
    "App or crate code changed but no docs/, website/, README.md or ROADMAP.md file did. " +
      "Update the matching user or developer guide page and the website (CLAUDE.md, \"After a pull request merges\"), " +
      "or say in the PR why nothing changes for readers.",
  ];
}

function main(args) {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  if (args[0] === "--changed") {
    const [base, head] = args.slice(1);
    const out = execFileSync("git", ["diff", "--name-only", base, head], { cwd: repo, encoding: "utf8" });
    for (const w of docsReminder(out.split("\n").filter(Boolean))) console.log(`::warning::${w}`);
    return 0;
  }
  const settings = JSON.parse(readFileSync(join(repo, ".claude", "settings.json"), "utf8"));
  const problems = [...checkSettings(settings), ...checkClaudeMd(readFileSync(join(repo, "CLAUDE.md"), "utf8"))];
  for (const p of problems) console.error(p);
  if (problems.length === 0) console.log("AI assistant setup OK: superpowers enabled, standing rules present.");
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
