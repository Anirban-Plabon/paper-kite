"""File operations for a single vault. No GUI or working-directory dependencies."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import stat
import tempfile
import unicodedata
import uuid
from collections import Counter
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import NamedTuple
from urllib.parse import quote, unquote

FILE_TYPES = {
    extension: row["id"]
    for row in json.loads((Path(__file__).parent / "static/file-types.json").read_text("utf-8"))
    for extension in row["extensions"]
}
NOTE_TYPES = {ext for ext, kind in FILE_TYPES.items() if kind == "markdown"}
LAYOUT_TYPES = {ext for ext, kind in FILE_TYPES.items() if kind == "gds"}
IMAGE_TYPES = {
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
}
SKIP_DIRECTORIES = {"node_modules", "__pycache__", "venv", "$RECYCLE.BIN"}
MAX_NOTE = 16 * 1024 * 1024
MAX_IMAGE = 24 * 1024 * 1024
INVALID_NAME = re.compile(r'[\x00-\x1f<>:"/\\|?*]')


# Both front ends are restricted to this set of vault operations.
VAULT_METHODS = {
    "tree",
    "read",
    "check",
    "save",
    "create",
    "rename",
    "move",
    "trash",
    "restore",
    "tags",
    "link_lines",
    "search",
    "image",
    "paste_image",
    "create_single",
}


class VaultError(Exception):
    """An expected error suitable for display in the editor."""

    code = "vault"


class Conflict(VaultError):
    code = "conflict"


class Missing(Conflict):
    code = "missing"


class Locked(VaultError):
    """The file or its folder refuses writes. Paper Kite never forces them."""

    code = "locked"


class Denied(VaultError):
    code = "denied"


class Ungranted(VaultError):
    """An outside file that the person has not allowed in this session."""

    code = "grant"


def explain(error: Exception) -> tuple[str, str]:
    """Return the (code, message) pair a front end shows for an expected error."""
    if isinstance(error, PermissionError):
        name = Path(error.filename).name if error.filename else ""
        return "denied", f"Permission denied: “{name}”." if name else "Permission denied."
    return getattr(error, "code", "io"), str(error)


# Other editors leave these next to a file they have open.
EDITOR_LOCKS = (
    ("vim", lambda name: f".{name}.swp"),
    ("LibreOffice", lambda name: f".~lock.{name}#"),
    ("Emacs", lambda name: f".#{name}"),
)
FS_IOC_GETFLAGS = 0x80086601
FS_IMMUTABLE_FL = 0x10
FS_APPEND_FL = 0x20


def _flags(path: Path) -> int:
    """Linux inode flags, or 0 where they cannot be read."""
    try:
        import array
        import fcntl

        buffer = array.array("l", [0])
        descriptor = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
        try:
            fcntl.ioctl(descriptor, FS_IOC_GETFLAGS, buffer, True)
        finally:
            os.close(descriptor)
        return buffer[0]
    except (ImportError, OSError):
        return 0


def readable(path: Path, folder: bool = False) -> bool:
    return os.access(path, os.R_OK | (os.X_OK if folder else 0))


def folder_writable(folder: Path) -> bool:
    # Saving writes a temporary file next to the note and renames it.
    return os.access(folder, os.W_OK | os.X_OK)


def lock_reason(
    path: Path, hidden: set[str] | None = None, folder_ok: bool | None = None
) -> str | None:
    """Why this existing file must not be written, or None when it can be.

    The caller may pass the folder's hidden names and writability, read once for many files.
    """
    for editor, lock in EDITOR_LOCKS:
        name = lock(path.name)
        if name in hidden if hidden is not None else os.path.lexists(path.with_name(name)):
            return f"Open in {editor} ({name})"
    if not os.access(path, os.W_OK):
        flags = _flags(path)
        if flags & FS_IMMUTABLE_FL:
            return "Immutable file"
        if flags & FS_APPEND_FL:
            return "Append-only file"
        return "Read-only file"
    if not (folder_writable(path.parent) if folder_ok is None else folder_ok):
        return "Folder is read-only"
    return None


def _digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _read(path: Path, limit: int) -> bytes:
    if not path.is_file():
        raise Missing(f"Could not find “{path.name}”.")
    try:
        stream = path.open("rb")
    except PermissionError as error:
        raise Denied(f"Permission denied: “{path.name}”.") from error
    with stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise VaultError(f"“{path.name}” exceeds the {limit // (1024 * 1024)} MB size limit.")
    return raw


def _decode(raw: bytes) -> str:
    if b"\0" in raw:
        raise VaultError("This file appears to be binary.")
    try:
        return raw.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
    except UnicodeDecodeError as error:
        raise VaultError("This file must be saved as UTF-8 before it can be edited.") from error


def _encode(text: str, original: bytes = b"") -> bytes:
    newline = b"\n"
    first = re.search(rb"\r\n|\n|\r", original)
    if first:
        newline = first[0]
    raw = text.replace("\r\n", "\n").replace("\r", "\n").encode("utf-8").replace(b"\n", newline)
    if original.startswith(b"\xef\xbb\xbf"):
        raw = b"\xef\xbb\xbf" + raw
    if len(raw) > MAX_NOTE or b"\0" in raw:
        raise VaultError("Files must be UTF-8 text up to 16 MB.")
    return raw


def _create_file(path: Path, raw: bytes) -> None:
    try:
        stream = path.open("xb")
    except FileExistsError as error:
        raise VaultError(f"“{path.name}” already exists. Choose another name.") from error
    try:
        with stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
    except OSError:
        path.unlink(missing_ok=True)
        raise


def atomic_write(path: Path, raw: bytes, *, expected: str | None = None) -> None:
    """Replace only after a complete write and (for a note) a final revision check."""
    try:
        handle, temp = tempfile.mkstemp(dir=path.parent, prefix=".paperkite-", suffix=".tmp")
    except PermissionError as error:
        raise Locked(f"“{path.name}” is locked: Folder is read-only.") from error
    try:
        with os.fdopen(handle, "wb") as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        if path.exists():
            os.chmod(temp, stat.S_IMODE(path.stat().st_mode))
        if expected is not None:
            if not path.is_file():
                raise Missing("The original file was moved or deleted.")
            if path.is_symlink() or _digest(_read(path, MAX_NOTE)) != expected:
                raise Conflict("The original note changed while saving.")
        try:
            os.replace(temp, path)
        except PermissionError as error:
            # SELinux and some network file systems refuse only at this point.
            raise Locked(f"“{path.name}” is locked: Permission denied.") from error
    finally:
        Path(temp).unlink(missing_ok=True)


def _inline_tags(line: str):
    # Combining marks belong to a word in many scripts. Python's regex \w
    # omits those marks, so match the editor's Unicode categories explicitly.
    def word(c: str):
        return c in "_-" or unicodedata.category(c)[0] in "LMN"

    for match in re.finditer(r"(?<![\w/\\])#", line):
        start = end = match.end()
        if start > 1 and unicodedata.category(line[start - 2])[0] == "M":
            continue
        while end < len(line):
            if (
                word(line[end])
                or end > start
                and line[end] == "/"
                and end + 1 < len(line)
                and word(line[end + 1])
            ):
                end += 1
            else:
                break
        if end > start and not line[start:end].isdecimal():
            yield line[start:end].lower()


class NoteIndex(NamedTuple):
    tags: set[str]
    links: list[tuple[int, str]]


def _index_note(text: str) -> NoteIndex:
    """Scan the non-code lines once. The editor resolves actual link destinations."""
    tags = set()
    links = []
    lines = text.split("\n")
    start = 0
    if lines and lines[0].strip() == "---":
        for index in range(1, min(len(lines), 512)):
            if lines[index].strip() in {"---", "..."}:
                start = index + 1
                break
        in_tags = False
        for line in lines[1 : start - 1] if start else []:
            if re.match(r"^tags?\s*:", line, re.IGNORECASE):
                in_tags = True
                values = line.split(":", 1)[1].strip().strip("[]").split(",")
            elif in_tags and line.lstrip().startswith("- "):
                values = [line.lstrip()[2:]]
            else:
                in_tags = False
                continue
            for value in values:
                value = value.strip(" \"'#")
                if value:
                    tags.add(value.lower())

    fence = ""
    for number, line in enumerate(lines[start:], start + 1):
        match = re.match(r"^(?: {0,3}(?:`{3,}|~{3,})|\s*\$\$\s*$)", line)
        if match:
            mark = match[0].strip()
            if not fence:
                fence = mark
            elif mark.startswith(fence) and not line[match.end() :].strip():
                fence = ""
            continue
        if fence or re.match(r"^\s*\$\$.+\$\$\s*$", line):
            continue
        if "[[" in line or "](" in line:
            links.append((number, line))
        if "#" not in line:
            continue
        plain = re.sub(r"`[^`]*`|\]\([^)]*\)|<!--.*?-->", " ", line)
        tags.update(_inline_tags(plain))
    return NoteIndex(tags, links)


def tags_in(text: str) -> set[str]:
    return _index_note(text).tags


def check_name(name: str) -> str:
    name = name.strip()
    if (
        not name
        or name.startswith(".")
        or name.endswith(".")
        or INVALID_NAME.search(name)
        or len(name.encode()) > 240
    ):
        raise VaultError("Use a visible file name without slashes or special file characters.")
    if re.match(r"^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)", name, re.IGNORECASE):
        raise VaultError("That name is reserved. Choose a different one.")
    return name


def _natural(path: Path):
    return [
        int(piece) if piece.isdecimal() else piece
        for piece in re.split(r"(\d+)", path.name.casefold())
    ]


def is_outside(path: str) -> bool:
    """Vault names are relative. An absolute name is a file outside the vault."""
    return isinstance(path, str) and bool(re.match(r"^(?:/|[A-Za-z]:/)", path))


def _no_outside(path: str, write: bool) -> Path:
    raise Ungranted("Allow this file before opening it.")


class Vault:
    """A vault exposes relative POSIX names to the web view, never raw filesystem access.

    With only set, the vault is a single note: its folder is the root, but the note is the
    only file listed, read or written. Images next to it still display.
    """

    def __init__(self, root: Path, only: Path | None = None):
        self.root = root.expanduser().resolve(strict=True)
        if not self.root.is_dir():
            raise VaultError("Select an existing directory.")
        if not readable(self.root, folder=True):
            raise Denied(f"Permission denied: {self.root}")
        self.only = self.root / only.name if only is not None else None
        # Set by the workspace: checks a grant and returns the outside file.
        self.outside = _no_outside
        # Set by the workspace: the outside notes the person has allowed, for backlinks.
        self.outside_notes = tuple
        self._trash: dict[str, tuple[Path, Path]] = {}
        self._index: dict[str, tuple[int, int, NoteIndex]] = {}

    @property
    def read_only(self) -> str | None:
        if self.only is not None:
            return None
        return None if folder_writable(self.root) else "This vault folder is read-only."

    def _single(self):
        if self.only is not None:
            raise VaultError("Open the folder as a vault to manage its files.")

    def _resolve(self, relative: str, *, supported=False, note=False, root_ok=False) -> Path:
        if root_ok and relative == "":
            return self.root
        if not isinstance(relative, str) or "\\" in relative or "\0" in relative:
            raise VaultError("Invalid vault path.")
        current = self.root
        for part in relative.split("/"):
            if not part or part.startswith(".") or ":" in part:
                raise VaultError("Choose a path inside this vault.")
            current = current / part
            if current.is_symlink() or current.is_junction():
                raise VaultError("Links to other paths cannot be opened in this vault.")
        if not current.resolve().is_relative_to(self.root):
            raise VaultError("Choose a path inside this vault.")
        if supported and current.suffix.lower() not in FILE_TYPES:
            raise VaultError("Select a supported file.")
        if note and current.suffix.lower() not in NOTE_TYPES:
            raise VaultError("Select a Markdown file.")
        if self.only is not None and (supported or note) and current != self.only:
            raise VaultError("Only this note is open. Open its folder as a vault to see others.")
        return current

    def _file(self, path: str, write=False, note=False) -> Path:
        """A vault file by relative name, or a granted outside file by absolute name."""
        if is_outside(path):
            file = self.outside(path, write)
            if note and file.suffix.lower() not in NOTE_TYPES:
                raise VaultError("Select a Markdown file.")
            return file
        return self._resolve(path, supported=True, note=note)

    def _name(self, file: Path) -> str:
        """The name the editor uses: relative inside the vault, absolute outside it."""
        try:
            if self.only is None or file == self.only:
                return file.relative_to(self.root).as_posix()
        except ValueError:
            pass
        return file.as_posix()

    def _relative(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    def _folder(self, path: str) -> Path:
        self._single()
        folder = self._resolve(path, root_ok=True)
        if not folder.is_dir():
            raise Missing("This folder is no longer available.")
        return folder

    def _walk(self):
        """Yield (path, is_folder, detail) in tree order.

        For a file, detail holds its folder's hidden names and writability, read once. For an
        unreadable folder it is {"denied": True} and the folder's contents are skipped.
        """
        if self.only is not None:
            if self.only.is_file():
                yield self.only, False, {"hidden": None, "writable": None}
            return
        pending = [self.root]
        while pending:
            folder = pending.pop()
            try:
                children = sorted(folder.iterdir(), key=_natural)
            except OSError:
                if folder == self.root:
                    raise
                continue
            detail = {"hidden": set(), "writable": folder_writable(folder)}
            directories = []
            files = []
            for path in children:
                if path.name.startswith("."):
                    detail["hidden"].add(path.name)
                    continue
                if (
                    "\\" in path.name
                    or ":" in path.name
                    or any(0xD800 <= ord(c) <= 0xDFFF for c in path.name)
                ):
                    continue
                try:
                    if path.is_symlink() or path.is_junction():
                        continue
                    if path.is_dir() and path.name not in SKIP_DIRECTORIES:
                        directories.append(path)
                    elif path.suffix.lower() in FILE_TYPES and path.is_file():
                        files.append(path)
                except OSError:
                    continue
            open_folders = []
            for path in directories:
                if readable(path, folder=True):
                    open_folders.append(path)
                    yield path, True, None
                else:
                    yield path, True, {"denied": True}
            for path in files:
                yield path, False, detail
            pending.extend(reversed(open_folders))

    def _entry(self, path: Path, folder: bool, detail: dict | None) -> dict | None:
        entry = {"path": self._relative(path), "folder": folder}
        if folder:
            if detail and detail.get("denied"):
                entry["denied"] = "Permission denied"
            return entry
        try:
            entry["modified"] = int(path.stat().st_mtime * 1000)
        except OSError:
            return None
        if not readable(path):
            entry["denied"] = "Permission denied"
        elif reason := lock_reason(path, detail["hidden"], detail["writable"]):
            entry["lock"] = reason
        return entry

    def tree(self) -> list[dict]:
        entries = []
        for path, folder, detail in self._walk():
            entry = self._entry(path, folder, detail)
            if entry is not None:
                entries.append(entry)
        return entries

    def _info(self, file: Path, raw: bytes) -> dict:
        return {
            "path": self._name(file),
            "revision": _digest(raw),
            "modified": int(file.stat().st_mtime * 1000),
            "lock": lock_reason(file),
        }

    def read(self, path: str) -> dict:
        file = self._file(path)
        raw = _read(file, MAX_NOTE)
        if file.suffix.lower() in LAYOUT_TYPES:
            return {**self._info(file, raw), "gds": base64.b64encode(raw).decode("ascii")}
        return {**self._info(file, raw), "text": _decode(raw)}

    def check(self, paths: list[str]) -> dict:
        """Report each open file's revision and lock, or why it cannot be read."""
        result = {}
        for path in paths:
            state = {"revision": None, "lock": None, "denied": None}
            try:
                file = self._file(path)
                state["revision"] = _digest(_read(file, MAX_NOTE))
                state["lock"] = lock_reason(file)
            except Denied as error:
                state["denied"] = str(error)
            except Ungranted as error:
                state["denied"] = str(error)
            except (OSError, VaultError):
                pass
            result[path] = state
        return result

    def save(self, path: str, text: str, revision: str) -> dict:
        file = self._file(path, write=True)
        if file.suffix.lower() in LAYOUT_TYPES:
            raise VaultError("GDSII layouts are read-only.")
        try:
            previous = _read(file, MAX_NOTE)
        except Missing as error:
            raise Missing("The original file was moved or deleted.") from error
        if revision != _digest(previous):
            raise Conflict("Another application changed this file.")
        _decode(previous)  # Never overwrite binary files with a text extension.
        raw = _encode(text, previous)
        if raw != previous:
            if reason := lock_reason(file):
                raise Locked(f"“{file.name}” is locked: {reason}. Save a copy to keep your edits.")
            atomic_write(file, raw, expected=revision)
            self._index.pop(path, None)
        return self._info(file, raw)

    def create_single(self) -> dict:
        """Create the missing note of a single-note session after the person agreed."""
        if self.only is None:
            raise VaultError("No single note is open.")
        if self.only.suffix.lower() not in NOTE_TYPES:
            raise VaultError("Only Markdown notes can be created.")
        _create_file(self.only, _encode(f"# {self.only.stem}\n\n"))
        return {"path": self.only.name}

    def create(self, parent: str, name: str, folder: bool = False, text: str | None = None) -> dict:
        directory = self._folder(parent)
        name = check_name(name)
        if folder:
            if name in SKIP_DIRECTORIES:
                raise VaultError("That folder name is excluded from the vault.")
            target = directory / name
            try:
                target.mkdir()
            except FileExistsError as error:
                raise VaultError("A file or folder with this name already exists.") from error
            return {"path": self._relative(target)}
        if Path(name).suffix.lower() in LAYOUT_TYPES:
            raise VaultError("Open an existing GDSII layout. Layouts are read-only.")
        if Path(name).suffix.lower() not in FILE_TYPES:
            name += ".md"
        file = directory / name
        if text is None:
            text = f"# {file.stem}\n\n" if file.suffix.lower() in NOTE_TYPES else ""
        raw = _encode(text)
        _create_file(file, raw)
        return {**self._info(file, raw), "text": _decode(raw)}

    def _existing(self, path: str) -> Path:
        self._single()
        item = self._resolve(path)
        if not item.is_dir() and (not item.is_file() or item.suffix.lower() not in FILE_TYPES):
            raise Missing("This file or folder is no longer available.")
        return item

    def rename(self, path: str, name: str) -> dict:
        item = self._existing(path)
        name = check_name(name)
        if item.is_file():
            extension = Path(name).suffix.lower()
            if extension not in FILE_TYPES:
                name += item.suffix
            elif (extension in LAYOUT_TYPES) != (item.suffix.lower() in LAYOUT_TYPES):
                raise VaultError("A GDSII layout cannot be renamed to or from a text format.")
        if item.is_dir() and name in SKIP_DIRECTORIES:
            raise VaultError("That folder name is excluded from the vault.")
        target = item.with_name(name)
        if name == item.name:
            return {"path": path}
        if target.is_symlink() or (
            target.exists()
            and not (
                os.name == "nt"
                and item.samefile(target)
                and item.name.casefold() == name.casefold()
            )
        ):
            raise VaultError(f"“{name}” already exists. Choose another name.")
        item.rename(target)
        self._index.clear()
        return {"path": self._relative(target)}

    def move(
        self, path: str, parent: str, revision: str | None = None, text: str | None = None
    ) -> dict:
        """Move one note, optionally rebasing its relative links against a known revision."""
        source = self._resolve(path, supported=True)
        if text is not None and source.suffix.lower() not in NOTE_TYPES:
            raise VaultError("Only Markdown files support link updates during a move.")
        directory = self._folder(parent)
        if any(part in SKIP_DIRECTORIES for part in directory.relative_to(self.root).parts):
            raise VaultError("That folder is excluded from the vault.")
        original = _read(source, MAX_NOTE)
        if revision is not None and _digest(original) != revision:
            raise Conflict("This file changed on disk. Refresh the vault before moving it.")
        if source.parent == directory:
            return self._info(source, original)
        target = directory / source.name
        if target.is_symlink() or target.is_junction() or target.exists():
            raise VaultError(f"“{source.name}” already exists in this folder.")
        if text is not None and revision is None:
            raise VaultError("Reload the note before updating its links.")
        raw = _encode(text, original) if text is not None else original
        # Use exclusive creation even on systems where rename replaces an existing
        # file. Keep the original until the new file has been written and synced.
        stamp = source.stat()
        _create_file(target, raw)
        target_id = target.stat()
        try:
            os.chmod(target, stat.S_IMODE(stamp.st_mode))
            if raw == original:
                os.utime(target, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
            result = self._info(target, raw)
            if source.is_symlink() or _read(source, MAX_NOTE) != original:
                raise Conflict("The original note changed while moving.")
            if target.is_symlink() or _read(target, MAX_NOTE) != raw:
                raise Conflict("The destination changed while moving. The original was kept.")
            source.unlink()
        except (OSError, VaultError):
            if (
                target.is_file()
                and not target.is_symlink()
                and os.path.samestat(target_id, target.stat())
                and _read(target, MAX_NOTE) == raw
            ):
                target.unlink()
            raise
        self._index.pop(path, None)
        self._index.pop(result["path"], None)
        return result

    def trash(self, path: str) -> dict:
        item = self._existing(path)
        directory = self.root / ".paperkite-trash"
        if directory.is_symlink() or directory.is_junction():
            raise VaultError("The trash folder cannot be a link.")
        token = datetime.now().strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:10]
        destination = directory / token / path
        destination.parent.mkdir(exist_ok=False, parents=True)
        item.rename(destination)
        self._trash[token] = (destination, item)
        self._index.clear()
        return {"token": token}

    def restore(self, token: str) -> dict:
        if token not in self._trash:
            raise VaultError("This item can be restored manually from .paperkite-trash.")
        source, target = self._trash[token]
        self._resolve(self._relative(target))
        if target.exists() or target.is_symlink():
            raise VaultError("There is already a file or folder with this name.")
        if source.is_symlink() or not source.resolve().is_relative_to(
            self.root / ".paperkite-trash"
        ):
            raise VaultError("The item in the trash has moved.")
        source.rename(target)
        del self._trash[token]
        return {"path": self._relative(target)}

    def _indexed(self, file: Path) -> NoteIndex:
        stamp = file.stat()
        key = self._name(file)
        cached = self._index.get(key)
        if cached and cached[:2] == (stamp.st_mtime_ns, stamp.st_size):
            return cached[2]
        index = _index_note(_decode(_read(file, MAX_NOTE)))
        self._index[key] = (stamp.st_mtime_ns, stamp.st_size, index)
        return index

    def link_lines(self) -> dict[str, list[tuple[int, str]]]:
        result = {}
        for file, folder, _ in self._walk():
            if not folder and file.suffix.lower() in NOTE_TYPES:
                try:
                    if links := self._indexed(file).links:
                        result[self._relative(file)] = links
                except (VaultError, OSError):
                    continue
        for file in self.outside_notes():
            try:
                if links := self._indexed(file).links:
                    result[self._name(file)] = links
            except (VaultError, OSError):
                continue
        return result

    def tags(self) -> list[dict]:
        counts = Counter()
        for file, folder, _ in self._walk():
            if not folder and file.suffix.lower() in NOTE_TYPES:
                try:
                    counts.update(self._indexed(file).tags)
                except (VaultError, OSError):
                    continue
        return [{"tag": tag, "count": counts[tag]} for tag in sorted(counts)]

    def search(self, query: str = "", tag: str = "", folder: str = "") -> list[dict]:
        """Find files by name or content, optionally only those inside one folder."""
        query = query.strip().casefold()
        tag = tag.lower()
        titles, matches = [], []
        inside = folder + "/" if folder else ""
        for file, is_folder, _ in self._walk():
            if is_folder or (tag and file.suffix.lower() not in NOTE_TYPES):
                continue
            path = self._relative(file)
            if not path.startswith(inside):
                continue
            try:
                if tag and tag not in self._indexed(file).tags:
                    continue
                if query in path[len(inside) :].casefold():
                    titles.append({"path": path})
                    if len(titles) >= 100:
                        break
                elif len(matches) < 100 and file.suffix.lower() not in LAYOUT_TYPES:
                    text = _decode(_read(file, MAX_NOTE))
                    for number, line in enumerate(text.splitlines(), 1):
                        index = line.casefold().find(query)
                        if index >= 0:
                            start = max(0, index - 35)
                            matches.append(
                                {
                                    "path": path,
                                    "line": number,
                                    "snippet": ("…" if start else "")
                                    + line[start : start + 125].strip(),
                                }
                            )
                            break
            except (VaultError, OSError):
                continue
        return (titles + matches)[:100]

    def import_image(self, note: str, name: str, data: bytes) -> dict:
        file = self._file(note, write=True, note=True)
        if not data or len(data) > MAX_IMAGE:
            raise VaultError("Choose an image up to 24 MB.")
        extension = Path(name).suffix.lower()
        if extension not in IMAGE_TYPES:
            raise VaultError("Use a PNG, JPEG, GIF, WebP or BMP image.")
        directory = file.parent / "assets"
        if directory.is_symlink() or directory.is_junction():
            raise VaultError("The assets folder cannot be a link.")
        if not folder_writable(file.parent if not directory.exists() else directory):
            raise Locked("This folder is read-only, so the image cannot be saved here.")
        directory.mkdir(exist_ok=True)
        stem = re.sub(r"[^\w -]+", "-", Path(name).stem).strip(" -")[:48] or "Image"
        target = directory / f"{stem}{extension}"
        number = 2
        while target.exists() or target.is_symlink():
            target = directory / f"{stem} {number}{extension}"
            number += 1
        _create_file(target, data)
        return {"url": quote(target.relative_to(file.parent).as_posix()), "alt": stem}

    def paste_image(self, note: str, data: str, name: str) -> dict:
        if len(data) > 4 * ((MAX_IMAGE + 2) // 3):
            raise VaultError("Choose an image up to 24 MB.")
        return self.import_image(note, name, base64.b64decode(data, validate=True))

    def image(self, note: str, url: str) -> str:
        source = unquote(url)
        if source.startswith(("/", "\\")) or ":" in source or "\\" in source:
            raise VaultError("Only local images inside the vault are displayed.")
        if is_outside(note):
            # An outside note shows only pictures in its own folder or below it.
            base = self._file(note).parent
            path = base
            for part in PurePosixPath(source).parts:
                if part in ("..", ".") or part.startswith("."):
                    raise VaultError("Only images in the note's folder are displayed.")
                path = path / part
                if path.is_symlink() or path.is_junction():
                    raise VaultError("Links to other paths are not displayed.")
        else:
            self._resolve(note, note=True)
            parts = list(PurePosixPath(note).parent.parts)
            for part in PurePosixPath(source).parts:
                if part == "..":
                    if not parts:
                        raise VaultError("Image path leaves the vault.")
                    parts.pop()
                else:
                    parts.append(part)
            path = self._resolve("/".join(parts))
        mime = IMAGE_TYPES.get(path.suffix.lower())
        if not mime:
            raise VaultError("Unsupported image format.")
        raw = _read(path, MAX_IMAGE)
        return f"data:{mime};base64," + base64.b64encode(raw).decode("ascii")
