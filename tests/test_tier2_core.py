"""Tier 2 core: link rewriting on moves, search / backlinks / tags, trash restore, images."""

import pytest

from paper_kite.core.images import save_image
from paper_kite.core.index import VaultIndex, parse_query, tags_in
from paper_kite.core.links import Resolver, outgoing, rewrite_for_moves, wikilinks_to_markdown
from paper_kite.core.trash import list_trash, move_to_trash, restore
from paper_kite.core.vault import VaultError


def _rewrite(vault, moves):
    notes = vault.notes()
    return rewrite_for_moves(notes, moves, lambda r: vault.abs(r).read_text(encoding="utf-8"),
                             lambda r: vault.abs(r).exists())


def test_wikilink_follows_rename(vault):
    (vault.root / "Other.md").write_text("[[Ideas]] and [[Ideas|my ideas]] and [[Ideas#Top]]\n"
                                         "```\n[[Ideas]] in code\n```\n", encoding="utf-8")
    out = _rewrite(vault, {"projects/Ideas.md": "projects/Thoughts.md"})
    assert out["Other.md"] == ("[[Thoughts]] and [[Thoughts|my ideas]] and [[Thoughts#Top]]\n"
                               "```\n[[Ideas]] in code\n```\n")
    assert out["Home.md"] == "# Home\n\nSee [[Thoughts]].\n"


def test_wikilink_path_form_follows_move(vault):
    (vault.root / "Other.md").write_text("[[projects/Ideas]]\n", encoding="utf-8")
    (vault.root / "archive").mkdir()
    out = _rewrite(vault, {"projects/Ideas.md": "archive/Ideas.md"})
    assert out["Other.md"] == "[[archive/Ideas]]\n"
    assert "Home.md" not in out  # [[Ideas]] still finds it by name


def test_ambiguous_name_gets_a_path(vault):
    (vault.root / "Ideas2.md").write_text("x", encoding="utf-8")
    (vault.root / "Other.md").write_text("[[Ideas2]]\n", encoding="utf-8")
    out = _rewrite(vault, {"Ideas2.md": "archive/Ideas.md"})  # projects/Ideas.md has that name too
    assert out["Other.md"] == "[[archive/Ideas]]\n"


