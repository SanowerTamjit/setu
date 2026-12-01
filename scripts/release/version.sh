#!/usr/bin/env bash
# Checks a release tag against the repository and prints its release notes.
#
#   version.sh check <tag>   e.g. v0.1.0 or v0.2.0-rc.1
#   version.sh notes <tag>   the tag's CHANGELOG.md section, without its heading
#
# `check` fails unless the tag is vMAJOR.MINOR.PATCH (with an optional
# -rc.N / -beta.N / -alpha.N), the same version is in Cargo.toml
# ([workspace.package]) and apps/desktop/package.json, and CHANGELOG.md has
# a "## [X.Y.Z] - YYYY-MM-DD" heading for it. A tag that disagrees with the
# files would publish installers that report the wrong version.
#
# ROOT (default: the repository this script is in) is where the files are
# read from, so the tests can point it at a scratch copy.
set -euo pipefail

root=${ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}

die() {
  echo "error: $*" >&2
  exit 1
}

version_of_tag() {
  local tag=$1
  [[ "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(alpha|beta|rc)\.(0|[1-9][0-9]*))?$ ]] ||
    die "tag '$tag' is not vMAJOR.MINOR.PATCH (optionally -alpha.N, -beta.N or -rc.N)"
  echo "${tag#v}"
}

cargo_version() {
  # The first `version = "…"` after [workspace.package].
  awk '
    /^\[/ { in_ws = ($0 == "[workspace.package]") ; next }
    in_ws && /^version[[:space:]]*=/ {
      sub(/^version[[:space:]]*=[[:space:]]*"/, ""); sub(/".*$/, ""); print; exit
    }
  ' "$root/Cargo.toml"
}

package_version() {
  sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$root/apps/desktop/package.json" | head -n 1
}

# Prints the lines of a version's section, from after its heading to the
# next "## " heading or the link references at the end.
changelog_section() {
  local version=$1
  awk -v v="$version" '
    index($0, "## [" v "] - ") == 1 { found = 1; next }
    found && (/^## / || /^\[[^]]*\]: /) { exit }
    found { print }
    END { if (!found) exit 3 }
  ' "$root/CHANGELOG.md"
}

check() {
  local tag=$1 version cargo pkg
  version=$(version_of_tag "$tag")
  cargo=$(cargo_version)
  pkg=$(package_version)
  [ "$cargo" = "$version" ] || die "Cargo.toml [workspace.package] version is '$cargo', the tag says '$version'"
  [ "$pkg" = "$version" ] || die "apps/desktop/package.json version is '$pkg', the tag says '$version'"
  grep -Eq "^## \[$(printf '%s' "$version" | sed 's/[.]/\\./g')\] - [0-9]{4}-[0-9]{2}-[0-9]{2}$" "$root/CHANGELOG.md" ||
    die "CHANGELOG.md has no '## [$version] - YYYY-MM-DD' heading"
  [ -n "$(changelog_section "$version" | tr -d '[:space:]')" ] || die "CHANGELOG.md section for $version is empty"
  echo "$version"
}

notes() {
  local version section
  version=$(version_of_tag "$1")
  section=$(changelog_section "$version") || die "CHANGELOG.md has no section for $version"
  # Without the blank lines before the first text.
  printf '%s\n' "$section" | sed -e '/./,$!d'
}

case "${1:-}" in
  check) [ $# -eq 2 ] || die "usage: version.sh check <tag>"; check "$2" ;;
  notes) [ $# -eq 2 ] || die "usage: version.sh notes <tag>"; notes "$2" ;;
  *) die "usage: version.sh check|notes <tag>" ;;
esac
