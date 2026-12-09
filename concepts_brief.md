# paper-kite: offline live markdown editor (clean rewrite of paper-pile, no AI)
* **Author:** paper-kite owner
* **Date:** 2026-12-09

## Overview

paper-kite is a new app written from scratch to replace paper-pile, with all AI removed. It is a markdown note editor in the style of Obsidian: markup hides and formatting shows inline while you type, in one pane. The editor is CodeMirror 6, built with Node on a developer machine and shipped as pre-built JavaScript. It runs inside a PyQt5 + PyQtWebEngine window. The target is a remote RHEL 8 server, with Python 3.12 (not yet verified), no network, no GPU, a fixed list of Python libraries, and no install step: the files are copied over and run. The GUI is shown remotely, but the method is not stated.

paper-kite keeps every non-AI feature of paper-pile: a vault of plain `.md` files, wikilinks and backlinks, full-text search, tabs and split view, version history and trash, print / PDF / HTML export, editable tables, math and diagrams. It adds light and dark themes and raised, slightly bold buttons with icons. **Update 2026-12-09:** the user confirmed "all features except AI" and asked for them to be split into three tiers, with the first tier kept minimal. The tiers are in *Goals vs. Non-Goals* below. The review findings in *Analysis* were written before this answer.

This brief combines six reviewer lenses: design, codebase-details, zoom-out, comprehension, implementation-readiness and structural. Every reviewer was also asked to cover YAGNI, memory on a shared server, UX over a remote display, version skew, offline debugging, and maintenance. Each finding below is labelled **FACT** (checked in a named file) or **ASSUMPTION** (from memory or reasoning, not yet checked on the target).

## Analysis

### Reviewer Status

| Reviewer | Status |
| --- | --- |
| `egm-design` | completed |
| `egm-codebase-details` | completed |
| `egm-zoom-out` | completed |
| `egm-comprehension` | completed |
| `egm-implementation-readiness` | completed |
| `egm-structural` | completed |

### 🔴 Blocker

**B1. The feature scope is a guess, and it is paper-pile's full scope.**
*Lenses: zoom-out, comprehension, structural, implementation-readiness, design, codebase-details (all six).*
FACT: `concept_input.md:30-32` says the user listed no features. "Every non-AI feature" was the assistant's assumption. FACT: paper-pile's feature list (`paper-pile/README.md:14-35`) includes callouts, real-page view with draggable page breaks, slash menu, Smart Paste, calendar, templates and rename-safe asset folders. FACT: the drift report counts 2,008 tests against a documented 1,209 (`2026-11-28_DRIFT_REPORT.md:11`) and lists many modules that no spec covers. Two people building from this concept would build different apps.
Recommendation: the user picks a must / later / never list before any spec work. Use the README as a menu, not as the requirement.
**Status 2026-12-09: partly resolved.** The user chose "all features except AI", in three tiers, Tier 1 minimal (see *Goals vs. Non-Goals*). The total scope is still paper-pile's full non-AI scope. The tiers only control order, so the risk of an oversized project moves to Tiers 2 and 3. Each tier must be usable and shipped before the next one starts.

**B2. The bundle settings and the libraries may not run on the pinned browser engine.**
*Lenses: design, codebase-details, implementation-readiness, structural, zoom-out, comprehension.*
FACT: the old build used `--format=esm --splitting --target=es2022` (`paper-pile/tools/build_editor.sh:14`). FACT: the old app's CSS and JS lessons were learned on QtWebEngine 6.11 = Chrome 140 (`paper-pile/CLAUDE.md`, Scrollbars gotcha).
ASSUMPTION: esbuild rewrites newer syntax for older targets, but it adds no missing browser functions. Chromium 87 lacks `Array.prototype.at` (92), `Object.hasOwn` (93), `structuredClone` (98) and top-level await (89). It also lacks the CSS features `:has()`, nesting, `@layer`, container queries and `aspect-ratio`. Current Mermaid is the library most likely to call these, then current CodeMirror. A syntax error or a missing function gives a blank window.
ASSUMPTION, raised by two reviewers and unverified: the Qt 5.15.2 WebEngine in `PyQtWebEngine-Qt5==5.15.2` may be based on **Chromium 83** with security backports, not 87 (the 87 base may have come with Qt 5.15.3). If so, `replaceAll`, `??=` and private class methods would also be missing.
Recommendation: read `navigator.userAgent` on the target first and set the esbuild target from it (`chrome87` or `chrome83`). Pin the newest CodeMirror, KaTeX and Mermaid releases that pass a load test in the real PyQtWebEngine 5.15.x engine, not in a modern Chrome. Ship an explicit polyfill file if one is needed. Lint the CSS and JS against a browserslist target of that version.

