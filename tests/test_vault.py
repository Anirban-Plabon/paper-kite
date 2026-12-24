import base64
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from paperkite.vault import Conflict, Missing, Vault, VaultError, tags_in
from paperkite.workspace import Workspace


class VaultTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "Notes"
        self.root.mkdir()
        self.vault = Vault(self.root)

    def test_link_candidates_share_the_tag_index_and_follow_edits(self):
        file = self.root / "Project.md"
        file.write_text(
            "---\ntags: [test]\nrelated: '[[Hidden]]'\n---\n"
            "# Project\n[[Plan|Read this]]\n~~~txt\n[[Hidden]]\n~~~\n"
            "$$\n[[Hidden]]\n$$\n$$[[Hidden]]$$\n[Notes](Ideas/Notes.md#section)"
        )
        (self.root / "No links.md").write_text("# Plain text")
        self.vault.tags()
        with patch("paperkite.vault._read", side_effect=AssertionError("Read twice")):
            self.assertEqual(
                self.vault.link_lines(),
                {
                    "Project.md": [
                        (6, "[[Plan|Read this]]"),
                        (14, "[Notes](Ideas/Notes.md#section)"),
                    ],
                },
            )
        file.write_text("[[Different]]")
        self.assertEqual(self.vault.link_lines(), {"Project.md": [(1, "[[Different]]")]})
        file.unlink()
        self.assertEqual(self.vault.link_lines(), {})

    def test_empty_vault_and_session_are_non_destructive(self):
        config = self.root.parent / "preferences"
        workspace = Workspace(self.root, config)
        self.assertEqual(workspace.open()["entries"], [])
        workspace.remember({"active": "one.md"}, {"theme": "dark"})
        alt = config.parent / "other"
        alt.mkdir()
        self.assertEqual(workspace.open(alt)["session"], {})
        self.assertEqual(workspace.open(recent=str(self.root))["session"]["active"], "one.md")
        self.assertEqual(Workspace(alt, config).open()["preferences"]["theme"], "dark")
        self.assertFalse(list(self.root.iterdir()))

    def test_create_rename_trash_restore(self):
        v = self.vault
        v.create("", "Ideas", True)
        note = v.create("Ideas", "Notes 2")
        self.assertEqual(note["text"], "# Notes 2\n\n")
        v.create("Ideas", "Notes 10.md")
        v.create("", "বাংলা.MD")
        self.assertRaises(VaultError, v.create, "Ideas", "Notes 2")
        self.assertRaises(VaultError, v.rename, note["path"], "Notes 10")
        paths = [entry["path"] for entry in v.tree()]
        self.assertEqual(paths, ["Ideas", "বাংলা.MD", "Ideas/Notes 2.md", "Ideas/Notes 10.md"])
        v.rename("Ideas", "Work")
        v.rename("Work/Notes 2.md", "Inbox")
        token = v.trash("Work")["token"]
        self.assertEqual(len(v.tree()), 1)
        self.assertTrue((self.root / ".paperkite-trash" / token / "Work/Inbox.md").exists())
        v.restore(token)
        self.assertEqual(v.read("Work/Inbox.md")["text"], note["text"])

    def test_save_round_trip_and_external_changes(self):
        file = self.root / "a.md"
        file.write_bytes(b"\xef\xbb\xbf# First\r\n\r\nText\r\n")
        note = self.vault.read("a.md")
        self.assertEqual(note["text"], "# First\n\nText\n")
        saved = self.vault.save("a.md", note["text"] + "café", note["revision"])
        self.assertEqual(file.read_bytes(), b"\xef\xbb\xbf# First\r\n\r\nText\r\ncaf\xc3\xa9")
        file.write_text("external")
        self.assertRaises(Conflict, self.vault.save, "a.md", "ours", saved["revision"])
        self.assertEqual(file.read_text(), "external")
        file.unlink()
        self.assertRaises(Missing, self.vault.save, "a.md", "ours", saved["revision"])
        self.assertFalse(file.exists())

    def test_move_note_between_folders_and_root(self):
        v = self.vault
        v.create("", "Field work", True)
        v.create("Field work", "May", True)
        note = self.root / "Day 1.MARKDOWN"
        raw = b"\xef\xbb\xbf# First\r\n\r\n#coast\r\n"
        note.write_bytes(raw)
        before = v.read(note.name)
        self.assertEqual(v.tags(), [{"tag": "coast", "count": 1}])
        moved = v.move(note.name, "Field work/May", before["revision"])
        self.assertEqual(moved["path"], "Field work/May/Day 1.MARKDOWN")
        self.assertFalse(note.exists())
        self.assertEqual((self.root / moved["path"]).read_bytes(), raw)
        self.assertEqual(moved["revision"], before["revision"])
        self.assertEqual(v.move(moved["path"], "Field work/May"), moved)
        self.assertEqual(v.search(tag="coast"), [{"path": moved["path"]}])
        back = v.move(moved["path"], "", moved["revision"], "# Day 1\n\n#beach\n")
        self.assertEqual(back["path"], note.name)
        self.assertEqual(note.read_bytes(), b"\xef\xbb\xbf# Day 1\r\n\r\n#beach\r\n")
        self.assertEqual(v.read(note.name)["revision"], back["revision"])
        self.assertEqual(v.tags(), [{"tag": "beach", "count": 1}])

    def test_move_checks_conflicts_and_vault_boundaries(self):
        v = self.vault
        v.create("", "Folder", True)
        v.create("", "Destination", True)
        v.create("Folder", "A", text="existing")
        note = v.create("", "A", text="mine")
        (self.root / "venv").mkdir()
        (self.root / "photo.png").touch()
        for destination in ["Folder", "venv", "missing", "../", "/tmp", ".git", "A.md"]:
            self.assertRaises(VaultError, v.move, "A.md", destination)
        for source in ["Folder", "photo.png", "../A.md", "missing.md"]:
            self.assertRaises(VaultError, v.move, source, "Destination")
        self.assertRaises(VaultError, v.move, "A.md", "Destination", text="no revision")
        self.assertEqual(v.read("Folder/A.md")["text"], "existing")
        self.assertEqual(v.read("A.md")["text"], "mine")
        (self.root / "A.md").write_text("outside edit")
        self.assertRaises(Conflict, v.move, "A.md", "Destination", note["revision"])
        self.assertEqual(v.read("A.md")["text"], "outside edit")
        self.assertFalse(list((self.root / "Destination").iterdir()))

    def test_failed_move_leaves_the_original(self):
        self.vault.create("", "Folder", True)
        self.vault.create("", "Only copy", text="Keep this")
        original = self.root / "Only copy.md"
        unlink = Path.unlink

        def deny_source_delete(path, *args, **kwargs):
            if path == original:
                raise PermissionError("Read-only folder")
            return unlink(path, *args, **kwargs)

        with patch.object(Path, "unlink", deny_source_delete):
            self.assertRaises(PermissionError, self.vault.move, original.name, "Folder")
        self.assertEqual(original.read_text(), "Keep this")
        self.assertFalse((self.root / "Folder" / original.name).exists())

    def test_bad_paths_hidden_and_links(self):
        outside = self.root.parent / "private.md"
        outside.write_text("private")
        for name in ["../private.md", "/tmp/private.md", ".foo", ":", "x\\..\\not.md", ""]:
            self.assertRaises(VaultError, self.vault.create, "", name)
            self.assertRaises(VaultError, self.vault.read, name)
        (self.root / ".git").mkdir()
        (self.root / ".git/file.md").touch()
        (self.root / "readme.txt").touch()
        (self.root / "node_modules").mkdir()
        self.assertFalse(self.vault.tree())
        try:
            (self.root / "link.md").symlink_to(outside)
            (self.root / "jump").symlink_to(self.root.parent, target_is_directory=True)
        except OSError:
            self.skipTest("Symbolic links unavailable")
        self.assertRaises(VaultError, self.vault.read, "link.md")
        self.assertRaises(VaultError, self.vault.read, "jump/private.md")
        self.assertRaises(VaultError, self.vault.create, "jump", "note")
        self.vault.create("", "safe")
        self.assertRaises(VaultError, self.vault.move, "safe.md", "jump")
        self.assertRaises(VaultError, self.vault.move, "link.md", "")
        (self.root / "safe.md").unlink()
        self.assertFalse(self.vault.tree())

    def test_search_and_tags(self):
        note = self.vault.create(
            "", "Alpha", text="---\ntags: [one, two]\n---\n# Hi\nText #One #some/topic"
        )
        self.vault.create("", "Beta", text="---\ntags:\n- Two\n---\n~~~\n#ignore\n~~~\n`#skip`")
        self.assertEqual(tags_in(note["text"]), {"one", "two", "some/topic"})
        self.assertEqual(self.vault.search("text")[0]["line"], 5)
        self.assertEqual(self.vault.search("ALPHA")[0]["path"], "Alpha.md")
        self.assertEqual(len(self.vault.search(tag="Two")), 2)
        self.assertEqual(
            self.vault.tags(),
            [
                {"tag": "one", "count": 1},
                {"tag": "some/topic", "count": 1},
                {"tag": "two", "count": 2},
            ],
        )
        self.vault.save("Alpha.md", "", note["revision"])
        self.assertEqual(self.vault.tags(), [{"tag": "two", "count": 1}])

    def test_image_import_and_scope(self):
        v = self.vault
        v.create("", "Folder", folder=True)
        note = v.create("Folder", "Map")["path"]
        data = b"image bytes"
        for expected in ["assets/Map%201.png", "assets/Map%201%202.png"]:
            image = v.import_image(note, "Map 1.PNG", data)
            self.assertEqual(image["url"], expected)
            self.assertTrue(v.image(note, expected).startswith("data:image/png;base64,"))
        for url in ["../../secret.png", "file:///tmp/p.png", "https://example.com/p.png", "Map.md"]:
            self.assertRaises(VaultError, v.image, note, url)

    def test_tags_match_unicode_words_and_ignore_code(self):
        sample = (
            "#বাংলা/আমার #cafe\u0301 #İdeas #۱۲۳\n"
            "~~~python\n~~~python\n#hidden\n~~~\n$$#skip$$\n"
            "| Day | Theme |\n| --- | --- |\n| 1 | #Ocean |"
        )
        self.vault.create("", "Words", text=sample)
        self.assertEqual(tags_in(sample), {"বাংলা/আমার", "cafe\u0301", "i\u0307deas", "ocean"})
        self.assertEqual(self.vault.search(tag="বাংলা/আমার"), [{"path": "Words.md"}])

    def test_binary_notes_are_never_converted(self):
        file = self.root / "bad.md"
        for contents in [b"\0bad", b"\xff\xfe"]:
            file.write_bytes(contents)
            self.assertRaises(VaultError, self.vault.read, file.name)
            self.assertEqual(self.vault.search("bad text"), [])
            self.assertEqual(file.read_bytes(), contents)

    def test_code_discovery_search_edit_and_move_preserve_source(self):
        extensions = (
            "py tck tcl skill il ils ocn sp tran tb cdl scs va vams dspf drc lvs lef def tf drf"
        )
        for suffix in extensions.split():
            name = f"Sample.{suffix.upper()}"
            self.assertEqual(self.vault.create("", name)["text"], "")
            self.assertEqual(self.vault.read(name)["path"], name)
        self.assertEqual(len(self.vault.tree()), len(extensions.split()))
        self.vault.create("", "Work", True)
        raw = b"\xef\xbb\xbf#not_a_tag\r\nprint('[[Hidden]]')\r\n"
        file = self.root / "script.py"
        file.write_bytes(raw)
        doc = self.vault.read(file.name)
        self.assertEqual(self.vault.search("hidden")[0]["line"], 2)
        self.assertEqual(self.vault.tags(), [])
        self.assertEqual(self.vault.search(tag="not_a_tag"), [])
        self.assertEqual(self.vault.link_lines(), {})
        change = self.vault.save(file.name, doc["text"] + "run()\n", doc["revision"])
        self.assertRaises(Conflict, self.vault.save, file.name, "", doc["revision"])
        self.assertRaises(
            VaultError, self.vault.move, file.name, "Work", change["revision"], "rewritten"
        )
        self.vault.move(file.name, "Work", change["revision"])
        self.assertEqual((self.root / "Work/script.py").read_bytes(), raw + b"run()\r\n")
        self.assertEqual(self.vault.rename("Work/script.py", "model")["path"], "Work/model.py")
        self.assertRaises(
            VaultError, self.vault.import_image, "Work/model.py", "sample.PNG", b"abc"
        )

    def test_search_one_folder(self):
        for path in ("Work/Plan.md", "Work/Deep/Inner.md", "Workshop/Other.md", "Top.md"):
            file = self.root / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("needle #tagged")
        found = lambda **args: {m["path"] for m in self.vault.search(**args)}  # noqa: E731
        self.assertEqual(len(found(query="needle")), 4)
        inside = {"Work/Plan.md", "Work/Deep/Inner.md"}
        self.assertEqual(found(query="needle", folder="Work"), inside)
        self.assertEqual(found(tag="tagged", folder="Work"), inside)
        # The folder's own name does not match every file in it.
        self.assertEqual(found(query="work", folder="Work"), set())
        self.assertEqual(found(query="deep", folder="Work"), {"Work/Deep/Inner.md"})

    def test_gds_is_read_only_searchable_by_name_and_moves_without_conversion(self):
        data = (Path(__file__).parent / "samples/layout.gds.in").read_bytes()
        file = self.root / "Chip.GDS"
        file.write_bytes(data)
        info = self.vault.read(file.name)
        revision = info["revision"]
        self.assertNotIn("text", info)
        self.assertEqual(base64.b64decode(info["gds"]), data)
        self.assertEqual(self.vault.check([file.name])[file.name]["revision"], revision)
        self.assertEqual(self.vault.search("chip"), [{"path": file.name}])
        self.assertEqual(self.vault.search("CONTACT"), [])
        self.vault.create("", "Design", True)
        self.assertRaises(VaultError, self.vault.save, file.name, "content", revision)
        self.assertRaises(VaultError, self.vault.create, "", "new.gds")
        self.assertRaises(VaultError, self.vault.rename, file.name, "chip.md")
        self.assertRaises(VaultError, self.vault.move, file.name, "Design", revision, "")
        self.assertEqual(file.read_bytes(), data)
        moved = self.vault.move(file.name, "Design", revision)
        self.assertEqual((self.root / moved["path"]).read_bytes(), data)
        self.assertEqual(moved["revision"], revision)
        self.assertEqual(self.vault.rename(moved["path"], "Amp.gdsii")["path"], "Design/Amp.gdsii")

    def test_binary_with_source_suffix_cannot_be_overwritten(self):
        file = self.root / "proprietary.tran"
        file.write_bytes(b"\x00\x01abc")
        revision = self.vault.check([file.name])[file.name]["revision"]
        self.assertRaises(VaultError, self.vault.read, file.name)
        self.assertRaises(VaultError, self.vault.save, file.name, "replacement", revision)
        self.assertEqual(file.read_bytes(), b"\x00\x01abc")
