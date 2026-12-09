"""Dialogs: quick switcher, command palette, settings, crash recovery, version history, trash,
and a one-line name prompt."""

from __future__ import annotations

import difflib
import html
import time

from PyQt5.QtCore import Qt
from PyQt5.QtWidgets import (
    QAbstractItemView, QCheckBox, QComboBox, QDialog, QDialogButtonBox, QFontComboBox, QFormLayout,
    QHBoxLayout, QLabel, QLineEdit, QListWidget, QListWidgetItem, QPushButton, QSpinBox, QSplitter,
    QTextBrowser, QVBoxLayout, QWidget,
)

from ..core.config import Settings
from ..core.recovery import Entry


def fuzzy_score(query: str, text: str) -> int | None:
    """Lower is better; None = no match. Letters must appear in order (case ignored)."""
    q, t = query.lower(), text.lower()
    if not q:
        return 0
    name = t.rsplit("/", 1)[-1]
    if name.startswith(q):
        return 0
    if q in name:
        return 10 + name.index(q)
    if q in t:
        return 40 + t.index(q)
    pos, gaps = -1, 0
    for ch in q:
        nxt = t.find(ch, pos + 1)
        if nxt < 0:
            return None
        gaps += nxt - pos - 1
        pos = nxt
    return 100 + gaps


