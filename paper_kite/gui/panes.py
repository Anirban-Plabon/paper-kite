"""One side of the editor area: a tab strip, a banner for save problems and an editor page.

The window has one pane, or two side by side in split view. Each pane runs its own editor page;
a note open on both sides is kept in step by the window (see MainWindow._on_relay).
"""

from __future__ import annotations

from pathlib import PurePosixPath

from PyQt5.QtCore import QEvent, QSize, Qt, pyqtSignal
from PyQt5.QtGui import QIcon
from PyQt5.QtWidgets import (
    QAction, QFrame, QHBoxLayout, QLabel, QPushButton, QStackedWidget, QTabBar, QToolButton,
    QVBoxLayout, QWidget,
)

from . import icons
from .editor import EditorView


class Banner(QFrame):
    """A strip above the editor for a note that cannot be saved normally."""

    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self.setObjectName("banner")
        lay = QHBoxLayout(self)
        lay.setContentsMargins(12, 6, 12, 6)
        self.icon = QLabel()
        self.icon.setPixmap(icons.icon("warning", role="banner_fg").pixmap(18, 18))
        self.text = QLabel()
        self.text.setWordWrap(True)
        self.b1 = QPushButton()
        self.b2 = QPushButton()
        lay.addWidget(self.icon)
        lay.addWidget(self.text, 1)
        lay.addWidget(self.b1)
        lay.addWidget(self.b2)
        self.hide()

    def show_message(self, text: str, b1: tuple | None = None, b2: tuple | None = None) -> None:
        self.text.setText(text)
        for btn, spec in ((self.b1, b1), (self.b2, b2)):
            try:
                btn.clicked.disconnect()
            except TypeError:
                pass
            if spec:
                btn.setText(spec[0])
                btn.clicked.connect(spec[1])
                btn.show()
            else:
                btn.hide()
        self.show()


def icon_button(act: QAction, size: int = 32, icon_px: int = 18) -> QToolButton:
    b = QToolButton()
    b.setObjectName("raised")
    b.setDefaultAction(act)
    b.setToolButtonStyle(Qt.ToolButtonIconOnly)
    b.setIconSize(QSize(icon_px, icon_px))
    b.setFixedSize(size, size)
    b.setCursor(Qt.PointingHandCursor)
    return b


def quiet_button(icon_name: str, tip: str, size: int = 26) -> QToolButton:
    b = QToolButton()
    b.setObjectName("quiet")
    b.setIcon(icons.icon(icon_name, role="muted"))
    b.setProperty("iconName", icon_name)
    b.setToolTip(tip)
    b.setIconSize(QSize(16, 16))
    b.setFixedSize(size, size)
    b.setCursor(Qt.PointingHandCursor)
    return b


