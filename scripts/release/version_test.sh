#!/usr/bin/env bash
# Tests for version.sh. Run: scripts/release/version_test.sh
# Each case builds a scratch repository with its own Cargo.toml,
# package.json and CHANGELOG.md and points version.sh at it with ROOT.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
script="$here/version.sh"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
failures=0

# make_repo <dir> <cargo-version> <package-version> <changelog-text>
make_repo() {
  mkdir -p "$1/apps/desktop"
  cat > "$1/Cargo.toml" <<TOML
[workspace]
members = ["crates/*"]

[workspace.package]
version = "$2"
edition = "2021"

[workspace.dependencies]
setu-core = { path = "crates/setu-core", version = "9.9.9" }
TOML
  printf '{\n  "name": "@setu/desktop",\n  "private": true,\n  "version": "%s",\n  "dependencies": { "x": { "version": "9.9.9" } }\n}\n' "$3" > "$1/apps/desktop/package.json"
  printf '%s' "$4" > "$1/CHANGELOG.md"
}

changelog='# Changelog

## [Unreleased]

## [0.2.0] - 2027-01-05

A note about this version.

### Added

- Something new.

## [0.1.0] - 2026-12-01

### Added

- The first things.

[Unreleased]: https://example.invalid/compare/v0.2.0...HEAD
[0.2.0]: https://example.invalid/releases/tag/v0.2.0
'

# expect <name> <want-status> <want-output-substring> -- <args...>
expect() {
  local name=$1 want_status=$2 want_text=$3
  shift 4
  local out status=0
  out=$(ROOT="$repo" "$script" "$@" 2>&1) || status=$?
  if [ "$status" -ne "$want_status" ] || [[ "$out" != *"$want_text"* ]]; then
    echo "FAIL: $name (status $status, want $want_status)"
    echo "$out" | sed 's/^/    /'
    failures=$((failures + 1))
  else
    echo "ok:   $name"
  fi
}

repo="$scratch/good"
make_repo "$repo" 0.2.0 0.2.0 "$changelog"
expect "matching tag passes" 0 "0.2.0" -- check v0.2.0
expect "tag without v is refused" 1 "is not vMAJOR" -- check 0.2.0
expect "tag with a build suffix is refused" 1 "is not vMAJOR" -- check v0.2.0+build
expect "tag with leading zero is refused" 1 "is not vMAJOR" -- check v0.02.0
expect "tag with shell characters is refused" 1 "is not vMAJOR" -- check 'v0.2.0;id'
expect "tag for another version is refused" 1 "the tag says '0.1.0'" -- check v0.1.0
expect "notes are the version's section" 0 "A note about this version." -- notes v0.2.0
expect "missing usage is refused" 1 "usage" -- check

notes=$(ROOT="$repo" "$script" notes v0.2.0)
if [[ "$notes" == *"The first things."* || "$notes" == *"## [0.2.0]"* || "$notes" == *"example.invalid"* ]]; then
  echo "FAIL: notes leak the heading, another version or the link references"
  failures=$((failures + 1))
else
  echo "ok:   notes stop at the next version"
fi
last=$(ROOT="$repo" "$script" notes v0.1.0 | tail -n 1)
if [ "$last" != "- The first things." ] && [ -n "${last//[[:space:]]/}" ]; then
  echo "FAIL: notes of the last version run into the link references: '$last'"
  failures=$((failures + 1))
else
  echo "ok:   notes of the last version stop before the links"
fi

repo="$scratch/pkg-behind"
make_repo "$repo" 0.2.0 0.1.0 "$changelog"
expect "package.json behind is refused" 1 "package.json version is '0.1.0'" -- check v0.2.0

repo="$scratch/cargo-behind"
make_repo "$repo" 0.1.0 0.2.0 "$changelog"
expect "Cargo.toml behind is refused" 1 "Cargo.toml [workspace.package] version is '0.1.0'" -- check v0.2.0

repo="$scratch/no-section"
make_repo "$repo" 0.3.0 0.3.0 "$changelog"
expect "missing changelog section is refused" 1 "no '## [0.3.0]" -- check v0.3.0
expect "notes for a missing section fail" 1 "no section for 0.3.0" -- notes v0.3.0

repo="$scratch/undated"
make_repo "$repo" 0.2.0 0.2.0 "${changelog/'## [0.2.0] - 2027-01-05'/'## [0.2.0]'}"
expect "undated changelog heading is refused" 1 "YYYY-MM-DD" -- check v0.2.0

repo="$scratch/empty"
make_repo "$repo" 0.2.0 0.2.0 '## [Unreleased]

## [0.2.0] - 2027-01-05

## [0.1.0] - 2026-12-01

- x
'
expect "empty changelog section is refused" 1 "is empty" -- check v0.2.0

repo="$scratch/rc"
make_repo "$repo" 0.2.0-rc.1 0.2.0-rc.1 '## [0.2.0-rc.1] - 2027-01-01

- Try it.
'
expect "release candidate passes" 0 "0.2.0-rc.1" -- check v0.2.0-rc.1

# The real repository must agree with itself at every commit: its version
# has a dated changelog section.
real=$(sed -n 's/^version = "\(.*\)"$/\1/p' "$here/../../Cargo.toml" | head -n 1)
repo="$here/../.."
expect "this repository's version $real is releasable" 0 "$real" -- check "v$real"

if [ "$failures" -ne 0 ]; then
  echo "$failures failed"
  exit 1
fi
echo "all passed"