class QuickSwitcher(QDialog):
    """Ctrl+O: type part of a note name, Enter opens it."""

    def __init__(self, notes: list[str], parent=None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Open note")
        self.setModal(True)
        self.resize(560, 420)
        self.notes = notes
        self.chosen: str | None = None
        self.other_side = False
        lay = QVBoxLayout(self)
        lay.setContentsMargins(14, 14, 14, 10)
        lay.setSpacing(8)
        self.input = QLineEdit()
        self.input.setPlaceholderText("Type a note name…")
        self.list = QListWidget()
        self.list.setObjectName("switcher")
        hint = QLabel("↑↓ choose · Enter open · Ctrl+Enter open on the other side · Esc close")
        hint.setObjectName("muted")
        hint.setContentsMargins(4, 0, 0, 0)
        lay.addWidget(self.input)
        lay.addWidget(self.list, 1)
        lay.addWidget(hint)
        self.input.textChanged.connect(self._filter)
        self.input.returnPressed.connect(self._accept)
        self.list.itemActivated.connect(lambda _i: self._accept())
        self.input.installEventFilter(self)
        self._filter("")

    def _filter(self, text: str) -> None:
        scored = []
        for rel in self.notes:
            s = fuzzy_score(text.strip(), rel)
            if s is not None:
                scored.append((s, len(rel), rel))
        scored.sort()
        self.list.clear()
        for _s, _l, rel in scored[:200]:
            name = rel.rsplit("/", 1)[-1]
            folder = rel[: -len(name)].rstrip("/")
            item = QListWidgetItem(f"{name}" + (f"    — {folder}" if folder else ""))
            item.setData(Qt.UserRole, rel)
            self.list.addItem(item)
        if self.list.count():
            self.list.setCurrentRow(0)

    def eventFilter(self, obj, ev):  # noqa: N802 (Qt name)
        if obj is self.input and ev.type() == ev.KeyPress and ev.key() in (Qt.Key_Down, Qt.Key_Up):
            row = self.list.currentRow() + (1 if ev.key() == Qt.Key_Down else -1)
            if 0 <= row < self.list.count():
                self.list.setCurrentRow(row)
            return True
        if obj is self.input and ev.type() == ev.KeyPress and ev.key() in (Qt.Key_Return, Qt.Key_Enter) \
                and ev.modifiers() & Qt.ControlModifier:
            self.other_side = True
            self._accept()
            return True
        return super().eventFilter(obj, ev)

    def _accept(self) -> None:
        item = self.list.currentItem()
        if item:
            self.chosen = item.data(Qt.UserRole)
            self.accept()


class CommandPalette(QDialog):
    """Ctrl+P: every command by name. `commands` is a list of (label, shortcut text, function)."""

    def __init__(self, commands: list, parent=None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Command palette")
        self.setModal(True)
        self.resize(560, 440)
        self.commands = commands
        self.chosen = None
        lay = QVBoxLayout(self)
        lay.setContentsMargins(14, 14, 14, 10)
        lay.setSpacing(8)
        self.input = QLineEdit()
        self.input.setPlaceholderText("Type a command…")
        self.list = QListWidget()
        self.list.setObjectName("switcher")
        hint = QLabel("↑↓ choose · Enter run · Esc close")
        hint.setObjectName("muted")
        hint.setContentsMargins(4, 0, 0, 0)
        lay.addWidget(self.input)
        lay.addWidget(self.list, 1)
        lay.addWidget(hint)
        self.input.textChanged.connect(self._filter)
        self.input.returnPressed.connect(self._accept)
        self.list.itemActivated.connect(lambda _i: self._accept())
        self.input.installEventFilter(self)
        self._filter("")

    def _filter(self, text: str) -> None:
        scored = []
        for i, (label, keys, _fn) in enumerate(self.commands):
            sc = fuzzy_score(text.strip(), label)
            if sc is not None:
                scored.append((sc, i))
        scored.sort()
        self.list.clear()
        for _sc, i in scored:
            label, keys, _fn = self.commands[i]
            item = QListWidgetItem(label + (f"    {keys}" if keys else ""))
            item.setData(Qt.UserRole, i)
            self.list.addItem(item)
        if self.list.count():
            self.list.setCurrentRow(0)

    def eventFilter(self, obj, ev):  # noqa: N802 (Qt name)
        if obj is self.input and ev.type() == ev.KeyPress and ev.key() in (Qt.Key_Down, Qt.Key_Up):
            row = self.list.currentRow() + (1 if ev.key() == Qt.Key_Down else -1)
            if 0 <= row < self.list.count():
                self.list.setCurrentRow(row)
            return True
        return super().eventFilter(obj, ev)

    def _accept(self) -> None:
        item = self.list.currentItem()
        if item:
            self.chosen = self.commands[item.data(Qt.UserRole)][2]
            self.accept()


def when(ts: float) -> str:
    """'Today 14:03', 'Yesterday 09:12', or '2026-12-01 18:40'."""
    t = time.localtime(ts)
    today = time.localtime()
    if t[:3] == today[:3]:
        return "Today " + time.strftime("%H:%M", t)
    if time.localtime(time.time() - 86400)[:3] == t[:3]:
        return "Yesterday " + time.strftime("%H:%M", t)
    return time.strftime("%Y-%m-%d %H:%M", t)


def _size(n: int) -> str:
    return f"{n} B" if n < 1024 else f"{n / 1024:.1f} KB" if n < 1024 * 1024 else f"{n / 1048576:.1f} MB"


class HistoryDialog(QDialog):
    """Version history of one note: pick a version, see it (or what changed since), restore it.

    Restoring changes the note in the editor as one edit, so Ctrl+Z there undoes it; the text it
    replaces is kept in history first."""

    def __init__(self, history, rel: str, current: str, parent=None) -> None:
        super().__init__(parent)
        self.setWindowTitle(f"Version history — {rel.rsplit('/', 1)[-1]}")
        self.history = history
        self.current = current
        self.chosen: str | None = None
        self.snaps = history.list(rel)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(16, 14, 16, 12)
        lay.setSpacing(10)
        split = QSplitter(Qt.Horizontal)
        split.setHandleWidth(1)
        self.list = QListWidget()
        for snap in self.snaps:
            item = QListWidgetItem(f"{when(snap.ts)}    {_size(snap.size)}")
            item.setData(Qt.UserRole, snap.id)
            self.list.addItem(item)
        right = QWidget()
        rl = QVBoxLayout(right)
        rl.setContentsMargins(10, 0, 0, 0)
        rl.setSpacing(6)
        self.changes = QCheckBox("Show what changed since this version")
        self.view = QTextBrowser()
        self.view.setObjectName("preview")
        self.view.setOpenLinks(False)
        rl.addWidget(self.changes)
        rl.addWidget(self.view, 1)
        split.addWidget(self.list)
        split.addWidget(right)
        split.setSizes([230, 560])
        lay.addWidget(split, 1)
        row = QHBoxLayout()
        self.info = QLabel("" if self.snaps else "No versions saved for this note yet.")
        self.info.setObjectName("muted")
        close = QPushButton("Close")
        self.restore = QPushButton("Restore this version")
        self.restore.setObjectName("primary")
        self.restore.setEnabled(False)
        close.clicked.connect(self.reject)
        self.restore.clicked.connect(self._restore)
        row.addWidget(self.info, 1)
        row.addWidget(close)
        row.addWidget(self.restore)
        lay.addLayout(row)
        self.list.currentRowChanged.connect(lambda _r: self._show())
        self.changes.toggled.connect(lambda _c: self._show())
        self.resize(860, 560)
        if self.snaps:
            self.list.setCurrentRow(0)

    def _text(self) -> str | None:
        item = self.list.currentItem()
        return self.history.text(item.data(Qt.UserRole)) if item else None

    def _show(self) -> None:
        text = self._text()
        self.restore.setEnabled(text is not None and text != self.current)
        if text is None:
            self.view.clear()
            return
        if not self.changes.isChecked():
            self.view.setPlainText(text)
            return
        rows = []
        for line in difflib.unified_diff(text.split("\n"), self.current.split("\n"), "this version", "now", lineterm="", n=2):
            if line.startswith(("---", "+++")):
                continue
            cls = "add" if line.startswith("+") else "del" if line.startswith("-") else "hunk" if line.startswith("@@") else ""
            rows.append(f'<div class="{cls}">{html.escape(line) or "&nbsp;"}</div>')
        self.view.setHtml(
            "<style>div{white-space:pre-wrap;font-family:monospace;font-size:12px}"
            ".add{background:rgba(34,160,107,.16)}.del{background:rgba(214,69,69,.14)}.hunk{color:#6b7280}</style>"
            + ("".join(rows) or "<div>No changes: this version is the same as the note now.</div>"))

    def _restore(self) -> None:
        self.chosen = self._text()
        if self.chosen is not None:
            self.accept()


class TrashDialog(QDialog):
    """Everything in <vault>/.trash/. Restore moves the chosen files back where they were."""

    def __init__(self, items: list, parent=None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Trash")
        self.chosen: list[str] = []
        lay = QVBoxLayout(self)
        lay.setContentsMargins(16, 14, 16, 12)
        lay.setSpacing(10)
        self.list = QListWidget()
        self.list.setSelectionMode(QAbstractItemView.ExtendedSelection)
        for it in items:
            name = it.original.rsplit("/", 1)[-1]
            folder = it.original[: -len(name)].rstrip("/")
            row = QListWidgetItem(f"{name}" + (f"    — {folder}" if folder else "") + f"    · deleted {when(it.deleted)}")
            row.setData(Qt.UserRole, it.rel)
            row.setToolTip(it.original)
            self.list.addItem(row)
        info = QLabel("Select one or more items. Restoring puts them back where they were." if items
                      else "The trash is empty.")
        info.setObjectName("muted")
        row = QHBoxLayout()
        close = QPushButton("Close")
        self.restore = QPushButton("Restore")
        self.restore.setObjectName("primary")
        self.restore.setEnabled(False)
        close.clicked.connect(self.reject)
        self.restore.clicked.connect(self._restore)
        self.list.itemSelectionChanged.connect(lambda: self.restore.setEnabled(bool(self.list.selectedItems())))
        self.list.itemActivated.connect(lambda _i: self._restore())
        row.addStretch(1)
        row.addWidget(close)
        row.addWidget(self.restore)
        lay.addWidget(info)
        lay.addWidget(self.list, 1)
        lay.addLayout(row)
        self.resize(620, 420)

    def _restore(self) -> None:
        self.chosen = [i.data(Qt.UserRole) for i in self.list.selectedItems()]
        if self.chosen:
            self.accept()


class SettingsDialog(QDialog):
    """Settings apply as soon as they change (as in paper-pile); there is no OK / Cancel.

    With Minimal settings on (the default) only the essentials are listed; the search field on
    top always finds every setting."""

    DEFAULT_FONT = "Default (Inter)"

    def __init__(self, settings: Settings, on_change, on_vault, parent=None, avatar=None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Settings")
        self.settings = settings
        self.on_change = on_change
        self.avatar = avatar  # (choose(), remove(), has()) for the profile picture, or None
        self.rows: list = []  # (label widget, field widget, essential, words)
        self.form = QFormLayout()
        self.form.setHorizontalSpacing(16)
        self.form.setVerticalSpacing(10)
        self.form.setLabelAlignment(Qt.AlignLeft | Qt.AlignVCenter)

        self.search = QLineEdit()
        self.search.setPlaceholderText("Search settings")
        self.search.setClearButtonEnabled(True)

        self.theme = QComboBox()
        self.theme.addItems(["Light", "Dark"])
        self.theme.setCurrentIndex(1 if settings.theme == "dark" else 0)
        self.font = QFontComboBox()
        self.font.insertItem(0, self.DEFAULT_FONT)
        if settings.font_family:
            self.font.setCurrentText(settings.font_family)
        else:
            self.font.setCurrentIndex(0)
        self.size = QSpinBox()
        self.size.setRange(9, 32)
        self.size.setValue(settings.font_size)
        self.size.setSuffix(" px")
        vault_box = QWidget()
        vault_row = QHBoxLayout(vault_box)
        vault_row.setContentsMargins(0, 0, 0, 0)
        path = settings.last_vault or "None"
        self.vault = QLabel()
        self.vault.setText(self.vault.fontMetrics().elidedText(path, Qt.ElideMiddle, 250))
        self.vault.setToolTip(path)
        self.vault.setObjectName("muted")
        self.vault.setTextInteractionFlags(Qt.TextSelectableByMouse)
        self.vault.setTextFormat(Qt.PlainText)
        change = QPushButton("Change…")
        change.clicked.connect(lambda: (self.accept(), on_vault()))
        vault_row.setSpacing(10)
        vault_row.addWidget(self.vault, 1)
        vault_row.addWidget(change)

        self.diagrams = QCheckBox("Diagrams (Mermaid)")
        self.diagrams.setChecked(settings.diagrams)
        self.smart = QCheckBox("Smart Paste")
        self.smart.setChecked(settings.smart_paste)
        self.minimal = QCheckBox("Minimal settings")
        self.minimal.setChecked(settings.minimal_settings)

        self.lines = QCheckBox("Show line numbers")
        self.lines.setChecked(bool(settings.line_numbers))
        self.pages = QComboBox()
        self.pages.addItems(["Off", "Page lines", "Real pages"])
        self.pages.setCurrentIndex(("off", "lines", "pages").index(settings.page_view))
        self.paper = QComboBox()
        self.paper.addItems(["A4", "Letter"])
        self.paper.setCurrentText(settings.paper)
        self.name = QLineEdit(settings.profile_name)
        self.name.setPlaceholderText("Your name")
        pic_box = QWidget()
        pic_row = QHBoxLayout(pic_box)
        pic_row.setContentsMargins(0, 0, 0, 0)
        pic_row.setSpacing(8)
        choose = QPushButton("Choose…")
        self.remove_pic = QPushButton("Remove")
        pic_row.addWidget(choose)
        pic_row.addWidget(self.remove_pic)
        pic_row.addStretch(1)
        if avatar:
            choose.clicked.connect(lambda: (avatar[0](), self._sync_pic()))
            self.remove_pic.clicked.connect(lambda: (avatar[1](), self._sync_pic()))
        self._sync_pic()

        self._row("Theme", self.theme, True, "dark light colour")
        self._row("Editor font", self.font, True, "typeface")
        self._row("Font size", self.size, True, "text zoom")
        self._row("Vault", vault_box, True, "folder notes open")
        self._row("Features", self.diagrams, True, "mermaid diagram")
        self._row("", self.smart, True, "paste html web clipboard")
        self._row("", self.minimal, True, "minimal essentials")
        self._row("Editor", self.lines, False, "line numbers gutter")
        self._row("Page view", self.pages, False, "pages print pdf sheets lines")
        self._row("Paper", self.paper, False, "a4 letter print pdf size")
        self._row("Profile", self.name, False, "name profile you")
        self._row("Picture", pic_box, False, "avatar photo profile picture")
        self.empty = QLabel("No setting matches.")
        self.empty.setObjectName("muted")

        done = QPushButton("Done")
        done.setObjectName("primary")
        done.setDefault(True)
        done.clicked.connect(self.accept)
        row = QHBoxLayout()
        row.addStretch(1)
        row.addWidget(done)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(20, 18, 20, 16)
        lay.setSpacing(16)
        lay.addWidget(self.search)
        lay.addLayout(self.form)
        lay.addWidget(self.empty)
        lay.addStretch(1)
        lay.addLayout(row)
        self.setMinimumWidth(480)
        for w in (self.theme, self.font, self.pages, self.paper):
            w.currentIndexChanged.connect(self._changed)
        self.size.valueChanged.connect(self._changed)
        for c in (self.lines, self.diagrams, self.smart):
            c.toggled.connect(self._changed)
        self.minimal.toggled.connect(lambda _c: (self._changed(), self._filter()))
        self.name.editingFinished.connect(self._changed)
        self.search.textChanged.connect(lambda _t: self._filter())
        self._filter()

    def _row(self, label: str, field, essential: bool, words: str) -> None:
        lab = QLabel(label)
        self.form.addRow(lab, field)
        self.rows.append((lab, field, essential, (label + " " + words + " " + getattr(field, "text", lambda: "")()).lower()))

    def _filter(self) -> None:
        q = self.search.text().strip().lower()
        shown = 0
        for lab, field, essential, words in self.rows:
            ok = all(w in words for w in q.split()) if q else (essential or not self.minimal.isChecked())
            lab.setVisible(ok)
            field.setVisible(ok)
            shown += ok
        self.empty.setVisible(shown == 0)
        self.adjustSize()

    def _sync_pic(self) -> None:
        self.remove_pic.setVisible(bool(self.avatar and self.avatar[2]()))

    def _changed(self, *_args) -> None:
        s = self.settings
        s.theme = "dark" if self.theme.currentIndex() == 1 else "light"
        f = self.font.currentText()
        s.font_family = "" if f == self.DEFAULT_FONT else f
        s.font_size = self.size.value()
        s.line_numbers = self.lines.isChecked()
        s.diagrams = self.diagrams.isChecked()
        s.smart_paste = self.smart.isChecked()
        s.minimal_settings = self.minimal.isChecked()
        s.page_view = ("off", "lines", "pages")[self.pages.currentIndex()]
        s.paper = self.paper.currentText()
        s.profile_name = self.name.text().strip()
        self.on_change()


class GalleryDialog(QDialog):
    """Every image in the vault, newest first: where it is, how big, which notes show it."""

    def __init__(self, images: list, vault_root, open_note, trash_image, parent=None) -> None:
        super().__init__(parent)
        from PyQt5.QtCore import QSize
        from PyQt5.QtGui import QGuiApplication, QIcon, QPixmap

        self.setWindowTitle("Gallery")
        self.images = images
        self.root = vault_root
        self.open_note = open_note
        self.trash_image = trash_image
        lay = QHBoxLayout(self)
        lay.setContentsMargins(16, 14, 16, 12)
        lay.setSpacing(14)
        self.grid = QListWidget()
        self.grid.setViewMode(QListWidget.IconMode)
        self.grid.setIconSize(QSize(128, 96))
        self.grid.setGridSize(QSize(150, 132))
        self.grid.setResizeMode(QListWidget.Adjust)
        self.grid.setMovement(QListWidget.Static)
        self.grid.setObjectName("gallery")
        for img in images:
            pm = QPixmap(str(self.root / img.rel))
            item = QListWidgetItem(QIcon(pm.scaled(256, 192, Qt.KeepAspectRatio, Qt.SmoothTransformation)) if not pm.isNull()
                                   else QIcon(), img.rel.rsplit("/", 1)[-1])
            item.setData(Qt.UserRole, img)
            item.setToolTip(img.rel)
            self.grid.addItem(item)
        side = QWidget()
        side.setFixedWidth(250)
        sl = QVBoxLayout(side)
        sl.setContentsMargins(0, 0, 0, 0)
        sl.setSpacing(8)
        self.info = QLabel("No images in this vault yet. Paste or drop one into a note." if not images else "")
        self.info.setWordWrap(True)
        self.info.setTextFormat(Qt.PlainText)
        self.users = QListWidget()
        self.users.itemActivated.connect(lambda i: (self.accept(), open_note(i.data(Qt.UserRole))))
        self.users.itemClicked.connect(lambda i: (self.accept(), open_note(i.data(Qt.UserRole))))
        used = QLabel("Shown in")
        used.setObjectName("muted")
        copy = QPushButton("Copy path")
        copy.clicked.connect(lambda: self._current() and QGuiApplication.clipboard().setText(self._current().rel))
        trash = QPushButton("Move to trash")
        trash.clicked.connect(self._trash)
        close = QPushButton("Close")
        close.setObjectName("primary")
        close.clicked.connect(self.accept)
        sl.addWidget(self.info)
        sl.addWidget(used)
        sl.addWidget(self.users, 1)
        sl.addWidget(copy)
        sl.addWidget(trash)
        sl.addWidget(close)
        lay.addWidget(self.grid, 1)
        lay.addWidget(side)
        self.grid.currentItemChanged.connect(lambda *_: self._show())
        self.resize(900, 560)
        if images:
            self.grid.setCurrentRow(0)

    def _current(self):
        item = self.grid.currentItem()
        return item.data(Qt.UserRole) if item else None

    def _show(self) -> None:
        img = self._current()
        self.users.clear()
        if not img:
            return
        self.info.setText(f"{img.rel}\n{_size(img.size)} · {when(img.mtime)}")
        for rel in img.used_by:
            it = QListWidgetItem(rel)
            it.setData(Qt.UserRole, rel)
            self.users.addItem(it)
        if not img.used_by:
            self.users.addItem("(no note shows it)")
            self.users.item(0).setFlags(Qt.NoItemFlags)

    def _trash(self) -> None:
        img = self._current()
        if img and self.trash_image(img.rel):
            self.grid.takeItem(self.grid.currentRow())
class RecoveryDialog(QDialog):
    """Shown at start when text from a previous run never reached its note."""

    RESTORE, DISCARD, LATER = 1, 2, 3

    def __init__(self, entries: list[Entry], parent=None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Recovered text")
        self.choice = self.LATER
        lay = QVBoxLayout(self)
        lay.setContentsMargins(20, 18, 20, 16)
        lay.setSpacing(10)
        title = QLabel("Some text from the last session was not saved to its note")
        title.setObjectName("title")
        info = QLabel("Restoring creates a new note next to the original for each item, "
                      "so nothing on disk is overwritten. Compare them and keep what you need.")
        info.setWordWrap(True)
        info.setObjectName("muted")
        lst = QListWidget()
        for e in entries:
            when = time.strftime("%Y-%m-%d %H:%M", time.localtime(e.ts))
            lst.addItem(f"{e.rel}    — {when}, {e.reason}")
        row = QHBoxLayout()
        later = QPushButton("Ask me later")
        discard = QPushButton("Discard")
        restore = QPushButton("Restore as new notes")
        restore.setObjectName("primary")
        restore.setDefault(True)
        later.clicked.connect(lambda: self._done(self.LATER))
        discard.clicked.connect(lambda: self._done(self.DISCARD))
        restore.clicked.connect(lambda: self._done(self.RESTORE))
        row.addWidget(later)
        row.addStretch(1)
        row.addWidget(discard)
        row.addWidget(restore)
        lay.addWidget(title)
        lay.addWidget(info)
        lay.addWidget(lst, 1)
        lay.addLayout(row)
        self.resize(620, 360)

    def _done(self, choice: int) -> None:
        self.choice = choice
        self.accept()


def ask_text(parent, title: str, label: str, text: str = "", select_stem: bool = True) -> str | None:
    """A small name prompt that selects the name without its .md suffix."""
    dlg = QDialog(parent)
    dlg.setWindowTitle(title)
    lay = QVBoxLayout(dlg)
    lay.setContentsMargins(20, 18, 20, 16)
    lay.setSpacing(10)
    lay.addWidget(QLabel(label))
    edit = QLineEdit(text)
    edit.setMinimumWidth(380)
    lay.addWidget(edit)
    buttons = QDialogButtonBox(QDialogButtonBox.Ok | QDialogButtonBox.Cancel)
    buttons.accepted.connect(dlg.accept)
    buttons.rejected.connect(dlg.reject)
    lay.addWidget(buttons)
    if select_stem and "." in text:
        edit.setSelection(0, text.rfind("."))
    else:
        edit.selectAll()
    if dlg.exec_() != QDialog.Accepted:
        return None
    return edit.text()
