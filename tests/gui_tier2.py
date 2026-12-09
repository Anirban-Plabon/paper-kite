"""End-to-end Tier 2 scenarios in the real window (run by tests/test_gui.py in a subprocess).

Usage: python tests/gui_tier2.py VAULT_DIR APP_HOME OUT_DIR
"""
import json, os, sys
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
from PyQt5.QtWidgets import QApplication, QMessageBox
app = QApplication([]); boot.load_fonts()
import paper_kite.gui.window as mod
from paper_kite.gui.window import MainWindow
w = MainWindow(paths, Settings(), lp, str(vault_dir)); w.resize(1400, 860); w.show()
results = []
def check(name, ok, info=""):
    results.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name + (f"  [{info}]" if info and not ok else ""), flush=True)
steps = []
def step(ms, fn): steps.append((ms, fn))
def eventually(name, cond, info=lambda: "", tries=12):
    """Check now, or again every 250 ms: steps that wait for the editor page are not instant."""
    if cond() or tries <= 0:
        check(name, cond(), info())
    else:
        QTimer.singleShot(250, lambda: eventually(name, cond, info, tries - 1))
def js(code, cb=lambda r: None, pane=None): (pane or w.pane).editor.run(code, cb)
def read(rel): return (vault_dir / rel).read_text(encoding="utf-8")
got = {}

# -- rendering of the Tier 2 syntax --------------------------------------------------------------
step(2500, lambda: w.open_note("Welcome.md"))
step(1500, lambda: js("JSON.stringify({math: PK.count('.katex'), cells: PK.count('.pk-table td'), props: PK.count('.pk-props'),"
                      " callout: PK.count('.cm-line.pk-callout'), tags: PK.count('.pk-tag'),"
                      " img: (document.querySelector('#editor .pk-image img') || {}).naturalWidth || 0})",
                      lambda r: got.update(render=json.loads(r or "{}"))))
step(300, lambda: (check("math rendered with KaTeX", got["render"].get("math", 0) >= 2, got["render"]),
                   check("table drawn with editable cells", got["render"].get("cells", 0) >= 4, got["render"]),
                   check("front matter shown as properties", got["render"].get("props") == 1, got["render"]),
                   check("callout lines styled", got["render"].get("callout", 0) >= 2, got["render"]),
                   check("tags styled", got["render"].get("tags", 0) >= 1, got["render"]),
                   check("vault image loads through pk:/vault/", got["render"].get("img", 0) > 0, got["render"])))
step(200, lambda: w.grab().save(str(out / "t2-light.png")))
# -- table edited in place writes markdown back ---------------------------------------------------
step(300, lambda: js("PK.typeInCell(1, 1, 'CELLEDIT')"))
step(1500, lambda: check("table cell edit saved as markdown", "CELLEDIT |" in read("Welcome.md"), read("Welcome.md")[-200:]))
# -- side pane: outline, backlinks, tags ---------------------------------------------------------
step(300, w.show_outline)
step(1000, lambda: check("outline lists headings", w.side.lists["outline"].topLevelItemCount() >= 2,
                         w.side.lists["outline"].topLevelItemCount()))
step(100, lambda: w.side.show_tab("backlinks"))
step(600, lambda: check("backlinks list the linking note", w.side.lists["backlinks"].topLevelItemCount() == 1 and
                        w.side.lists["backlinks"].topLevelItem(0).data(0, 256) == "projects/Ideas.md"))
step(100, lambda: w.side.show_tab("tags"))
step(600, lambda: check("tag pane lists tags", any("#project" in w.side.lists["tags"].topLevelItem(i).text(0)
                                                    for i in range(w.side.lists["tags"].topLevelItemCount()))))
# -- full-text search ------------------------------------------------------------------------------
step(200, lambda: w.show_search("zebra crossing"))
step(800, lambda: check("search finds the note with both words",
                        w.search_panel.results.topLevelItemCount() == 1 and
                        w.search_panel.results.topLevelItem(0).data(0, 256) == "projects/Ideas.md",
                        w.search_panel.results.topLevelItemCount()))
step(200, lambda: w.search_tag("project"))
step(800, lambda: check("tag search", w.search_panel.results.topLevelItemCount() == 1))
step(200, lambda: w.grab().save(str(out / "t2-side.png")))
# -- rename-safe links -----------------------------------------------------------------------------
def ren():
    mod.ask_text = lambda *a, **k: "Start.md"
    w.rename("Welcome.md")
step(300, ren)
step(1500, lambda: (check("rename updates links in other notes", "[[Start]]" in read("projects/Ideas.md"), read("projects/Ideas.md")),
                    check("renamed tab follows", "Start.md" in w._tab_rels(), w._tab_rels())))
step(200, lambda: w.move_items(["Pic.md"], "projects"))
step(1500, lambda: check("moved note's image link follows", "](../.image/dot.png)" in read("projects/Pic.md"),
                         read("projects/Pic.md") if (vault_dir / "projects/Pic.md").exists() else "missing"))
# -- split view keeps a note in step on both sides --------------------------------------------------
step(300, lambda: (w.open_note("Start.md"), w.open_split()))
step(2500, lambda: check("split shows the note on the right", w._split_on() and w.panes[1].current() == "Start.md",
                         (w._split_on(), w.panes[1].current())))
