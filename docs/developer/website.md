# The website

The project website lives in [`website/`](../../website/) and is published to GitHub Pages by [`.github/workflows/website.yml`](../../.github/workflows/website.yml) whenever `master` changes it.

## What is in it

| File | Page |
|---|---|
| `index.html` | Home: the hero with the app in motion, live feature cards, the try-it terminal with missions, the auto-playing tour of jobs, the video tour, security, editions, roadmap |
| `enterprise.html` | Setu Enterprise: capabilities, an animated architecture diagram, the comparison table, and a "Talk to us" link to GitHub Discussions (category `enterprise`) |
| `download.html` | Downloads for each system, first-launch notes, checking a download |
| `404.html` | Not found |
| `docs/…` (generated) | The documentation: the user guide, the developer guide and the security docs, made from `docs/` on every build (see below) |
| `assets/` | `site.css` (the design system), `site.js` (theme, nav, scroll reveals, card light, hero tilt, command palette with docs search, star count, OS-aware download links), `tour.js` (the try-it terminal, the tour and the live card visuals), `docs.css` and `docs.js` (the docs pages), `theme.js` (applies a saved theme before the page paints), the icon, and `fonts/` |
| `assets/fonts/` | Inter and JetBrains Mono, Latin subsets as WOFF2, served from the site itself (licence in `LICENSE.txt`, SIL OFL 1.1) |
| `media/` | `setu-tour.mp4` and `.webm` (the video tour) and its poster; `hero-loop.mp4` and `.webm` (the silent loop in the hero window) and its poster |

It is plain HTML, CSS and JavaScript with no framework, no build tool and no dependencies. Screenshots are not copied into `website/`: the build copies [`docs/user/images/`](../user/images/) to `images/`, so the site always shows the same screenshots as the user guide.

## Build and preview

```sh
just website     # builds into target/website, checks it, serves http://127.0.0.1:8000
```

[`scripts/website/build.mjs`](../../scripts/website/build.mjs) builds and checks. It fails when a local link or image is missing, a link to `page.html#section` names a heading that is not there, a page has an inline `<script>` or `style=""` (the pages' Content-Security-Policy only allows the site's own files), a placeholder is left in, or a page lacks a title, description or viewport. CI runs it, and the generator's tests (`node --test scripts/website/*.test.mjs`), on every pull request that touches the site or `docs/`.

## The docs pages

The Markdown in `docs/` is the only source. The build turns it into pages under `docs/` in the output; they are never committed, so a docs change is on the site as soon as it merges.