class Pane(QWidget):
    """Tab strip + banner + editor (or a placeholder when no note is open)."""

    activated = pyqtSignal(object)  # this pane got the focus or a tab click
    closeRequested = pyqtSignal(object, int)  # pane, tab index

    def __init__(self, log_path: str, source_action: QAction, parent=None) -> None:
        super().__init__(parent)
        self.setObjectName("pane")
        strip = QWidget()
        strip.setObjectName("tabStrip")
        strip.setFixedHeight(52)
        sl = QHBoxLayout(strip)
        sl.setContentsMargins(12, 0, 12, 0)
        sl.setSpacing(6)
        self.tabs = QTabBar()
        self.tabs.setTabsClosable(False)  # own close buttons, so their icon follows the theme
        self.tabs.setMovable(True)
        self.tabs.setExpanding(False)
        self.tabs.setDrawBase(False)
        self.tabs.setUsesScrollButtons(True)
        self.tabs.setElideMode(Qt.ElideRight)
        self.tabs.setIconSize(QSize(15, 15))
        self.tabs.setMouseTracking(True)
        self.tabs.installEventFilter(self)  # an inactive tab shows its x only on hover
        self.tabs.setContextMenuPolicy(Qt.CustomContextMenu)
        self.tabs.tabBarClicked.connect(lambda _i: self.activated.emit(self))
        sl.addWidget(self.tabs, 0, Qt.AlignVCenter)
        sl.addStretch(1)
        self.source_btn = icon_button(source_action, 30, 16)
        self.source_btn.setObjectName("tool")
        self.split_btn = quiet_button("split", "Split view", 30)
        self.split_btn.setObjectName("tool")
        self.more_btn = quiet_button("more", "More: history, export, print", 30)
        self.more_btn.setObjectName("tool")
        for b in (self.source_btn, self.split_btn, self.more_btn):
            sl.addWidget(b)
        self.strip = strip

        self.banner = Banner()
        self.editor = EditorView(log_path)
        self.placeholder = QLabel()
        self.placeholder.setAlignment(Qt.AlignCenter)
        self.placeholder.setObjectName("empty")
        self.placeholder.setTextFormat(Qt.PlainText)
        self.center = QStackedWidget()
        self.center.addWidget(self.placeholder)
        self.center.addWidget(self.editor)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(0)
        lay.addWidget(strip)
        lay.addWidget(self.banner)
        lay.addWidget(self.center, 1)

    # -- tabs -----------------------------------------------------------------------------------

    def add_lead(self, act: QAction) -> None:
        """A button at the far left of the toolbar (the first pane's sidebar toggle)."""
        self.sidebar_btn = quiet_button("files", act.toolTip() or act.text(), 30)
        self.sidebar_btn.setObjectName("tool")
        self.sidebar_btn.setIconSize(QSize(16, 16))
        self.sidebar_btn.clicked.connect(act.trigger)
        self.strip.layout().insertWidget(0, self.sidebar_btn)
        self.strip.layout().insertSpacing(1, 6)

    def rels(self) -> list[str]:
        return [self.tabs.tabData(i) for i in range(self.tabs.count())]

    def current(self) -> str | None:
        i = self.tabs.currentIndex()
        return self.tabs.tabData(i) if i >= 0 else None

    def index_of(self, rel: str) -> int:
        rels = self.rels()
        return rels.index(rel) if rel in rels else -1

    def add_tab(self, rel: str) -> int:
        self.tabs.blockSignals(True)  # addTab emits currentChanged before the tab has its data
        idx = self.tabs.addTab(PurePosixPath(rel).stem)
        self.tabs.setTabData(idx, rel)
        self.tabs.setTabToolTip(idx, rel)
        self.tabs.setTabIcon(idx, icons.icon("note", role="muted"))
        self.tabs.setTabButton(idx, QTabBar.RightSide, self._close_button())
        self.tabs.blockSignals(False)
        return idx

    def retitle(self, old: str, new: str) -> None:
        i = self.index_of(old)
        if i >= 0:
            self.tabs.setTabData(i, new)
            self.tabs.setTabText(i, PurePosixPath(new).stem)
            self.tabs.setTabToolTip(i, new)

    def _close_button(self) -> QToolButton:
        b = QToolButton()
        b.setObjectName("quiet")
        b.setIcon(icons.icon("close", role="muted"))
        b.setIconSize(QSize(14, 14))
        b.setFixedSize(20, 20)
        b.setToolTip("Close tab (Ctrl+W)")
        b.setAutoRaise(True)
        b.clicked.connect(self._close_clicked)
        return b

    def _close_clicked(self) -> None:
        btn = self.sender()
        for i in range(self.tabs.count()):
            if self.tabs.tabButton(i, QTabBar.RightSide) is btn:
                self.closeRequested.emit(self, i)
                return

    def sync_close_buttons(self, hover: int = -1) -> None:
        cur = self.tabs.currentIndex()
        for i in range(self.tabs.count()):
            btn = self.tabs.tabButton(i, QTabBar.RightSide)
            if btn is not None:
                # keep the space either way, so the tab's width does not jump
                btn.setIcon(icons.icon("close", role="muted") if i in (cur, hover) else QIcon())
                btn.setEnabled(i in (cur, hover))

    def eventFilter(self, obj, ev):  # noqa: N802 (Qt name)
        if obj is self.tabs:
            if ev.type() == QEvent.MouseMove:
                self.sync_close_buttons(self.tabs.tabAt(ev.pos()))
            elif ev.type() == QEvent.Leave:
                self.sync_close_buttons()
        return super().eventFilter(obj, ev)

    def retheme(self) -> None:
        self.banner.icon.setPixmap(icons.icon("warning", role="banner_fg").pixmap(18, 18))
        for i in range(self.tabs.count()):
            self.tabs.setTabIcon(i, icons.icon("note", role="muted"))
        for b in (self.split_btn, self.more_btn) + ((self.sidebar_btn,) if hasattr(self, "sidebar_btn") else ()):
            b.setIcon(icons.icon(b.property("iconName")))
        self.sync_close_buttons()

    def show_placeholder(self, text: str | None) -> None:
        """text None = show the editor; else show the text instead (no note open)."""
        if text is None:
            self.center.setCurrentWidget(self.editor)
            self.source_btn.show()
            self.more_btn.show()
        else:
            self.placeholder.setText(text)
            self.center.setCurrentWidget(self.placeholder)
            self.source_btn.hide()  # rules: what does not apply is hidden, not greyed out
            self.more_btn.hide()