**B3. Nobody has shown that Python 3.12 + QtWebEngine starts on the target.**
*Lenses: codebase-details, design, implementation-readiness, zoom-out, comprehension, structural.*
FACT: Python 3.12 is "as far as I remember" (`concept_input.md:21`). FACT: PySide2 5.13.2 on the list cannot run on 3.12 (`concept_input.md:39`), so the list is not a plain `pip freeze` of one 3.12 interpreter and should be checked against the real one. FACT: paper-pile needed `QTWEBENGINE_DISABLE_SANDBOX=1` to run WebEngine as root (`paper-pile/CLAUDE.md`, gotcha "Qt WebEngine in a dev tool (not the app) as root"). FACT: RHEL Mesa without d3d12 renders with llvmpipe (`paper-pile/CLAUDE.md`, gotcha "WSL performance").
ASSUMPTION: PyQt5 5.15.10 and PyQtWebEngine 5.15.6 ship abi3 wheels that load on 3.12. WebEngine also needs OS libraries (NSS/NSPR, libxkbcommon-x11, the xcb libraries, fontconfig, fonts) that pip cannot install, and nothing may be installed.
Recommendation: step 0 is a short smoke script the user runs on the server. It prints `python3 -VV`, imports every library on the list, opens a `QWebEngineView` with `--disable-gpu` and `QT_XCB_GL_INTEGRATION=none`, shows the user-agent string and checks SQLite FTS5. Stop and rethink if it fails.

**B4. A blank WebEngine window cannot be diagnosed offline.**
*Lenses: all six (design, codebase-details and implementation-readiness in most detail).*
ASSUMPTION: the likely causes are module scripts blocked under `file://` (null origin), a JS syntax error or missing function (B2), a GL/GLX failure over the remote display, the sandbox refusing root, and a half-copied bundle. The user cannot look any of this up.
Recommendation, agreed across lenses:
- Override `javaScriptConsoleMessage`, `loadFinished(False)` and `renderProcessTerminated`, and write them to a log file under platformdirs and to stderr.
- Boot watchdog: if JS has not called `bridge.ready()` within about 10 s, replace the web view with a **native Qt** error panel that shows the log path, the versions and the first JS error.
- A `doctor` / `--self-check` command that runs headless and prints the Python, Qt and Chromium versions, the platform plugin, the GL and sandbox state, missing `.so` files and the bundle hashes. It loads the bundle, renders one formula (and one diagram, if diagrams are in scope), and exits with PASS or FAIL.
- A `--devtools` flag that sets `QTWEBENGINE_REMOTE_DEBUGGING=127.0.0.1:<port>` for use over an ssh tunnel.
- A `faulthandler` stack dump on SIGUSR1. FACT: paper-pile used this to find UI stalls (`paper-pile/CLAUDE.md`, gotcha "Threads and the GIL").

### 🟡 Major

**M1. How assets load: `file://` ES modules.**
*Lenses: design, codebase-details, implementation-readiness, structural, comprehension.*
FACT: the old bundle used ESM code splitting, with Mermaid in a lazy chunk (`build_editor.sh:4,14`). ASSUMPTION: Chromium blocks module scripts and dynamic `import()` from `file://`.
Recommendation: either register a custom scheme (`QWebEngineUrlScheme`, e.g. `kite://`, before `QApplication` starts) served by a `QWebEngineUrlSchemeHandler`, or build plain IIFE bundles and load Mermaid with a separate script tag. Prove the choice in the S1 spike. Do not use a local HTTP server, because it opens a port on a shared host.

