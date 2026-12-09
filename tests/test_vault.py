import pytest

from paper_kite.core.trash import move_to_trash
from paper_kite.core.vault import VaultError


def test_notes_skip_hidden(vault):
    assert vault.notes() == ["Home.md", "projects/Ideas.md", "projects/log.txt"]


def test_abs_refuses_escape(vault):
    with pytest.raises(VaultError):
        vault.abs("../outside.md")


def test_resolve_link_by_name_and_path(vault):
    assert vault.resolve_link("Ideas") == "projects/Ideas.md"
    assert vault.resolve_link("ideas") == "projects/Ideas.md"
    assert vault.resolve_link("projects/Ideas") == "projects/Ideas.md"
    assert vault.resolve_link("log.txt") == "projects/log.txt"
    assert vault.resolve_link("Missing") is None


def test_resolve_prefers_same_folder(vault):
    vault.create_note("Ideas.md", "root ideas")
    assert vault.resolve_link("Ideas", "Home.md") == "Ideas.md"
    assert vault.resolve_link("Ideas", "projects/log.txt") == "projects/Ideas.md"


def test_link_create_path(vault):
    assert vault.link_create_path("New idea") == "New idea.md"
    assert vault.link_create_path("projects/Plan") == "projects/Plan.md"
    with pytest.raises(VaultError):
        vault.link_create_path("../escape")


def test_new_note_and_folder(vault):
    assert vault.new_note("projects", "Plan") == "projects/Plan.md"
    with pytest.raises(VaultError):
        vault.new_note("projects", "Plan")
    assert vault.new_folder("", "archive") == "archive"
    with pytest.raises(VaultError):
        vault.new_note("", ".secret")
    with pytest.raises(VaultError):
        vault.new_note("", "a/b")


def test_rename(vault):
    assert vault.rename("Home.md", "Start") == "Start.md"
    assert (vault.root / "Start.md").exists()
    assert vault.rename("Start.md", "start.md") == "start.md"
    with pytest.raises(VaultError):
        vault.rename("projects/Ideas.md", "log.txt")


def test_trash_keeps_layout_and_never_overwrites(vault):
    assert move_to_trash(vault, "projects/Ideas.md") == ".trash/projects/Ideas.md"
    vault.create_note("projects/Ideas.md", "again")
    assert move_to_trash(vault, "projects/Ideas.md") == ".trash/projects/Ideas 2.md"
    (vault.root / ".trash" / "projects" / "keep.md").write_text("k")
    assert move_to_trash(vault, "projects") == ".trash/projects 2"
    assert (vault.root / ".trash" / "projects" / "keep.md").exists()
    with pytest.raises(VaultError):
        move_to_trash(vault, "")
