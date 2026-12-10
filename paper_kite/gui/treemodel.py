"""The file tree's model: the vault's files (QFileSystemModel) seen through a proxy that shows
notes and folders but no hidden entries except `.template/` at the top (templates), puts pinned
folders first, then folders, then notes, and draws each folder in its own colour and icon."""

from __future__ import annotations

from pathlib import Path

from PyQt5.QtCore import QDir, QSortFilterProxyModel, Qt
from PyQt5.QtWidgets import QFileIconProvider, QFileSystemModel

from ..core.notetext import COLORS
from ..core.templates import TEMPLATE_DIR
from . import icons


class IconProvider(QFileIconProvider):
    def __init__(self, looks) -> None:
        super().__init__()
        self.looks = looks  # path -> {"color", "icon"} (or {})

    def icon(self, arg):  # noqa: D102
        if isinstance(arg, QFileIconProvider.IconType):
            return icons.icon("folder" if arg == QFileIconProvider.Folder else "note", role="muted")
        if not arg.isDir():
            return icons.icon("note", role="muted")
        look = self.looks(arg.absoluteFilePath())
        name = look.get("icon") or ("file-text" if arg.fileName() == TEMPLATE_DIR else "folder")
        color = COLORS.get(look.get("color", ""))
        return icons.icon(name, color=color) if color else icons.icon(name, role="muted")


class VaultModel(QSortFilterProxyModel):
    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self.fs = QFileSystemModel(self)
        self.fs.setNameFilters(["*.md", "*.txt", "*.MD", "*.TXT"])
        self.fs.setNameFilterDisables(False)
        self.fs.setFilter(QDir.AllDirs | QDir.Files | QDir.NoDotAndDotDot | QDir.Hidden)
        self.fs.setReadOnly(True)
        self.root = ""
        self.pinned: set = set()  # absolute folder paths
        self.setSourceModel(self.fs)
        self.setDynamicSortFilter(True)
        self.setSortCaseSensitivity(Qt.CaseInsensitive)
        self.sort(0, Qt.AscendingOrder)

    def set_root(self, root: str) -> None:
        self.root = str(Path(root))
        self.fs.setRootPath(self.root)

    def set_pinned(self, paths: set) -> None:
        self.pinned = set(paths)
        self.invalidate()

    # -- conversions ---------------------------------------------------------------------------

    def index_of(self, path: str):
        return self.mapFromSource(self.fs.index(path))

    def file_path(self, index) -> str:
        return self.fs.filePath(self.mapToSource(index))

    def is_dir(self, index) -> bool:
        return self.fs.isDir(self.mapToSource(index))

    # -- filter and order ----------------------------------------------------------------------

    def filterAcceptsRow(self, row, parent) -> bool:  # noqa: N802 (Qt name)
        idx = self.fs.index(row, 0, parent)
        name = self.fs.fileName(idx)
        if not name.startswith("."):
            return True
        # hidden entries stay hidden, except the templates folder at the top of the vault
        return name == TEMPLATE_DIR and self.fs.isDir(idx) and str(Path(self.fs.filePath(idx)).parent) == self.root

    def data(self, index, role=Qt.DisplayRole):
        """Notes are listed by title: `Plan.md` shows as `Plan` (a .txt keeps its suffix)."""
        value = super().data(index, role)
        if role == Qt.DisplayRole and isinstance(value, str) and value.lower().endswith(".md") \
                and not self.fs.isDir(self.mapToSource(index)):
            return value[:-3]
        return value

    def lessThan(self, a, b) -> bool:  # noqa: N802 (Qt name)
        def key(i):
            path = self.fs.filePath(i)
            d = self.fs.isDir(i)
            return (0 if path in self.pinned else 1 if d else 2, self.fs.fileName(i).lower())
        return key(a) < key(b)
