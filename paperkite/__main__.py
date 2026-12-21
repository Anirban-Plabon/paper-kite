import argparse
import os
import sys
from pathlib import Path

from . import __version__
from .vault import FILE_TYPES, NOTE_TYPES, Vault, readable


def prefer_browser():
    if sys.platform != "linux":
        return False
    return (
        os.geteuid() == 0
        or bool(os.environ.get("WSL_DISTRO_NAME"))
        or not any(os.environ.get(key) for key in ("DISPLAY", "WAYLAND_DISPLAY", "QT_QPA_PLATFORM"))
    )


class Refused(Exception):
    """The path cannot be opened. Nothing was created."""


class Cancelled(Exception):
    pass


def target(path: Path) -> tuple[Path, Path | None]:
    """Return (folder, note): a vault folder with no note, or a single note and its folder.

    A folder or note the user cannot read is refused before any window opens.
    """
    path = path.expanduser().absolute()
    try:
        return _target(path)
    except PermissionError as error:
        raise Refused(f"Permission denied: {path}") from error


def _target(path: Path) -> tuple[Path, Path | None]:
    if path.is_dir():
        root = path.resolve()
        if not readable(root, folder=True):
            raise Refused(f"Permission denied: {root}")
        return root, None
    if path.is_file() or path.is_symlink():
        note = path.resolve()
        if not note.is_file():
            raise Refused(f"Choose an existing directory or note. Could not open {path}")
        if note.suffix.lower() not in FILE_TYPES:
            raise Refused(f"Paper Kite cannot open {note.suffix or 'this'} files: {note}")
        if not readable(note.parent, folder=True) or not readable(note):
            raise Refused(f"Permission denied: {note}")
        return note.parent, note
    folder = path.parent
    if not folder.is_dir():
        raise Refused(f"Choose an existing directory or note. Could not open {path}")
    folder = folder.resolve()
    if not readable(folder, folder=True):
        raise Refused(f"Permission denied: {folder}")
    if path.suffix.lower() not in NOTE_TYPES:
        raise Refused(f"Choose an existing directory or note. Could not open {path}")
    note = folder / path.name
    if not os.access(folder, os.W_OK | os.X_OK):
        raise Refused(f"Permission denied: cannot create {note}")
    if sys.stdin.isatty() and sys.stdout.isatty():
        try:
            answer = input(f"{note.name} doesn't exist. Create it? [y/N] ")
        except EOFError:
            answer = ""
        if answer.strip().lower() not in ("y", "yes"):
            print("Nothing was created.")
            raise Cancelled
        Vault(folder, note).create_single()
    # Without a terminal the editor asks before creating the note.
    return folder, note


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="paperkite",
        description="Open a folder of Markdown notes, or a single note, in Paper Kite.",
    )
    parser.add_argument(
        "path",
        type=Path,
        nargs="?",
        default=Path.cwd(),
        help="Vault folder, or one note to open without a vault (default is the current directory)",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--browser", action="store_true", help="Open in the local browser")
    mode.add_argument("--desktop", action="store_true", help="Open the native Qt desktop window")
    mode.add_argument(
        "--no-open", action="store_true", help="Print the local URL without opening a browser"
    )
    parser.add_argument("--version", action="version", version=f"Paper Kite {__version__}")
    args = parser.parse_args()
    try:
        root, only = target(args.path)
    except Refused as error:
        parser.error(str(error))
    except Cancelled:
        return 1
    if args.desktop or not (args.browser or args.no_open or prefer_browser()):
        if (
            sys.platform == "linux"
            and os.geteuid() == 0
            and os.environ.get("QT_QPA_PLATFORM") != "offscreen"
        ):
            parser.error(
                "Use paperkite --browser in a root shell, or run the desktop app as a regular user."
            )
        try:
            from .desktop import launch
        except ImportError as error:
            if args.desktop:
                parser.error(
                    f"Could not load the Qt desktop ({error}). Install the desktop extra or use --browser."
                )
        else:
            return launch(root, only)
    from .browser import launch as launch_browser

    return launch_browser(root, open_browser=not args.no_open, only=only)


if __name__ == "__main__":
    raise SystemExit(main())
