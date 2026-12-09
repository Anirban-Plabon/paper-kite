# paper-kite

An offline markdown note editor with Obsidian-style live preview: markup such as `**` and `#`
hides, and the text shows formatted while you type, in one pane. Notes are plain `.md` / `.txt`
files in a folder (the *vault*). No AI, no network access.

It is a clean rewrite of paper-pile for a fixed environment: RHEL 8, Python 3.12 (3.9+ works),
a fixed list of Python libraries, a remote display and no GPU. The design and the feature tiers
are in [`concepts_brief.md`](concepts_brief.md).

## Status: Tier 1 and Tier 2 are built

**Tier 1 — daily editor**

- Open a vault folder; the last vault reopens on start.
- File tree: new note, new folder, rename (F2), delete (Del) — delete moves to `<vault>/.trash/`.
- Live preview: headings, bold / italic / strikethrough, inline code, links, bullet and numbered
  lists, task lists with clickable checkboxes, quotes, horizontal rules, fenced code with
  syntax colouring (Python, JS/TS, JSON, C/C++, SQL, HTML, CSS, YAML, shell, Tcl, Verilog, Perl,
  TOML). **Ctrl+E** switches to the raw source.
- `[[wikilinks]]` (`[[Note]]`, `[[folder/Note]]`, `[[Note|shown text]]`): click to open; a link
  to a missing note creates it.
- Tabs, restored on the next start.
- Quick switcher (**Ctrl+O**), find / replace in the note (**Ctrl+F** / **Ctrl+H**).
- Autosave (half a second after you stop typing). Crash recovery. A note edited outside the app
  reloads by itself; if you were editing it too, nothing is overwritten and a banner lets you
  choose *Keep my version* or *Use the version on disk* (the other version goes to history).
- Light and dark themes in paper-pile's look: Lucide line icons, the bundled Inter font (same on
  every machine), slightly raised buttons, a small settings page (theme, font, size, line numbers).

**Tier 2 — the full notes app**

- **Search** in all notes (**Ctrl+Shift+F**): every word must appear; `"a phrase"`; `#tag`. Click a
  result line to jump to it.
- **Backlinks**, **outline** (**Ctrl+Shift+O**) and **tags** in the side pane (**Ctrl+L**).
  Clicking a `#tag` in a note searches for it.
- **Rename-safe links**: renaming or moving a note or folder rewrites `[[links]]` and relative
  `[text](path.md)` / `![image](path.png)` links in every note, including the moved note's own
  image links. Notes changed outside the app at that moment are left alone (the status bar says so).
- **File tree**: drag notes and folders onto a folder to move them; Ctrl / Shift + click and
  Shift + arrows select several (Del moves them all to the trash); Enter opens; Esc clears.
- **Math** with KaTeX: `$x^2$` inline, `$$ … $$` blocks (shown as TeX with a preview while the
  caret is inside). **Callouts**: `> [!note] Title` (tip, warning, danger, … change the colour) and
  paper-pile's `> **Note:** …`. **Front matter** (`---` block at the top) shows as a properties box.
- **Tables** are edited in place: click a cell and type (Tab / Shift+Tab next / previous cell,
  Enter the cell below, Esc leaves); buttons add or delete rows and columns. The note keeps a tidy
  markdown table. Ctrl+E shows the markdown.
- **Images**: paste or drop an image into a note; it is saved in `<vault>/.image/` and linked as
  `![image](.image/pasted-….png)`. Drag the corner to resize (the width goes into the link:
  `![image|480](…)`). Web images are not loaded (no network).
- **Version history** of every note (⋯ → Version history, or right-click a tab): see any saved
  version or what changed since, restore it with one click — Ctrl+Z in the note undoes the restore.
  **Trash** (⋯ → Open trash): restore deleted notes to where they were.
- **Split view** (the split button beside ⋯, or Ctrl+Enter in the quick switcher): two notes side by side, or
  the same note twice — both sides stay in step as you type.
- **Export** (⋯): HTML (one self-contained file: images and math fonts are embedded), PDF (A4),
  Markdown (wikilinks become ordinary links), and **print**.
- **Slash menu**: type `/` at the start of a line or after a space for headings, lists, tasks,
  quote, callout, code block, table, math, link, divider, properties. Right-click in a note: Cut /
  Copy / Paste, Format and Insert. **Command palette** (**Ctrl+P**) runs any command by name.
- Optional **line numbers** (Settings, or ⋯ → Line numbers).

Tier 3 is listed in `concepts_brief.md`.

## Run

Copy the whole `paper-kite` folder to the machine, then:

```sh
./run.sh ~/notes          # open ~/notes as the vault
./run.sh                  # reopen the last vault (or pick one with Open vault)
./run.sh --self-check     # check Python, libraries, display, web files and the editor engine
./run.sh --debug          # also log to the terminal
./run.sh --devtools       # Chromium inspector at http://127.0.0.1:9222 (same machine only)
```

