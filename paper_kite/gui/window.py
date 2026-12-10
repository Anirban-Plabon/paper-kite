"""The main window: ribbon, files / search on the left, one or two editor panes (split view), the
side pane (outline, backlinks, tags) on the right, and the status bar."""

from __future__ import annotations

import time
from pathlib import Path, PurePosixPath

import json

from PyQt5.QtCore import QByteArray, QEventLoop, QModelIndex, QPoint, QSize, Qt, QTimer, QUrl
from PyQt5.QtGui import QColor, QDesktopServices, QGuiApplication, QKeySequence, QPalette
from PyQt5.QtWidgets import (
    QAction, QApplication, QFileDialog, QFrame, QHBoxLayout,
    QLabel, QMainWindow, QMenu, QMessageBox, QSplitter, QStackedWidget, QToolButton, QVBoxLayout, QWidget,
)

from ..core.config import Paths, Session, Settings
from ..core.fsutil import read_note, unique_path
from ..core.history import History
from ..core.images import save_image
from ..core.index import VaultIndex
from ..core.links import rewrite_for_moves, wikilinks_to_markdown
from ..core.notes import NoteStore, SaveResult
from ..core.recovery import Recovery
from ..core.gallery import list_images
from ..core.notecolor import NOTE_COLORS, note_color, with_color
from ..core.notetext import COLORS, embed_targets, section, strip_comments
from ..core.pages import move_page_break
from ..core.paste import needs_own_lines, smart_paste
from ..core.profile import avatar_path, initials, remove_avatar, save_avatar
from ..core.templates import list_templates, new_template, render_template
from ..core.tidy import tidy
from ..core.trash import list_trash, move_to_trash, restore
from ..core.viewstate import FOLDER_COLORS, FOLDER_ICONS, ViewState
from ..core.vault import Vault, VaultError, clean_name, is_note
from ..logs import log
from . import icons, scheme
from .dialogs import (
    CommandPalette, GalleryDialog, HistoryDialog, QuickSwitcher, RecoveryDialog, SettingsDialog, TrashDialog, ask_text,
)
from .export import PagePrinter, page_html, write_text
from .panes import Footer, NavButton, Pane, ProfileCard, icon_button, quiet_button
from .sidebar import SearchPanel, SidePane
from .theme import css_vars, qss, tokens
from .tree import VaultTree
from .treemodel import IconProvider, VaultModel
from .watcher import VaultWatcher

SAFE_URL_SCHEMES = ("http", "https", "mailto", "ftp")


