import argparse
import os
import sys
from pathlib import Path

from . import __version__


def prefer_browser():
    if sys.platform != "linux":
        return False
    return (
        os.geteuid() == 0
        or bool(os.environ.get("WSL_DISTRO_NAME"))
        or not any(os.environ.get(key) for key in ("DISPLAY", "WAYLAND_DISPLAY", "QT_QPA_PLATFORM"))
    )


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="paperkite",
        description="Open a folder of Markdown notes in Paper Kite.",
    )
    parser.add_argument(
        "vault",
        type=Path,
        nargs="?",
        default=Path.cwd(),
        help="Vault folder (default is the current directory)",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--browser", action="store_true", help="Open in the local browser")
    mode.add_argument("--desktop", action="store_true", help="Open the native Qt desktop window")
    mode.add_argument(
        "--no-open", action="store_true", help="Print the local URL without opening a browser"
    )
    parser.add_argument("--version", action="version", version=f"Paper Kite {__version__}")
    args = parser.parse_args()
    root = args.vault.expanduser().resolve()
    if not root.is_dir():
        parser.error(f"Choose an existing directory. Could not open {root}")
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
            return launch(root)
    from .browser import launch as launch_browser

    return launch_browser(root, open_browser=not args.no_open)


if __name__ == "__main__":
    raise SystemExit(main())