**M2. Two markdown parsers will drift. Use one renderer.**
*Lenses: design, codebase-details, implementation-readiness, structural.*
FACT: paper-pile kept a JS grammar and a Python parser in sync with `check_sync.mjs` and `qa_render.py` (`build_editor.sh:8`; `paper-pile/CLAUDE.md`, "Rendering changes"). FACT: `mdit-py-plugins` is not on the list (`concept_input.md:52`), so markdown-it-py has no math, task-list or front-matter plugins.
Recommendation: the JS bundle is the only HTML renderer, for the editor, HTML export and PDF. Python only extracts wikilinks, tags and headings for the index. Python-Markdown and mistune are not used for rendering, because each would be a third dialect.

**M3. The remote display method is not known, and it decides responsiveness.**
*Lenses: comprehension, zoom-out, design, implementation-readiness, codebase-details, structural.*
FACT: the method is not stated (`concept_input.md:25-26`). FACT: in paper-pile, any running CSS animation (even the caret blink) made Chromium recompute the page every frame, about 250 wake-ups/s (`paper-pile/CLAUDE.md`, "Idle cost (P38.4)").
ASSUMPTION: over ssh -X or VNC with software rendering, every repaint crosses the network. Latency, clipboard, scaling, fonts and shortcuts the viewer takes (Ctrl+Tab and others) all depend on the method.
Recommendation: support and test one named method. Turn motion off by default, stop the caret blink when idle, and do no polling. Draw raised buttons with borders and gradients, not blurred shadows.

**M4. Memory on a shared server.**
*Lenses: design, codebase-details, implementation-readiness, structural, zoom-out, comprehension.*
ASSUMPTION: each WebEngine renderer costs roughly 150–500 MB, and Mermaid is large. FACT: Chromium does not collect garbage while the page is idle (`paper-pile/CLAUDE.md`, "Renderer memory").
Recommendation: one `QWebEngineView` for all tabs. Tabs are CodeMirror `EditorState`s; split view is two editors in the same page. Load Mermaid only when a diagram appears. Set a memory target per instance and measure it in the spike.

**M5. Each piece of state needs one owner across the Python/JS boundary.**
*Lenses: design, structural.*
FACT: paper-pile once saved one note's text under another note's name in split view, and it kept per-editor state in module globals (`paper-pile/CLAUDE.md`, gotchas "Two editors (split)" and "Editor bundle: never keep per-editor state in module globals").
Recommendation: JS owns the live buffer and Python owns the disk. Text is sent on a debounce together with `(doc_id, revision)`, and Python rejects stale revisions. Keep the QWebChannel bridge small: about 15 named, versioned methods.

**M6. The export pipeline.**
*Lenses: design, codebase-details, comprehension, zoom-out, implementation-readiness.*
FACT: pypandoc needs a pandoc binary that is not known to exist (`concept_input.md:47`).
ASSUMPTION: fpdf2 and reportlab cannot draw KaTeX or Mermaid. Qt5's `printToPdf` has no header or footer option, and CSS page-margin boxes need a much newer Chrome. pymupdf could add page numbers afterwards, but it is AGPL. CairoSVG needs the system libcairo. Over a remote display, "print" means the server's printers.
Recommendation: PDF through `QWebEnginePage.printToPdf` on a print page drawn by the same bundle. HTML export is the same page with CSS inlined (premailer is on the list). Leave DOCX, real-page view and physical printing out of v1.

**M7. Storage, file watching and locking on a shared or NFS filesystem.**
*Lenses: design, codebase-details, comprehension, implementation-readiness.*
FACT: paper-pile kept the index as a cache that can be rebuilt from the vault, and never hard-deleted notes (`paper-pile/CLAUDE.md`, architecture rules 2 and 4). FACT: paper-pile's auto-title changed fixture files just by opening them (`paper-pile/CLAUDE.md`, gotcha "Never open this repo … as a vault").
ASSUMPTION: inotify (watchdog) misses edits made from other hosts on NFS, and SQLite locking is unreliable there. RHEL 8 ships SQLite 3.26, and FTS5 support in the target build is unknown. Send2Trash would put notes in a desktop trash that a headless server user never sees.
Recommendation:
- Keep trash as `<vault>/.trash/`.
- Lock each vault with filelock and show a readable "already open by PID on host" message.
- Check FTS5 at startup and fall back to a plain scan.
- Use watchdog's polling observer, or mtime checks on focus and before save, when the vault is not on a local disk. Never overwrite a file on conflict.
- Never change a note just because it was opened.
- History: zlib-compressed snapshots with a size and age cap. diff-match-patch is only for showing diffs.
- Open question: where the index lives (in-vault `.paper-kite/` or the platformdirs cache). See Q6.

