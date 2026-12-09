"""End-to-end Tier 3 scenarios in the real window (run by tests/test_gui.py in a subprocess).

Usage: python tests/gui_tier3.py VAULT_DIR APP_HOME OUT_DIR
"""
import json, os, re, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
vault_dir, home, out = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
os.environ["PAPER_KITE_HOME"] = home
from paper_kite.core.config import Paths, Settings
from paper_kite.logs import setup
from paper_kite.gui import boot
paths = Paths(); lp = setup(paths.logs)
boot.prepare(gpu=False); boot.register_scheme(); boot.qt_attributes()
from PyQt5.QtCore import QTimer
from PyQt5.QtWidgets import QApplication
app = QApplication([]); boot.load_fonts()
import paper_kite.gui.window as mod
from paper_kite.gui.window import MainWindow
settings = Settings()
w = MainWindow(paths, settings, lp, str(vault_dir)); w.resize(1400, 900); w.show()
results = []
def check(name, ok, info=""):
    results.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name + (f"  [{info}]" if info and not ok else ""), flush=True)
steps = []
def step(ms, fn): steps.append((ms, fn))
def js(code, cb=lambda r: None): w.pane.editor.run(code, cb)
def read(rel): return (vault_dir / rel).read_text(encoding="utf-8")
def eventually(name, probe, ok, tries=40):
    """probe(cb) asks the page; ok(value) decides. Retries every 250 ms (rendering is async)."""
    def go(n):
        def got(v):
            if ok(v) or n <= 0:
                check(name, ok(v), repr(v)[:160])
            else:
                QTimer.singleShot(250, lambda: go(n - 1))
        probe(got)
    go(tries)
count = lambda sel: (lambda cb: js(f"PK.count({json.dumps(sel)})", cb))

step(2500, lambda: w.open_note("Marks.md"))
step(500, lambda: eventually("mermaid diagram drawn as SVG", count(".pk-diagram svg"), lambda n: (n or 0) >= 1))
step(100, lambda: eventually("page break drawn", count(".pk-break"), lambda n: n == 1))
step(100, lambda: eventually("highlight styled", count(".pk-highlight"), lambda n: (n or 0) >= 1))
step(100, lambda: eventually("comment pin shown", count(".pk-pin"), lambda n: n == 1))
step(100, lambda: eventually("comment text hidden", lambda cb: js("document.querySelector('#editor .cm-content').textContent", cb),
                             lambda t: "secret note" not in (t or "") and "visible" in (t or "")))
step(100, lambda: eventually("coloured text", lambda cb: js(
    "Array.from(document.querySelectorAll('#editor .cm-content span[style]')).map(e => getComputedStyle(e).color).join()", cb),
    lambda c: "rgb(224, 62, 62)" in (c or "")))
step(100, lambda: eventually("embedded note shown", lambda cb: js("(document.querySelector('#editor .pk-embed-body')||{}).textContent", cb),
                             lambda t: "embedded words" in (t or "")))
step(100, lambda: eventually("fold chevrons on headings", count(".pk-fold"), lambda n: (n or 0) >= 1))
step(3000, lambda: w.grab().save(str(out / "t3-marks.png")))
# -- export drops comments, keeps colour; diagram exported as SVG -------------------------------------
got = {}
step(300, lambda: w.export_to("html", "Marks.md", str(out / "marks.html"), done=lambda ok: got.update(html=ok)))
step(3000, lambda: (check("HTML export has the diagram as SVG", "<svg" in (out / "marks.html").read_text()),
                    check("HTML export drops comments", "secret note" not in (out / "marks.html").read_text()),
                    check("HTML export keeps colour and highlight", "color:#e03e3e" in (out / "marks.html").read_text()
                          and "<mark>" in (out / "marks.html").read_text()),
                    check("HTML export includes the embedded note", "embedded words" in (out / "marks.html").read_text())))
step(200, lambda: w.export_to("md", "Marks.md", str(out / "marks.md"), done=lambda ok: got.update(md=ok)))
step(800, lambda: check("Markdown export drops comments", "secret note" not in (out / "marks.md").read_text()))
# -- page view: editor page lines agree with the PDF ----------------------------------------------------
step(300, lambda: (w.open_note("Long.md"), w.set_page_view("lines")))
step(500, lambda: eventually("page lines drawn", count(".pk-pageline"), lambda n: (n or 0) >= 1))
step(100, lambda: eventually("a page line for every page after the first", lambda cb: js("PK.pageStarts()", cb),
                             lambda n: (n or 0) >= 2 and str(n + 1) + " pages" == w.status_pages.text()))
step(100, lambda: eventually("status shows the page count", lambda cb: cb(w.status_pages.text()), lambda t: bool(re.match(r"\d+ pages", t or ""))))
step(4000, lambda: w.grab().save(str(out / "t3-pagelines.png")))
step(100, lambda: w.export_to("pdf", "Long.md", str(out / "long.pdf"), done=lambda ok: got.update(pdf=ok)))
def pdf_pages():
    data = (out / "long.pdf").read_bytes() if (out / "long.pdf").exists() else b""
    return len(re.findall(rb"/Type\s*/Page[^s]", data))
step(9000, lambda: check("PDF has as many pages as page view shows", got.get("pdf") and pdf_pages() == int((w.status_pages.text() or "0").split()[0]),
                         (pdf_pages(), w.status_pages.text())))
