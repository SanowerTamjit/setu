# Setu's everyday commands. Install `just` (https://just.systems), then run
# `just` to list them. Each one is a plain command you can also run by hand.

set windows-shell := ["pwsh", "-NoLogo", "-Command"]

# List the commands
default:
    @just --list

# Install the JavaScript dependencies and build the UI (needed before any cargo build)
setup:
    pnpm install --frozen-lockfile
    pnpm build:ui

# Everything CI checks, in the same order: format, lint, tests, licenses and advisories
check: fmt-check ui-check release-check clippy test deny

# Quick checks for the pre-commit hook: formatting and the UI (seconds, not minutes)
quick: fmt-check ui-check

# Release scripts: the version and changelog checks a release tag runs, the update manifest and collecting the packages
release-check:
    bash scripts/release/version_test.sh
    python3 scripts/release/updater_manifest_test.py
    bash scripts/release/tauri_versions_test.sh
    bash scripts/release/collect_test.sh

# Format Rust code
fmt:
    cargo fmt --all

fmt-check:
    cargo fmt --all -- --check

# Typecheck and unit-test the TypeScript UI, and build the web bundle (checked against the gateway's CSP)
ui-check:
    pnpm --filter @setu/desktop typecheck
    pnpm --filter @setu/desktop test
    pnpm --filter @setu/desktop build:web

clippy: build-ui
    cargo clippy --workspace --all-targets --locked -- -D warnings

# Rust and UI tests
test: build-ui
    cargo test --workspace --locked
    pnpm --filter @setu/desktop test

# Licenses, advisories (CVEs) and sources of every dependency
deny:
    cargo deny check
    pnpm audit --prod

build-ui:
    pnpm build:ui

# Run the desktop app with hot reload
app:
    pnpm desktop

# Run the CLI, e.g. `just cli doctor`
cli *args:
    cargo run -p setu-cli -- {{args}}

# Use the repository's git hooks (format and UI checks before each commit, sign-off check)
install-hooks:
    git config core.hooksPath scripts/hooks
    @echo "Hooks installed. Skip once with: git commit --no-verify"

# Build the website into target/website and check its links, then serve it on http://127.0.0.1:8000
website:
    node scripts/website/build.mjs
    python3 -m http.server 8000 --bind 127.0.0.1 --directory target/website