def right_then_left():
    # typed once the right page is ready (it may still be starting), read on the left a moment later
    js("PK.typeAt(1, ' FROMRIGHT')", lambda _r: QTimer.singleShot(800, lambda: js(
        "PK.getText('Start.md')", lambda t: got.update(left=t), pane=w.panes[0])), pane=w.panes[1])
step(300, right_then_left)
step(4000, lambda: (check("edit on the right appears on the left", "FROMRIGHT" in (got.get("left") or ""), repr(got.get("left"))[:80]),
                    check("edit on the right is saved", "FROMRIGHT" in read("Start.md"))))
step(300, lambda: js("PK.typeAt(2, ' FROMLEFT')", pane=w.panes[0]))
step(1500, lambda: js("PK.getText('Start.md')", lambda t: check(
    "edit on the left appears on the right", "FROMLEFT" in (t or ""), repr(t)[:120]), pane=w.panes[1]))
step(1500, lambda: None)  # the check above runs when the right side answers
step(200, lambda: w.grab().save(str(out / "t2-split.png")))
step(200, w.close_split)
step(800, lambda: eventually("closing the split keeps the note open on the left",
                             lambda: not w._split_on() and "Start.md" in w._tab_rels(),
                             lambda: (w._split_on(), w._tab_rels())))
step(2400, lambda: None)
# -- version history restore -------------------------------------------------------------------------
class FakeHistory:
    def __init__(self, history, rel, current, parent=None):
        snaps = history.list(rel)
        self.chosen = history.text(snaps[-1].id)  # the oldest version
    def exec_(self): return True
def hist():
    mod.HistoryDialog = FakeHistory
    w.show_history("Start.md")
step(300, hist)
step(1500, lambda: check("history restore writes the old version", "FROMRIGHT" not in read("Start.md") and "CELLEDIT" not in read("Start.md"),
                         read("Start.md")[:80]))
# -- trash dialog restores ----------------------------------------------------------------------------
def trash():
    mod.QMessageBox.question = lambda *a, **k: QMessageBox.Yes
    w.delete_many(["projects/Plan.md", "projects/Pic.md"])
step(300, trash)
step(1200, lambda: check("several notes moved to trash", (vault_dir / ".trash/projects/Plan.md").exists() and (vault_dir / ".trash/projects/Pic.md").exists()))
class FakeTrash:
    def __init__(self, items, parent=None): self.chosen = [i.rel for i in items if i.rel.endswith("Plan.md")]
    def exec_(self): return True
def untrash():
    mod.TrashDialog = FakeTrash
    w.open_trash()
step(200, untrash)
step(500, lambda: check("trash restore puts the note back", (vault_dir / "projects/Plan.md").exists()))
# -- export ---------------------------------------------------------------------------------------------
def exp(kind):
    w.export_to(kind, "Start.md", str(out / f"export.{kind}"), done=lambda ok: got.update({kind: ok}))
step(300, lambda: exp("html"))
step(1500, lambda: (check("HTML export written", got.get("html") and "<table>" in (out / "export.html").read_text() and
                          "katex" in (out / "export.html").read_text() and "data:font/woff2" in (out / "export.html").read_text())))
step(200, lambda: exp("md"))
step(800, lambda: check("Markdown export converts wikilinks", got.get("md") and "](projects/Ideas.md)" in (out / "export.md").read_text(),
                        (out / "export.md").read_text()[:200] if (out / "export.md").exists() else "missing"))
step(200, lambda: exp("pdf"))
step(5000, lambda: check("PDF export written", got.get("pdf") and (out / "export.pdf").read_bytes()[:4] == b"%PDF",
                         got.get("pdf")))
# -- images, line numbers, slash menu --------------------------------------------------------------------
PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
       b"\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\xf0\x1f\x00\x05\x00\x01\xff\x89\x99=\x1d\x00\x00\x00\x00IEND\xaeB`\x82")
step(200, lambda: check("pasted image saved in .image/", w._save_image("projects/Ideas.md", PNG, "") .startswith("../.image/pasted-")))
step(200, w.toggle_line_numbers)
step(600, lambda: js("PK.count('.cm-lineNumbers .cm-gutterElement')", lambda n: check("line numbers shown", (n or 0) > 2, n)))
step(200, w.toggle_line_numbers)
def slash():
    # the menu opens after a short delay in the page; check and accept once it is there
    def opened(n):
        check("slash menu opens", (n or 0) >= 1, n)
        js("PK.acceptCompletion()")
    js("PK.typeAt(999, '\\n/tab')", lambda _r: QTimer.singleShot(1200, lambda: js("PK.count('.pk-slash')", opened)))
step(300, slash)
step(3500, lambda: check("slash menu inserts a table", "| Column 1 | Column 2 |" in read("Start.md"), read("Start.md")[-120:]))
step(300, lambda: (w.toggle_theme(), w.show_outline()))
step(1200, lambda: w.grab().save(str(out / "t2-dark.png")))
step(200, w.toggle_theme)
step(300, w.close)
t = 0
for ms, fn in steps:
    t += ms; QTimer.singleShot(t, fn)
QTimer.singleShot(t + 20000, lambda: (print("FAIL timed out"), app.exit(2)))
app.exec_()
print(f"{sum(results)}/{len(results)} passed")
sys.exit(0 if results and all(results) else 1)
