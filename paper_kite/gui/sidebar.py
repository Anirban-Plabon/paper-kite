"""The search panel (left, in place of the file tree) and the side pane (right): outline,
backlinks and tags. All lists use the tree's row box: 28 px rows, 6 px hover corners."""

from __future__ import annotations

from PyQt5.QtCore import QSize, Qt, QTimer, pyqtSignal
from PyQt5.QtGui import QFont
from PyQt5.QtWidgets import (
    QButtonGroup, QHBoxLayout, QLabel, QLineEdit, QStackedWidget, QToolButton, QTreeWidget,
    QTreeWidgetItem, QVBoxLayout, QWidget,
)

from . import icons

ROLE_REL = Qt.UserRole
ROLE_LINE = Qt.UserRole + 1


def _snippet(line: str, term: str, width: int = 90) -> str:
    """The part of a line around the first match, trimmed to about `width` characters."""
    line = line.strip()
    if len(line) <= width:
        return line
    i = line.lower().find(term.lower()) if term else -1
    start = max(0, i - width // 3) if i >= 0 else 0
    out = line[start:start + width]
    return ("…" if start else "") + out + ("…" if start + width < len(line) else "")


def _rows(tree: QTreeWidget) -> None:
    tree.setHeaderHidden(True)
    tree.setRootIsDecorated(True)
    tree.setIndentation(14)
    tree.setAnimated(False)
    tree.setUniformRowHeights(True)
    tree.setFrameShape(QTreeWidget.NoFrame)
    tree.setTextElideMode(Qt.ElideRight)
    tree.setObjectName("rows")


def _head(title: str) -> tuple[QWidget, QHBoxLayout]:
    head = QWidget()
    head.setObjectName("filesHead")
    head.setFixedHeight(41)
    hl = QHBoxLayout(head)
    hl.setContentsMargins(14, 0, 8, 0)
    hl.setSpacing(2)
    label = QLabel(title)
    label.setObjectName("vaultName")
    hl.addWidget(label, 1)
    return head, hl


class SearchPanel(QWidget):
    """Ctrl+Shift+F: search every note. Words must all appear; "quoted phrases"; #tag."""

    openRequested = pyqtSignal(str, int, str)  # rel, line (0-based, -1 = top), term to select
    closeRequested = pyqtSignal()

    def __init__(self, search_fn, parent=None) -> None:
        super().__init__(parent)
        self.setObjectName("searchPanel")
        self.search_fn = search_fn
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(0)
        head, hl = _head("Search")
        head.setObjectName("plainHead")
        head.setFixedHeight(30)
        hl.setContentsMargins(10, 0, 0, 0)
        back = QToolButton()
        back.setObjectName("quiet")
        back.setIcon(icons.icon("close", role="muted"))
        back.setIconSize(QSize(14, 14))
        back.setFixedSize(26, 26)
        back.setToolTip("Back to the notes")
        back.clicked.connect(self.closeRequested.emit)
        hl.addWidget(back)
        self.back = back
        lay.addWidget(head)
        box = QWidget()
        bl = QVBoxLayout(box)
        bl.setContentsMargins(4, 4, 4, 4)
        bl.setSpacing(6)
        self.input = QLineEdit()
        self.input.setPlaceholderText('Words, "a phrase" or #tag')
        self.input.setClearButtonEnabled(True)
        self.count = QLabel("")
        self.count.setObjectName("muted")
        self.count.setContentsMargins(4, 0, 0, 0)
        bl.addWidget(self.input)
        bl.addWidget(self.count)
        lay.addWidget(box)
        self.results = QTreeWidget()
        _rows(self.results)
        lay.addWidget(self.results, 1)
        self.timer = QTimer(self)
        self.timer.setSingleShot(True)
        self.timer.timeout.connect(self.run)
        self.input.textChanged.connect(lambda _t: self.timer.start(250))
        self.input.returnPressed.connect(self._open_first)
        self.results.itemActivated.connect(self._open)
        self.results.itemClicked.connect(self._open)

    def focus(self, text: str | None = None) -> None:
        if text is not None:
            self.input.setText(text)
            self.run()
        self.input.setFocus()
        self.input.selectAll()

    def run(self) -> None:
        self.timer.stop()
        q = self.input.text().strip()
        self.results.clear()
        if not q:
            self.count.setText("")
            return
        hits = self.search_fn(q)
        terms = [t for t in q.replace('"', " ").split() if t]
        first = terms[0].lstrip("#") if terms else ""
        bold = QFont(self.results.font())
        bold.setWeight(QFont.DemiBold)
        for h in hits:
            name = h.rel.rsplit("/", 1)[-1]
            folder = h.rel[: -len(name)].rstrip("/")
            top = QTreeWidgetItem([name + (f"  — {folder}" if folder else "")])
            top.setData(0, ROLE_REL, h.rel)
            top.setData(0, ROLE_LINE, -1)
            top.setToolTip(0, h.rel)
            top.setIcon(0, icons.icon("note", role="muted"))
            top.setFont(0, bold)
            for i, line in h.lines:
                child = QTreeWidgetItem([_snippet(line, first)])
                child.setData(0, ROLE_REL, h.rel)
                child.setData(0, ROLE_LINE, i)
                child.setToolTip(0, line.strip()[:300])
                top.addChild(child)
            self.results.addTopLevelItem(top)
            top.setExpanded(True)
        n = len(hits)
        self.count.setText("No notes found" if not n else f"{n} note{'s' if n != 1 else ''}")
        self._term = first

    def _open(self, item: QTreeWidgetItem, _col: int = 0) -> None:
        rel = item.data(0, ROLE_REL)
        if rel:
            self.openRequested.emit(rel, int(item.data(0, ROLE_LINE)), getattr(self, "_term", ""))

    def _open_first(self) -> None:
        self.run()
        item = self.results.topLevelItem(0)
        if item is not None:
            child = item.child(0)
            self._open(child or item)


class SidePane(QWidget):
    """Ctrl+L: outline of the note, notes linking to it, and every tag in the vault."""

    TABS = ("outline", "backlinks", "tags")
    TITLES = {"outline": "Outline", "backlinks": "Backlinks", "tags": "Tags"}
    lineRequested = pyqtSignal(int)  # 1-based line in the current note
    openRequested = pyqtSignal(str, int, str)  # rel, line (0-based, -1 = top), term
    tagRequested = pyqtSignal(str)
    tabChanged = pyqtSignal(str)

    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self.setObjectName("side")
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(0)
        head, hl = _head("Outline")
        self.title = head.findChild(QLabel)
        self.group = QButtonGroup(self)
        self.group.setExclusive(True)
        self.buttons = {}
        for name, tip in (("outline", "Outline (Ctrl+Shift+O)"), ("backlinks", "Backlinks"), ("tags", "Tags")):
            b = QToolButton()
            b.setObjectName("quiet")
            b.setCheckable(True)
            b.setIcon(icons.icon(name, role="muted"))
            b.setIconSize(QSize(16, 16))
            b.setFixedSize(26, 26)
            b.setToolTip(tip)
            b.setCursor(Qt.PointingHandCursor)
            b.clicked.connect(lambda _c=False, n=name: self.show_tab(n))
            self.group.addButton(b)
            self.buttons[name] = b
            hl.addWidget(b)
        lay.addWidget(head)
        self.stack = QStackedWidget()
        self.lists = {}
        for name in self.TABS:
            t = QTreeWidget()
            _rows(t)
            t.itemClicked.connect(lambda item, _c, n=name: self._clicked(n, item))
            t.itemActivated.connect(lambda item, _c, n=name: self._clicked(n, item))
            self.lists[name] = t
            self.stack.addWidget(t)
        self.empty = QLabel("")
        self.empty.setObjectName("muted")
        self.empty.setAlignment(Qt.AlignHCenter | Qt.AlignTop)
        self.empty.setContentsMargins(12, 16, 12, 0)
        self.empty.setWordWrap(True)
        lay.addWidget(self.stack, 1)
        lay.addWidget(self.empty)
        self.tab = "outline"
        self.show_tab("outline", emit=False)

    def retheme(self) -> None:
        for name, b in self.buttons.items():
            b.setIcon(icons.icon(name, role="text" if name == self.tab else "muted"))

    def show_tab(self, name: str, emit: bool = True) -> None:
        if name not in self.TABS:
            name = "outline"
        self.tab = name
        self.buttons[name].setChecked(True)
        self.title.setText(self.TITLES[name])
        self.stack.setCurrentWidget(self.lists[name])
        self.retheme()
        if emit:
            self.tabChanged.emit(name)

    def _set_empty(self, name: str, text: str) -> None:
        if name == self.tab:
            self.empty.setText(text)
            self.empty.setVisible(bool(text))

    def set_outline(self, heads: list) -> None:
        t = self.lists["outline"]
        t.clear()
        t.setRootIsDecorated(False)
        low = min((h.get("level", 1) for h in heads), default=1)
        for h in heads:
            level = int(h.get("level", 1))
            item = QTreeWidgetItem([("    " * (level - low)) + (h.get("text") or "(empty heading)")])
            item.setData(0, ROLE_LINE, int(h.get("line", 1)))
            if level == low:
                f = QFont(t.font())
                f.setWeight(QFont.DemiBold)
                item.setFont(0, f)
            t.addTopLevelItem(item)
        self._set_empty("outline", "" if heads else "No headings in this note.")

    def set_backlinks(self, hits: list, note: str | None) -> None:
        t = self.lists["backlinks"]
        t.clear()
        target = (note or "").rsplit("/", 1)[-1].rsplit(".", 1)[0]
        for h in hits:
            name = h.rel.rsplit("/", 1)[-1]
            top = QTreeWidgetItem([name])
            top.setData(0, ROLE_REL, h.rel)
            top.setData(0, ROLE_LINE, -1)
            top.setToolTip(0, h.rel)
            top.setIcon(0, icons.icon("note", role="muted"))
            for i, line in h.lines:
                c = QTreeWidgetItem([_snippet(line, target)])
                c.setData(0, ROLE_REL, h.rel)
                c.setData(0, ROLE_LINE, i)
                c.setToolTip(0, line.strip()[:300])
                top.addChild(c)
            t.addTopLevelItem(top)
            top.setExpanded(True)
        self._set_empty("backlinks", "" if hits else ("No notes link here." if note else "No note open."))
        self._target = target

    def set_tags(self, tags: dict) -> None:
        t = self.lists["tags"]
        t.clear()
        t.setRootIsDecorated(False)
        for tag, n in tags.items():
            item = QTreeWidgetItem([f"#{tag}    {n}"])
            item.setData(0, ROLE_REL, tag)
            item.setIcon(0, icons.icon("tags", role="muted"))
            t.addTopLevelItem(item)
        self._set_empty("tags", "" if tags else "No #tags in this vault yet.")

    def _clicked(self, name: str, item: QTreeWidgetItem) -> None:
        if name == "outline":
            self.lineRequested.emit(int(item.data(0, ROLE_LINE)))
        elif name == "backlinks":
            self.openRequested.emit(item.data(0, ROLE_REL), int(item.data(0, ROLE_LINE)), getattr(self, "_target", ""))
        else:
            self.tagRequested.emit(item.data(0, ROLE_REL))
