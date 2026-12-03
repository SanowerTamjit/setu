// Tests for the AI-assistant setup check: `node --test scripts/agents/*.test.mjs`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PLUGIN, checkClaudeMd, checkSettings, docsReminder } from "./check.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("settings must enable the superpowers plugin from its marketplace", () => {
  const good = {
    extraKnownMarketplaces: { "claude-plugins-official": { source: { source: "github", repo: "anthropics/claude-plugins-official" } } },
    enabledPlugins: { [PLUGIN]: true },
  };
  assert.deepEqual(checkSettings(good), []);
  assert.match(checkSettings({})[0], /superpowers/);
  assert.match(checkSettings({ enabledPlugins: { [PLUGIN]: false } })[0], /superpowers/);
  assert.match(checkSettings({ enabledPlugins: { [PLUGIN]: true } })[0], /marketplace/);
});

test("CLAUDE.md must keep the workflow, Enterprise and after-merge rules", () => {
  const all = "## How to work: the superpowers workflow\n## Every change reaches Enterprise\n## After a pull request merges\n";
  assert.deepEqual(checkClaudeMd(all), []);
  const missing = checkClaudeMd("## How to work: the superpowers workflow\n");
  assert.equal(missing.length, 2);
  assert.match(missing.join(" "), /Enterprise/);
  assert.match(missing.join(" "), /After a pull request merges/);
});

test("code changes without docs or website changes get a reminder", () => {
  assert.equal(docsReminder(["crates/setu-ssh/src/lib.rs"]).length, 1);
  assert.equal(docsReminder(["apps/desktop/src/main.ts", "CHANGELOG.md"]).length, 1);
  assert.deepEqual(docsReminder(["crates/setu-ssh/src/lib.rs", "docs/user/ssh.md"]), []);
  assert.deepEqual(docsReminder(["apps/desktop/src/main.ts", "website/index.html"]), []);
  assert.deepEqual(docsReminder(["README.md"]), []);
  assert.deepEqual(docsReminder([".github/workflows/ci.yml"]), []);
  assert.deepEqual(docsReminder([]), []);
});

test("this repository passes its own check", () => {
  const settings = JSON.parse(readFileSync(join(repo, ".claude", "settings.json"), "utf8"));
  assert.deepEqual(checkSettings(settings), []);
  assert.deepEqual(checkClaudeMd(readFileSync(join(repo, "CLAUDE.md"), "utf8")), []);
});
