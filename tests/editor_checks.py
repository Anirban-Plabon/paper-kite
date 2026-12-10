"""Editor check in the real engine: list text does not move when the caret enters the line, nested
bullets step 15 px, and Backspace after a bullet removes the whole marker. Run by test_gui.py."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from paper_kite.gui import boot
boot.prepare(gpu=False); boot.register_scheme(); boot.qt_attributes()
from PyQt5.QtCore import QTimer
from PyQt5.QtWidgets import QApplication
app = QApplication([]); boot.load_fonts()
from paper_kite.gui.editor import EditorView
v = EditorView("x"); v.resize(900, 600); v.show()
DOC = "- first level\n  - second level\n    - third level\n"
LANGS = ["python", "js", "json", "cpp", "sql", "html", "css", "yaml", "sh", "tcl", "verilog", "perl", "toml",
         "kotlin", "java", "scala", "csharp", "go", "rust"]
CODE = "".join(f"```{l}\nx = 1\n```\n\n" for l in LANGS)
# text starts after "- " (col 2), "  - " (col 4), "    - " (col 6)
cases = [(1, 2), (2, 4), (3, 6)]
res = []
def go():
    v.call("open", "t", DOC)
    def step(i=0):
        if i == len(cases):
            v.run("PK.backspaceAt(2, 4)", lambda t: (res.append(("backspace on line 2 ->", t)), finish()))
            return
        n, col = cases[i]
        v.run(f"PK.probe({n},{col},false)", lambda a: v.run(f"PK.probe({n},{col},true)",
              lambda b: (res.append((f"line {n}: caret away x={a}, caret on line x={b}", a == b)), step(i + 1))))
    QTimer.singleShot(400, step)
def finish():
    v.run("PK.open('langs', " + repr(CODE).replace("'", '"') + "); (PK.renderHtml('langs').html.match(/<pre class=\"code\"/g) || []).length",
          lambda n: (res.append(("code blocks in every language render", n == len(LANGS))), done()))
def done():
    for r in res: print(r)
    xs = [int(r[0].split("x=")[1].split(",")[0]) for r in res[:3]]
    ok = all(r[1] for r in res[:3]) and xs[1] - xs[0] == 15 and xs[2] - xs[1] == 15 \
        and res[3][1] == "  second level"
    ok = ok and res[-1][1]
    print("OK" if ok else "FAILED")
    app.exit(0 if ok else 1)
v.ready.connect(go)
QTimer.singleShot(20000, lambda: app.exit(2))
sys.exit(app.exec_())
