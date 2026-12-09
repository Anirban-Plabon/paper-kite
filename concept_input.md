# paper-kite — brainstorm input (anchored hypothesis)

Date: 2026-12-09

## Anchored hypothesis

paper-kite is a clean rewrite of an existing app, paper-pile, with all AI removed: an
Obsidian-style live markdown editor (CodeMirror 6, shipped as a pre-built JavaScript bundle
targeting Chromium 87) inside a PyQt5 + PyQtWebEngine window, using only a fixed list of Python
libraries on RHEL 8 / Python 3.12, run from copied source files on a remote server with no network
and no GPU. It keeps paper-pile's non-AI features (a vault folder of plain .md files, wikilinks and
backlinks, full-text search, tabs and split view, version history and trash, print / PDF / HTML
export, editable tables, math, diagrams), with light and dark themes and raised, slightly bold
buttons with icons (paper-pile's buttons were judged too flat).

## Facts and constraints gathered from the user

- "Live" = Obsidian-style inline live preview (markup hides, formatting shows while typing in one pane).
- JavaScript is allowed. Node is allowed on a developer machine to build the bundle; the built
  files are copied in. The target machine has no Node and no installer step.
- Target: RHEL 8, Python 3.12 (user says "as far as I remember" — unverified).
- Python libraries are FIXED to a given list with exact versions; nothing else may be installed.
  Deployment = copy project files into the environment and run. No pip/uv step.
- No network access while the program runs. Just the GUI.
- The app runs on a REMOTE server; the GUI is displayed remotely (exact method — VNC, ssh -X,
  other — not stated). Assume no GPU.
- Light and dark themes. No colour-theory rule is required.
- Buttons: subtle raised / slightly bold buttons with icons, not flat.
- Start clean: no code is copied from paper-pile. Its notes may be read for lessons.
- Feature scope: the user did not list features. The assistant ASSUMED "every non-AI feature of
  paper-pile". This is an assumption, not a user statement. The feature list of paper-pile is in
  its README (read-only reference below).
- Vault compatibility with paper-pile's `.paper-pile/` data folder: not required (clean start).

## Relevant libraries on the fixed list (exact versions)

UI / web: PyQt5==5.15.10, PyQt5-Qt5==5.15.2, PyQt5-sip==12.13.0, PyQtWebEngine==5.15.6,
PyQtWebEngine-Qt5==5.15.2 (Chromium 87 engine), QtPy==2.4.1, QtAwesome==1.2.3, QDarkStyle==3.1,
qstylizer==0.2.2, pyqtgraph==0.13.3. (PySide2==5.13.2 is listed but does not support Python 3.12.)
Markdown: markdown-it-py==3.0.0, mdurl==0.1.2, Markdown==3.5, python-markdown-math==0.8,
mistune==3.0.2, Markups==4.0.0, Pygments==2.16.1, bleach==6.1.0, html5lib==1.1,
beautifulsoup4==4.12.2, lxml==4.9.3, premailer==3.10.0.
Files / data: watchdog==3.0.0, platformdirs==3.11.0, PyYAML==6.0.1, toml==0.10.2,
tomli_w==1.0.0, tomlkit==0.12.1, Send2Trash==1.8.2, filelock==3.12.4, python-slugify==8.0.1,
diff-match-patch==20230430, SQLAlchemy==2.0.22 (sqlite3 is in the standard library).
Export: fpdf2==2.7.6, reportlab==4.0.6, PyPDF2==3.0.1, pymupdf==1.28.2, CairoSVG==2.7.1,
python-docx==1.0.1, pypandoc==1.12 (needs a pandoc binary — not known to exist), Pillow==10.0.1.
Testing: pytest==8.3.4, pytest-mock==3.12.0, pytest-cov==4.1.0, pytest-xdist==3.3.1,
mypy==1.6.1, flake8==6.1.0, black==23.10.1, pylint==3.0.2. (No pytest-qt, no ruff.)
Also present: Flask==2.2.5, tornado==6.3.3, Jinja2==3.1.2, loguru==0.7.3, rich==13.6.0,
pydantic==2.12.5, attrs==23.1.0.
NOT on the list (paper-pile used them): nicegui, pywebview, markdownify, mdit-py-plugins,
pytest-asyncio, ruff, httpx-based AI backends (AI is dropped anyway).

## Read-only reference material (the old app — lessons only, not code to copy)

- /mnt/l/projects/paper-pile/paper-pile/README.md — paper-pile's feature list.
- /mnt/l/projects/paper-pile/paper-pile/CLAUDE.md — weeks of accumulated corrections and rules.
- /mnt/l/projects/paper-pile/paper-pile/2026-11-28_DRIFT_REPORT.md — where docs and code drifted.
- /mnt/l/projects/paper-pile/paper-pile/tools/build_editor.sh — how the old CodeMirror bundle was built.