**M8. Two UI stacks and two theme systems.**
*Lenses: design, structural, comprehension, codebase-details, zoom-out.*
FACT: QDarkStyle, qstylizer and QtAwesome style Qt widgets only (`concept_input.md:38`). ASSUMPTION: QDarkStyle's look is flat, which conflicts with the raised-button request.
Recommendation (design lens; the others ask that it be decided explicitly): the file tree, tab bar, toolbar, search, history and trash dialogs are Qt widgets. Only the editor and the print page are web. That keeps the window usable when the web view fails (supports B4). Keep one token file (`themes/tokens.json`) and generate both the Qt stylesheet (via qstylizer) and the CSS variables from it. Use QtAwesome for Qt icons and inline SVG in the page. Turn "raised, slightly bold" into numbers, e.g. a 1 px border, a 1–2 px offset shadow or gradient, font-weight 600, icon plus label. Approve them with a light and a dark screenshot.

**M9. Documentation drift.**
*Lenses: structural, design, codebase-details.*
FACT: in paper-pile the repo layout tree was out of date, many modules had no spec, and several plan files contradicted each other (`2026-11-28_DRIFT_REPORT.md`, e.g. lines 11, 58-59). FACT: paper-pile's CLAUDE.md gotcha list has grown to over 60 entries mixing Qt, CodeMirror, AI and WSL topics.
Recommendation: one spec (`docs/SPEC.md`) and one append-only `docs/DECISIONS.md`. No hand-written module trees, test counts or settings tables in docs. A test checks that every path named in `docs/` exists. Lessons go in a categorized `docs/LESSONS.md` or as code comments, not in an ever-growing CLAUDE.md.

**M10. Build provenance and a stale bundle.**
*Lenses: structural, zoom-out, design, implementation-readiness.*
FACT: the built bundle was committed and only developers needed Node (`build_editor.sh:2-3`). FACT: npm on `/mnt/*` drvfs wrote corrupted `node_modules` (`paper-pile/CLAUDE.md`, gotcha "npm on /mnt/*").
Recommendation:
- Commit `package-lock.json`.
- Record the Node and esbuild versions.
- Build on a Linux filesystem.
- Write `dist/BUILD_INFO.json` with the library versions, the source commit and a SHA-256 per file. The app logs it at startup and warns on any mismatch, which catches half-copied deployments.
- Keep `editor_src/` out of what is copied to the server.

**M11. The fixed library list is not enforced.**
*Lenses: structural, comprehension, codebase-details.*
FACT: no pip step, and the list is fixed (`concept_input.md:22-23`).
Recommendation: commit `constraints/allowed.txt` as a verbatim copy of the list. Add a test that fails on any import outside the list or the standard library, and a startup check that compares the installed versions with that file. Until the version is confirmed, avoid syntax that needs Python newer than about 3.9.

**M12. First run, vault choice and config location are undefined.**
*Lenses: comprehension, implementation-readiness.*
Recommendation: specify the CLI argument, the first-run vault dialog, the "last vault" rule, and where config and state live (platformdirs on a possibly shared home). Decide whether vaults paper-pile already used must open safely. If so, paper-kite should hide `.paper-pile/`, `.trash/` and `.image/` and leave them untouched, and the user should say whether paper-pile syntax (callouts, page breaks, `.<stem>.assets/`) must render.

**M13. Fonts and icons offline.**
*Lenses: implementation-readiness, codebase-details.*
ASSUMPTION: RHEL 8 servers often have few fonts installed. FACT: paper-pile vendored everything and used no CDN (`paper-pile/CLAUDE.md`, architecture rule 5).
Recommendation: ship the UI font, the monospace font and the KaTeX fonts with the app and load them through `@font-face`.