`PAPER_KITE_PYTHON=/path/to/python` picks the interpreter (default: `./.venv` if present, then
`python3.12`, then `python3`). In a Wayland session (WSLg, GNOME) Qt uses Wayland; over remote X
it uses X11. `QT_QPA_PLATFORM=xcb` forces X11. `--gpu` allows GPU drawing; it is off by default for remote displays.

### If the window does not appear

Run `./run.sh --self-check`. Each line says PASS / FAIL / INFO. Common causes on a server:

- **"Qt can open the display: FAIL"** — Qt's X11 plugin is missing system libraries. The check
  lists them (for example `libxcb-xinerama.so.0`); they must be installed by an administrator.
- **"editor starts in QtWebEngine: FAIL"** — the window opens but the editor area shows an error
  panel instead of a blank page. *Copy details* copies the editor's last console messages.
- **Running as root** — Chromium's sandbox is switched off automatically (`--no-sandbox`).

The log file is in `~/.local/state/paper-kite/log/` (path printed by `--self-check`).

## Keyboard

| Key | Action |
|---|---|
| Ctrl+O | Open note (quick switcher; Ctrl+Enter opens it on the other side) |
| Ctrl+P | Command palette |
| Ctrl+Shift+F | Search in all notes |
| Ctrl+Shift+O | Outline of the note |
| Ctrl+N | New note |
| Ctrl+W | Close tab |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab |
| Ctrl+E | Live preview ↔ source |
| Ctrl+B | Show / hide the files (from search: back to the files) |
| Ctrl+L | Show / hide the side pane (outline, backlinks, tags) |
| Ctrl+F / Ctrl+H | Find / replace in the note |
| Ctrl+, | Settings |
| `/` | Slash menu |
| F2 / Del (file tree) | Rename / move to trash (Del works on several selected items) |

Open vault has no shortcut any more (Ctrl+Shift+O is the outline, as in paper-pile): use the
library button at the bottom left, or Settings → Vault → Change….

## Where things are stored

| What | Where |
|---|---|
| Your notes | the vault folder, as plain files |
| Pasted / dropped images | `<vault>/.image/` |
| Deleted notes | `<vault>/.trash/` (same folder layout) |
| Settings | `~/.config/paper-kite/settings.json` |
| Open tabs, version history, recovery | `~/.local/share/paper-kite/vaults/<vault>-<id>/` |
| Log | `~/.local/state/paper-kite/log/paper-kite.log` |

History and recovery are kept outside the vault on purpose: SQLite is not safe on NFS, and the
vault stays clean. Search, backlinks and tags read the notes into memory (only changed files are
read again), so there is no index file to go stale. `PAPER_KITE_HOME=/some/folder` puts all app files in one folder instead.

## Development

The target machine needs no build step. A developer machine with Node rebuilds the editor:

```sh
editor_src/build.sh          # CodeMirror 6 -> paper_kite/web/editor.js + BUILD_INFO.json
```

KaTeX (0.16.22) is bundled in the script; its CSS and woff2 fonts are copied to `web/katex/`.
The bundle targets **Chrome 83**, the engine inside `PyQtWebEngine-Qt5==5.15.2` (measured, not
assumed). esbuild lowers newer syntax; `editor_src/src/polyfills.js` adds missing built-ins
(`Array.at`, `Object.hasOwn`, `String.replaceAll`, ...). No ES modules or chunks: one classic
script, served by Python at `pk:/` (no file:// and no network port). The build also copies the
Lucide icons listed in `editor_src/icons.txt` and converts Inter to TTF with fonttools + Brotli
(both on the fixed list; developer machine only). npm runs in
`~/.cache/paper-kite-build` because it fails on WSL drvfs mounts.

```sh
uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python -r requirements-target.txt
.venv/bin/python -m pytest -q          # core tests + the window scenarios (Qt offscreen)
PAPER_KITE_SKIP_GUI=1 .venv/bin/python -m pytest -q   # core only
```

Layout:

```
run.sh                  launcher
paper_kite/core/        no Qt: vault, notes (safe saving), trash, history, recovery, config
paper_kite/gui/         PyQt5: window, editor view + bridge, pk: scheme, theme, dialogs, self-check
paper_kite/web/         built editor (editor.html/.css/.js, BUILD_INFO.json)
editor_src/             editor source (live preview, wikilinks, polyfills) and build script
tests/                  pytest; gui_scenarios.py drives the real window
```

UI changes follow [`docs/UI_RULES.md`](docs/UI_RULES.md) (lessons from paper-pile's design corrections).

Rules: `paper_kite/core` imports no Qt and runs on Python 3.9+. Only libraries from the fixed
list (see `requirements-target.txt`). CSS and JS must work in Chrome 83 (no `:has()`, no CSS
nesting, no `@layer`).