def drag_up():
    js("PK.count('.pk-pageline')")
    w._move_page(w.pane, "Long.md", 0, 60, 20)  # make page 2 start at line 20
step(300, drag_up)
step(1500, lambda: check("dragging a page line adds a page break", "---/" in read("Long.md") and read("Long.md").split("\n").index("---/") in (19, 20),
                         [i for i, l in enumerate(read("Long.md").split("\n")) if l == "---/"]))
step(300, lambda: w.set_page_view("pages"))
step(4000, lambda: eventually("real pages drawn", count(".pk-pagegap"), lambda n: (n or 0) >= 1))
step(1500, lambda: w.grab().save(str(out / "t3-pages.png")))
step(100, lambda: w.set_page_view("off"))
# -- tidy, smart paste, templates, note colour, zoom ------------------------------------------------------
step(300, lambda: w.open_note("Messy.md"))
step(600, w.tidy_note)
step(1500, lambda: check("tidy writes the clean layout", read("Messy.md") == "# Title\n\nText\n\n- a\n\n- b\n", repr(read("Messy.md"))))
step(200, lambda: js("PK.pasteHtml('<h2>Pasted</h2><p>some <b>bold</b></p><button>Copy</button>')"))
step(1500, lambda: check("smart paste turns HTML into markdown", "## Pasted\n\nsome **bold**" in read("Messy.md") and "Copy" not in read("Messy.md"),
                         repr(read("Messy.md")[-80:])))
class AutoPick:
    def __init__(self, cmds, parent=None):
        self.chosen = cmds[0][2]
        class I:
            def setPlaceholderText(self, t): pass
        self.input = I()
    def setWindowTitle(self, t): pass
    def exec_(self): return True
def tpl():
    mod.CommandPalette = AutoPick
    w.insert_template()
step(300, tpl)
step(1500, lambda: check("template inserted with its title filled in", "Template for Messy" in read("Messy.md"), repr(read("Messy.md")[-80:])))
step(200, lambda: w.set_note_color("red"))
step(1500, lambda: check("note colour written to the front matter", read("Messy.md").startswith("---\ncolor: red\n---\n")))
step(100, lambda: eventually("properties box tinted", count(".pk-props-red"), lambda n: n == 1))
step(200, lambda: js("PK.zoom(1)"))
step(400, lambda: eventually("Ctrl+wheel zoom scales the text", lambda cb: js("PK.zoomStyle()", cb), lambda v: "calc" in (v or "")))
# -- alignment, folder looks, pin, gallery, profile, minimal settings -----------------------------------
step(200, lambda: js("PK.alignNote('center')"))
step(1200, lambda: check("note alignment kept outside the note", w.view_state.alignment("Messy.md")["note"] == "center"
                         and "center" not in read("Messy.md")))
step(100, lambda: eventually("aligned lines drawn", count(".pk-al-center"), lambda n: (n or 0) >= 1))
def looks():
    w._set_folder_look("zz", color="red", icon="star")
    w._toggle_pin("zz")
step(200, looks)
def first_row():
    root = w.tree.rootIndex()
    return w.model.file_path(w.model.index(0, 0, root)).rsplit("/", 1)[-1]
step(800, lambda: (check("folder look saved", w.view_state.look("zz") == {"color": "red", "icon": "star"}),
                   check("pinned folder listed first", first_row() == "zz", first_row()),
                   check("templates folder shown in the tree", any(w.model.file_path(w.model.index(i, 0, w.tree.rootIndex())).endswith(".template")
                                                                    for i in range(w.model.rowCount(w.tree.rootIndex()))))))
step(100, lambda: (setattr(settings, "profile_name", "Ada Lovelace"), w._update_avatar(),
                   check("profile initials in the ribbon", w.avatar.text() == "AL", w.avatar.text())))
def minimal():
    from paper_kite.gui.dialogs import SettingsDialog
    d = SettingsDialog(settings, lambda: None, lambda: None, w)
    few = sum(1 for lab, f, e, _ in d.rows if not f.isHidden())
    d.minimal.setChecked(False)
    many = sum(1 for lab, f, e, _ in d.rows if not f.isHidden())
    d.minimal.setChecked(True)
    d.search.setText("paper")
    found = [lab.text() for lab, f, e, _ in d.rows if not f.isHidden()]
    check("minimal settings hide the extras; search finds them", few < many and found == ["Paper"], (few, many, found))
    d.close()
step(200, minimal)
def no_diagrams():
    settings.diagrams = False
    w.apply_theme()
    w.open_note("Marks.md")
step(200, no_diagrams)
step(1500, lambda: eventually("diagrams switched off show the code", count(".pk-diagram"), lambda n: n == 0))
step(1500, lambda: (w.toggle_theme(), settings.__setattr__("diagrams", True), w.apply_theme()))
step(3000, lambda: w.grab().save(str(out / "t3-dark.png")))
step(200, w.toggle_theme)
step(500, w.close)
t = 0
for ms, fn in steps:
    t += ms; QTimer.singleShot(t, fn)
QTimer.singleShot(t + 20000, lambda: (print("FAIL timed out"), app.exit(2)))
app.exec_()
print(f"{sum(results)}/{len(results)} passed")
sys.exit(0 if results and all(results) else 1)
