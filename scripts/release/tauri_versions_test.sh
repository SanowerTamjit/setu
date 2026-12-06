#!/usr/bin/env bash
# Tests for tauri_versions.sh. Run: scripts/release/tauri_versions_test.sh
# Each case writes a scratch Cargo.lock and package.json and points the
# script at them with ROOT.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
script="$here/tauri_versions.sh"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
failures=0

# make_repo <dir> <tauri-crate-version> <@tauri-apps/api-version>
make_repo() {
  mkdir -p "$1/apps/desktop"
  cat > "$1/Cargo.lock" <<LOCK
[[package]]
name = "tauri-build"
version = "9.9.9"

[[package]]
name = "tauri"
version = "$2"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "tauri-utils"
version = "9.9.9"
LOCK
  printf '{\n  "dependencies": {\n    "@tauri-apps/api": "%s"\n  },\n  "devDependencies": {\n    "@tauri-apps/cli": "9.9.9"\n  }\n}\n' "$3" > "$1/apps/desktop/package.json"
}

expect() { # expect <ok|fail> <name> <dir>
  if ROOT="$3" bash "$script" > "$scratch/out" 2>&1; then got=ok; else got=fail; fi
  if [ "$got" = "$1" ]; then echo "ok:   $2"; else echo "FAIL: $2 (wanted $1, got $got)"; cat "$scratch/out"; failures=$((failures + 1)); fi
}

make_repo "$scratch/same" 2.12.7 2.12.5
expect ok "same major.minor passes, patches may differ" "$scratch/same"

make_repo "$scratch/caret" 2.12.7 "^2.12.0"
expect ok "a caret range is read by its version" "$scratch/caret"

make_repo "$scratch/ahead" 2.12.7 2.13.0
expect fail "@tauri-apps/api a minor ahead of the tauri crate fails" "$scratch/ahead"

make_repo "$scratch/behind" 2.13.1 2.12.5
expect fail "@tauri-apps/api a minor behind the tauri crate fails" "$scratch/behind"

make_repo "$scratch/major" 3.0.0 2.12.5
expect fail "different major fails" "$scratch/major"

mkdir -p "$scratch/missing/apps/desktop"
echo '{}' > "$scratch/missing/apps/desktop/package.json"
: > "$scratch/missing/Cargo.lock"
expect fail "missing versions fail instead of passing" "$scratch/missing"

expect ok "this repository's versions match" "$(cd "$here/../.." && pwd)"

if [ "$failures" -ne 0 ]; then echo "$failures failed"; exit 1; fi
echo "all passed"
