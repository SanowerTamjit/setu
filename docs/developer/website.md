# The website

The project website lives in [`website/`](../../website/) and is published to GitHub Pages by [`.github/workflows/website.yml`](../../.github/workflows/website.yml) whenever `master` changes it.

## What is in it

| File | Page |
|---|---|
| `index.html` | Home: the one-minute video, the try-it terminal, the step-by-step tour of jobs, security, editions, roadmap |
| `enterprise.html` | Setu Enterprise, with a "Talk to us" link to GitHub Discussions (category `enterprise`) |
| `download.html` | Downloads for each system, first-launch notes, checking a download |
| `404.html` | Not found |
| `assets/` | `site.css`, `site.js` (theme switch, phone menu, download links), `tour.js` (the try-it terminal and the step-by-step tour), `theme.js` (applies a saved theme before the page paints) and the icon |
| `media/` | `setu-tour.mp4` and `.webm` (the one-minute video) and its poster frame |

It is plain HTML, CSS and JavaScript with no framework, no build tool and no dependencies. Screenshots are not copied into `website/`: the build copies [`docs/user/images/`](../user/images/) to `images/`, so the site always shows the same screenshots as the user guide.

## Build and preview

```sh
just website     # builds into target/website, checks it, serves http://127.0.0.1:8000
```

[`scripts/website/build.mjs`](../../scripts/website/build.mjs) builds and checks. It fails when a local link or image is missing, a page has an inline `<script>` or `style=""` (the pages' Content-Security-Policy only allows the site's own files), a placeholder is left in, or a page lacks a title, description or viewport. CI runs it on every pull request that touches the site.

## The interactive parts

- **Try it** (`#try`) is a simulated terminal. Nothing runs: each command maps to canned output in `tour.js`, typed text is only compared with that list and written back with `textContent`. Runs of `█` in an output line are drawn as the striped secret bar. Add a command by adding an entry to the `local` or `remote` table, and a suggestion chip in `SUGGEST`.
- **The tour** (`#tour`) lists jobs as buttons; each holds `<template data-step>` elements whose `data-img` names a screenshot in `docs/user/images/`. The build check fails if one is missing.

## The video

`media/setu-tour.mp4` (H.264, about 1 MB) is recorded from the real desktop app, not a mock-up: the debug build under a virtual display (Xvfb) driven with `xdotool`, a local `sshd` with made-up hosts (`*.prod.example.com` in `/etc/hosts`), captured with `ffmpeg -f x11grab`, then captions and title cards burned in with `ffmpeg` `drawtext`. A `.webm` (VP9) copy is the fallback source. The transcript under the video says what each part shows, so it works without sound or sight of the captions.

Re-record when a screen in it changes noticeably. Keep it near a minute, made-up data only, and check every frame for real addresses or keys before committing.

## Rules

- **Only Community facts and public Enterprise positioning.** Never Enterprise code, customer names, prices that were not agreed, or screenshots of the private console.
- **Same facts as the README.** When a feature, a system requirement or the roadmap changes, update the matching section of the site in the same pull request.
- **Media stays small.** Keep each video under about 2 MB; it is in the repository history for good.
- **One network call.** `download.html` asks the public GitHub API for the latest release to link the exact files; if that fails, every button links to the release page. Add no other third-party requests (fonts, analytics, trackers) without an issue first.
- Keep the layout working at phone width (no sideways scroll) and in light and dark.

## First-time setup (owner)

1. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
2. **Settings → General → Features → Discussions**, then add a discussion category with the slug `enterprise` for the Enterprise contact link.
3. Optional: a custom domain in Settings → Pages (add a `website/CNAME` file with it).
