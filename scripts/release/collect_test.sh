#!/usr/bin/env bash
# Tests for collect.sh. Run: scripts/release/collect_test.sh
# Each case makes a scratch repository with a fake Tauri bundle folder.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
script="$here/collect.sh"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
failures=0

fail() {
  echo "FAIL: $1"
  failures=$((failures + 1))
}

# make_repo <dir>: a CLI binary, the files packed with it, an empty bundle folder
make_repo() {
  mkdir -p "$1/docs/user" "$1/target/release/bundle/appimage" "$1/target/release/bundle/deb"
  touch "$1/LICENSE" "$1/README.md" "$1/docs/user/cli.md" "$1/target/release/setu"
}

collect() { (cd "$1" && "$script" 1.2.3 linux-x86_64 target/release/setu out) > "$1/log" 2>&1; }

# The Tauri CLI downloads its AppImage tools into the bundle folder. They are
# AppImages too, and must never be shipped as Setu.
repo="$scratch/tools"
make_repo "$repo"
bundle="$repo/target/release/bundle"
echo app > "$bundle/appimage/Setu_1.2.3_amd64.AppImage"
echo app-sig > "$bundle/appimage/Setu_1.2.3_amd64.AppImage.sig"
echo deb > "$bundle/deb/Setu_1.2.3_amd64.deb"
for dir in "$bundle" "$bundle/appimage" "$bundle/zz-tools"; do
  mkdir -p "$dir"
  echo tool > "$dir/linuxdeploy-07333c6-x86_64.AppImage"
  echo tool > "$dir/linuxdeploy-plugin-appimage.AppImage"
done
if ! collect "$repo"; then
  fail "a bundle folder with packaging tools is collected"
elif grep -q linuxdeploy "$repo/log"; then
  # Which file wins depends on the folder order, so look for any copy at all.
  fail "a packaging tool is never copied"
elif [ "$(cat "$repo/out/Setu-1.2.3-linux-x86_64.AppImage")" != app ]; then
  fail "the AppImage is Setu, not a packaging tool"
elif [ "$(cat "$repo/out/Setu-1.2.3-linux-x86_64.AppImage.sig")" != app-sig ]; then
  fail "the AppImage keeps its signature"
elif [ ! -f "$repo/out/Setu-1.2.3-linux-x86_64.deb" ] || [ ! -f "$repo/out/setu-cli-1.2.3-linux-x86_64.tar.gz" ]; then
  fail "the other packages are collected"
fi

# Two packages with the same release name: refuse, never pick one.
repo="$scratch/twice"
make_repo "$repo"
echo old > "$repo/target/release/bundle/deb/Setu_1.2.2_amd64.deb"
echo new > "$repo/target/release/bundle/deb/Setu_1.2.3_amd64.deb"
if collect "$repo"; then fail "two packages for one name are refused"; fi

# Only tools, no Setu package: an error, not an empty release.
repo="$scratch/none"
make_repo "$repo"
echo tool > "$repo/target/release/bundle/appimage/linuxdeploy-x86_64.AppImage"
if collect "$repo"; then fail "a build without a Setu package is refused"; fi

# macOS and Windows names.
repo="$scratch/names"
make_repo "$repo"
for f in Setu_1.2.3_universal.dmg Setu.app.tar.gz Setu_1.2.3_x64_en-US.msi Setu_1.2.3_x64-setup.exe Setu-1.2.3-1.x86_64.rpm; do
  echo "$f" > "$repo/target/release/bundle/$f"
done
if ! collect "$repo"; then
  fail "macOS, Windows and rpm names are collected"
else
  for ext in dmg app.tar.gz msi setup.exe rpm; do
    [ -f "$repo/out/Setu-1.2.3-linux-x86_64.$ext" ] || fail ".$ext is collected"
  done
fi

if [ "$failures" -ne 0 ]; then exit 1; fi
echo "collect.sh: all tests passed"
