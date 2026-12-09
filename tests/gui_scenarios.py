"""End-to-end Tier 1 scenarios in the real window (run by tests/test_gui.py in a subprocess).

Usage: python tests/gui_scenarios.py VAULT_DIR APP_HOME SCREENSHOT_DIR
"""
import os, sys, time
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
from paper_kite.gui.window import MainWindow
w = MainWindow(paths, Settings(), lp, str(vault_dir)); w.resize(1280, 820); w.show()
results = []
def check(name, ok, info=""):
    results.append(ok); print(("PASS " if ok else "FAIL ") + name + (f"  [{info}]" if info and not ok else ""))
steps = []
def step(ms, fn): steps.append((ms, fn))
def js(code, cb=lambda r: None): w.editor.run(code, cb)
W = vault_dir / "Welcome.md"
step(2500, lambda: w.open_note("Welcome.md"))
# caret to end of line 3 and type
step(800, lambda: js("PK.typeAt(3, ' TYPED')"))
step(1500, lambda: check("typing autosaves to disk", "TYPED" in W.read_text()))
step(100, lambda: check("status bar shows path", w.status_path.text() == "Welcome.md", w.status_path.text()))
step(100, lambda: w.grab().save(str(out / "light2.png")))
# outside edit while idle -> reload
step(300, lambda: W.write_text(W.read_text().replace("TYPED", "OUTSIDE")))
step(2000, lambda: js("PK.getText('Welcome.md')", lambda t: check("outside edit reloads editor", "OUTSIDE" in (t or ""), (t or "")[:80])))
# conflict: outside edit + unsent local edit
def conflict():
    js("PK.typeAt(3, ' LOCAL')")
    W.write_text(W.read_text() + "\nTHEIRS\n")
step(800, conflict)
step(2500, lambda: (check("conflict does not overwrite disk", "THEIRS" in W.read_text() and "LOCAL" not in W.read_text()),
                    check("conflict banner shown", w.banner.isVisible() and "changed outside" in w.banner.text.text(), w.problems)))
step(200, lambda: w.grab().save(str(out / "conflict.png")))
step(200, lambda: w._resolve("Welcome.md", mine=True))
step(1200, lambda: (check("keep mine writes editor text", "LOCAL" in W.read_text() and "THEIRS" not in W.read_text()),
                    check("banner hidden after resolve", not w.banner.isVisible())))
# wikilink to missing note creates it
step(300, lambda: w.open_wikilink("Brand new", "Welcome.md"))
step(1500, lambda: check("wikilink creates missing note", (vault_dir / "Brand new.md").exists() and w._current_rel() == "Brand new.md", w._current_rel()))
step(300, lambda: w.open_wikilink("Ideas", "Welcome.md"))
step(1200, lambda: check("wikilink resolves by name", w._current_rel() == "projects/Ideas.md", w._current_rel()))
# rename open note
def ren():
    import paper_kite.gui.window as mod
    mod.ask_text = lambda *a, **k: "Ideas renamed.md"
    w.rename("projects/Ideas.md")
step(300, ren)
step(1500, lambda: check("rename follows open tab", "projects/Ideas renamed.md" in w._tab_rels(), w._tab_rels()))
step(300, lambda: w.delete("Brand new.md"))
step(1200, lambda: check("delete moves to .trash", (vault_dir / ".trash" / "Brand new.md").exists() and "Brand new.md" not in w._tab_rels()))
# dark theme + source mode shots
step(300, lambda: (w.tabs.setCurrentIndex(w._tab_rels().index("Welcome.md")), w.toggle_theme()))
step(1200, lambda: w.grab().save(str(out / "dark.png")))
step(200, w.toggle_source)
step(1200, lambda: w.grab().save(str(out / "source.png")))
step(200, w.toggle_source)
step(200, w.toggle_theme)
# typing right before quitting must still reach the disk (the editor holds edits for 500 ms)
step(300, lambda: js("PK.typeAt(1, ' LAST')"))
step(60, w.close)
t = 0
for ms, fn in steps:
    t += ms; QTimer.singleShot(t, fn)
app.exec_()
from paper_kite.core.config import Session
sess = Session.load(Paths().vault_dir(vault_dir.resolve()) / "session.json")
check("session saved open tabs", "Welcome.md" in sess.tabs, sess.tabs)
check("edit just before quit is saved", "LAST" in W.read_text(), W.read_text()[:60])
print(f"{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