class Footer(QWidget):
    """The quiet line at the bottom of the card (in place of a status bar): the note's path on the
    left, short messages over it for a few seconds, page / word count and save state on the right."""

    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        from PyQt5.QtCore import QTimer

        self.setObjectName("footer")
        self.setFixedHeight(28)
        self.lay = QHBoxLayout(self)
        self.lay.setContentsMargins(16, 0, 12, 4)
        self.lay.setSpacing(14)
        self.message = QLabel("")
        self.message.setObjectName("footerMsg")
        self.lay.addWidget(self.message)
        self.left: list = []
        self.timer = QTimer(self)
        self.timer.setSingleShot(True)
        self.timer.timeout.connect(self.clearMessage)
        self.message.hide()

    # the parts of QStatusBar's interface the window uses
    def addWidget(self, w, stretch: int = 0) -> None:  # noqa: N802
        self.lay.insertWidget(len(self.left), w, stretch)
        self.left.append(w)

    def addPermanentWidget(self, w, stretch: int = 0) -> None:  # noqa: N802
        self.lay.addWidget(w, stretch)

    def setSizeGripEnabled(self, _on: bool) -> None:  # noqa: N802
        pass

    def showMessage(self, text: str, ms: int = 0) -> None:  # noqa: N802
        for w in self.left:
            w.hide()
        self.message.setText(text)
        self.message.show()
        if ms:
            self.timer.start(ms)

    def clearMessage(self) -> None:  # noqa: N802
        self.message.hide()
        for w in self.left:
            w.show()

    def currentMessage(self) -> str:  # noqa: N802
        return self.message.text() if self.message.isVisible() else ""


class NavButton(QPushButton):
    """A labelled row in the sidebar (icon + text), as in the reference design. The first one is a
    white raised pill."""

    def __init__(self, act: QAction, primary: bool = False, parent=None) -> None:
        super().__init__(act.text(), parent)
        self.act = act
        self.setObjectName("navPrimary" if primary else "nav")
        self.setIcon(act.icon())
        self.setIconSize(QSize(16, 16))
        self.setFixedHeight(34 if primary else 32)
        self.setCursor(Qt.PointingHandCursor)
        self.setToolTip(act.toolTip() if act.shortcut().toString() else "")
        self.clicked.connect(act.trigger)

    def defaultAction(self) -> QAction:  # noqa: N802
        return self.act


class ProfileCard(QFrame):
    """Bottom of the sidebar: your picture (or initials), name and vault, in a white card. A click
    opens a small menu."""

    clicked = pyqtSignal()

    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self.setObjectName("profileCard")
        self.setCursor(Qt.PointingHandCursor)
        self.setFixedHeight(48)
        lay = QHBoxLayout(self)
        lay.setContentsMargins(8, 6, 10, 6)
        lay.setSpacing(10)
        self.avatar = QLabel()
        self.avatar.setObjectName("avatarDot")
        self.avatar.setFixedSize(30, 30)
        self.avatar.setAlignment(Qt.AlignCenter)
        text = QVBoxLayout()
        text.setSpacing(0)
        self.name = QLabel("")
        self.name.setObjectName("profileName")
        self.sub = QLabel("")
        self.sub.setObjectName("profileSub")
        text.addWidget(self.name)
        text.addWidget(self.sub)
        self.chev = QLabel()
        lay.addWidget(self.avatar)
        lay.addLayout(text, 1)
        lay.addWidget(self.chev)

    def mousePressEvent(self, ev) -> None:  # noqa: N802
        if ev.button() == Qt.LeftButton:
            self.clicked.emit()
        super().mousePressEvent(ev)

    def text(self) -> str:
        """The initials shown when there is no picture ("" with a picture)."""
        return self.avatar.text()
