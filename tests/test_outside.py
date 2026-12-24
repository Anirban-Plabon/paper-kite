"""Outside-vault notes, single-note sessions, locks and permission levels."""

import base64
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from paperkite.__main__ import Refused, target
from paperkite.vault import Denied, Locked, Missing, Ungranted, Vault, VaultError
from paperkite.workspace import Workspace

ROOT = hasattr(os, "geteuid") and os.geteuid() == 0
needs_user = unittest.skipIf(ROOT, "root ignores file permissions")
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


class Base(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.root = self.base / "Vault"
        self.root.mkdir()
        self.other = self.base / "Other"
        self.other.mkdir()
        self.config = self.base / "config"
        self.addCleanup(self.unlock)

    def unlock(self):
        # Restore permissions so the temporary folder can be removed.
        for path in [self.base, *self.base.rglob("*")]:
            try:
                if not path.is_symlink():
                    path.chmod(0o755 if path.is_dir() else 0o644)
            except OSError:
                pass

    def workspace(self, only=None):
        return Workspace(self.root if only is None else only.parent, self.config, only)


class OutsideTest(Base):
    def test_links_above_the_vault_need_a_grant(self):
        (self.root / "Inside.md").write_text("[Plan](../Other/Plan.md)")
        plan = self.other / "Plan.md"
        plan.write_text("# Plan")
        ws = self.workspace()
        ws.open()
        info = ws.resolve_link("Inside.md", "../Other/Plan.md#goals")
        self.assertEqual(info["outside"], plan.as_posix())
        self.assertEqual(info["folder"], self.other.as_posix())
        self.assertIsNone(info["granted"])
        self.assertIsNone(info["lock"])
        # A crafted link can never read the file without the person's answer.
        with self.assertRaises(Ungranted):
            ws.vault.read(plan.as_posix())
        self.assertIsNotNone(ws.vault.check([plan.as_posix()])[plan.as_posix()]["denied"])
        self.assertEqual(ws.grant(plan.as_posix())["granted"], "read")
        data = ws.vault.read(plan.as_posix())
        self.assertEqual((data["path"], data["text"]), (plan.as_posix(), "# Plan"))
        with self.assertRaises(Locked):
            ws.vault.save(plan.as_posix(), "# Changed", data["revision"])
        self.assertEqual(plan.read_text(), "# Plan")
        ws.grant(plan.as_posix(), edit=True)
        saved = ws.vault.save(plan.as_posix(), "# Changed", data["revision"])
        self.assertEqual(plan.read_text(), "# Changed")
        self.assertEqual(saved["path"], plan.as_posix())
        # A later read-only answer never lowers an editing grant.
        self.assertEqual(ws.grant(plan.as_posix())["granted"], "edit")
        # Grants belong to this session and vault.
        ws.open(self.other)
        self.assertEqual(ws.grants, {})

    def test_file_urls_extensions_and_links_back_into_the_vault(self):
        (self.root / "Inside.md").write_text("")
        (self.root / "Back.md").write_text("")
        plan = self.other / "Plan.md"
        plan.write_text("")
        ws = self.workspace()
        self.assertEqual(ws.resolve_link("Inside.md", plan.as_uri())["outside"], plan.as_posix())
        self.assertEqual(ws.resolve_link("Inside.md", "../Other/Plan")["outside"], plan.as_posix())
        ws.grant(plan.as_posix())
        self.assertEqual(ws.resolve_link(plan.as_posix(), "../Vault/Back.md"), {"path": "Back.md"})
        self.assertEqual(ws.resolve_link(plan.as_posix(), "Plan.md")["granted"], "read")
        with self.assertRaises(Missing):
            ws.resolve_link("Inside.md", "../Other/Nope.md")
        with self.assertRaises(Missing):
            ws.resolve_link("Inside.md", "/Nope.md")
        with self.assertRaises(VaultError):
            ws.resolve_link("Inside.md", "file://server/share/Plan.md")
        with self.assertRaises(VaultError):
            ws.resolve_link("Inside.md", "mailto:someone@example.com")
        with self.assertRaises(VaultError):
            ws.grant((self.root / "Back.md").as_posix())

    def test_link_lines_include_only_allowed_outside_notes(self):
        plan = self.other / "Plan.md"
        plan.write_text("[Next](Next.md)")
        (self.other / "Next.md").write_text("[Plan](Plan.md)")
        ws = self.workspace()
        ws.open()
        self.assertEqual(ws.vault.link_lines(), {})
        ws.grant(plan.as_posix())
        self.assertEqual(list(ws.vault.link_lines()), [plan.as_posix()])
        ws.grant(plan.as_posix(), folder=True)
        self.assertEqual(set(ws.vault.link_lines()), {plan.as_posix(), (self.other / "Next.md").as_posix()})

    def test_list_folder_names_folders_and_notes(self):
        (self.root / "Inside.md").write_text("")
        (self.other / "Sub").mkdir()
        (self.other / ".hidden").mkdir()
        (self.other / "Plan.md").write_text("")
        (self.other / "data.bin").write_bytes(b"")
        ws = self.workspace()
        found = ws.list_folder("Inside.md", self.other.as_posix() + "/")
        self.assertEqual([(e["name"], e["folder"]) for e in found["entries"]], [("Sub", True), ("Plan.md", False)])
        self.assertEqual(found["parent"], self.base.as_posix())
        self.assertEqual([e["path"] for e in ws.list_folder("Inside.md", "../Other/pl")["entries"]],
                         [(self.other / "Plan.md").as_posix()])
        with self.assertRaises(VaultError):
            ws.list_folder("Inside.md", "../Other/.hidden/")
        with self.assertRaises(Missing):
            ws.list_folder("Inside.md", "../Nowhere/")

    def test_hidden_folders_and_unsupported_files_are_refused(self):
        hidden = self.base / ".ssh"
        hidden.mkdir()
        (hidden / "notes.md").write_text("secret")
        (self.other / "data.bin").write_bytes(b"\0")
        (self.root / "Inside.md").write_text("")
        ws = self.workspace()
        for link in ("../.ssh/notes.md", "../Other/data.bin"):
            with self.subTest(link=link), self.assertRaises(VaultError):
                ws.resolve_link("Inside.md", link)
        with self.assertRaises(VaultError):
            ws.grant((hidden / "notes.md").as_posix())
        with self.assertRaises(VaultError):
            ws.vault.read("../Other/data.bin")

    def test_trusted_folder_skips_the_dialog_read_only_and_can_be_removed(self):
        (self.root / "Inside.md").write_text("")
        plan = self.other / "Plan.md"
        plan.write_text("")
        (self.other / "Next.md").write_text("")
        ws = self.workspace()
        ws.grant(plan.as_posix(), folder=True)
        again = self.workspace()
        self.assertEqual(again.trusted(), [self.other.as_posix()])
        info = again.resolve_link("Inside.md", "../Other/Next.md")
        self.assertEqual(info["granted"], "read")
        data = again.vault.read(info["outside"])
        with self.assertRaises(Locked):
            again.vault.save(info["outside"], "x", data["revision"])
        self.assertEqual(again.untrust(self.other.as_posix()), [])
        with self.assertRaises(Ungranted):
            again.vault.read(info["outside"])

    def test_images_load_only_from_the_outside_notes_folder(self):
        plan = self.other / "Plan.md"
        plan.write_text("")
        (self.other / "assets").mkdir()
        (self.other / "assets" / "dot.png").write_bytes(PNG)
        (self.base / "up.png").write_bytes(PNG)
        ws = self.workspace()
        ws.grant(plan.as_posix())
        self.assertTrue(ws.vault.image(plan.as_posix(), "assets/dot.png").startswith("data:image/png"))
        for url in ("../up.png", "/etc/x.png", ".hidden.png"):
            with self.subTest(url=url), self.assertRaises(VaultError):
                ws.vault.image(plan.as_posix(), url)
        with self.assertRaises(Locked):
            ws.vault.import_image(plan.as_posix(), "x.png", PNG)
        ws.grant(plan.as_posix(), edit=True)
        self.assertEqual(ws.vault.import_image(plan.as_posix(), "x.png", PNG)["url"], "assets/x.png")

    def test_link_path_is_relative_and_encoded(self):
        (self.root / "Sub").mkdir()
        (self.root / "Sub" / "Inside.md").write_text("")
        folder = self.other / "My notes (old)"
        folder.mkdir()
        (folder / "Plan.md").write_text("")
        ws = self.workspace()
        result = ws.link_path("Sub/Inside.md", str(folder / "Plan.md"))
        self.assertEqual(result, {"url": "../../Other/My%20notes%20%28old%29/Plan.md", "label": "Plan"})
        with self.assertRaises(VaultError):
            ws.link_path("Sub/Inside.md", "relative.md")

    def test_vault_names_stay_relative(self):
        with self.assertRaises(VaultError):
            Vault(self.root).read((self.other / "Plan.md").as_posix())
        for bad in ("../Other/Plan.md", "/etc/passwd"):
            with self.subTest(bad=bad), self.assertRaises(VaultError):
                Vault(self.root).rename(bad, "x.md")


class SingleNoteTest(Base):
    def test_single_note_lists_reads_and_writes_only_that_note(self):
        note = self.other / "test.md"
        note.write_text("# Test\n![dot](dot.png)")
        (self.other / "dot.png").write_bytes(PNG)
        (self.other / "Neighbour.md").write_text("# Next")
        ws = self.workspace(note)
        data = ws.open()
        self.assertEqual(data["entries"], [{"path": "test.md", "folder": False, "modified": data["entries"][0]["modified"]}])
        self.assertEqual(
            data["single"],
            {
                "name": "test.md",
                "path": str(note),
                "folder": str(self.other),
                "display": data["single"]["display"],
                "missing": False,
            },
        )
        vault = ws.vault
        read = vault.read("test.md")
        vault.save("test.md", "# Saved", read["revision"])
        self.assertEqual(note.read_text(), "# Saved")
        self.assertTrue(vault.image("test.md", "dot.png").startswith("data:image/png"))
        with self.assertRaises(VaultError):
            vault.read("Neighbour.md")
        for action in (
            lambda: vault.create("", "New"),
            lambda: vault.rename("test.md", "Other"),
            lambda: vault.trash("test.md"),
            lambda: vault.move("test.md", ""),
        ):
            with self.assertRaises(VaultError):
                action()
        self.assertEqual(vault.search("next"), [])
        self.assertEqual(vault.link_lines(), {})
        # Neighbours are outside notes and need the same permission.
        info = ws.resolve_link("test.md", "Neighbour.md")
        self.assertEqual(info["outside"], (self.other / "Neighbour.md").as_posix())
        self.assertIsNone(info["granted"])
        self.assertEqual(ws.resolve_link("test.md", "test.md"), {"path": "test.md"})
        # Its session and recent list are separate from the folder's vault.
        self.assertNotEqual(ws.state_path, Workspace(self.other, self.config).state_path)
        ws.open(self.other)
        self.assertIsNone(ws.vault.only)
        self.assertEqual(len(ws.vault.tree()), 2)

    def test_missing_note_is_created_only_on_request(self):
        note = self.other / "new.md"
        ws = self.workspace(note)
        self.assertTrue(ws.open()["single"]["missing"])
        self.assertEqual(ws.vault.tree(), [])
        self.assertFalse(note.exists())
        ws.vault.create_single()
        self.assertEqual(note.read_text(), "# new\n\n")
        with self.assertRaises(VaultError):
            ws.vault.create_single()

    def test_command_line_targets(self):
        note = self.other / "test.md"
        note.write_text("")
        self.assertEqual(target(self.other), (self.other, None))
        self.assertEqual(target(note), (self.other, note))
        with patch("sys.stdin.isatty", return_value=False):
            self.assertEqual(target(self.other / "new.md"), (self.other, self.other / "new.md"))
        self.assertFalse((self.other / "new.md").exists())
        with patch("sys.stdin.isatty", return_value=True), patch(
            "sys.stdout.isatty", return_value=True
        ), patch("builtins.input", return_value="y"):
            target(self.other / "made.md")
        self.assertEqual((self.other / "made.md").read_text(), "# made\n\n")
        with patch("sys.stdin.isatty", return_value=True), patch(
            "sys.stdout.isatty", return_value=True
        ), patch("builtins.input", return_value=""), self.assertRaises(Exception):
            target(self.other / "declined.md")
        self.assertFalse((self.other / "declined.md").exists())
        for bad in (self.base / "missing" / "x.md", self.other / "new.txt-not"):
            with self.subTest(bad=bad), self.assertRaises(Refused):
                target(bad)
        (self.other / "data.bin").write_bytes(b"")
        with self.assertRaises(Refused):
            target(self.other / "data.bin")


class LockTest(Base):
    def test_other_editors_lock_files_mark_the_note_read_only(self):
        for lock, editor in (
            (".a.md.swp", "vim"),
            (".~lock.b.md#", "LibreOffice"),
            (".#c.md", "Emacs"),
        ):
            name = lock.removeprefix(".").removeprefix("~lock.").removeprefix("#")
            name = name.removesuffix(".swp").removesuffix("#")
            (self.root / name).write_text("text")
            (self.root / lock).write_text("")
        vault = Vault(self.root)
        locks = {e["path"]: e.get("lock") for e in vault.tree()}
        self.assertEqual(locks["a.md"], "Open in vim (.a.md.swp)")
        self.assertEqual(locks["b.md"], "Open in LibreOffice (.~lock.b.md#)")
        self.assertEqual(locks["c.md"], "Open in Emacs (.#c.md)")
        data = vault.read("a.md")
        self.assertEqual(data["lock"], "Open in vim (.a.md.swp)")
        with self.assertRaises(Locked):
            vault.save("a.md", "changed", data["revision"])
        self.assertEqual((self.root / "a.md").read_text(), "text")
        # Lock files are respected, never removed.
        self.assertTrue((self.root / ".a.md.swp").exists())
        (self.root / ".a.md.swp").unlink()
        self.assertIsNone(vault.check(["a.md"])["a.md"]["lock"])
        vault.save("a.md", "changed", data["revision"])

    @needs_user
    def test_read_only_file_in_a_writable_folder_is_never_replaced(self):
        note = self.root / "Fixed.md"
        note.write_text("original")
        note.chmod(0o444)
        vault = Vault(self.root)
        self.assertEqual(vault.tree()[0]["lock"], "Read-only file")
        data = vault.read("Fixed.md")
        self.assertEqual(data["lock"], "Read-only file")
        with self.assertRaises(Locked):
            vault.save("Fixed.md", "changed", data["revision"])
        self.assertEqual(note.read_text(), "original")
        self.assertEqual(stat.S_IMODE(note.stat().st_mode), 0o444)
        note.chmod(0o644)
        self.assertIsNone(vault.check(["Fixed.md"])["Fixed.md"]["lock"])

    @needs_user
    def test_read_only_folder_and_vault(self):
        (self.root / "Shared").mkdir()
        (self.root / "Shared" / "Doc.md").write_text("doc")
        (self.root / "Shared").chmod(0o555)
        vault = Vault(self.root)
        entry = next(e for e in vault.tree() if e["path"] == "Shared/Doc.md")
        self.assertEqual(entry["lock"], "Folder is read-only")
        data = vault.read("Shared/Doc.md")
        with self.assertRaises(Locked):
            vault.save("Shared/Doc.md", "changed", data["revision"])
        with self.assertRaises(OSError):
            vault.create("Shared", "New")
        self.assertIsNone(vault.read_only)
        (self.root / "Top.md").write_text("")
        self.root.chmod(0o555)
        self.assertEqual(Vault(self.root).read_only, "This vault folder is read-only.")
        self.assertEqual(self.workspace().open()["readOnly"], "This vault folder is read-only.")

    @needs_user
    def test_unreadable_files_and_folders_show_with_a_padlock(self):
        (self.root / "Secret.md").write_text("x")
        (self.root / "Secret.md").chmod(0o000)
        (self.root / "Private").mkdir()
        (self.root / "Private" / "Inner.md").write_text("x")
        (self.root / "Private").chmod(0o000)
        vault = Vault(self.root)
        tree = {e["path"]: e for e in vault.tree()}
        self.assertEqual(tree["Secret.md"]["denied"], "Permission denied")
        self.assertEqual(tree["Private"]["denied"], "Permission denied")
        self.assertNotIn("Private/Inner.md", tree)
        with self.assertRaises(Denied):
            vault.read("Secret.md")
        self.assertIn("Permission denied", vault.check(["Secret.md"])["Secret.md"]["denied"])

    @needs_user
    def test_unreadable_vault_and_notes_are_refused_at_once(self):
        locked = self.base / "Locked"
        locked.mkdir()
        (locked / "note.md").write_text("")
        locked.chmod(0o000)
        with self.assertRaises(Denied):
            Vault(locked)
        with self.assertRaises(Refused):
            target(locked)
        with self.assertRaises(Refused):
            target(locked / "note.md")
        secret = self.other / "secret.md"
        secret.write_text("")
        secret.chmod(0o000)
        with self.assertRaises(Refused):
            target(secret)
        (self.root / "Inside.md").write_text("")
        with self.assertRaises(Denied):
            self.workspace().resolve_link("Inside.md", "../Other/secret.md")
        with self.assertRaises(Refused):
            self.other.chmod(0o555)
            target(self.other / "new.md")

    @needs_user
    def test_locked_outside_note_can_only_open_read_only(self):
        (self.root / "Inside.md").write_text("")
        plan = self.other / "Plan.md"
        plan.write_text("")
        plan.chmod(0o444)
        ws = self.workspace()
        self.assertEqual(ws.resolve_link("Inside.md", "../Other/Plan.md")["lock"], "Read-only file")
        with self.assertRaises(Locked):
            ws.grant(plan.as_posix(), edit=True)
        self.assertEqual(ws.grant(plan.as_posix())["granted"], "read")


if __name__ == "__main__":
    unittest.main()
