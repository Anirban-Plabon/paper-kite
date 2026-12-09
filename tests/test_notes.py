import time

from paper_kite.core.config import Session, Settings
from paper_kite.core.notes import SaveResult


def test_save_roundtrip_and_history(store, vault):
    note = store.open("Home.md")
    assert note.saved_text.startswith("# Home")
    assert store.save("Home.md", note.saved_text) == SaveResult.UNCHANGED
    assert store.save("Home.md", "# Home\n\nedited\n") == SaveResult.SAVED
    assert (vault.root / "Home.md").read_text(encoding="utf-8") == "# Home\n\nedited\n"
    snaps = store.history.list("Home.md")
    assert len(snaps) == 2  # first-open snapshot (pinned) + the edit
    assert store.history.text(snaps[0].id) == "# Home\n\nedited\n"
    assert store.recovery.entries() == []


def test_outside_edit_is_a_conflict_not_overwritten(store, vault):
    store.open("Home.md")
    (vault.root / "Home.md").write_text("outside\n", encoding="utf-8")
    assert store.changed_on_disk("Home.md")
    assert store.save("Home.md", "mine\n") == SaveResult.CONFLICT
    assert (vault.root / "Home.md").read_text(encoding="utf-8") == "outside\n"
    [entry] = store.recovery.entries()
    assert entry.text == "mine\n"
    # a second save stays refused until the user decides
    assert store.save("Home.md", "mine 2\n") == SaveResult.CONFLICT


def test_keep_mine_puts_disk_version_in_history(store, vault):
    store.open("Home.md")
    (vault.root / "Home.md").write_text("outside\n", encoding="utf-8")
    store.save("Home.md", "mine\n")
    store.keep_mine("Home.md", "mine\n")
    assert (vault.root / "Home.md").read_text(encoding="utf-8") == "mine\n"
    texts = [store.history.text(s.id) for s in store.history.list("Home.md")]
    assert "outside\n" in texts
    assert store.recovery.entries() == []


def test_load_disk_keeps_editor_text_in_history(store, vault):
    store.open("Home.md")
    (vault.root / "Home.md").write_text("outside\n", encoding="utf-8")
    store.save("Home.md", "mine\n")
    assert store.load_disk("Home.md", "mine\n") == "outside\n"
    texts = [store.history.text(s.id) for s in store.history.list("Home.md")]
    assert "mine\n" in texts
    assert store.save("Home.md", "outside\nmore\n") == SaveResult.SAVED


def test_crlf_and_bom_preserved(store, vault):
    p = vault.root / "win.md"
    p.write_bytes(b"\xef\xbb\xbfa\r\nb\r\n")
    note = store.open("win.md")
    assert note.saved_text == "a\nb\n"
    store.save("win.md", "a\nb\nc\n")
    assert p.read_bytes() == b"\xef\xbb\xbfa\r\nb\r\nc\r\n"


def test_non_utf8_is_readonly(store, vault):
    p = vault.root / "latin.txt"
    p.write_bytes(b"caf\xe9\n")
    note = store.open("latin.txt")
    assert note.readonly
    assert store.save("latin.txt", "changed") == SaveResult.READONLY
    assert p.read_bytes() == b"caf\xe9\n"


def test_missing_file_goes_to_recovery(store, vault):
    store.open("Home.md")
    (vault.root / "Home.md").unlink()
    assert store.save("Home.md", "still here\n") == SaveResult.MISSING
    assert store.recovery.entries()[0].text == "still here\n"


def test_rename_follows_open_notes_and_history(store, vault):
    store.open("projects/Ideas.md")
    store.save("projects/Ideas.md", "v2\n")
    new = vault.rename("projects", "work")
    store.renamed("projects", new)
    assert "work/Ideas.md" in store.open_notes
    assert store.history.list("work/Ideas.md")
    assert store.save("work/Ideas.md", "v3\n") == SaveResult.SAVED


def test_history_burst_merges_and_pins(store):
    h = store.history
    t = time.time()
    h.add("a.md", "1", pin=True, now=t)
    h.add("a.md", "2", now=t + 1)
    h.add("a.md", "3", now=t + 2)  # merged into "2"
    h.add("a.md", "4", now=t + 1000)
    assert [h.text(s.id) for s in h.list("a.md")] == ["4", "3", "1"]


def test_settings_and_session_roundtrip(tmp_path):
    s = Settings(theme="dark", font_size=99)
    s.remember_vault(tmp_path)
    s.save(tmp_path / "s.json")
    s2 = Settings.load(tmp_path / "s.json")
    assert s2.theme == "dark" and s2.font_size == 32 and s2.last_vault == str(tmp_path)
    (tmp_path / "bad.json").write_text("{not json")
    assert Settings.load(tmp_path / "bad.json") == Settings()
    Session(tabs=["a.md"], active="a.md").save(tmp_path / "sess.json")
    assert Session.load(tmp_path / "sess.json").tabs == ["a.md"]
