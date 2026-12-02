# The website

The project website lives in [`website/`](../../website/) and is published to GitHub Pages by [`.github/workflows/website.yml`](../../.github/workflows/website.yml) whenever `master` changes it.

## What is in it

| File | Page |
|---|---|
| `index.html` | Home: features, security, editions, roadmap |
| `enterprise.html` | Setu Enterprise, with a "Talk to us" link to GitHub Discussions (category `enterprise`) |
| `download.html` | Downloads for each system, first-launch notes, checking a download |
| `404.html` | Not found |
| `assets/` | `site.css`, `site.js` (theme switch, phone menu, feature tabs, download links), `theme.js` (applies a saved theme before the page paints) and the icon |

It is plain HTML, CSS and JavaScript with no framework, no build tool and no dependencies. Screenshots are not copied into `website/`: the build copies [`docs/user/images/`](../user/images/) to `images/`, so the site always shows the same screenshots as the user guide.

## Build and preview

```sh
just website     # builds into target/website, checks it, serves http://127.0.0.1:8000
```

[`scripts/website/build.mjs`](../../scripts/website/build.mjs) builds and checks. It fails when a local link or image is missing, a page has an inline `<script>` or `style=""` (the pages' Content-Security-Policy only allows the site's own files), a placeholder is left in, or a page lacks a title, description or viewport. CI runs it on every pull request that touches the site.

## Rules

- **Only Community facts and public Enterprise positioning.** Never Enterprise code, customer names, prices that were not agreed, or screenshots of the private console.
- **Same facts as the README.** When a feature, a system requirement or the roadmap changes, update the matching section of the site in the same pull request.
- **One network call.** `download.html` asks the public GitHub API for the latest release to link the exact files; if that fails, every button links to the release page. Add no other third-party requests (fonts, analytics, trackers) without an issue first.
- Keep the layout working at phone width (no sideways scroll) and in light and dark.

## First-time setup (owner)

1. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
2. **Settings → General → Features → Discussions**, then add a discussion category with the slug `enterprise` for the Enterprise contact link.
3. Optional: a custom domain in Settings → Pages (add a `website/CNAME` file with it).