**M14. Testing without pytest-qt.**
*Lenses: implementation-readiness, design, codebase-details.*
FACT: pytest-qt is not on the list (`concept_input.md:49`). FACT: paper-pile's rule "core has zero UI imports" kept most tests plain (`paper-pile/CLAUDE.md`, rule 1).
Recommendation: keep `core/` free of Qt and fully unit-tested. Use a session-scoped `QApplication` fixture with `QT_QPA_PLATFORM=offscreen`, a `runJavaScript` helper that waits on a `QEventLoop` with a timeout, and `PyQt5.QtTest`. Acceptance: the self-check passes on the target, the sample notes produce zero JS console errors, and every note in the sample set survives a load-edit-save round trip unchanged.

### 🟢 Nit

- **N1. Skip QtPy and import PyQt5 directly.** PySide2 is unusable on 3.12 (`concept_input.md:39`), so the compatibility layer buys nothing. *(design)*
- **N2. Pick one logger.** Use stdlib `logging` or loguru, not both. Reviewers split on which. *(structural, implementation-readiness, codebase-details)*
- **N3. Many libraries on the list are redundant for v1.** There are three markdown parsers and five PDF/export libraries (`concept_input.md:40-47`). Use markdown-it-py for indexing and `printToPdf` for PDF. Do not use SQLAlchemy; plain `sqlite3` is enough. *(zoom-out, design, structural)*
- **N4. Define the remaining terms:** "split view" (two notes, or one note twice?), "editable tables" (a grid widget, or source editing with alignment?), "tabs" (Qt or in-page?), and whether the "show raw source" toggle (Ctrl+E in paper-pile) is kept. *(comprehension)*
- **N5. Re-check every paper-pile CSS lesson on the target engine.** `contain: inline-size`, `safe flex-end`, `@layer` and `scrollbar-color` all need a newer Chrome than 87 (`paper-pile/CLAUDE.md`, several gotchas). *(codebase-details, implementation-readiness, zoom-out)*
- **N6. Use stock `@codemirror/lang-markdown` (plus small extensions)** so no custom grammar has to be kept in sync. *(zoom-out)*
- **N7. Carry over the CodeMirror lessons that still apply:** no vertical margins on lines, call `measureAgain` after a widget resizes, list a key before `defaultKeymap` or the default binding wins, and use one shared KaTeX setup (`paper-pile/CLAUDE.md`). *(codebase-details)*

## Goals vs. Non-Goals

