# The website

The project website lives in [`website/`](../../website/) and is published to GitHub Pages by [`.github/workflows/website.yml`](../../.github/workflows/website.yml) whenever `master` changes it.

## What is in it

| File | Page |
|---|---|
| `index.html` | Home: the hero with the app in motion, live feature cards, the try-it terminal with missions, the auto-playing tour of jobs, the one-minute film, security, editions, roadmap |
| `enterprise.html` | Setu Enterprise: capabilities, an animated architecture diagram, the comparison table, and a "Talk to us" link to GitHub Discussions (category `enterprise`) |
| `download.html` | Downloads for each system, first-launch notes, checking a download |
| `404.html` | Not found |
| `assets/` | `site.css` (the design system), `site.js` (theme, nav, scroll reveals, card light, hero tilt, command palette, star count, OS-aware download links), `tour.js` (the try-it terminal, the tour and the live card visuals), `theme.js` (applies a saved theme before the page paints), the icon, and `fonts/` |
| `assets/fonts/` | Inter and JetBrains Mono, Latin subsets as WOFF2, served from the site itself (licence in `LICENSE.txt`, SIL OFL 1.1) |
| `media/` | `setu-tour.mp4` and `.webm` (the one-minute film) and its poster; `hero-loop.mp4` and `.webm` (the silent loop in the hero window) and its poster |

It is plain HTML, CSS and JavaScript with no framework, no build tool and no dependencies. Screenshots are not copied into `website/`: the build copies [`docs/user/images/`](../user/images/) to `images/`, so the site always shows the same screenshots as the user guide.

## Build and preview

```sh
just website     # builds into target/website, checks it, serves http://127.0.0.1:8000
```

[`scripts/website/build.mjs`](../../scripts/website/build.mjs) builds and checks. It fails when a local link or image is missing, a page has an inline `<script>` or `style=""` (the pages' Content-Security-Policy only allows the site's own files), a placeholder is left in, or a page lacks a title, description or viewport. CI runs it on every pull request that touches the site.

## Design system

`site.css` starts with the tokens: colours (dark first, with the light theme under both `prefers-color-scheme` and `[data-theme=light]`), the amber-to-teal "bridge" gradient `--grad`, radii, the easing curve and the two fonts. Demo terminals and app frames stay dark in both themes, like the app. Components are plain classes (`.btn-primary`, `.btn-glass`, `.card`, `.bento`, `.window`, `.term`, `.kicker`, `.display`, `.grad`); reuse them rather than adding one-off styles.

Motion is decoration only and stops under `prefers-reduced-motion`: scroll reveals (`.reveal`, made visible by `site.js` when it scrolls in), the drawn bridge arc, the hero window flattening as you scroll, the pointer light on cards, the live sparklines and workflow steps, and the tour's autoplay. Without JavaScript every section is still visible and readable.

The Enterprise, Download and 404 pages share the home page's header, footer and command palette. When you change those, copy the change to every page (the build check catches broken links, not drift).

## The interactive parts

- **Try it** (`#try`) is a simulated terminal. Nothing runs: each command maps to canned output in `tour.js`, typed text is only compared with that list and written back with `textContent`. Runs of `█` in an output line are drawn as the striped secret bar. Add a command by adding an entry to the `local` or `remote` table, and a suggestion chip in `SUGGEST`.
- **Missions** next to the terminal tick off as people connect, find the problem, fix it and look at `.env`; the chip for the next step is highlighted. `MISSIONS` and `NEXT` in `tour.js` drive them.
- **The tour** (`#tour`) lists jobs as buttons; each holds `<template data-step>` elements whose `data-img` names a screenshot in `docs/user/images/`. The build check fails if one is missing. It plays one step every 6.5 seconds while on screen and stops for good when someone clicks a job or a step. Only names matching `^[a-z0-9-]+\.png$` are put into an image URL.
- **The command palette** opens with Ctrl+K (⌘K on a Mac), `/` or the Search button, and jumps to sections, pages, docs or switches the theme. Its entries are a list in `site.js`.

## The video

`media/setu-tour.mp4` (H.264, about 1 MB) is recorded from the real desktop app, not a mock-up: the debug build under a virtual display (Xvfb) driven with `xdotool`, a local `sshd` with made-up hosts (`*.prod.example.com` in `/etc/hosts`), captured with `ffmpeg -f x11grab`, then captions and title cards burned in with `ffmpeg` `drawtext`. A `.webm` (VP9) copy is the fallback source. The transcript under the video says what each part shows, so it works without sound or sight of the captions.

The hero loop is cut from the same raw recording, without captions, sped up 1.35 times and muted, so it can autoplay.

Re-record when a screen in it changes noticeably. Keep it near a minute, made-up data only, and check every frame for real addresses or keys before committing.

## Rules

- **Only Community facts and public Enterprise positioning.** Never Enterprise code, customer names, prices that were not agreed, or screenshots of the private console.
- **Same facts as the README.** When a feature, a system requirement or the roadmap changes, update the matching section of the site in the same pull request.
- **Media stays small.** Keep each video under about 2 MB; it is in the repository history for good.
- **Only the public GitHub API.** Every page asks it for the star count, and `download.html` also asks for the latest release to link the exact files, both without credentials or referrer. If either fails the count stays hidden and every button links to the release page. Fonts are served from the site. Add no other third-party requests (fonts, analytics, trackers) without an issue first.
- Keep the layout working at phone width (no sideways scroll) and in light and dark.

## First-time setup (owner)

1. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
2. **Settings → General → Features → Discussions**, then add a discussion category with the slug `enterprise` for the Enterprise contact link.
3. Optional: a custom domain in Settings → Pages (add a `website/CNAME` file with it).
