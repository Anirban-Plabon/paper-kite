"""Runs the window scenarios in a separate process (Qt offscreen), plus small widget-free checks."""

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from paper_kite.gui.dialogs import fuzzy_score

HERE = Path(__file__).resolve().parent

SAMPLE = """# Welcome to paper-kite

This is **bold**, this is *italic*, this is ~~struck~~ and this is `inline code`.
Links: [[Ideas]], [[projects/Plan|the plan]] and [a web link](https://example.com).

- [ ] write the spec
- [x] pick the libraries

- first level
  - second level
    - third level

> A quote over
> two lines.
"""


def test_fuzzy_score_prefers_name_prefix():
    assert fuzzy_score("ide", "projects/Ideas.md") == 0
    assert fuzzy_score("eas", "projects/Ideas.md") < fuzzy_score("pjid", "projects/Ideas.md")
    assert fuzzy_score("zzz", "projects/Ideas.md") is None
    assert fuzzy_score("", "a.md") == 0


@pytest.mark.skipif(os.environ.get("PAPER_KITE_SKIP_GUI") == "1", reason="GUI tests disabled")
def test_window_scenarios(tmp_path):
    vault = tmp_path / "vault"
    (vault / "projects").mkdir(parents=True)
    (vault / "Welcome.md").write_text(SAMPLE, encoding="utf-8")
    (vault / "projects" / "Ideas.md").write_text("# Ideas\n\nBack to [[Welcome]].\n", encoding="utf-8")
    (vault / "projects" / "Plan.md").write_text("# Plan\n", encoding="utf-8")
    shots = tmp_path / "shots"
    shots.mkdir()
    env = dict(os.environ, QT_QPA_PLATFORM="offscreen")
    out = subprocess.run([sys.executable, str(HERE / "gui_scenarios.py"), str(vault), str(tmp_path / "home"), str(shots)],
                         capture_output=True, text=True, timeout=180, env=env)
    report = out.stdout + out.stderr
    assert out.returncode == 0, report
    assert "FAIL" not in out.stdout, report
    if os.environ.get("PAPER_KITE_KEEP_SHOTS"):
        shutil.copytree(shots, os.environ["PAPER_KITE_KEEP_SHOTS"], dirs_exist_ok=True)


@pytest.mark.skipif(os.environ.get("PAPER_KITE_SKIP_GUI") == "1", reason="GUI tests disabled")
def test_bullets_do_not_shift_while_editing():
    env = dict(os.environ, QT_QPA_PLATFORM="offscreen")
    out = subprocess.run([sys.executable, str(HERE / "editor_checks.py")], capture_output=True, text=True,
                         timeout=120, env=env)
    assert out.returncode == 0 and "OK" in out.stdout, out.stdout + out.stderr


TIER2 = r"""---
tags: [project, demo]
---
# Welcome

Math inline $e^{i\pi}+1=0$ and a block:

$$
\int_0^1 x\,dx
$$

> [!tip] A tip
> body text

| Name | Value |
| ---- | ----- |
| a    | 1     |
| b    | 2     |

Tag #project here.

![image|40](.image/dot.png)

## Second heading

Link to [[Ideas]].
"""

DOT_PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
           b"\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\xf0\x1f\x00\x05\x00\x01\xff\x89\x99=\x1d\x00\x00\x00\x00IEND\xaeB`\x82")


@pytest.mark.skipif(os.environ.get("PAPER_KITE_SKIP_GUI") == "1", reason="GUI tests disabled")
def test_tier2_scenarios(tmp_path):
    vault = tmp_path / "vault"
    (vault / "projects").mkdir(parents=True)
    (vault / ".image").mkdir()
    (vault / ".image" / "dot.png").write_bytes(DOT_PNG)
    (vault / "Welcome.md").write_text(TIER2, encoding="utf-8")
    (vault / "Pic.md").write_text("![dot](.image/dot.png)\n", encoding="utf-8")
    (vault / "projects" / "Ideas.md").write_text("# Ideas\n\nzebra crossing\nBack to [[Welcome]].\n", encoding="utf-8")
    (vault / "projects" / "Plan.md").write_text("# Plan\n", encoding="utf-8")
    out_dir = tmp_path / "out"
    out_dir.mkdir()
    env = dict(os.environ, QT_QPA_PLATFORM="offscreen")
    out = subprocess.run([sys.executable, str(HERE / "gui_tier2.py"), str(vault), str(tmp_path / "home"), str(out_dir)],
                         capture_output=True, text=True, timeout=240, env=env)
    report = out.stdout + out.stderr[-3000:]
    if os.environ.get("PAPER_KITE_KEEP_SHOTS"):
        shutil.copytree(out_dir, os.environ["PAPER_KITE_KEEP_SHOTS"], dirs_exist_ok=True)
    assert out.returncode == 0, report
    assert "FAIL" not in out.stdout, report


MARKS = """# Marks

Some ==highlighted== text, a comment%%secret note%% and visible words, and
<span style="color:red">red words</span> here.

```mermaid
graph TD
  A[Start] --> B[End]
```

Before the break.

---/

After the break.

![[Other]]

## Sub heading

> [!note] Note
> inside
"""


@pytest.mark.skipif(os.environ.get("PAPER_KITE_SKIP_GUI") == "1", reason="GUI tests disabled")
def test_tier3_scenarios(tmp_path):
    vault = tmp_path / "vault"
    (vault / ".template").mkdir(parents=True)
    (vault / "zz").mkdir()
    (vault / "aa").mkdir()
    (vault / ".template" / "T.md").write_text("Template for {{title}}\n", encoding="utf-8")
    (vault / "Marks.md").write_text(MARKS, encoding="utf-8")
    (vault / "Other.md").write_text("# Other\n\nembedded words\n", encoding="utf-8")
    long = "\n\n".join(f"Paragraph {i} with enough words to wrap a little on the page, " * 2 for i in range(1, 121))
    (vault / "Long.md").write_text("# Long\n\n" + long + "\n", encoding="utf-8")
    (vault / "Messy.md").write_text("#  Title  \nText   \n\n\n\n- a\n\n\n- b", encoding="utf-8")
    out_dir = tmp_path / "out"
    out_dir.mkdir()
    env = dict(os.environ, QT_QPA_PLATFORM="offscreen")
    out = subprocess.run([sys.executable, str(HERE / "gui_tier3.py"), str(vault), str(tmp_path / "home"), str(out_dir)],
                         capture_output=True, text=True, timeout=300, env=env)
    report = out.stdout + out.stderr[-3000:]
    if os.environ.get("PAPER_KITE_KEEP_SHOTS"):
        shutil.copytree(out_dir, os.environ["PAPER_KITE_KEEP_SHOTS"], dirs_exist_ok=True)
    assert out.returncode == 0, report
    assert "FAIL" not in out.stdout, report
