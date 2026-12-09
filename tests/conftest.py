import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from paper_kite.core.history import History  # noqa: E402
from paper_kite.core.notes import NoteStore  # noqa: E402
from paper_kite.core.recovery import Recovery  # noqa: E402
from paper_kite.core.vault import Vault  # noqa: E402


@pytest.fixture
def vault(tmp_path):
    root = tmp_path / "vault"
    root.mkdir()
    (root / "Home.md").write_text("# Home\n\nSee [[Ideas]].\n", encoding="utf-8")
    (root / "projects").mkdir()
    (root / "projects" / "Ideas.md").write_text("ideas\n", encoding="utf-8")
    (root / "projects" / "log.txt").write_text("log\n", encoding="utf-8")
    (root / ".hidden").mkdir()
    (root / ".hidden" / "x.md").write_text("x", encoding="utf-8")
    return Vault(root)


@pytest.fixture
def store(vault, tmp_path):
    h = History(tmp_path / "app" / "history.sqlite")
    r = Recovery(tmp_path / "app" / "recovery")
    s = NoteStore(vault, h, r)
    yield s
    h.close()
