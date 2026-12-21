"""Loopback-only interface for WSL and environments without a usable Qt desktop."""

from __future__ import annotations

import json
import os
import secrets
import shutil
import subprocess
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .vault import MAX_IMAGE, VAULT_METHODS, VaultError, explain
from .workspace import WORKSPACE_METHODS, Workspace

STATIC = Path(__file__).with_name("static")
TYPES = {
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".woff2": "font/woff2",
    ".svg": "image/svg+xml",
}
ASSETS = {
    "/" + path.relative_to(STATIC).as_posix(): path
    for path in (*STATIC.iterdir(), *(STATIC / "fonts").glob("*.woff2"))
    if path.suffix in TYPES and path.is_file() and not path.is_symlink()
}
# A clipboard image arrives base64-encoded in a JSON request.
MAX_REQUEST = 4 * ((MAX_IMAGE + 2) // 3) + 65536


class BrowserSession:
    def __init__(self, workspace: Workspace, stop=None):
        self.workspace = workspace
        self.token = secrets.token_urlsafe(32)
        self.lock = threading.Lock()
        self.stop = stop

    def handle(self, request: dict):
        ws = self.workspace
        operation = request["action"]
        args = request.get("args", {})
        if not isinstance(args, dict):
            raise TypeError("Expected arguments for this action.")
        with self.lock:
            if operation == "start":
                return ws.open()
            # A second tab may have switched vaults while this one was inactive.
            if request.get("root") != str(ws.vault.root):
                raise VaultError("Another tab changed the vault. Reload this tab before editing.")
            if operation in VAULT_METHODS:
                return getattr(ws.vault, operation)(**args)
            if operation in WORKSPACE_METHODS:
                return getattr(ws, operation)(**args)
            if operation == "quit":
                # Only a single-note launch whose note was never created stops this way.
                if not (ws.vault.only is not None and not ws.vault.only.exists()):
                    raise VaultError("Close Paper Kite from its terminal.")
                if self.stop:
                    threading.Thread(target=self.stop, daemon=True).start()
                return None
            if operation == "remember":
                return ws.remember(**args)
            if operation == "switch":
                if args.get("recent"):
                    return ws.open(recent=args["recent"])
                path = Path(args["directory"]).expanduser()
                if not path.is_absolute():
                    path = ws.vault.root / path
                return ws.open(directory=path)
            raise VaultError("Unknown action.")


class Handler(BaseHTTPRequestHandler):
    server_version = "PaperKite"

    def log_message(self, _format, *args):
        # Never record a note name, request body or launch URL.
        pass

    def reply(self, status, data: bytes, content_type="text/plain; charset=utf-8"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.headers.get("Host") != self.server.host:
            return self.reply(403, b"Invalid host")
        path = ASSETS.get("/index.html" if self.path == "/" else self.path)
        if path is None:
            return self.reply(404, b"Unknown resource")
        data = path.read_bytes()
        if path.name == "index.html":
            data = data.replace(
                b'<script src="qrc:///qtwebchannel/qwebchannel.js" defer></script>', b""
            )
            data = data.replace(b"script-src 'self' qrc:", b"script-src 'self'; connect-src 'self'")
        self.reply(200, data, TYPES[path.suffix])

    def do_POST(self):
        session = self.server.session
        if (
            self.path != "/api"
            or self.headers.get("Host") != self.server.host
            or self.headers.get("Origin") != "http://" + self.server.host
            or not secrets.compare_digest(
                self.headers.get("X-Paper-Kite", "").encode(), session.token.encode()
            )
        ):
            return self.reply(403, b"Invalid session")
        if self.headers.get_content_type() != "application/json":
            return self.reply(415, b"Expected JSON")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self.reply(400, b"Invalid request length")
        if not 0 < length <= MAX_REQUEST:
            return self.reply(413, b"Invalid request length")
        try:
            request = json.loads(self.rfile.read(length))
            result = {"ok": True, "data": session.handle(request)}
        except (VaultError, OSError, ValueError) as error:
            code, message = explain(error)
            result = {"ok": False, "message": message, "code": code}
        except (KeyError, TypeError, AttributeError, RecursionError):
            result = {"ok": False, "message": "Invalid request.", "code": "invalid"}
        self.reply(200, json.dumps(result, separators=(",", ":")).encode(), "application/json")


class Server(ThreadingHTTPServer):
    def __init__(self, workspace: Workspace):
        self.session = BrowserSession(workspace, stop=self.shutdown)
        super().__init__(("127.0.0.1", 0), Handler)
        self.host = "127.0.0.1:" + str(self.server_port)

    @property
    def url(self) -> str:
        # The fragment is read by the editor and never sent in an HTTP path.
        return f"http://{self.host}/#{self.session.token}"


def _open(url: str):
    if os.environ.get("WSL_DISTRO_NAME"):
        explorer = shutil.which("explorer.exe")
        if explorer:
            subprocess.Popen([explorer, url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return
    webbrowser.open(url, new=1)


def launch(root: Path, *, open_browser=True, only: Path | None = None) -> int:
    config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    workspace = Workspace(root, config / "Paper Kite" / "Paper Kite", only)
    try:
        server = Server(workspace)
    except OSError as error:
        print(f"Could not start a local browser session ({error}).", file=sys.stderr)
        return 1
    with server:
        print(f"Paper Kite opened {only or root}\n{server.url}", flush=True)
        print("Keep this terminal open. Press Ctrl+C to stop Paper Kite.", flush=True)
        if open_browser:
            try:
                _open(server.url)
            except (OSError, webbrowser.Error):
                print("Open the link above in your browser.", file=sys.stderr)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
    return 0
