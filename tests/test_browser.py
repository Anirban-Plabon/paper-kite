"""Test real request handling in memory without opening a port."""

import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import chdir, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from paperkite import browser
from paperkite.__main__ import main
from paperkite.workspace import Workspace


class Exchange:
    def __init__(self, workspace):
        self.server = SimpleNamespace(
            session=browser.BrowserSession(workspace), host="127.0.0.1:51915"
        )
        self.origin = "http://" + self.server.host
        self.url = self.origin + "/#" + self.server.session.token

    def send(self, path, body=None, headers=None):
        method = "POST" if body is not None else "GET"
        data = body.encode() if body else b""
        fields = {"Host": self.server.host, "Content-Length": str(len(data))}
        fields.update(headers or {})
        raw = f"{method} {path} HTTP/1.1\r\n"
        raw += "".join(f"{k}: {v}\r\n" for k, v in fields.items()) + "\r\n"
        source = io.BytesIO(raw.encode() + data)
        output = io.BytesIO()
        connection = SimpleNamespace(makefile=lambda *_: source, sendall=output.write)
        browser.Handler(connection, ("127.0.0.1", 10000), self.server)
        head, _, result = output.getvalue().partition(b"\r\n\r\n")
        return int(head.split()[1]), result

    def invoke(self, action, args=None, root=None, headers=None):
        fields = {
            "Origin": self.origin,
            "X-Paper-Kite": self.server.session.token,
            "Content-Type": "application/json",
        }
        fields.update(headers or {})
        data = json.dumps({"action": action, "args": args or {}, "root": root})
        status, body = self.send("/api", data, fields)
        return status, json.loads(body) if status == 200 else body


class BrowserTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.notes = self.base / "My Notes"
        self.notes.mkdir()
        self.workspace = Workspace(self.notes, self.base / "config")
        self.http = Exchange(self.workspace)

    def test_private_session_and_static_resources(self):
        status, page = self.http.send("/")
        self.assertEqual(200, status)
        self.assertNotIn(b"qrc:", page)
        self.assertIn(b"connect-src 'self'", page)
        self.assertNotIn(self.http.server.session.token.encode(), page)
        for filename in (
            "/editor.js",
            "/mermaid.js",
            "/fonts/InterVariable.woff2",
            "/shell.css",
            "/settings.css",
        ):
            self.assertEqual(self.http.send(filename)[0], 200)
        (self.notes / "Private.md").write_text("hidden")
        for path in ["/Private.md", "/../vault.py", "/api", "/fonts/../index.html", "/.git/config"]:
            self.assertEqual(self.http.send(path)[0], 404)
        self.assertEqual(403, self.http.send("/", headers={"Host": "other.invalid"})[0])
        for override in [
            {"Origin": "null"},
            {"Origin": "https://elsewhere.invalid"},
            {"X-Paper-Kite": "wrong"},
            {"Host": "example.invalid"},
        ]:
            self.assertEqual(403, self.http.invoke("start", headers=override)[0])
        self.assertEqual(415, self.http.invoke("start", headers={"Content-Type": "text/plain"})[0])
        self.assertEqual(
            413,
            self.http.invoke("start", headers={"Content-Length": str(browser.MAX_REQUEST + 1)})[0],
        )

    def test_browser_vault_edits_conflicts_and_switch(self):
        def api(action, root=None, **args):
            status, result = self.http.invoke(action, args, root)
            self.assertEqual(200, status)
            self.assertTrue(result["ok"], result)
            return result["data"]

        root = api("start")["root"]
        self.assertEqual(root, str(self.notes))
        doc = api("create", root, name="Plan", parent="")
        api("save", root, path="Plan.md", revision=doc["revision"], text="# Tomorrow\n#work")
        self.assertEqual("# Tomorrow\n#work", (self.notes / "Plan.md").read_text())
        self.assertEqual("Plan.md", api("search", root, tag="work")[0]["path"])
        _, stale = self.http.invoke(
            "save", {"path": "Plan.md", "revision": doc["revision"], "text": "oops"}, root
        )
        self.assertEqual(stale["code"], "conflict")
        api("create", root, name="Planner", parent="", folder=True)
        moved = api("move", root, path="Plan.md", parent="Planner")
        self.assertEqual(moved["path"], "Planner/Plan.md")
        self.assertEqual(api("search", root, tag="work")[0]["path"], moved["path"])
        api("move", root, path=moved["path"], parent="", revision=moved["revision"])
        self.assertFalse(self.http.invoke("read", {"path": "../outside.md"}, root)[1]["ok"])
        self.assertFalse(self.http.invoke("_resolve", {"relative": "Plan.md"}, root)[1]["ok"])
        alt = self.base / "Second"
        alt.mkdir()
        next_root = api("switch", root, directory="../Second")["root"]
        self.assertEqual(next_root, str(alt))
        self.assertFalse(
            self.http.invoke("create", {"parent": "", "name": "Stale tab"}, root)[1]["ok"]
        )
        self.assertFalse(list(alt.iterdir()))
        self.assertEqual(api("switch", next_root, recent=root)["root"], root)
        self.assertEqual(api("read", root, path="Plan.md")["text"], "# Tomorrow\n#work")

    def test_browser_outside_notes_and_single_note_quit(self):
        def api(action, root=None, **args):
            status, result = self.http.invoke(action, args, root)
            self.assertEqual(200, status)
            self.assertTrue(result["ok"], result)
            return result["data"]

        other = self.base / "Other"
        other.mkdir()
        plan = other / "Plan.md"
        plan.write_text("# Plan")
        (self.notes / "Inside.md").write_text("[p](../Other/Plan.md)")
        root = api("start")["root"]
        found = api("resolve_link", root, note="Inside.md", url="../Other/Plan.md")
        self.assertEqual(found["outside"], plan.as_posix())
        _, refused = self.http.invoke("read", {"path": plan.as_posix()}, root)
        self.assertEqual(refused["code"], "grant")
        api("grant", root, path=plan.as_posix())
        doc = api("read", root, path=plan.as_posix())
        _, locked = self.http.invoke(
            "save", {"path": plan.as_posix(), "revision": doc["revision"], "text": "x"}, root
        )
        self.assertEqual(locked["code"], "locked")
        self.assertEqual(plan.read_text(), "# Plan")
        # Only an uncreated single note can stop the server from the page.
        _, quit_refused = self.http.invoke("quit", {}, root)
        self.assertFalse(quit_refused["ok"])

        stopped = []
        single = Workspace(self.base, self.base / "config", self.base / "new.md")
        self.http = Exchange(single)
        self.http.server.session.stop = lambda: stopped.append(True)
        start = api("start")
        self.assertTrue(start["single"]["missing"])
        api("quit", start["root"])
        self.assertFalse((self.base / "new.md").exists())
        self.until(lambda: stopped)

    def until(self, condition, timeout=2):
        import time

        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if condition():
                return
            time.sleep(0.01)
        self.fail("Timed out")

    def test_server_is_loopback_only(self):
        with (
            patch.object(browser.ThreadingHTTPServer, "__init__", return_value=None) as setup,
            patch.object(browser.Server, "server_port", 51915, create=True),
        ):
            server = browser.Server(self.workspace)
            setup.assert_called_once_with(("127.0.0.1", 0), browser.Handler)
            self.assertEqual(server.url, "http://127.0.0.1:51915/#" + server.session.token)

    def test_wsl_uses_current_folder_without_qt(self):
        with (
            chdir(self.notes),
            patch.dict(os.environ, {"WSL_DISTRO_NAME": "Ubuntu-24.04"}),
            patch.object(sys, "platform", "linux"),
            patch.object(sys, "argv", ["paperkite"]),
            patch.object(browser, "launch", return_value=0) as launch,
        ):
            self.assertEqual(0, main())
            launch.assert_called_once_with(self.notes, open_browser=True, only=None)
        with (
            patch.object(sys, "argv", ["paperkite", "--no-open", str(self.notes)]),
            patch.object(browser, "launch", return_value=0) as launch,
        ):
            self.assertEqual(0, main())
            launch.assert_called_once_with(self.notes, open_browser=False, only=None)

    def test_wsl_launch_uses_browser_and_prints_the_same_link(self):
        output = io.StringIO()
        with (
            patch.dict(
                os.environ, {"WSL_DISTRO_NAME": "Ubuntu-24.04", "XDG_CONFIG_HOME": str(self.base)}
            ),
            patch.object(browser.ThreadingHTTPServer, "__init__", return_value=None),
            patch.object(browser.Server, "server_port", 51915, create=True),
            patch.object(browser.Server, "serve_forever", side_effect=KeyboardInterrupt),
            patch.object(browser.Server, "server_close") as close,
            patch.object(browser.shutil, "which", return_value="/mnt/c/Windows/explorer.exe"),
            patch.object(browser.subprocess, "Popen") as launch,
            redirect_stdout(output),
        ):
            self.assertEqual(browser.launch(self.notes), 0)
        link = output.getvalue().splitlines()[1]
        self.assertRegex(link, r"^http://127\.0\.0\.1:51915/#[\w-]{43}$")
        self.assertEqual(launch.call_args.args[0], ["/mnt/c/Windows/explorer.exe", link])
        close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
