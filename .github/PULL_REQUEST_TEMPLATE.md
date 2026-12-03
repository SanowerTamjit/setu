## What and why

<!-- What does this change, and why? Link the issue: "Closes #123". -->

## How it was tested

<!-- Commands run, OSes tried, new tests added. -->

## Checklist

- [ ] Commits are signed off (`git commit -s`)
- [ ] `cargo fmt`, `cargo clippy -- -D warnings` and `cargo test` pass locally
- [ ] Tests added or updated for new behaviour
- [ ] `CHANGELOG.md` updated under **Unreleased** (if user-visible)
- [ ] No secrets, keys or terminal output are logged
- [ ] Security-sensitive change (SSH, vault, crypto, credentials, workflows)? Flagged for a security owner, checked against the security checklist in `CLAUDE.md`
- [ ] New or risky feature behind a feature flag (`docs/developer/feature-flags.md`)
- [ ] UI change: screenshots attached
- [ ] New dependency: reason given, license allowed, no advisories
- [ ] Written with an AI assistant: commits carry a `Co-Authored-By:` trailer, and the superpowers workflow in `CLAUDE.md` was followed (design, plan, test first, review, verified before done)

## Docs and website

- [ ] Matching `docs/user/` or `docs/developer/` page updated (and screenshots), plus `README.md` / `ROADMAP.md` where the feature list changes
- [ ] Website (`website/`) updated if the change shows there, including the Enterprise page
- [ ] Nothing to update, because: <!-- say why -->

## Enterprise (maintainer)

<!-- Enterprise pins one commit of this repository and does not follow master. -->

- [ ] After merge: Enterprise PR bumps the pinned commit and puts this change under access rules, signed command policy, audit and Enterprise's security rules
- [ ] After merge: Enterprise docs and the website's Enterprise page updated
