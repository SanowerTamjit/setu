// Writes files under a fresh temp directory (plain JS: the UI has no Node types).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export function makeTree(files) {
  const dir = mkdtempSync(join(tmpdir(), "setu-web-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

export function removeTree(dir) {
  rmSync(dir, { recursive: true });
}