- [`scripts/website/markdown.mjs`](../../scripts/website/markdown.mjs) is a small renderer for what the docs use: headings (with GitHub's ids, so links between pages keep working), paragraphs, bold, italics, code, links, images, tables, nested lists, fenced code and block quotes. It escapes every character of text and passes no raw HTML through, so a page can never carry a script or inline style.
- [`scripts/website/docs.mjs`](../../scripts/website/docs.mjs) lays the pages out. The sidebar comes from each guide's `README.md`: its `##` sections become the groups and the pages it links to, in order, the entries. A new page appears where the README lists it (a page the README does not link to goes under **More**). Links to another docs page stay on the site, screenshots point at `images/`, and anything else (the changelog, ADRs, code) goes to GitHub.
- Each page reuses the home page's header, footer and search box, and adds the sidebar (a drawer on phones), "On this page" with the current section marked, copy buttons on code, links on headings, screenshots that open full size, a reading progress bar, previous and next links (also `[` and `]`), and "Edit this page on GitHub".
- `docs/search-index.js` holds every section of every page (title, heading and the start of its text). The command palette on every page searches it. It is a script rather than JSON because the pages' CSP allows scripts from the site but no `fetch` to it.

Write docs as before (see [Keeping the docs up to date](docs-guide.md)); if you use Markdown the renderer does not know (raw HTML, footnotes, reference-style links), add it there with a test.

## Design system

`site.css` starts with the tokens: colours (dark first, with the light theme under both `prefers-color-scheme` and `[data-theme=light]`), the amber-to-teal "bridge" gradient `--grad`, radii, the easing curve and the two fonts. Demo terminals and app frames stay dark in both themes, like the app. Components are plain classes (`.btn-primary`, `.btn-glass`, `.card`, `.bento`, `.window`, `.term`, `.kicker`, `.display`, `.grad`); reuse them rather than adding one-off styles.

Motion is decoration only and stops under `prefers-reduced-motion`: scroll reveals (`.reveal`, made visible by `site.js` when it scrolls in), the drawn bridge arc, the hero window flattening as you scroll, the pointer light on cards, the live sparklines and workflow steps, and the tour's autoplay. Without JavaScript every section is still visible and readable.

The Enterprise, Download and 404 pages share the home page's header, footer and command palette. When you change those, copy the change to every page (the build check catches broken links, not drift).

## The interactive parts

- **Try it** (`#try`) is a simulated terminal. Nothing runs: each command maps to canned output in `tour.js`, typed text is only compared with that list and written back with `textContent`. Runs of `█` in an output line are drawn as the striped secret bar. Add a command by adding an entry to the `local` or `remote` table, and a suggestion chip in `SUGGEST`.
- **Missions** next to the terminal tick off as people connect, find the problem, fix it and look at `.env`; the chip for the next step is highlighted. `MISSIONS` and `NEXT` in `tour.js` drive them.
- **The tour** (`#tour`) lists jobs as buttons; each holds `<template data-step>` elements whose `data-img` names a screenshot in `docs/user/images/`. The build check fails if one is missing. It plays one step every 6.5 seconds while on screen and stops for good when someone clicks a job or a step. Only names matching `^[a-z0-9-]+\.png$` are put into an image URL.
- **The command palette** opens with Ctrl+K (⌘K on a Mac), `/` or the Search button, and jumps to sections, pages or switches the theme (a list in `site.js`); typing also searches every section of the docs.
- **The tour** has back, next and pause buttons and a step counter; clicking the screenshot shows it full size. The current mission in **Try it** can be clicked to run its command.

## The video

`media/setu-tour.mp4` (H.264, 1920x1080, about 4 MB, 75 seconds) is recorded from the real desktop app, not a mock-up:

1. **Record.** The debug build runs under a virtual display (Xvfb, 2560x1600 with `GDK_SCALE=2`, so the capture is HiDPI-sharp), driven with `xdotool` using eased mouse moves, against a local `sshd` with made-up hosts (`*.prod.example.com` in `/etc/hosts`). `ffmpeg -f x11grab` captures it, and the script logs chapter marks and every click with its time and position.
2. **Edit.** A Pillow script draws each output frame and pipes it to `ffmpeg`. It puts the app in a window frame on the site's background, moves a virtual camera (eased pans and zooms between keyframes) onto whatever is happening, draws a ripple at each logged click, shows a chapter stepper on the left, and adds an animated intro and outro. Slow waits are sped up.
3. **Encode.** H.264 (`-crf 26 -tune animation`, `+faststart`) and a VP9 `.webm` fallback, plus a poster frame.

The transcript under the video says what each chapter shows, so it works without sight of the captions. The hero loop is cut from the same raw recording, scaled to 1280x800, sped up 1.35 times and muted, so it can autoplay.

Re-record when a screen in it changes noticeably. Keep it short (around a minute of app time), made-up data only, and check every frame for real addresses or keys before committing.

## Rules

- **Only Community facts and public Enterprise positioning.** Never Enterprise code, customer names, prices that were not agreed, or screenshots of the private console.
- **Same facts as the README.** When a feature, a system requirement or the roadmap changes, update the matching section of the site in the same pull request.
- **Media stays small.** Keep each video under about 4 MB (the hero loop under 1 MB); it is in the repository history for good.
- **Only the public GitHub API.** Every page asks it for the star count, and `download.html` also asks for the latest release to link the exact files, both without credentials or referrer. If either fails the count stays hidden and every button links to the release page. Fonts are served from the site. Add no other third-party requests (fonts, analytics, trackers) without an issue first.
- Keep the layout working at phone width (no sideways scroll) and in light and dark.

## First-time setup (owner)

1. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
2. **Settings → General → Features → Discussions**, then add a discussion category with the slug `enterprise` for the Enterprise contact link.
3. Optional: a custom domain in Settings → Pages (add a `website/CNAME` file with it).