* **In-Scope Goals:** every non-AI feature of paper-pile, built in three tiers. A tier is finished only when it runs on the target server and passes `--self-check`. The next tier then starts. Feature names come from paper-pile's README and module list. When a tier starts, check each feature's exact behaviour against paper-pile, since the README is behind the code (drift report).

  **Platform rules for every tier:**
  * Runs from copied files on RHEL 8, with only the fixed Python libraries, no network and no GPU, under the remote display method the user names.
  * The vault's `.md` / `.txt` files are the only source of truth. Any index is a cache that can be rebuilt.
  * Offline diagnostics from day one: a log file, JS console output forwarded to the log, a startup watchdog that shows a native error panel, `--self-check`, and `--devtools`.

  **Tier 1: minimal daily editor (v1).** This is the smallest set you could write notes in every day.
  1. Open a vault folder of `.md` / `.txt` files, and reopen the last vault on start.
  2. File tree: new note, new folder, rename, delete. Delete moves the note to `<vault>/.trash/`.
  3. Inline live preview (Obsidian-style) for headings, bold / italic / strikethrough, inline code, links, bullet and numbered lists, task lists with clickable checkboxes, quotes, horizontal rules, and fenced code blocks with syntax colouring. Ctrl+E switches to raw source.
  4. `[[wikilinks]]`: click to open, and clicking a missing note creates it.
  5. Tabs: open, close, switch (Ctrl+Tab, Ctrl+W), with open tabs restored on restart.
  6. Quick switcher by note name (Ctrl+O), and find / replace in the note (Ctrl+F / Ctrl+H).
  7. Autosave and crash recovery. An edit made outside the app is detected and never overwritten.
  8. Light and dark themes. Raised, slightly bold buttons with icons. A small settings page with theme, editor font, font size and vault.

  **Tier 2: the full notes app.**
  1. Full-text search over all notes (Ctrl+Shift+F).
  2. Backlinks pane. Rename-safe links: links and images follow a renamed note.
  3. File tree extras: drag to move, multi-select, keyboard navigation.
  4. Outline of the note (Ctrl+Shift+O), command palette (Ctrl+P), show / hide the file tree and side pane (Ctrl+B / Ctrl+L).
  5. Math (KaTeX), callouts, tags (styled in the text, plus a tag pane), front matter display.
  6. Tables edited in place. Images by paste or drop into `.image/`, with resize.
  7. Version history of every note with one-click restore. A Trash dialog with restore.
  8. Split view.
  9. Export to HTML, PDF and Markdown, and print.
  10. Slash menu and right-click menu, plus optional line numbers.

  **Tier 3: extras.**
  1. Mermaid diagrams. This is last because it is the library most likely to fail on the old browser engine (B2).
  2. Page view (page lines or real pages), page breaks (Ctrl+Enter), and dragging a page line.
  3. Smart Paste for tidy paste from web pages (Ctrl+Shift+V pastes raw).
  4. ~~Calendar with daily notes~~ (dropped by the user, 2026-12-10), note templates, and snippets (in paper-pile "snippet" is another name for a template).
  5. Note embeds, folding, editor zoom, text alignment and colour, and comments. These names come from paper-pile's editor modules, so their behaviour must be confirmed.
  6. Tidy note (Shift+Alt+F), note colours, folder looks, gallery, and profiles.
  7. Feature switches and a "minimal settings" mode. (paper-pile's switches were AI and Calendar, both gone here; paper-kite switches Diagrams and Smart Paste.)
  8. **Excluded (user decision 2026-12-09):** paper-pile's web mode (`--serve`, a browser on 127.0.0.1 with a token). It is not AI, so "all except AI" includes it. But it opens a port on a shared server, which the reviewers rejected (see *Alternatives Weighed*). Keep it out unless the user asks for it.

* **Out-of-Scope Non-Goals:**
  * Any AI feature, AI backend or AI data. This includes chat, AI commands, the vault agent and saved AI chats (`.memory/`).
  * Reusing paper-pile code, or compatibility with paper-pile's `.paper-pile/` data folder (`concept_input.md:29,33`). Open question 7 asks whether existing vaults must still open safely.
  * Building anything on the target: no Node, no pip, no installer.
  * DOCX export and pandoc. paper-pile did not have them either.

## Alternatives Weighed

| Option | Verdict | Reason |
| --- | --- | --- |
| Copy paper-pile's NiceGUI / pywebview architecture | Rejected | Those libraries are not on the list (`concept_input.md:52`), and copying code is ruled out (`:29`). |
| PySide2 | Rejected | Does not support Python 3.12 (`concept_input.md:39`). |
| Upgrade to Qt6 / a newer WebEngine | Rejected | Not on the fixed list. |
| Pure Qt editor (`QTextEdit` + `QSyntaxHighlighter`) with no JS | Rejected as the plan; kept as a fallback | It cannot hide markup inline or render KaTeX and Mermaid, and the user defined "live" as inline preview (`concept_input.md:18`). It is the fallback if the S0/S1 spikes show WebEngine cannot run on the target. The zoom-out lens asks that the user confirm the inline requirement. |
| Flask or tornado serving a web UI to a browser | Rejected | No browser is guaranteed on the server, and it opens a port on a shared host. |
| Local HTTP server for the bundle assets | Rejected | Same port exposure. A custom URL scheme or IIFE bundles do the job. |
| Building the bundle on the target | Rejected | The target has no Node (`concept_input.md:19-20`). |
| Committing `node_modules` | Rejected | Too large. `package-lock.json` plus `BUILD_INFO.json` is enough. |
| ESM bundle with `--target=es2022` (the old build) | Rejected | It targets a newer engine than the pinned one (`build_editor.sh:14`), and ESM over `file://` is likely blocked. |
| One `QWebEngineView` per tab | Rejected | One renderer process per tab: too much memory on a shared server. |
| Rendering in Python (Python-Markdown, mistune, markdown-it-py) with JS only for display | Rejected | Brings back the two-parser drift paper-pile needed tooling to control. Python only indexes. |
| PDF via fpdf2 / reportlab | Rejected | They would rebuild the layout and cannot draw math or diagrams. |
| pypandoc / CairoSVG | Rejected | They need a pandoc binary or the system libcairo, neither confirmed. |
| SQLAlchemy ORM for index and history | Rejected | Plain `sqlite3` (stdlib) is enough. |
| Send2Trash (system trash) | Rejected | On a headless server the desktop trash is invisible to the user. A vault-local `.trash/` is visible and restorable. |
| Index database inside the vault on NFS | Rejected if the vault is on NFS | SQLite locking is unreliable there. Pending Q6. |
| SQLite FTS index as a hard requirement in v1 | Deferred | FTS5 in the target SQLite is unverified. Start with a scan or an optional FTS5 index with fallback. |
| QDarkStyle as the theme | Rejected as the main theme | It is flat, against the raised-button request. One token file drives Qt and CSS instead. |
| A small v1 with the other features cut for good | Rejected by the user (2026-12-09) | The user wants every non-AI feature. Tiers set the order instead, and Tier 1 is the small version. |
| New `PLAN_vN` files for each change | Rejected | That is the drift pattern in paper-pile's drift report. Edit one spec in place and log decisions. |

## Key Decisions & Staging for Next Steps

### Decisions already made by the user (from `concept_input.md`)

1. No AI of any kind.
2. Clean start: no paper-pile code is copied. Its notes are for lessons only.
3. "Live" means Obsidian-style inline live preview in one pane.
4. JavaScript is allowed. Node runs only on a developer machine. Built files are copied in, and there is no install step on the target.
5. Target: RHEL 8, Python 3.12 (unverified), only the fixed library list with exact versions.
6. No network at runtime. GUI only. Remote server, displayed remotely, no GPU.
7. Light and dark themes, with no colour-theory rule.
8. Buttons are subtly raised, slightly bold and have icons. They are not flat.
9. Compatibility with paper-pile's `.paper-pile/` folder is not required.
10. Scope is every paper-pile feature except AI, built in three tiers with Tier 1 kept minimal (2026-12-09). See *Goals vs. Non-Goals*.
11. Tier placement accepted as written, and web mode (`--serve`) is excluded (2026-12-09).
12. Server facts (questions 2 to 5) will be discussed on 2026-12-10. The user chose to start building before that (2026-12-09), so Tier 1 was built on the developer machine and must pass S0 (`--self-check`) on the server before Tier 2 starts.
13. **Measured during the build (2026-12-09, developer machine):** `PyQtWebEngine-Qt5==5.15.2` is **Chrome 83.0.4103.122**, not 87 (B2's assumption confirmed). The bundle targets `chrome83` with polyfills, as one classic script served by Python at `pk:/`. `file://` failed on a WSL drvfs mount, so no file URLs are used. Core code also passes its tests on Python 3.9.
14. **Tier 1 is built** in this folder (see `README.md`, "Status"). `./run.sh --self-check` is the S0 server test for 2026-12-10: it reports Python, libraries, missing X11 system libraries, FTS5, fonts, web-file hashes and the editor engine.
15. **Tier 2 is built** (2026-12-10, at the user's request "implement tier 2", before the S0 server check was reported back). All ten Tier 2 items are in; `README.md` "Status" lists them. No Python library was added; the bundle gained KaTeX 0.16.22 and @codemirror/autocomplete 6.20.4, proven on the measured Chrome 83 engine (`--self-check` renders math, a table and an export). Search uses an in-memory cache of the notes instead of FTS5 (no index file on NFS). Split view runs a second editor page; a note open on both sides is kept in step by relaying change sets through Python. Still to do for Tier 2's exit check: `--self-check` and a session on the target server.
16. **Tier 3 is built** (2026-12-10). The user dropped the calendar and daily notes from Tier 3 before it started. Behaviour was checked against paper-pile's code first: page breaks `---/`, comments `%%…%%`, colour spans, `color:` note colours, folder looks, templates in `.template/`. Mermaid 11.17.2 runs on the measured Chrome 83 after esbuild lowering and two polyfills (`findLast`, `structuredClone`), so diagrams render rather than falling back to code. Page view and PDF share one layout (paginate.js); the Tier 3 window test checks that the PDF has as many pages as page view shows. No Python library was added (Smart Paste uses the standard `html.parser`). Still to do: `--self-check` and a session on the target server.

### Open questions the user must answer

1. ~~**Feature list.**~~ Answered 2026-12-09: all except AI, in three tiers. Tier placement confirmed by the user the same day. Web mode (`--serve`) stays out.
2. **Target facts.** On the server, please run `python3 -VV` and `python3.12 -c "import PyQt5.QtWebEngineWidgets"` and report the Chromium version from the user agent. Can only files be copied, or are OS packages (nss, xcb libraries, fonts) guaranteed?
3. **Remote display.** Which method do you use (VNC, ssh -X, X2Go, Xpra), and how fast is the link? Does the app run as root?
4. **Shared server.** How many users or instances run at once? Is there a memory or CPU limit per user?
5. **Vault.** Is it on local disk or NFS? Can more than one person or session open the same vault? Roughly how many notes?
6. **Index and history location.** Inside the vault (`.paper-kite/`) or in the user's platformdirs cache? How long should history be kept, and how much disk may it use?
7. **Existing vaults.** Must vaults that paper-pile already used open safely? Must paper-pile syntax (callouts, page breaks, `.<stem>.assets/` folders) render?
8. **Export.** Are PDF and HTML enough? Is DOCX needed? Do PDFs need page numbers or headers? Is a pandoc binary present? Is pymupdf's AGPL licence acceptable, if page numbers need it?
9. **UI split.** Is the window around the editor (file tree, tabs, toolbar) Qt widgets (recommended), or HTML?
10. **Delivery.** How do files reach the server (tarball, git checkout, rsync)? This decides where `BUILD_INFO.json` is checked.

### Proposed staged build order

Each stage ends with a check that runs on the target server, not only on the developer machine.

| Stage | Content | Exit check |
| --- | --- | --- |
| **S0 Target spike** | Smoke script: Python version, import of every listed library, `QWebEngineView` opens with `--disable-gpu` / `QT_XCB_GL_INTEGRATION=none` / sandbox flag as needed, user-agent (Chromium version), FTS5 check, fonts, memory per renderer, behaviour under the chosen remote display. | All pass, or a written decision (e.g. fall back to pure Qt). **Stop if WebEngine cannot start.** |
| **S1 Skeleton and diagnostics** | Launcher with logging, JS console forwarding, boot watchdog with native error panel, `doctor` / `--self-check`, `--devtools`. Asset loading decided (custom scheme or IIFE). "Hello" CodeMirror page built for the measured Chromium target. `BUILD_INFO.json` hash check. `allowed.txt` import test. | `--self-check` PASS on the target. A deliberately broken bundle shows the error panel, not a blank window. |
| **S2 Core (no Qt imports)** | Vault scan, safe atomic saves, conflict detection, `.trash/`, vault lock, index (FTS5 or fallback), history snapshots (saved from Tier 1 on, so history exists before its Tier 2 screen). Plain pytest. | Unit tests green. Opening a vault changes no file. |
| **S3 Editor and bridge** | Inline live preview in CodeMirror. QWebChannel bridge (`doc_id`, `revision`). One web view. Offscreen test harness. | Sample notes survive a load-edit-save round trip unchanged, with zero JS console errors. |
| **S4 Navigation and look (finishes Tier 1)** | Qt chrome: file tree, tabs, toolbar. Token file feeding QSS and CSS. Light and dark themes, raised buttons with icons. Wikilinks, quick switcher, find / replace in the note. | Light and dark screenshots approved by the user. Usable over the chosen remote display with motion off. |
| **S5 Export (first part of Tier 2)** | Print page from the same bundle, `printToPdf`, HTML with inlined CSS. | PDF and HTML of the sample notes match the editor. |
| **S6 Rest of Tier 2** | The rest of the Tier 2 list, in the listed order. KaTeX is pinned to a version proven on the target engine. | Each feature passes `--self-check` and the round-trip test on the target. Tier 2 is usable on its own before S7 starts. |
| **S7 Tier 3** | The Tier 3 list. Mermaid comes last and is pinned to a version proven on the target engine. If no version works, Mermaid blocks render as code. | Same checks as S6. |