class MainWindow(QMainWindow):
    def __init__(self, paths: Paths, settings: Settings, log_path: Path, vault_arg: str | None) -> None:
        super().__init__()
        self.paths = paths
        self.settings = settings
        self.log_path = log_path
        self.vault: Vault | None = None
        self.store: NoteStore | None = None
        self.history: History | None = None
        self.index: VaultIndex | None = None
        self.view_state: ViewState | None = None
        self.watcher: VaultWatcher | None = None
        self.problems: dict[str, str] = {}  # rel -> "conflict" | "missing" | "readonly"
        self.last_saved: dict[str, float] = {}
        self.panes: list[Pane] = []
        self.pane: Pane | None = None  # the side that has the focus
        self._closing = False
        self._reloading: set = set()  # notes with an outside-edit reload in flight
        self._export_dir = str(Path.home())
        self.printer = PagePrinter(self)

        self.setWindowTitle("paper-kite")
        self.resize(1200, 800)
        icons.set_theme(settings.theme)
        self._build()
        self.apply_theme()
        self._restore_geometry()

        target = vault_arg or settings.last_vault
        if target and Path(target).expanduser().is_dir():
            QTimer.singleShot(0, lambda: self.open_vault(Path(target)))
        else:
            self._show_placeholders()
        app = QGuiApplication.instance()
        app.applicationStateChanged.connect(self._on_app_state)
        QApplication.instance().focusChanged.connect(self._focus_changed)

    # == the active side (kept as properties so callers can say self.editor / self.tabs) =========

    @property
    def editor(self):
        return self.pane.editor

    @property
    def tabs(self):
        return self.pane.tabs

    @property
    def banner(self):
        return self.pane.banner

    def _visible_panes(self) -> list[Pane]:
        return [p for i, p in enumerate(self.panes) if i == 0 or self._split_on()]

    def _split_on(self) -> bool:
        return len(self.panes) > 1 and not self.panes[1].isHidden()

    def _other(self, pane: Pane) -> Pane | None:
        if not self._split_on():
            return None
        return self.panes[1] if pane is self.panes[0] else self.panes[0]

    def _panes_with(self, rel: str) -> list[Pane]:
        return [p for p in self._visible_panes() if rel in p.rels()]

    # == building ================================================================================

    def _action(self, name: str, text: str, slot, shortcut=None, icon: str | None = None,
                checkable: bool = False) -> QAction:
        a = QAction(text, self)
        if icon:
            a.setIcon(icons.icon(icon))
            a.setData(icon)
        if shortcut:
            a.setShortcut(QKeySequence(shortcut))
            a.setToolTip(f"{text} ({QKeySequence(shortcut).toString(QKeySequence.NativeText)})")
        a.setCheckable(checkable)
        a.triggered.connect(slot)
        self.addAction(a)
        setattr(self, f"act_{name}", a)
        return a

    def _build(self) -> None:
        a = self._action
        a("vault", "Open vault", self.choose_vault, None, "vault")
        a("new_note", "New note", lambda: self.new_note(), "Ctrl+N", "new-note")
        a("new_folder", "New folder", lambda: self.new_folder(), None, "new-folder")
        a("switcher", "Open note", self.quick_switcher, "Ctrl+O", "switcher")
        a("palette", "Command palette", self.command_palette, "Ctrl+P", "palette")
        a("search", "Search in all notes", lambda: self.show_search(), "Ctrl+Shift+F", "search")
        a("outline", "Outline", self.show_outline, "Ctrl+Shift+O", "outline")
        a("files", "Show / hide files", self.toggle_files, "Ctrl+B", "files")
        a("side", "Show / hide side pane", self.toggle_side, "Ctrl+L", "side")
        a("source", "Show markdown source", self.toggle_source, "Ctrl+E", "source", checkable=True)
        a("theme", "Dark theme", self.toggle_theme, None, "dark")
        a("settings", "Settings", self.open_settings, "Ctrl+,", "settings")
        a("find", "Find in note", lambda: self.editor.find(), "Ctrl+F")
        a("close_tab", "Close tab", lambda: self.close_tab(self.tabs.currentIndex()), "Ctrl+W")
        a("next_tab", "Next tab", lambda: self._cycle_tab(1), "Ctrl+Tab")
        a("prev_tab", "Previous tab", lambda: self._cycle_tab(-1), "Ctrl+Shift+Tab")
        a("split", "Split view", self.toggle_split, None, "split")
        a("history", "Version history", lambda: self.show_history(), None, "history")
        a("trash", "Open trash", self.open_trash, None, "untrash")
        a("export_html", "Export as HTML", lambda: self.export("html"), None, "html")
        a("export_pdf", "Export as PDF", lambda: self.export("pdf"), None, "pdf")
        a("export_md", "Export as Markdown", lambda: self.export("md"), None, "markdown")
        a("print", "Print", lambda: self.export("print"), None, "print")
        a("line_numbers", "Line numbers", self.toggle_line_numbers, None, None, checkable=True)
        a("tidy", "Tidy note", lambda: self.tidy_note(), "Shift+Alt+F", "tidy")
        a("page_view", "Page view", self.cycle_page_view, None, "print")
        a("template", "Insert template", lambda: self.insert_template(), None, "note")
        a("new_template", "New template", self.create_template, None, "new-note")
        a("gallery", "Gallery", self.open_gallery, None, "image")
        a("zoom_in", "Zoom in", lambda: self.editor.call("zoom", 1), None)
        a("zoom_out", "Zoom out", lambda: self.editor.call("zoom", -1), None)
        a("zoom_reset", "Reset zoom", lambda: self.editor.call("zoom", 0), None)
        self.act_source.setChecked(not self.settings.live_preview)
        self.act_line_numbers.setChecked(self.settings.line_numbers)

        # == the sidebar (left): name, labelled actions, notes / search, profile =====================
        self.left = QWidget()
        self.left.setObjectName("sidebar")
        self.left.setMinimumWidth(200)
        sl = QVBoxLayout(self.left)
        sl.setContentsMargins(10, 2, 6, 2)
        sl.setSpacing(2)
        head = QWidget()
        head.setFixedHeight(40)
        hl = QHBoxLayout(head)
        hl.setContentsMargins(6, 0, 0, 0)
        hl.setSpacing(4)
        self.logo = QLabel()
        self.logo.setObjectName("logo")
        self.logo.setFixedSize(24, 24)
        self.logo.setAlignment(Qt.AlignCenter)
        self.vault_name = QLabel("No vault")
        self.vault_name.setObjectName("vaultName")
        hl.addWidget(self.logo)
        hl.addSpacing(6)
        hl.addWidget(self.vault_name, 1)
        self.head_buttons = []
        for act, name in ((self.act_vault, "vault"), (self.act_files, "collapse")):
            b = quiet_button(name, act.toolTip() or act.text())
            b.clicked.connect(act.trigger)
            self.head_buttons.append(b)
            hl.addWidget(b)
        sl.addWidget(head)
        sl.addSpacing(8)
        self.act_gallery.setText("Images")
        self.act_switcher_label = QAction(icons.icon("switcher"), "Open note", self)
        self.act_switcher_label.setData("switcher")
        self.act_switcher_label.triggered.connect(self.quick_switcher)
        nav_new = QAction(icons.icon("compose"), "New note", self)
        nav_new.setData("compose")
        nav_new.triggered.connect(lambda: self.new_note())
        nav_search = QAction(icons.icon("search"), "Search in notes", self)
        nav_search.setData("search")
        nav_search.triggered.connect(lambda: self.show_search())
        self.nav = [NavButton(nav_new, primary=True), NavButton(nav_search), NavButton(self.act_switcher_label),
                    NavButton(self.act_gallery), NavButton(self.act_trash)]
        self.nav[-1].setText("Trash")
        for b in self.nav:
            sl.addWidget(b)
        sl.addSpacing(14)

        # the notes section: a heading that folds it, then the tree (or search results in its place)
        self.files = QWidget()
        fl = QVBoxLayout(self.files)
        fl.setContentsMargins(0, 0, 0, 0)
        fl.setSpacing(2)
        sec = QWidget()
        sec.setFixedHeight(30)
        secl = QHBoxLayout(sec)
        secl.setContentsMargins(10, 0, 0, 0)
        secl.setSpacing(2)
        self.section_label = QLabel("Notes")
        self.section_label.setObjectName("section")
        secl.addWidget(self.section_label, 1)
        for act in (self.act_new_folder,):
            b = quiet_button(act.data(), act.toolTip() or act.text())
            b.setDefaultAction(act)
            self.head_buttons.append(b)
            secl.addWidget(b)
        self.fold_btn = quiet_button("chevron-up", "Hide notes")
        self.fold_btn.clicked.connect(self._fold_notes)
        secl.addWidget(self.fold_btn)
        fl.addWidget(sec)

        self.model = VaultModel(self)
        self.model.fs.setIconProvider(IconProvider(self._folder_look))
        self.tree = VaultTree()
        self.tree.setModel(self.model)
        self.tree.rel_of = self._index_rel
        self.tree.is_dir = self.model.is_dir
        for col in (1, 2, 3):
            self.tree.hideColumn(col)
        self.tree.setHeaderHidden(True)
        self.tree.setAnimated(False)
        self.tree.setIndentation(14)
        self.tree.setIconSize(QSize(15, 15))
        self.tree.setFrameShape(QFrame.NoFrame)
        self.tree.setAllColumnsShowFocus(False)
        self.tree.clicked.connect(self._tree_clicked)
        self.tree.activated.connect(lambda idx: self._tree_clicked(idx, force=True))
        self.tree.setContextMenuPolicy(Qt.CustomContextMenu)
        self.tree.customContextMenuRequested.connect(self._tree_menu)
        self.tree.moveRequested.connect(self.move_items)
        for key, slot in (("F2", self._rename_selected), ("Delete", self._delete_selected)):
            act = QAction(self.tree)
            act.setShortcut(QKeySequence(key))
            act.setShortcutContext(Qt.WidgetShortcut)
            act.triggered.connect(slot)
            self.tree.addAction(act)
        fl.addWidget(self.tree, 1)

        self.search_panel = SearchPanel(self._search)
        self.search_panel.openRequested.connect(self._open_at)
        self.search_panel.closeRequested.connect(lambda: self.lists.setCurrentWidget(self.files))
        self.lists = QStackedWidget()
        self.lists.addWidget(self.files)
        self.lists.addWidget(self.search_panel)
        sl.addWidget(self.lists, 1)

        self.profile = ProfileCard()
        self.profile.clicked.connect(self._profile_menu)
        self.avatar = self.profile  # kept name: the profile shows initials or the picture
        sl.addSpacing(6)
        sl.addWidget(self.profile)
        row = QHBoxLayout()
        row.setContentsMargins(4, 6, 4, 0)
        row.setSpacing(4)
        self.foot_buttons = []
        for act, name in ((self.act_theme, None), (self.act_settings, "sliders")):
            b = quiet_button(name or act.data(), act.toolTip() or act.text(), 28)
            b.clicked.connect(act.trigger)
            if name is None:
                self.theme_btn = b
            self.foot_buttons.append(b)
            row.addWidget(b)
        row.addStretch(1)
        help_btn = quiet_button("help", "Command palette (Ctrl+P)", 28)
        help_btn.clicked.connect(self.command_palette)
        self.foot_buttons.append(help_btn)
        row.addWidget(help_btn)
        sl.addLayout(row)

        # == the card (right): one pane, a second in split view, the side pane, the footer ========
        self.center = QSplitter(Qt.Horizontal)
        self.center.setHandleWidth(1)
        self.center.setChildrenCollapsible(False)
        self.pane = self._make_pane()

        self.side = SidePane()
        self.side.setObjectName("cardSide")
        self.side.lineRequested.connect(lambda n: self.editor.call("gotoLine", n))
        self.side.openRequested.connect(self._open_at)
        self.side.tagRequested.connect(self.search_tag)
        self.side.tabChanged.connect(lambda _t: self._refresh_side())
        self.side.hide()
        self._side_timer = QTimer(self)
        self._side_timer.setSingleShot(True)
        self._side_timer.timeout.connect(self._refresh_side)

        self.inner = QSplitter(Qt.Horizontal)
        self.inner.setHandleWidth(1)
        self.inner.setChildrenCollapsible(False)
        self.inner.addWidget(self.center)
        self.inner.addWidget(self.side)
        self.inner.setStretchFactor(0, 1)
        self.inner.setSizes([940, 0])

        self.card = QFrame()
        self.card.setObjectName("card")
        cl = QVBoxLayout(self.card)
        cl.setContentsMargins(1, 1, 1, 1)
        cl.setSpacing(0)
        cl.addWidget(self.inner, 1)
        self.footer = Footer()
        cl.addWidget(self.footer)

        self.split = QSplitter(Qt.Horizontal)
        self.split.setObjectName("outer")
        self.split.setHandleWidth(6)
        self.split.setChildrenCollapsible(False)
        self.split.addWidget(self.left)
        self.split.addWidget(self.card)
        self.split.setStretchFactor(1, 1)
        self.split.setSizes([250, 950])

        body = QWidget()
        body.setObjectName("window")
        bl = QHBoxLayout(body)
        bl.setContentsMargins(0, 8, 8, 8)
        bl.setSpacing(0)
        bl.addWidget(self.split, 1)
        self.setCentralWidget(body)

        self.status_pages = QLabel("")
        self.status_state = QLabel("")
        self.status_words = QLabel("")
        self.status_path = QLabel("")
        for lab in (self.status_path, self.status_pages, self.status_words, self.status_state):
            lab.setObjectName("footerText")
        self.statusBar().addWidget(self.status_path, 1)
        self.statusBar().addPermanentWidget(self.status_pages)
        self.statusBar().addPermanentWidget(self.status_words)
        self.statusBar().addPermanentWidget(self.status_state)

    def statusBar(self):  # noqa: N802 (the footer inside the card stands in for Qt's status bar)
        return self.footer

    def _fold_notes(self) -> None:
        self.tree.setVisible(self.tree.isHidden())
        name = "chevron-up" if self.tree.isVisible() else "chevron-down"
        self.fold_btn.setProperty("iconName", name)
        self.fold_btn.setIcon(icons.icon(name, role="muted"))
        self.fold_btn.setToolTip("Hide notes" if self.tree.isVisible() else "Show notes")

    def _profile_menu(self) -> None:
        m = QMenu(self)
        m.addAction(icons.icon("settings"), "Settings and profile…", self.open_settings)
        m.addAction(icons.icon("vault"), "Open vault…", self.choose_vault)
        m.addAction(icons.icon(self.act_theme.data()), self.act_theme.text(), self.toggle_theme)
        m.addSeparator()
        m.addAction(icons.icon("palette"), "Command palette\tCtrl+P", self.command_palette)
        r = self.profile.rect()
        m.exec_(self.profile.mapToGlobal(r.topLeft()) - QPoint(0, m.sizeHint().height() + 4))

    def _make_pane(self) -> Pane:
        p = Pane(str(self.log_path), self.act_source)
        b = p.editor.bridge
        b.changed.connect(self._on_doc_changed)
        b.wikilinkClicked.connect(lambda target, src, p=p: self.open_wikilink(target, src, p))
        b.urlClicked.connect(self.open_url)
        b.commandRequested.connect(self._js_command)
        b.relayed.connect(lambda rel, cs, p=p: self._on_relay(p, rel, cs))
        b.tagClicked.connect(self.search_tag)
        b.image_saver = self._save_image
        b.paster = self._smart_paste
        b.embedder = self._embed_text
        b.alignChanged.connect(self._align_changed)
        b.pageMoved.connect(lambda rel, br, start, target, p=p: self._move_page(p, rel, br, start, target))
        p.editor.ready.connect(lambda p=p: self._editor_ready(p))
        p.tabs.currentChanged.connect(lambda i, p=p: self._tab_changed(p, i))
        p.tabs.tabMoved.connect(lambda *_: self._save_session())
        p.tabs.customContextMenuRequested.connect(lambda pos, p=p: self._tab_menu(p, pos))
        p.closeRequested.connect(lambda pane, i: self.close_tab(i, pane))
        p.activated.connect(self._set_active)
        p.split_btn.clicked.connect(lambda _c=False, p=p: self._split_clicked(p))
        p.more_btn.clicked.connect(lambda _c=False, p=p: self._more_menu(p))
        self.center.addWidget(p)
        self.panes.append(p)
        if len(self.panes) == 1:
            p.add_lead(self.act_files)
        if len(self.panes) > 1:
            p.split_btn.setToolTip("Close this side")
            s = self.settings
            p.editor.set_theme(css_vars(s.theme, s.font_family, s.font_size), s.theme == "dark")
            p.editor.set_live(s.live_preview)
            p.editor.set_line_numbers(s.line_numbers)
            p.editor.call("setOptions", self._editor_options())
            p.retheme()
        return p

    def _set_active(self, pane: Pane) -> None:
        if pane is None or pane not in self.panes:
            return
        changed = pane is not self.pane
        self.pane = pane
        for p in self.panes:
            p.strip.setProperty("inactive", "true" if (p is not pane and self._split_on()) else "false")
            p.strip.style().unpolish(p.strip)
            p.strip.style().polish(p.strip)
            for w in p.strip.findChildren(QWidget):
                w.style().unpolish(w)
                w.style().polish(w)
        if changed:
            self._refresh_current()

    def _focus_changed(self, _old, new) -> None:
        w = new
        while w is not None:
            if isinstance(w, Pane):
                if w is not self.pane:
                    self._set_active(w)
                return
            w = w.parentWidget()

    # == theme and settings ======================================================================

    def apply_theme(self) -> None:
        s = self.settings
        icons.set_theme(s.theme)
        art = icons.write_art(self.paths.data / "ui", s.theme)
        QApplication.instance().setStyleSheet(qss(s.theme, art))
        dark = s.theme == "dark"
        self.act_theme.setData("light" if dark else "dark")
        self.act_theme.setText("Light theme" if dark else "Dark theme")
        self.act_theme.setToolTip(self.act_theme.text())
        for act in self.findChildren(QAction):
            if act.data():
                act.setIcon(icons.icon(act.data()))
        for b in self.head_buttons + self.foot_buttons:
            b.setIcon(icons.icon(b.property("iconName"), role="muted"))
        self.theme_btn.setProperty("iconName", self.act_theme.data())
        self.theme_btn.setIcon(icons.icon(self.act_theme.data(), role="muted"))
        self.theme_btn.setToolTip(self.act_theme.text())
        for b in self.nav:
            b.setIcon(icons.icon(b.defaultAction().data() or "note"))
        self.logo.setPixmap(icons.icon("logo", color=tokens(s.theme)["on_logo"]).pixmap(14, 14))
        self.profile.chev.setPixmap(icons.icon("chevron-up", role="muted").pixmap(14, 14))
        self.model.fs.setIconProvider(IconProvider(self._folder_look))
        t = tokens(s.theme)
        pal = self.tree.palette()  # Qt paints the branch column of a selected row from the palette
        for group in (QPalette.Active, QPalette.Inactive):
            pal.setColor(group, QPalette.Highlight, QColor(t["row_sel"]))
            pal.setColor(group, QPalette.HighlightedText, QColor(t["text"]))
        self.tree.setPalette(pal)
        self.tree.accent = QColor(t["accent"])
        self.side.retheme()
        for p in self.panes:
            p.retheme()
            p.editor.set_theme(css_vars(s.theme, s.font_family, s.font_size), dark)
            p.editor.set_live(s.live_preview)
            p.editor.set_line_numbers(s.line_numbers)
            p.editor.call("setOptions", self._editor_options())
            for rel in p.rels():
                self._tab_color(rel)
        self._update_avatar()
        if not s.page_view or s.page_view == "off":
            self.status_pages.setText("")

    def toggle_theme(self) -> None:
        self.settings.theme = "light" if self.settings.theme == "dark" else "dark"
        self.apply_theme()
        self._save_settings()

    def toggle_source(self) -> None:
        self.settings.live_preview = not self.settings.live_preview
        self.act_source.setChecked(not self.settings.live_preview)
        for p in self.panes:
            p.editor.set_live(self.settings.live_preview)
        self._save_settings()

    def toggle_line_numbers(self) -> None:
        self.settings.line_numbers = not self.settings.line_numbers
        self.act_line_numbers.setChecked(self.settings.line_numbers)
        for p in self.panes:
            p.editor.set_line_numbers(self.settings.line_numbers)
        self._save_settings()

    def open_settings(self) -> None:
        def changed() -> None:
            self.act_line_numbers.setChecked(self.settings.line_numbers)
            self.apply_theme()
            self._save_settings()

        SettingsDialog(self.settings, changed, self.choose_vault, self,
                       avatar=(self.choose_avatar, self.remove_avatar, lambda: avatar_path(self.paths.config) is not None)).exec_()

    def _js_command(self, name: str) -> None:
        if name.startswith("zoomed:"):
            self.statusBar().showMessage(f"Zoom {name.split(':', 1)[1]} %  (Ctrl+0 resets)", 3000)
            return
        if name.startswith("pages:"):
            n = int(name.split(":", 1)[1] or 0)
            self.status_pages.setText(f"{n} page{'s' if n != 1 else ''}" if n else "")
            return
        handlers = {
            "tidy": self.tidy_note,
            "template": self.insert_template,
            "toggle-source": self.toggle_source,
            "toggle-files": self.toggle_files,
            "toggle-side": self.toggle_side,
            "palette": self.command_palette,
            "outline": self.show_outline,
            "search": lambda: self.show_search(),
        }
        if name in handlers:
            handlers[name]()

    # == left and right panes ====================================================================

    def toggle_files(self) -> None:
        """Ctrl+B: show the files; again hides them (from search it goes back to the files)."""
        if self.left.isHidden():
            self.lists.setCurrentWidget(self.files)
            self.left.show()
        elif self.lists.currentWidget() is not self.files:
            self.lists.setCurrentWidget(self.files)
        else:
            self.left.hide()
        self._sync_sidebar_button()

    def show_search(self, text: str | None = None) -> None:
        self.lists.setCurrentWidget(self.search_panel)
        self.left.show()
        self._sync_sidebar_button()
        self.search_panel.focus(text)

    def search_tag(self, tag: str) -> None:
        self.show_search("#" + tag)

    def _search(self, query: str) -> list:
        if not self.index:
            return []
        self._flush_quiet()
        return self.index.search(query)

    def _refresh_search(self) -> None:
        """Run the shown search again (notes were moved, renamed or deleted)."""
        if not self.left.isHidden() and self.lists.currentWidget() is self.search_panel and self.search_panel.input.text():
            self.search_panel.run()

    def toggle_side(self) -> None:
        self.side.setVisible(self.side.isHidden())
        if not self.side.isHidden():
            if self.inner.sizes()[1] < 120:
                total = sum(self.inner.sizes())
                self.inner.setSizes([max(300, total - 260), 260])
            self._refresh_side()

    def show_outline(self) -> None:
        if self.side.isHidden():
            self.toggle_side()
        self.side.show_tab("outline")

    def _refresh_side(self) -> None:
        if self.side.isHidden():
            return
        rel = self._current_rel()
        tab = self.side.tab
        if tab == "outline":
            if rel:
                self.editor.call("outline", rel, callback=lambda r: self.side.set_outline(r or []))
            else:
                self.side.set_outline([])
        elif tab == "backlinks":
            self.side.set_backlinks(self.index.backlinks(rel) if (rel and self.index) else [], rel)
        else:
            self.side.set_tags(self.index.tags() if self.index else {})

    def _open_at(self, rel: str, line: int, term: str = "") -> None:
        """Open a note from search or backlinks and put the caret on the matching line."""
        def go(pane: Pane) -> None:
            if line >= 0:
                pane.editor.call("gotoLine", line + 1, term)

        pane = self.pane
        other = self._other(pane)
        if other is not None and rel in other.rels() and rel not in pane.rels():
            pane = other
        self.open_note(rel, pane=pane, then=go)

    # == vault ===================================================================================

    def choose_vault(self) -> None:
        start = self.settings.last_vault or str(Path.home())
        path = QFileDialog.getExistingDirectory(self, "Open a folder as the vault", start)
        if path:
            self.open_vault(Path(path))

    def open_vault(self, root: Path) -> None:
        try:
            vault = Vault(root)
        except VaultError as e:
            QMessageBox.warning(self, "Open vault", str(e))
            return
        self._close_vault()
        vdir = self.paths.vault_dir(vault.root)
        self.vault = vault
        self.history = History(vdir / "history.sqlite")
        self.store = NoteStore(vault, self.history, Recovery(vdir / "recovery"))
        self.index = VaultIndex(vault)
        self.view_state = ViewState(vdir / "view.json")
        self.model.set_pinned({str(vault.root / p) for p in self.view_state.pinned})
        scheme.set_vault(vault.root)
        self.session_file = vdir / "session.json"
        self.model.set_root(str(vault.root))
        self.tree.setRootIndex(self.model.index_of(str(vault.root)))
        self.watcher = VaultWatcher(str(vault.root), self)
        self.watcher.changed.connect(self._on_disk_change)
        self.settings.remember_vault(vault.root)
        self._save_settings()
        self.setWindowTitle(f"{vault.root.name} — paper-kite")
        self.vault_name.setText(vault.root.name)
        self._update_avatar()
        self.vault_name.setToolTip(str(vault.root))
        log.info("opened vault %s", vault.root)

        session = Session.load(self.session_file)
        first = self.panes[0]
        for rel in session.tabs:
            if self.vault.abs(rel).is_file():
                self.open_note(rel, activate=False, pane=first)
        if session.active in first.rels():
            first.tabs.setCurrentIndex(first.index_of(session.active))
        rels = [r for r in session.split_tabs if self.vault.abs(r).is_file()]
        if rels:
            self.open_split(with_current=False)
            for rel in rels:
                self.open_note(rel, activate=False, pane=self.panes[1])
            if session.split_active in self.panes[1].rels():
                self.panes[1].tabs.setCurrentIndex(self.panes[1].index_of(session.split_active))
        self._set_active(first)
        self._show_placeholders()
        self._refresh_current()
        QTimer.singleShot(0, self._offer_recovery)

    def _close_vault(self) -> None:
        if self.vault is None:
            return
        self._flush_sync()
        self._save_session()
        for p in self.panes:
            while p.tabs.count():
                p.editor.close_doc(p.tabs.tabData(0))
                p.tabs.removeTab(0)
        if self._split_on():
            self.panes[1].hide()
        if self.watcher:
            self.watcher.stop()
        if self.history:
            self.history.close()
        self.vault = self.store = self.history = self.watcher = self.index = self.view_state = None
        scheme.set_vault(None)
        self.problems.clear()

    def _offer_recovery(self) -> None:
        if not self.store:
            return
        entries = self.store.recovery.entries()
        open_rels = set(self._tab_rels())
        entries = [e for e in entries if e.rel not in open_rels or self.problems.get(e.rel) is None]
        if not entries:
            return
        dlg = RecoveryDialog(entries, self)
        dlg.exec_()
        if dlg.choice == RecoveryDialog.LATER:
            return
        for e in entries:
            if dlg.choice == RecoveryDialog.RESTORE:
                rel = self._restore_entry(e)
                if rel:
                    self.open_note(rel)
            self.store.recovery.discard(e)

    def _restore_entry(self, entry) -> str | None:
        stamp = time.strftime("%Y-%m-%d %H%M", time.localtime(entry.ts))
        p = PurePosixPath(entry.rel)
        folder = str(p.parent) if str(p.parent) != "." else ""
        try:
            if not self.vault.abs(folder).is_dir():
                folder = ""
            target = unique_path(self.vault.abs(folder) / f"{p.stem} (recovered {stamp}){p.suffix or '.md'}")
            return self.vault.create_note(self.vault.rel(target), entry.text)
        except (OSError, VaultError) as e:
            log.error("restore failed for %s: %s", entry.rel, e)
            QMessageBox.warning(self, "Recovered text", f"Could not restore {entry.rel}: {e}")
            return None

    # == tabs ====================================================================================

    def _tab_rels(self) -> list[str]:
        out: list[str] = []
        for p in self._visible_panes():
            out += [r for r in p.rels() if r not in out]
        return out

    def open_note(self, rel: str, activate: bool = True, pane: Pane | None = None, then=None) -> None:
        """Open a note in a pane (the active one by default). `then(pane)` runs once it is shown."""
        if not self.store:
            return
        pane = pane or self.pane
        i = pane.index_of(rel)
        if i >= 0:
            if activate:
                pane.tabs.setCurrentIndex(i)
                self._set_active(pane)
            if then:
                then(pane)
            return
        other = self._other(pane)
        if other is not None and other.index_of(rel) >= 0 and rel in self.store.open_notes:
            # open on both sides: start from the other side's text, then keep them in step
            note = self.store.open_notes[rel]

            def got(text) -> None:
                if pane.index_of(rel) < 0 and rel in self.store.open_notes:
                    self._add_tab(pane, rel, text if isinstance(text, str) else note.saved_text,
                                  note.readonly, activate, then)

            other.editor.call("getText", rel, callback=got)
            return
        try:
            note = self.store.open(rel)
        except (OSError, VaultError) as e:
            QMessageBox.warning(self, "Open note", f"Could not open {rel}:\n{e}")
            return
        if note.readonly:
            self.problems[rel] = "readonly"
        self._add_tab(pane, rel, note.saved_text, note.readonly, activate, then)

    def _add_tab(self, pane: Pane, rel: str, text: str, readonly: bool, activate: bool, then=None) -> None:
        background = not activate and pane.tabs.count() > 0
        pane.editor.call("open", rel, text, readonly, background)
        if self.view_state:
            pane.editor.call("setAlign", rel, self.view_state.alignment(rel))
        idx = pane.add_tab(rel)
        self._tab_color(rel, text)
        if activate or pane.tabs.count() == 1:
            if pane.tabs.currentIndex() == idx:
                self._tab_changed(pane, idx)
            else:
                pane.tabs.setCurrentIndex(idx)
            if activate:
                self._set_active(pane)
        self._update_shared()
        self._save_session()
        self._show_placeholder(pane)
        if then:
            then(pane)

    def _update_shared(self) -> None:
        """Tell each side which of its notes are open on the other side too."""
        if len(self.panes) < 2:
            return
        both = set(self.panes[0].rels()) & set(self.panes[1].rels()) if self._split_on() else set()
        for p in self.panes:
            for rel in p.rels():
                p.editor.call("setShared", rel, rel in both)

    def _on_relay(self, src: Pane, rel: str, changes: str) -> None:
        for p in self._panes_with(rel):
            if p is src:
                continue

            def done(r, p=p) -> None:
                if r == "resync":  # the two sides drifted apart: copy the whole text over
                    src.editor.call("getText", rel, callback=lambda t: isinstance(t, str) and p.editor.call("setText", rel, t))

            p.editor.call("applyRemote", rel, changes, callback=done)

    def _tab_changed(self, pane: Pane, index: int) -> None:
        rel = pane.tabs.tabData(index) if index >= 0 else None
        if rel:
            pane.editor.show_doc(rel)
        if pane is self.pane:
            self._refresh_current()
        self._update_banner(pane)
        self._show_placeholder(pane)
        pane.sync_close_buttons()
        self._save_session()

    def _refresh_current(self) -> None:
        rel = self._current_rel()
        if rel:
            self._select_in_tree(rel)
            self._update_status(rel)
            self.editor.call("getText", rel, callback=lambda t, r=rel: self._show_words(r, t))
        else:
            self.status_path.setText("")
            self.status_words.setText("")
            self.status_state.setText("")
        self._refresh_side()

    def _cycle_tab(self, step: int) -> None:
        n = self.tabs.count()
        if n > 1:
            self.tabs.setCurrentIndex((self.tabs.currentIndex() + step) % n)

    def close_tab(self, index: int, pane: Pane | None = None) -> None:
        pane = pane or self.pane
        if index < 0 or index >= pane.tabs.count():
            return
        rel = pane.tabs.tabData(index)

        def done(pending: dict) -> None:
            self._save_texts(pending)
            i = pane.index_of(rel)
            if i < 0:
                return
            pane.editor.close_doc(rel)
            pane.tabs.removeTab(i)
            if not self._panes_with(rel):
                if self.problems.get(rel) in ("conflict", "missing"):
                    self.status_state.setText("Unsaved text kept in recovery")
                if self.store:
                    self.store.close(rel)
                self.problems.pop(rel, None)
            self._update_shared()
            self._save_session()
            self._show_placeholder(pane)
            if pane is self.pane:
                self._refresh_current()

        pane.editor.flush_all(done)

    def close_other_tabs(self, pane: Pane, keep: str) -> None:
        for rel in [r for r in pane.rels() if r != keep]:
            self.close_tab(pane.index_of(rel), pane)

    def _show_placeholders(self) -> None:
        for p in self.panes:
            self._show_placeholder(p)

    def _show_placeholder(self, pane: Pane) -> None:
        if self.vault is None:
            pane.show_placeholder("Open a folder of notes with the library button on the left.")
        elif pane.tabs.count() == 0:
            pane.show_placeholder("Pick a note on the left, press Ctrl+O to find one,\nor Ctrl+N to create one.")
        else:
            pane.show_placeholder(None)
        first = self.panes[0]
        first.split_btn.setVisible(self._split_on() or first.tabs.count() > 0)
        first.split_btn.setToolTip("Close split view" if self._split_on() else "Split view")

    def _tab_menu(self, pane: Pane, pos) -> None:
        i = pane.tabs.tabAt(pos)
        if i < 0:
            return
        rel = pane.tabs.tabData(i)
        m = QMenu(self)
        m.addAction(icons.icon("close"), "Close", lambda: self.close_tab(pane.index_of(rel), pane))
        if pane.tabs.count() > 1:
            m.addAction("Close others", lambda: self.close_other_tabs(pane, rel))
        m.addSeparator()
        m.addAction(icons.icon("split"), "Open on the other side", lambda: self.open_on_other_side(rel, pane))
        m.addAction(icons.icon("history"), "Version history…", lambda: self.show_history(rel, pane))
        m.addAction("Copy path", lambda: QGuiApplication.clipboard().setText(rel))
        m.exec_(pane.tabs.mapToGlobal(pos))

    def _more_menu(self, pane: Pane) -> None:
        self._set_active(pane)
        rel = pane.current()
        m = QMenu(self)
        if rel:
            m.addAction(icons.icon("history"), "Version history…", lambda: self.show_history(rel, pane))
            m.addSeparator()
            m.addAction(icons.icon("html"), "Export as HTML…", lambda: self.export("html", pane))
            m.addAction(icons.icon("pdf"), "Export as PDF…", lambda: self.export("pdf", pane))
            m.addAction(icons.icon("markdown"), "Export as Markdown…", lambda: self.export("md", pane))
            m.addAction(icons.icon("print"), "Print…", lambda: self.export("print", pane))
            m.addSeparator()
            pv = m.addMenu(icons.icon("print"), "Page view")
            for mode, label in (("off", "Off"), ("lines", "Page lines"), ("pages", "Real pages")):
                a = pv.addAction(label, lambda x=mode: self.set_page_view(x))
                a.setCheckable(True)
                a.setChecked(self.settings.page_view == mode)
            col = m.addMenu(icons.icon("palette"), "Note colour")
            for c in ("",) + NOTE_COLORS:
                col.addAction(icons.icon("note", color=COLORS[c]) if c else icons.icon("note", role="muted"),
                              c.capitalize() if c else "None", lambda x=c: self.set_note_color(x, pane))
            al = m.addMenu(icons.icon("align-left"), "Align note")
            for a in ("left", "center", "right", "justify"):
                al.addAction(icons.icon("align-" + a), a.capitalize(), lambda x=a: pane.editor.call("alignNote", x))
            m.addAction(icons.icon("tidy"), "Tidy note\tShift+Alt+F", self.tidy_note)
            m.addAction(icons.icon("note"), "Insert template…", self.insert_template)
            m.addSeparator()
        m.addAction(icons.icon("untrash"), "Open trash…", self.open_trash)
        m.addAction(icons.icon("image"), "Gallery…", self.open_gallery)
        m.addAction(self.act_line_numbers)
        b = pane.more_btn
        m.exec_(b.mapToGlobal(b.rect().bottomLeft()))

    # == split view ==============================================================================

    def toggle_split(self) -> None:
        if self._split_on():
            self.close_split()
        else:
            self.open_split()

    def _split_clicked(self, pane: Pane) -> None:
        if pane is self.panes[0]:
            self.toggle_split()
        else:
            self.close_split()

    def open_split(self, with_current: bool = True) -> None:
        if len(self.panes) == 1:
            self._make_pane()
        right = self.panes[1]
        right.show()
        total = sum(self.center.sizes()) or 900
        self.center.setSizes([total // 2, total - total // 2])
        rel = self.panes[0].current() if with_current else None
        if rel:
            self.open_note(rel, pane=right)
        self._show_placeholders()
        self._set_active(right if with_current else self.pane)
        self._save_session()

    def close_split(self) -> None:
        if not self._split_on():
            return
        right = self.panes[1]

        def done(pending: dict) -> None:
            self._save_texts(pending)
            right.hide()  # hidden first: closing its tabs then counts only the left side
            for rel in right.rels():
                right.editor.close_doc(rel)
                if not self._panes_with(rel) and self.store:
                    self.store.close(rel)
                    self.problems.pop(rel, None)
            while right.tabs.count():
                right.tabs.removeTab(0)
            self._update_shared()
            self._set_active(self.panes[0])
            self._show_placeholders()
            self._save_session()

        right.editor.flush_all(done)

    def open_on_other_side(self, rel: str, pane: Pane | None = None) -> None:
        pane = pane or self.pane
        if not self._split_on():
            self.open_split(with_current=False)
        other = self._other(pane) or self.panes[1]
        self.open_note(rel, pane=other)

    def _save_session(self) -> None:
        if not self.vault:
            return
        first = self.panes[0]
        s = Session(tabs=first.rels(), active=first.current() or "")
        if self._split_on():
            s.split_tabs = self.panes[1].rels()
            s.split_active = self.panes[1].current() or ""
        s.save(self.session_file)

    # == saving ==================================================================================

    def _on_doc_changed(self, rel: str, text: str) -> None:
        self._save_texts({rel: text})

    def _save_texts(self, texts: dict) -> None:
        for rel, text in (texts or {}).items():
            if not self.store or rel not in self.store.open_notes:
                continue
            try:
                result = self.store.save(rel, text)
            except OSError as e:
                log.error("save failed for %s: %s", rel, e)
                self.store.recovery.write(rel, text, reason=f"disk error: {e}")
                self.status_state.setText(f"Could not save: {e.strerror or e}")
                continue
            if result == SaveResult.SAVED:
                self.last_saved[rel] = time.time()
                if self.index:
                    self.index.update(rel, text)
                self._tab_color(rel, text)
                for p in self._visible_panes():
                    p.editor.call("dropEmbeds")
                if self.problems.get(rel) not in ("readonly",):
                    self.problems.pop(rel, None)
            elif result in (SaveResult.CONFLICT, SaveResult.MISSING):
                self.problems[rel] = "conflict" if result == SaveResult.CONFLICT else "missing"
                log.warning("save refused for %s: %s", rel, result)
            if rel == self._current_rel():
                self._show_words(rel, text)
                self._update_status(rel)
                if not self.side.isHidden() and self.side.tab == "outline":
                    self._side_timer.start(300)
            for p in self._panes_with(rel):
                self._update_banner(p)

    def _flush_all(self, callback) -> None:
        """Collect unsent edits from every side, then call back with {rel: text}."""
        panes = list(self.panes)
        got: dict = {}

        def step(i: int) -> None:
            if i == len(panes):
                callback(got)
                return
            panes[i].editor.flush_all(lambda pending: (got.update(pending or {}), step(i + 1)))

        step(0)

    def _flush_quiet(self) -> None:
        """Save edits still waiting in the editors (before a search, so it sees them)."""
        self._flush_all(self._save_texts)

    def _flush_sync(self, timeout_ms: int = 3000) -> None:
        """Save every unsent edit before the vault closes or the app quits."""
        if not self.store:
            return
        for p in self.panes:
            if not p.editor.is_ready:
                continue
            loop = QEventLoop()
            got: dict = {}
            state = {"waiting": True}

            def done(pending: dict, got=got, loop=loop, state=state) -> None:
                if state["waiting"]:  # a reply after the timeout must not touch the finished loop
                    got.update(pending or {})
                    loop.quit()

            p.editor.flush_all(done)
            QTimer.singleShot(timeout_ms, loop.quit)
            loop.exec_()
            state["waiting"] = False
            self._save_texts(got)

    def _current_rel(self) -> str | None:
        return self.pane.current() if self.pane else None

    def _update_status(self, rel: str) -> None:
        self.status_path.setText(rel)
        p = self.problems.get(rel)
        if p == "readonly":
            self.status_state.setText("Read-only")
        elif p in ("conflict", "missing"):
            self.status_state.setText("Not saved")
        elif rel in self.last_saved:
            self.status_state.setText("Saved " + time.strftime("%H:%M:%S", time.localtime(self.last_saved[rel])))
        else:
            self.status_state.setText("Saved")

    def _show_words(self, rel: str, text) -> None:
        if rel == self._current_rel() and isinstance(text, str):
            n = len(text.split())
            self.status_words.setText(f"{n} word{'s' if n != 1 else ''}")

    # == outside changes and conflicts ===========================================================

    def _on_disk_change(self, abs_path: str) -> None:
        log.debug("disk change %s", abs_path)
        if not self.vault:
            return
        try:
            rel = self.vault.rel(abs_path)
        except ValueError:
            return
        self._check_note(rel)
        if not self.side.isHidden() and self.side.tab in ("backlinks", "tags"):
            self._side_timer.start(800)

    def _on_app_state(self, state) -> None:
        if state == Qt.ApplicationActive and self.store:
            for rel in self._tab_rels():
                self._check_note(rel)

    def _check_note(self, rel: str) -> None:
        store = self.store
        if not store or rel not in store.open_notes:
            return
        note = store.open_notes[rel]
        if note.conflict or rel in self._reloading or self.problems.get(rel) in ("conflict", "missing"):
            return
        if not store.vault.abs(rel).exists():
            return  # deleted outside: the next save reports it and keeps the text in recovery
        if not store.changed_on_disk(rel):
            return
        panes = self._panes_with(rel)
        if not panes:
            return
        try:
            disk_text = store.vault.abs(rel).read_bytes().decode("utf-8", errors="replace").replace("\r\n", "\n")
        except OSError:
            return
        if disk_text.startswith("﻿"):
            disk_text = disk_text[1:]

        self._reloading.add(rel)

        def done(result) -> None:
            self._reloading.discard(rel)
            if self._closing or self.store is not store or rel not in store.open_notes:
                return
            if result in ("ok", "same"):
                store.load_disk(rel)
                if self.index:
                    self.index.update(rel, disk_text)
                log.info("reloaded %s after an outside edit", rel)
                if rel == self._current_rel():
                    self.status_state.setText("Reloaded (changed outside paper-kite)")
            # "conflict": the editor had unsent edits; it sent them, and that save reports the conflict

        # the first side takes the change; a note open on both sides passes it on (relay)
        panes[0].editor.external_change(rel, disk_text, done)

    def _update_banner(self, pane: Pane | None = None) -> None:
        pane = pane or self.pane
        rel = pane.current()
        p = self.problems.get(rel) if rel else None
        if p == "conflict":
            pane.banner.show_message(
                "This note was changed outside paper-kite while you were editing it. Your text is "
                "safe in recovery and has not been written.",
                ("Keep my version", lambda: self._resolve(rel, mine=True)),
                ("Use the version on disk", lambda: self._resolve(rel, mine=False)),
            )
        elif p == "missing":
            pane.banner.show_message(
                "This note was deleted or moved outside paper-kite. Your text is kept in recovery.",
                ("Save it again here", lambda: self._resolve(rel, mine=True)),
                ("Close tab", lambda: self.close_tab(pane.index_of(rel), pane)),
            )
        elif p == "readonly":
            pane.banner.show_message(
                "This file is not valid UTF-8 text, so it opened read-only to avoid damaging it.")
        else:
            pane.banner.hide()

    def _resolve(self, rel: str, mine: bool) -> None:
        panes = self._panes_with(rel)
        if not panes:
            return

        def got(text) -> None:
            if not isinstance(text, str) or not self.store or rel not in self.store.open_notes:
                return
            try:
                if mine:
                    self.store.keep_mine(rel, text)
                    self.last_saved[rel] = time.time()
                else:
                    disk = self.store.load_disk(rel, text)
                    for p in self._panes_with(rel):
                        p.editor.call("setText", rel, disk, self.store.open_notes[rel].readonly)
            except OSError as e:
                QMessageBox.warning(self, "Save", f"Could not save {rel}:\n{e}")
                return
            self.problems.pop(rel, None)
            self._update_status(rel)
            for p in self._panes_with(rel):
                self._update_banner(p)

        panes[0].editor.call("getText", rel, callback=got)

    # == tree ====================================================================================

    def _index_rel(self, index: QModelIndex) -> str | None:
        if not self.vault or not index.isValid():
            return None
        try:
            return self.vault.rel(self.model.file_path(index))
        except ValueError:
            return None

    def _tree_clicked(self, index: QModelIndex, force: bool = False) -> None:
        mods = QApplication.keyboardModifiers()
        if not force and mods & (Qt.ControlModifier | Qt.ShiftModifier):
            return  # selecting several, not opening
        rel = self._index_rel(index)
        if rel and not self.model.is_dir(index) and is_note(rel):
            self.open_note(rel)

    def _select_in_tree(self, rel: str) -> None:
        if self.vault and len(self.tree.selected_rels()) <= 1:
            idx = self.model.index_of(str(self.vault.abs(rel)))
            if idx.isValid():
                self.tree.setCurrentIndex(idx)

    def _selected_rel(self) -> str | None:
        return self._index_rel(self.tree.currentIndex())

    def _target_folder(self, rel: str | None) -> str:
        if not rel or not self.vault:
            return ""
        if self.vault.abs(rel).is_dir():
            return rel
        parent = str(PurePosixPath(rel).parent)
        return "" if parent == "." else parent

    def _tree_menu(self, pos) -> None:
        if not self.vault:
            return
        index = self.tree.indexAt(pos)
        rel = self._index_rel(index)
        selected = self.tree.selected_rels()
        m = QMenu(self)
        if rel and rel in selected and len(selected) > 1:
            m.addAction(icons.icon("trash"), f"Move {len(selected)} items to trash\tDel",
                        lambda: self.delete_many(selected))
            m.exec_(self.tree.viewport().mapToGlobal(pos))
            return
        folder = self._target_folder(rel)
        m.addAction(icons.icon("new-note"), "New note", lambda: self.new_note(folder))
        m.addAction(icons.icon("new-folder"), "New folder", lambda: self.new_folder(folder))
        if rel:
            m.addSeparator()
            if is_note(rel) and not self.vault.abs(rel).is_dir():
                m.addAction(icons.icon("split"), "Open on the other side", lambda: self.open_on_other_side(rel))
                m.addAction(icons.icon("history"), "Version history…", lambda: self.show_history(rel))
            if self.vault.abs(rel).is_dir() and self.view_state:
                look = self.view_state.look(rel)
                col = m.addMenu(icons.icon("palette"), "Folder colour")
                for c in ("",) + FOLDER_COLORS:
                    act = col.addAction(icons.icon("folder", color=COLORS[c]) if c else icons.icon("folder", role="muted"),
                                        c.capitalize() if c else "None", lambda x=c: self._set_folder_look(rel, color=x))
                    act.setCheckable(True)
                    act.setChecked(look.get("color", "") == c)
                ic = m.addMenu(icons.icon(look.get("icon", "folder")), "Folder icon")
                for name in FOLDER_ICONS:
                    ic.addAction(icons.icon(name), name.replace("-", " ").capitalize(), lambda x=name: self._set_folder_look(rel, icon=x))
                pinned = rel in self.view_state.pinned
                m.addAction(icons.icon("pin"), "Unpin from top" if pinned else "Pin to top", lambda: self._toggle_pin(rel))
                m.addSeparator()
            m.addAction(icons.icon("rename"), "Rename…\tF2", lambda: self.rename(rel))
            m.addAction(icons.icon("trash"), "Move to trash\tDel", lambda: self.delete(rel))
        m.exec_(self.tree.viewport().mapToGlobal(pos))

    def _rename_selected(self) -> None:
        rel = self._selected_rel()
        if rel:
            self.rename(rel)

    def _delete_selected(self) -> None:
        rels = self.tree.selected_rels()
        if len(rels) > 1:
            self.delete_many(rels)
        elif rels:
            self.delete(rels[0])
        else:
            rel = self._selected_rel()
            if rel:
                self.delete(rel)

    # == file actions ============================================================================

    def new_note(self, folder: str | None = None) -> None:
        if not self.vault:
            self.choose_vault()
            return
        if folder is None:
            folder = self._target_folder(self._selected_rel())
        name = ask_text(self, "New note", f"Name of the new note in /{folder}:", "Untitled.md")
        if name is None:
            return
        try:
            rel = self.vault.new_note(folder, name)
        except (OSError, VaultError) as e:
            QMessageBox.warning(self, "New note", str(e))
            return
        self.open_note(rel)

    def new_folder(self, parent: str | None = None) -> None:
        if not self.vault:
            return
        if parent is None:
            parent = self._target_folder(self._selected_rel())
        name = ask_text(self, "New folder", f"Name of the new folder in /{parent}:", "New folder", select_stem=False)
        if name is None:
            return
        try:
            self.vault.new_folder(parent, name)
        except (OSError, VaultError) as e:
            QMessageBox.warning(self, "New folder", str(e))

    def rename(self, rel: str) -> None:
        if not self.vault or not self.store:
            return
        old_name = PurePosixPath(rel).name
        is_file = self.vault.abs(rel).is_file()
        name = ask_text(self, "Rename", f"New name for {old_name}:", old_name, select_stem=is_file)
        if name is None or name == old_name:
            return
        try:
            clean = clean_name(name, note=is_file and is_note(old_name))
        except VaultError as e:
            QMessageBox.warning(self, "Rename", str(e))
            return
        parent = self._target_folder(rel) if is_file else str(PurePosixPath(rel).parent)
        parent = "" if parent == "." else parent
        new = f"{parent}/{clean}" if parent else clean
        self._relocate([(rel, new)], lambda old: self.vault.rename(old, name), "Renamed")

    def move_items(self, rels: list, folder: str) -> None:
        """Drag and drop in the tree: move notes and folders into `folder`; links follow."""
        if not self.vault or not rels:
            return
        pairs = [(r, (f"{folder}/" if folder else "") + r.rsplit("/", 1)[-1]) for r in rels]
        self._relocate(pairs, lambda old: self.vault.move(old, folder), "Moved")

    def _read_disk(self, rel: str) -> str | None:
        try:
            text = read_note(self.vault.abs(rel))[0].replace("\r\n", "\n")
        except (OSError, VaultError):
            return None
        return text[1:] if text.startswith("﻿") else text

    def _relocate(self, pairs: list, do, verb: str) -> None:
        """Rename or move items, then rewrite the links that pointed at them (rename-safe links).

        Links are planned against the layout before each move, so every edit happens after the
        editors have saved what they hold."""

        def go(pending: dict) -> None:
            self._save_texts(pending)
            moved, updated, skipped, last = 0, 0, 0, ""
            for old, new in pairs:
                try:
                    moves = {f: new + f[len(old):] for f in self.vault.files_under(old)}
                    plan = rewrite_for_moves(self.vault.notes(), moves, self._read_disk,
                                             lambda r: self.vault.abs(r).exists())
                    actual = do(old)
                except (OSError, VaultError) as e:
                    QMessageBox.warning(self, verb, f"{old}: {e}")
                    continue
                if actual == old:
                    continue
                if actual != new:  # e.g. the file system changed the name: re-key the plan
                    plan = {(actual + k[len(new):] if (k == new or k.startswith(new + "/")) else k): v
                            for k, v in plan.items()}
                self._follow_move(old, actual)
                u, s = self._write_rewrites(plan)
                moved, updated, skipped, last = moved + 1, updated + u, skipped + s, actual
            if not moved:
                return
            msg = f"{verb} {last}" if moved == 1 else f"{verb} {moved} items"
            if updated:
                msg += f"; links updated in {updated} note{'s' if updated != 1 else ''}"
            if skipped:
                msg += f"; {skipped} note{'s' if skipped != 1 else ''} not updated (changed outside)"
            self.statusBar().showMessage(msg, 8000)
            self._refresh_current()
            self._refresh_search()

        self._flush_all(go)

    def _follow_move(self, old: str, new: str) -> None:
        self.store.renamed(old, new)
        if self.view_state:
            self.view_state.renamed(old, new)
            self.model.set_pinned({str(self.vault.root / p) for p in self.view_state.pinned})
        for p in self.panes:
            for t in p.rels():
                if t == old or t.startswith(old + "/"):
                    nt = new + t[len(old):]
                    p.editor.rename_doc(t, nt)
                    p.retitle(t, nt)
        for d in (self.problems, self.last_saved):
            for t in [k for k in d if k == old or k.startswith(old + "/")]:
                d[new + t[len(old):]] = d.pop(t)
        self._update_shared()
        self._save_session()

    def _write_rewrites(self, plan: dict) -> tuple[int, int]:
        updated = skipped = 0
        for rel, text in plan.items():
            try:
                ok = self.store.rewrite(rel, text)
            except (OSError, VaultError) as e:
                log.error("link update failed for %s: %s", rel, e)
                ok = False
            if not ok:
                skipped += 1
                continue
            updated += 1
            if self.index:
                self.index.update(rel, text)
            panes = self._panes_with(rel)
            if panes:  # one side is enough: a note open on both sides passes the change on
                panes[0].editor.call("applyText", rel, text)
        return updated, skipped

    def delete(self, rel: str) -> None:
        if not self.vault:
            return
        if self.vault.abs(rel).is_dir():
            r = QMessageBox.question(self, "Move to trash",
                                     f"Move the folder “{rel}” and everything in it to the trash?\n"
                                     f"You can restore it with Open trash.")
            if r != QMessageBox.Yes:
                return
        self._trash([rel])

    def delete_many(self, rels: list) -> None:
        if not self.vault or not rels:
            return
        r = QMessageBox.question(self, "Move to trash", f"Move {len(rels)} items to the trash?\n"
                                                         "You can restore them with Open trash.")
        if r == QMessageBox.Yes:
            self._trash(rels)

    def _trash(self, rels: list) -> None:
        def go(pending: dict) -> None:
            self._save_texts(pending)
            where = ""
            for rel in rels:
                for p in self.panes:
                    for t in p.rels():
                        if t == rel or t.startswith(rel + "/"):
                            p.editor.close_doc(t)
                            p.tabs.removeTab(p.index_of(t))
                            self.store.close(t)
                            self.problems.pop(t, None)
                if self.view_state:
                    self.view_state.removed(rel)
                try:
                    where = move_to_trash(self.vault, rel)
                except (OSError, VaultError) as e:
                    QMessageBox.warning(self, "Move to trash", str(e))
            if where:
                self.statusBar().showMessage(f"Moved to {where}" if len(rels) == 1 else f"Moved {len(rels)} items to the trash", 6000)
            self._update_shared()
            self._save_session()
            self._show_placeholders()
            self._refresh_current()
            self._refresh_search()

        self._flush_all(go)

    def open_trash(self) -> None:
        if not self.vault:
            return
        dlg = TrashDialog(list_trash(self.vault), self)
        if not dlg.exec_() or not dlg.chosen:
            return
        done, back = 0, ""
        for item in dlg.chosen:
            try:
                back = restore(self.vault, item)
                done += 1
            except (OSError, VaultError) as e:
                QMessageBox.warning(self, "Trash", str(e))
        if done:
            self.statusBar().showMessage(f"Restored {back}" if done == 1 else f"Restored {done} items", 6000)
            self._refresh_search()

    # == version history =========================================================================

    def show_history(self, rel: str | None = None, pane: Pane | None = None) -> None:
        pane = pane or self.pane
        rel = rel or pane.current()
        if not rel or not self.history or not self.store:
            return
        if rel not in pane.rels():
            others = self._panes_with(rel)
            if others:
                pane = others[0]
            else:
                self.open_note(rel, pane=pane, then=lambda p: self.show_history(rel, p))
                return

        def got(text) -> None:
            if not isinstance(text, str):
                return
            self._save_texts({rel: text})
            dlg = HistoryDialog(self.history, rel, text, self)
            if not dlg.exec_() or dlg.chosen is None:
                return
            self.history.add(rel, text, pin=True)  # the text being replaced stays findable
            pane.editor.call("applyText", rel, dlg.chosen)  # an edit: saved as usual, Ctrl+Z undoes it
            self.statusBar().showMessage("Restored an earlier version (Ctrl+Z in the note undoes it)", 8000)

        pane.editor.call("getText", rel, callback=got)

    # == export and print ========================================================================

    def export(self, kind: str, pane: Pane | None = None) -> None:
        pane = pane or self.pane
        rel = pane.current()
        if not rel or not self.vault:
            return
        stem = PurePosixPath(rel).stem
        if kind == "print":
            self.export_to("print", rel, "", pane)
            return
        ext, label = {"html": (".html", "HTML (*.html)"), "pdf": (".pdf", "PDF (*.pdf)"),
                      "md": (".md", "Markdown (*.md)")}[kind]
        start = str(Path(self._export_dir) / (stem + ext))
        path, _f = QFileDialog.getSaveFileName(self, f"Export {stem}", start, label)
        if not path:
            return
        if not path.lower().endswith(ext):
            path += ext
        self._export_dir = str(Path(path).parent)
        self.export_to(kind, rel, path, pane)

    def export_to(self, kind: str, rel: str, path: str, pane: Pane | None = None, done=None) -> None:
        """Write an export without asking for a file name (the menus ask first)."""
        pane = pane or (self._panes_with(rel) or [self.pane])[0]
        name = PurePosixPath(rel).stem

        def finish(ok: bool, msg: str = "") -> None:
            if ok:
                self.statusBar().showMessage(f"Exported {name} to {path}" if path else f"Printed {name}", 8000)
            else:
                QMessageBox.warning(self, "Export", msg or "The export failed.")
            if done:
                done(ok)

        if kind == "md":
            def got_text(text) -> None:
                if not isinstance(text, str):
                    return finish(False, "The note is not open.")
                self.index.refresh()
                try:
                    write_text(path, wikilinks_to_markdown(strip_comments(text), rel, self.index.resolver))
                except OSError as e:
                    return finish(False, f"Could not write {path}: {e}")
                finish(True)

            pane.editor.call("getText", rel, callback=got_text)
            return

        def rendered(r) -> None:
            if not isinstance(r, dict) or "html" not in r:
                return finish(False, "The note could not be rendered.")
            title = r.get("title") or name
            try:
                write_text(path, page_html(r["html"], title, bool(r.get("math")), standalone=True))
            except OSError as e:
                return finish(False, f"Could not write {path}: {e}")
            finish(True)

        def printed(doc) -> None:
            if not isinstance(doc, str):
                return finish(False, "The note could not be rendered.")
            if kind == "pdf":
                self.printer.pdf(doc, path, finish, self.settings.paper)
            else:
                self._print(doc, finish)

        def go() -> None:
            if kind == "html":
                pane.editor.call("renderHtml", rel, callback=rendered)
            else:
                pane.editor.call("printPage", rel, self.settings.paper, callback=printed)

        self._prepare_export(pane, rel, go)

    def _prepare_export(self, pane: Pane, rel: str, then, waited: int = 0) -> None:
        """Before an export: hand the editor the embedded notes, and let it draw every diagram."""
        def got_text(text) -> None:
            if isinstance(text, str) and waited == 0:
                pane.editor.call("setEmbeds", {t: self._embed_data(t, rel) for t in embed_targets(text)})

            def check(missing) -> None:
                if missing and waited < 15000:
                    QTimer.singleShot(250, lambda: self._prepare_export(pane, rel, then, waited + 250))
                else:
                    then()

            pane.editor.call("prepareDiagrams", rel, callback=check)

        pane.editor.call("getText", rel, callback=got_text)

    def _print(self, doc: str, finish) -> None:
        try:
            from PyQt5.QtPrintSupport import QPrintDialog, QPrinter
        except ImportError as e:
            finish(False, f"Printing is not available on this system ({e}). Export as PDF instead.")
            return
        printer = QPrinter(QPrinter.HighResolution)
        from PyQt5.QtGui import QPageLayout, QPageSize
        from PyQt5.QtCore import QMarginsF

        printer.setPageLayout(QPageLayout(QPageSize(QPageSize.Letter if self.settings.paper == "Letter" else QPageSize.A4),
                                          QPageLayout.Portrait, QMarginsF(0, 0, 0, 0)))
        dlg = QPrintDialog(printer, self)
        if dlg.exec_() != QPrintDialog.Accepted:
            return
        self.printer.print(doc, printer, finish)

    # == links and images ========================================================================

    def open_wikilink(self, target: str, from_rel: str, pane: Pane | None = None) -> None:
        if not self.vault or not target:
            return
        rel = self.vault.resolve_link(target, from_rel)
        if rel is None:
            try:
                rel = self.vault.create_note(self.vault.link_create_path(target))
            except (OSError, VaultError) as e:
                QMessageBox.warning(self, "Link", f"Could not create “{target}”:\n{e}")
                return
            self.statusBar().showMessage(f"Created {rel}", 5000)
        self.open_note(rel, pane=pane)

    def open_url(self, href: str) -> None:
        url = QUrl(href)
        if url.scheme().lower() not in SAFE_URL_SCHEMES:
            self.statusBar().showMessage(f"Not opened (unsupported link): {href}", 6000)
            return
        if not QDesktopServices.openUrl(url):
            QGuiApplication.clipboard().setText(href)
            self.statusBar().showMessage(f"No browser available; link copied: {href}", 8000)

    def _save_image(self, doc_id: str, data: bytes, name: str) -> str:
        if not self.vault:
            return ""
        try:
            path = save_image(self.vault, doc_id, data, name)
        except (OSError, VaultError) as e:
            self.statusBar().showMessage(f"Image not added: {e}", 8000)
            return ""
        self.statusBar().showMessage(f"Image saved in {path.split('/')[-2]}/", 5000)
        return path

    # == quick switcher and command palette ======================================================

    def quick_switcher(self) -> None:
        if not self.vault:
            self.choose_vault()
            return
        dlg = QuickSwitcher(self.vault.notes(), self)
        if dlg.exec_() and dlg.chosen:
            if dlg.other_side:
                self.open_on_other_side(dlg.chosen)
            else:
                self.open_note(dlg.chosen)

    def _commands(self) -> list:
        def keys(act: QAction) -> str:
            return act.shortcut().toString(QKeySequence.NativeText)

        names = ["switcher", "search", "new_note", "new_folder", "outline", "side", "files", "source",
                 "line_numbers", "split", "history", "export_html", "export_pdf", "export_md", "print",
                 "trash", "theme", "settings", "vault", "find", "close_tab", "tidy", "page_view", "template",
                 "new_template", "gallery", "zoom_in", "zoom_out", "zoom_reset"]
        out = []
        for n in names:
            act = getattr(self, f"act_{n}")
            label = act.text()
            if n == "side":
                label = "Show / hide side pane (outline, backlinks, tags)"
            out.append((label, keys(act), act.trigger))
        for mode, label in (("off", "Page view: off"), ("lines", "Page view: page lines"), ("pages", "Page view: real pages")):
            out.append((label, "", lambda x=mode: self.set_page_view(x)))
        if self._current_rel():
            for c in ("",) + NOTE_COLORS:
                out.append((f"Note colour: {c.capitalize() if c else 'none'}", "", lambda x=c: self.set_note_color(x)))
            for a in ("left", "center", "right", "justify"):
                out.append((f"Align note: {a}", "", lambda x=a: self.editor.call("alignNote", x)))
            out.append(("Add comment", "", lambda: self.editor.call("addComment")))
            out.append(("Page break", "Ctrl+Enter", lambda: self.editor.call("insert", "pagebreak")))
        out.append(("Show backlinks", "", lambda: (self.side.isHidden() and self.toggle_side(), self.side.show_tab("backlinks"))))
        out.append(("Show tags", "", lambda: (self.side.isHidden() and self.toggle_side(), self.side.show_tab("tags"))))
        if self._current_rel():
            for b in self.editor.blocks:
                out.append((f"Insert: {b['label']}", "", lambda i=b["id"]: self.editor.call("insert", i)))
        return out

    def command_palette(self) -> None:
        dlg = CommandPalette(self._commands(), self)
        if dlg.exec_() and dlg.chosen:
            QTimer.singleShot(0, dlg.chosen)

    # == Tier 3: page view, tidy, templates, colours, alignment, gallery, profile ================

    def _editor_options(self) -> dict:
        s = self.settings
        pv = None if s.page_view == "off" else {"style": s.page_view, "paper": s.paper}
        return {"smartPaste": s.smart_paste, "diagrams": s.diagrams, "pageView": pv}

    def set_page_view(self, mode: str) -> None:
        self.settings.page_view = mode
        for p in self.panes:
            p.editor.call("setOptions", self._editor_options())
        if mode == "off":
            self.status_pages.setText("")
        self._save_settings()

    def cycle_page_view(self) -> None:
        order = ("off", "lines", "pages")
        self.set_page_view(order[(order.index(self.settings.page_view) + 1) % 3])
        names = {"off": "Page view off", "lines": "Page view: page lines", "pages": "Page view: real pages"}
        self.statusBar().showMessage(names[self.settings.page_view], 4000)

    def _move_page(self, pane: Pane, rel: str, break_line: int, start: int, target: int) -> None:
        """A page line was dragged: move the page break (or add one for a page the layout made)."""
        if break_line == 0 and target > start:
            self.statusBar().showMessage("This page is already as full as it can be: drag it up, or add a page break below.", 6000)
            return

        def got(text) -> None:
            if not isinstance(text, str):
                return
            new = move_page_break(text, break_line or None, target)
            if new is None:
                self.statusBar().showMessage("A page cannot start there (inside a list, quote or code).", 6000)
                return
            pane.editor.call("applyText", rel, new)

        pane.editor.call("getText", rel, callback=got)

    def _with_text(self, change, rel: str | None = None, pane: Pane | None = None, done_msg: str = "") -> None:
        """Change the note's text through the editor (one edit, so Ctrl+Z undoes it)."""
        pane = pane or self.pane
        rel = rel or pane.current()
        if not rel:
            return

        def got(text) -> None:
            if not isinstance(text, str):
                return
            new = change(text)
            if new is None or new == text:
                if done_msg:
                    self.statusBar().showMessage("Nothing to change", 3000)
                return
            pane.editor.call("applyText", rel, new)
            if done_msg:
                self.statusBar().showMessage(done_msg, 4000)

        pane.editor.call("getText", rel, callback=got)

    def tidy_note(self) -> None:
        self._with_text(tidy, done_msg="Tidied the note (Ctrl+Z undoes it)")

    def set_note_color(self, color: str, pane: Pane | None = None) -> None:
        self._with_text(lambda t: with_color(t, color), pane=pane)

    def _tab_color(self, rel: str, text: str | None = None) -> None:
        if text is None:
            note = self.store.open_notes.get(rel) if self.store else None
            text = note.saved_text if note else ""
        color = COLORS.get(note_color(text))
        for p in self._visible_panes():
            i = p.index_of(rel)
            if i >= 0:
                p.tabs.setTabIcon(i, icons.icon("note", color=color) if color else icons.icon("note", role="muted"))

    def _align_changed(self, rel: str, data: str) -> None:
        if not self.view_state:
            return
        try:
            d = json.loads(data)
        except ValueError:
            return
        self.view_state.set_alignment(rel, d.get("note"), d.get("blocks") or {})

    def _smart_paste(self, html: str, text: str) -> str:
        md = smart_paste(html, text)
        return json.dumps({"md": md, "own": needs_own_lines(md)})

    def _embed_data(self, target: str, from_rel: str) -> dict | None:
        if not self.vault:
            return None
        name, _, heading = target.partition("#")
        rel = self.vault.resolve_link(name, from_rel)
        if rel is None or rel == from_rel:
            return None
        try:
            text = read_note(self.vault.abs(rel))[0].replace("\r\n", "\n")
        except OSError:
            return None
        if heading:
            part = section(text, heading)
            if part is None:
                return None
            text = part
        title = PurePosixPath(rel).stem + (f" › {heading}" if heading else "")
        return {"rel": rel, "title": title, "text": strip_comments(text)}

    def _embed_text(self, target: str, from_rel: str) -> str:
        d = self._embed_data(target, from_rel)
        return json.dumps(d) if d else ""

    def insert_template(self) -> None:
        if not self.vault or not self._current_rel():
            return
        names = list_templates(self.vault)
        if not names:
            self.statusBar().showMessage("No templates yet: make one with New template (command palette).", 6000)
            return
        rel = self._current_rel()

        def insert(t: str) -> None:
            try:
                text = read_note(self.vault.abs(t))[0].replace("\r\n", "\n")
            except OSError as e:
                QMessageBox.warning(self, "Template", str(e))
                return
            self.editor.call("insertText", render_template(text, PurePosixPath(rel).stem))

        dlg = CommandPalette([(PurePosixPath(t).stem, "", lambda t=t: insert(t)) for t in names], self)
        dlg.setWindowTitle("Insert template")
        dlg.input.setPlaceholderText("Type a template name…")
        if dlg.exec_() and dlg.chosen:
            dlg.chosen()

    def create_template(self) -> None:
        if not self.vault:
            return
        name = ask_text(self, "New template", "Name of the new template:", "Template.md")
        if name is None:
            return
        try:
            rel = new_template(self.vault, name)
        except (OSError, VaultError) as e:
            QMessageBox.warning(self, "New template", str(e))
            return
        self.open_note(rel)
        self.statusBar().showMessage("Templates live in .template/; {{date}}, {{time}} and {{title}} are filled in.", 8000)

    def open_gallery(self) -> None:
        if not self.vault or not self.index:
            return
        self._flush_quiet()
        notes = self.index.refresh()
        texts = {r: self.index.text(r) or "" for r in notes}

        def trash_image(rel: str) -> bool:
            try:
                move_to_trash(self.vault, rel)
            except (OSError, VaultError) as e:
                QMessageBox.warning(self, "Gallery", str(e))
                return False
            return True

        GalleryDialog(list_images(self.vault, texts), self.vault.root, self.open_note, trash_image, self).exec_()

    def _folder_look(self, abs_path: str) -> dict:
        if not self.vault or not self.view_state:
            return {}
        try:
            return self.view_state.look(self.vault.rel(abs_path))
        except ValueError:
            return {}

    def _set_folder_look(self, rel: str, color: str | None = None, icon: str | None = None) -> None:
        self.view_state.set_look(rel, color=color, icon=icon)
        self.model.fs.setIconProvider(IconProvider(self._folder_look))
        self.tree.viewport().update()

    def _toggle_pin(self, rel: str) -> None:
        self.view_state.toggle_pin(rel)
        self.model.set_pinned({str(self.vault.root / p) for p in self.view_state.pinned})

    def choose_avatar(self) -> None:
        path, _f = QFileDialog.getOpenFileName(self, "Profile picture", str(Path.home()),
                                               "Pictures (*.png *.jpg *.jpeg *.gif *.webp *.bmp)")
        if not path:
            return
        try:
            save_avatar(self.paths.config, Path(path).read_bytes())
        except (OSError, ValueError) as e:
            QMessageBox.warning(self, "Profile picture", str(e))
        self._update_avatar()

    def remove_avatar(self) -> None:
        remove_avatar(self.paths.config)
        self._update_avatar()

    def _update_avatar(self) -> None:
        """The profile card: the picture (round), else the initials, else a person icon."""
        from PyQt5.QtGui import QPainter, QPainterPath, QPixmap

        name = self.settings.profile_name
        card = self.profile
        card.name.setText(name or "Your profile")
        card.sub.setText(self.vault.root.name if self.vault else "No vault open")
        card.setToolTip("Settings, vault, theme")
        card.avatar.clear()
        pic = avatar_path(self.paths.config)
        if pic:
            src = QPixmap(str(pic))
            if not src.isNull():
                size = 60
                src = src.scaled(size, size, Qt.KeepAspectRatioByExpanding, Qt.SmoothTransformation)
                pm = QPixmap(size, size)
                pm.fill(Qt.transparent)
                p = QPainter(pm)
                p.setRenderHint(QPainter.Antialiasing)
                clip = QPainterPath()
                clip.addEllipse(0, 0, size, size)
                p.setClipPath(clip)
                p.drawPixmap((size - src.width()) // 2, (size - src.height()) // 2, src)
                p.end()
                pm.setDevicePixelRatio(2)
                card.avatar.setPixmap(pm)
                return
        if initials(name):
            card.avatar.setText(initials(name))
        else:
            card.avatar.setPixmap(icons.icon("user", role="muted").pixmap(16, 16))

    # == editor ready / settings / geometry ======================================================

    def _editor_ready(self, pane: Pane) -> None:
        s = self.settings
        pane.editor.set_theme(css_vars(s.theme, s.font_family, s.font_size), s.theme == "dark")
        pane.editor.set_live(s.live_preview)
        pane.editor.set_line_numbers(s.line_numbers)
        pane.editor.call("setOptions", self._editor_options())

    def _save_settings(self) -> None:
        try:
            self.settings.save(self.paths.settings_file)
        except OSError as e:
            log.error("could not save settings: %s", e)

    def _restore_geometry(self) -> None:
        w = self.settings.window or {}
        if w.get("geometry"):
            self.restoreGeometry(QByteArray.fromHex(w["geometry"].encode()))
        sizes = [int(x) for x in w.get("split", [])]
        if len(sizes) >= 2:
            self.split.setSizes(sizes[:2])
        if w.get("files") is False:
            self.left.hide()
        if w.get("side"):
            self.side.show_tab(w.get("side_tab", "outline"), emit=False)
            self.side.show()
            self.inner.setSizes([900, int(w.get("side_width", 260))])
        self._sync_sidebar_button()

    def _sync_sidebar_button(self) -> None:
        """The card's sidebar button shows whether the sidebar is open."""
        b = getattr(self.panes[0], "sidebar_btn", None) if self.panes else None
        if b is not None:
            hidden = self.left.isHidden()
            b.setProperty("iconName", "files")
            b.setToolTip("Show the sidebar (Ctrl+B)" if hidden else "Hide the sidebar (Ctrl+B)")

    def closeEvent(self, ev) -> None:  # noqa: N802 (Qt name)
        self._closing = True
        self._flush_sync()
        for p in self.panes:
            p.editor.shutdown()
        self._save_session()
        self.settings.window = {"geometry": bytes(self.saveGeometry().toHex()).decode(),
                                "split": self.split.sizes(), "files": not self.left.isHidden(),
                                "side_width": self.inner.sizes()[1] if not self.side.isHidden() else 260,
                                "side": not self.side.isHidden(), "side_tab": self.side.tab}
        self._save_settings()
        if self.watcher:
            self.watcher.stop()
        if self.history:
            self.history.close()
        self.vault = self.store = self.history = self.watcher = self.index = None
        log.info("closed")
        super().closeEvent(ev)
