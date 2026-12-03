# Appearance: themes, layouts, fonts and prompts

How Setu looks is up to you: a colour theme for the whole app, one of two window layouts, the terminal font and renderer, and support for fancy shell prompts such as Powerlevel10k. Every choice is saved in `settings.json` (see [Settings](settings.md)) and applies straight away, without restarting your sessions.

## Themes

Settings → **Appearance** has seven themes. Each one colours the whole app and the terminal, in both the Classic and Studio layouts:

| Theme | Look |
|---|---|
| **Dark** (the default) | Graphite with a blue accent, easy on the eyes |
| **Light** | Clean white surfaces, for bright rooms |
| **High contrast** | Pure black and white with strong focus outlines |
| **Ocean** | Deep blue-green with a teal accent, calm for long night shifts |
| **Paper** | Warm off-white with an amber accent, soft on the eyes by day |
| **Ember** | Warm charcoal with an amber glow, for late nights |
| **Sandstone** | Soft paper tones with a teal accent, gentle in daylight |

The terminal font size is set there too. Themes are also in the command palette (type `Theme`). To give only the terminal another set of colours, import a colour scheme (see [Settings → Prompts](#settings--prompts) below).

![The Ember theme in the Classic layout](images/theme-ember-classic.png)

![The Sandstone theme in the Studio layout](images/theme-sandstone-studio.png)


## Layouts: Classic and Studio

Settings → Appearance → **Layout** switches how the window is arranged. Both show the same tabs, hosts and dialogs, and switching keeps every shell and connection running.

- **Classic** (the default): the side navigation on the left, tabs across the top, the hosts sidebar beside the terminal and a status bar at the bottom.
- **Studio**: a futuristic look (glass panels over a deep background with a faint grid, neon edges and glows, HUD-style labels; High contrast stays plain black and white) with a title bar with a search box for everything (it opens the command palette) and the vault on the right. The side navigation sits on the far left as a slim glass panel, and the navigator next to it lists open sessions with their state (a green dot for a connected SSH session, amber while it waits to reconnect, red once it has exited), with the saved hosts tree under them. Above the terminal, a header shows the session's name, state, address and size, with buttons for Files, Split right, Split down, Find and Move to a new window. The button left of the Setu name hides or shows the navigator.

![The Studio layout with a split SSH session](images/layout-studio.png)

Switch from the palette too (`Layout: Classic layout`, `Layout: Studio layout`), or with **Studio layout** / **Classic layout** at the bottom of the side navigation. The choice is saved as `"layout"` in `settings.json`.

### The side navigation

Both layouts share one navigation on the left, grouped by what you came to do:

- **Terminals** and **Hosts** at the top.
- **Operate**: Monitoring, Servers, Problems (with a count of errors and warnings) and Workflows.
- **Tools**: Tunnels, Network tools and the Assistant.
- **Library**: SSH keys, Snippets and the Vault. These open a dialog or the palette and leave the screen as it is.
- At the bottom: **Commands** (the palette), the layout switch and **Settings**.

Screens you turn off in Settings → Features leave the navigation, and so does a group that ends up empty. The screen you are on is highlighted.

**Hide names** at the bottom folds the navigation down to icons (hover one to see its name, with its shortcut); **Show names** brings the names back. Classic starts with names and Studio with icons, since Studio already has the navigator beside it; each layout remembers your choice on this device. `Show or hide names in the navigation` in the command palette does the same.

With the keyboard, Tab moves into the navigation at the current screen, the up and down arrows move between entries (Home and End jump to the first and last), and Enter or Space opens one.

![The side navigation in Classic, with names and folded to icons](images/navigation-classic.png)

## Rendering, fonts and ligatures

Settings → Terminal → Rendering chooses how terminals are drawn:

- **Automatic** (the default) draws with the GPU (WebGL) on macOS and Windows. On Linux it uses the compatible DOM renderer, because under some WebKitGTK setups the GPU canvas shows new output one frame late.
- **GPU (WebGL)** always draws with the GPU. If the GPU context is lost (a driver reset, waking from sleep) the terminal falls back to the DOM renderer.
- **Compatible (DOM)** never uses the GPU.

The status bar shows which renderer the current terminal uses, after its size (`97×31 · GPU`).

**Font** sets the terminal font; empty means the first installed of JetBrains Mono, Cascadia Code, Fira Code, SF Mono, Menlo or Consolas. Nerd Font icons work with any of them (see [Prompt themes](#prompt-themes-powerlevel10k-oh-my-zsh-starship-oh-my-posh) below). **Font ligatures** (on by default) joins sequences such as `->`, `=>`, `!=` and `>=` into one symbol when the font has ligatures, as JetBrains Mono, Cascadia Code and Fira Code do. Changes apply to open terminals straight away.

## Prompt themes: Powerlevel10k, Oh My Zsh, Starship, Oh My Posh

Prompts from these tools work in Setu without a patched font:

- **Icons and Powerline arrows are built in.** Setu ships the Nerd Font symbols (Symbols Nerd Font Mono, from Nerd Fonts 3.4) and uses them only for icon characters your terminal font does not have. If you set a Nerd Font yourself (Settings → Terminal → Font, for example `MesloLGS NF`), its own icons are used. With the GPU renderer, Powerline arrows and box lines are drawn to fit each cell exactly.
- **Widths match your shell.** Terminals count wide characters (CJK, emoji, some symbols) with Unicode 11 widths, as zsh and bash do, so right-hand prompts, icons and emoji stay in their columns. This applies to tabs opened after the setting changes.
- **True colour.** Local shells get `TERM=xterm-256color`, `COLORTERM=truecolor` and `TERM_PROGRAM=Setu`. SSH sessions ask the server to set `COLORTERM=truecolor` too; most servers accept only `LANG` and `LC_*` (`AcceptEnv` in `sshd_config`), so add `export COLORTERM=truecolor` to the server's start-up file if a prompt there looks washed out.

![A Powerlevel10k prompt in Setu, with no patched font installed](images/powerlevel10k.png)

Run **Prompt check** from the command palette (Ctrl+Shift+P) to see a Powerline prompt, Nerd Font icons, a true-colour ramp, the 16 ANSI colours and a width ruler drawn in the current terminal. It is only written to the screen; the shell never sees it.

### Settings → Prompts

- **Terminal colours**: keep following the app theme, or import a colour scheme from another terminal: iTerm2 `.itermcolors`, Windows Terminal JSON (one scheme, a list, or a whole `settings.json` with all its `schemes`), Alacritty `.toml`, base16 or base24 `.yaml`, and kitty, Ghostty or Xresources colour files. Thousands are at iterm2colorschemes.com. Only the colours are read (16 ANSI colours, foreground, background, cursor and selection); imported schemes are saved in `settings.json` (at most 50) and also listed in the palette under `Terminal colours`. The app's own theme stays as it is.
- **Prompt themes on this computer**: whether Powerlevel10k, Oh My Zsh, Starship and Oh My Posh are installed and turned on in your shell start-up files, with the lines to copy for the ones that are not. Setu only looks; it never installs or runs them. To use them over SSH, set them up on the server the same way.

![Settings → Prompts](images/settings-prompts.png)

All of this sits behind the `promptThemes` flag in Settings → Features (see [Settings](settings.md#features)).

