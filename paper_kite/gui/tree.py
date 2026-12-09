"""The file tree: several notes can be selected (Ctrl / Shift + click, Shift + arrows, Ctrl+A) and
dragged onto a folder to move them. The move itself is done by the window, so links follow."""

from __future__ import annotations

from PyQt5.QtCore import QModelIndex, QRect, Qt, pyqtSignal
from PyQt5.QtGui import QColor, QPainter, QPen
from PyQt5.QtWidgets import QAbstractItemView, QTreeView


def _can_move(rel: str, folder: str) -> bool:
    """False when the move would do nothing (already there) or put a folder inside itself."""
    parent = rel.rsplit("/", 1)[0] if "/" in rel else ""
    return parent != folder and folder != rel and not folder.startswith(rel + "/")


class VaultTree(QTreeView):
    moveRequested = pyqtSignal(list, str)  # vault-relative paths, target folder ("" = vault root)

    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self.rel_of = lambda index: None  # set by the window: QModelIndex -> vault path or None
        self.is_dir = lambda index: False
        self.accent = QColor("#3b82f6")
        self._drop: QRect | None = None
        self.setSelectionMode(QAbstractItemView.ExtendedSelection)
        self.setSelectionBehavior(QAbstractItemView.SelectRows)
        self.setDragEnabled(True)
        self.setAcceptDrops(True)
        self.setDropIndicatorShown(False)  # we draw our own: a box around the target folder
        self.setDragDropMode(QAbstractItemView.DragDrop)
        self.setDefaultDropAction(Qt.MoveAction)

    def selected_rels(self) -> list[str]:
        rels = []
        for idx in self.selectionModel().selectedRows(0):
            rel = self.rel_of(idx)
            if rel:
                rels.append(rel)
        # a folder and something inside it: moving the folder is enough
        return [r for r in rels if not any(r != o and r.startswith(o + "/") for o in rels)]

    def _target(self, pos) -> tuple[str, QModelIndex]:
        idx = self.indexAt(pos)
        if not idx.isValid():
            return "", QModelIndex()
        if not self.is_dir(idx):
            idx = idx.parent()
            if not idx.isValid() or idx == self.rootIndex():
                return "", QModelIndex()
        return self.rel_of(idx) or "", idx

    def dragEnterEvent(self, e) -> None:  # noqa: N802 (Qt name)
        if e.source() is self:
            e.setDropAction(Qt.MoveAction)
            e.accept()
        else:
            e.ignore()

    def dragMoveEvent(self, e) -> None:  # noqa: N802 (Qt name)
        if e.source() is not self:
            e.ignore()
            return
        folder, idx = self._target(e.pos())
        moving = self.selected_rels()
        ok = bool(moving) and all(_can_move(r, folder) for r in moving)
        self._drop = self.visualRect(idx) if (ok and idx.isValid()) else (self.viewport().rect() if ok else None)
        self.viewport().update()
        if ok:
            e.setDropAction(Qt.MoveAction)
            e.accept()
        else:
            e.ignore()

    def dragLeaveEvent(self, e) -> None:  # noqa: N802 (Qt name)
        self._drop = None
        self.viewport().update()
        super().dragLeaveEvent(e)

    def dropEvent(self, e) -> None:  # noqa: N802 (Qt name)
        self._drop = None
        self.viewport().update()
        if e.source() is not self:
            e.ignore()
            return
        folder, _idx = self._target(e.pos())
        rels = self.selected_rels()
        e.setDropAction(Qt.IgnoreAction)  # the model must not move anything itself
        e.accept()
        if rels:
            self.moveRequested.emit(rels, folder)

    def keyPressEvent(self, e) -> None:  # noqa: N802 (Qt name)
        if e.key() == Qt.Key_Escape and not e.modifiers():
            self.clearSelection()
            return
        super().keyPressEvent(e)

    def paintEvent(self, e) -> None:  # noqa: N802 (Qt name)
        super().paintEvent(e)
        if self._drop is not None:
            p = QPainter(self.viewport())
            p.setRenderHint(QPainter.Antialiasing)
            pen = QPen(self.accent)
            pen.setWidthF(1.5)
            p.setPen(pen)
            p.setBrush(Qt.NoBrush)
            p.drawRoundedRect(self._drop.adjusted(1, 1, -2, -2), 6, 6)
            p.end()