def test_relative_image_follows_the_moving_note(vault):
    (vault.root / ".image").mkdir()
    (vault.root / ".image" / "a.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (vault.root / "Pic.md").write_text("![image|300](.image/a.png) [home](Home.md)\n", encoding="utf-8")
    out = _rewrite(vault, {"Pic.md": "projects/Pic.md"})
    assert out["projects/Pic.md"] == "![image|300](../.image/a.png) [home](../Home.md)\n"


def test_markdown_link_to_moved_note(vault):
    (vault.root / "Other.md").write_text("[see](projects/Ideas.md#top) [web](https://x.org/a.md)\n", encoding="utf-8")
    out = _rewrite(vault, {"projects/Ideas.md": "Ideas.md"})
    assert out["Other.md"] == "[see](Ideas.md#top) [web](https://x.org/a.md)\n"


def test_folder_move_lists_every_file(vault):
    (vault.root / "projects" / ".image").mkdir()
    (vault.root / "projects" / ".image" / "p.png").write_bytes(b"x")
    files = vault.files_under("projects")
    assert "projects/Ideas.md" in files and "projects/.image/p.png" in files


def test_vault_move(vault):
    (vault.root / "archive").mkdir()
    assert vault.move("Home.md", "archive") == "archive/Home.md"
    with pytest.raises(VaultError):
        vault.move("projects", "projects")
    (vault.root / "projects" / "sub").mkdir()
    with pytest.raises(VaultError):
        vault.move("projects", "projects/sub")


def test_outgoing_and_resolver(vault):
    r = Resolver(vault.notes())
    assert r.wiki("ideas") == "projects/Ideas.md"
    assert r.wiki("projects/log.txt") == "projects/log.txt"
    assert outgoing("[[Ideas]]\n[x](projects/log.txt)\n", "Home.md", r) == [(0, "projects/Ideas.md"), (1, "projects/log.txt")]


def test_wikilinks_to_markdown(vault):
    r = Resolver(vault.notes())
    text = "[[Ideas]] [[Ideas|mine]] [[Nope]] `[[Ideas]]`"
    out = wikilinks_to_markdown(text, "Home.md", r)
    assert out.startswith("[Ideas](projects/Ideas.md) [mine](projects/Ideas.md) Nope")


def test_search_backlinks_tags(vault):
    (vault.root / "Tagged.md").write_text("---\ntags: [alpha, beta]\n---\nHello #gamma world\n"
                                          "Not a tag: #123 or `#code` or a#b\n[[Home]]\n", encoding="utf-8")
    idx = VaultIndex(vault)
    hits = idx.search("hello world")
    assert [h.rel for h in hits] == ["Tagged.md"]
    assert hits[0].lines[0] == (3, "Hello #gamma world")
    assert [h.rel for h in idx.search("#gamma")] == ["Tagged.md"]
    assert idx.search("hello nothere") == []
    assert [h.rel for h in idx.search("ideas")][0] == "projects/Ideas.md"  # name match ranks first
    assert idx.tags() == {"alpha": 1, "beta": 1, "gamma": 1}
    assert [h.rel for h in idx.backlinks("Home.md")] == ["Tagged.md"]
    assert [h.rel for h in idx.backlinks("projects/Ideas.md")] == ["Home.md"]
    # the cache follows changes on disk
    (vault.root / "Home.md").write_text("no links any more, but hello world\n", encoding="utf-8")
    assert idx.backlinks("projects/Ideas.md") == []
    assert {h.rel for h in idx.search("hello")} == {"Home.md", "Tagged.md"}


def test_query_and_tags_helpers():
    assert parse_query('a "b c"  D') == ["a", "b c", "d"]
    assert tags_in("x #a/b, (#c) #9 #d.") == ["a/b", "c", "d"]
    assert tags_in("---\ntags:\n  - one\n  - two\n---\n") == ["one", "two"]


def test_trash_list_and_restore(vault):
    move_to_trash(vault, "projects/Ideas.md")
    items = list_trash(vault)
    assert [i.original for i in items] == ["projects/Ideas.md"]
    (vault.root / "projects" / "Ideas.md").write_text("new one", encoding="utf-8")
    back = restore(vault, items[0].rel)
    assert back == "projects/Ideas 2.md"
    assert (vault.root / "projects" / "Ideas 2.md").read_text() == "ideas\n"
    assert not (vault.root / ".trash" / "projects").exists()  # emptied folders removed
    with pytest.raises(VaultError):
        restore(vault, "Home.md")


def test_save_image(vault):
    png = b"\x89PNG\r\n\x1a\n" + b"0" * 20
    assert save_image(vault, "projects/Ideas.md", png, "shot.png") == "../.image/shot.png"
    assert save_image(vault, "Home.md", png, "shot.png") == ".image/shot-2.png"
    with pytest.raises(VaultError):
        save_image(vault, "Home.md", b"not an image")


def test_store_rewrite_keeps_line_endings(store):
    p = store.vault.abs("Home.md")
    p.write_bytes(b"a\r\nb\r\n")
    assert store.rewrite("Home.md", "x\ny\n")
    assert p.read_bytes() == b"x\r\ny\r\n"
    texts = [store.history.text(s.id) for s in store.history.list("Home.md")]
    assert "a\nb\n" in texts and "x\ny\n" in texts
    note = store.open("Home.md")
    p.write_bytes(b"changed outside")
    assert not store.rewrite("Home.md", "zzz")  # out of step with disk: skipped
    assert note.saved_text == "x\ny\n"


def test_tree_drop_rule():
    from paper_kite.gui.tree import _can_move
    assert _can_move("a.md", "projects")
    assert not _can_move("projects/a.md", "projects")  # already there
    assert not _can_move("a.md", "")
    assert _can_move("projects/a.md", "")
    assert not _can_move("projects", "projects/sub")  # into itself
    assert not _can_move("projects", "projects")
