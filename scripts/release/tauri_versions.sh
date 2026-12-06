#!/usr/bin/env bash
# Checks that the UI's @tauri-apps/api and the app's tauri crate are on the
# same MAJOR.MINOR. `tauri build` refuses to build when they are not, so a
# mismatch (for example a dependency update that moves only one side) would
# break the nightly and the next release, while every other CI job passes.
#
#   tauri_versions.sh
#
# ROOT (default: the repository this script is in) is where Cargo.lock and
# apps/desktop/package.json are read from, so the tests can use a scratch copy.
set -euo pipefail

root=${ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}

die() {
  echo "error: $*" >&2
  exit 1
}

# The version on the line after `name = "tauri"` in Cargo.lock.
crate=$(awk '
  $0 == "name = \"tauri\"" { found = 1; next }
  found && /^version = / { gsub(/^version = "|"$/, ""); print; exit }
  /^\[\[package\]\]/ { found = 0 }
' "$root/Cargo.lock")

# "@tauri-apps/api": "<range>" in package.json, without a leading ^ or ~.
npm=$(sed -n 's/^[[:space:]]*"@tauri-apps\/api":[[:space:]]*"[\^~=]*\([0-9][^"]*\)".*/\1/p' \
  "$root/apps/desktop/package.json" | head -n 1)

[ -n "$crate" ] || die "no tauri crate version in Cargo.lock"
[ -n "$npm" ] || die "no @tauri-apps/api version in apps/desktop/package.json"

minor() { echo "$1" | cut -d. -f1,2; }

if [ "$(minor "$crate")" != "$(minor "$npm")" ]; then
  die "the tauri crate is $crate but @tauri-apps/api is $npm; tauri build needs the same MAJOR.MINOR. Move @tauri-apps/api to $(minor "$crate").x (or update the crate) before releasing."
fi
echo "ok: tauri $crate and @tauri-apps/api $npm"
