"""Opt-in integration tests for the installed Qt engine and bundled JS."""

import json
import os
import re
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


@unittest.skipUnless(
    os.environ.get("PAPERKITE_GUI_TESTS") == "1", "Set PAPERKITE_GUI_TESTS=1 to run Qt"
)
class DesktopTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        global QApplication, Qt, QTest, QEventLoop, QTimer, QPoint, QMouseEvent, QEvent
        global Window, Workspace, QFileDialog, QPointF, QWheelEvent
        from PyQt5.QtCore import QEvent, QEventLoop, QPoint, QPointF, Qt, QTimer
        from PyQt5.QtGui import QMouseEvent, QWheelEvent
        from PyQt5.QtTest import QTest
        from PyQt5.QtWidgets import QApplication, QFileDialog

        from paperkite.desktop import Window
        from paperkite.workspace import Workspace

        cls.app = QApplication.instance() or QApplication(["paperkite-tests"])
        cls.app.setOrganizationName("Paper Kite Tests")
        cls.app.setApplicationName("Paper Kite Tests")
        cls.app.setQuitOnLastWindowClosed(False)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.vault = self.directory / "Notes"
        self.vault.mkdir()
        self.config = self.directory / "config"
        self.config.mkdir()
        # Autosave is off by default. Most tests watch the file for what they typed.
        self.autosave(True)
        self.errors = []

    def autosave(self, on):
        (self.config / "preferences.json").write_text(json.dumps({"autoSave": on} if on else {}))

    def start(self, only=None, ready=True):
        from paperkite.desktop import Page

        def record(_, level, message, line, source):
            if level == Page.ErrorMessageLevel:
                self.errors.append(f"{source} line {line} — {message}")

        capture = patch.object(Page, "javaScriptConsoleMessage", record)
        capture.start()
        self.addCleanup(capture.stop)
        self.addCleanup(self.assertFalse, self.errors)
        root = self.vault if only is None else only.parent
        window = self.window = Window(Workspace(root, self.config, only))
        window.resize(1350, 850)
        window.show()
        window.activateWindow()
        window.view.setFocus()

        def finish():
            window.allow_close = True
            window.close()
            window.deleteLater()
            QTest.qWait(40)

        self.addCleanup(finish)
        if not ready:
            return
        self.until(lambda: not window.allow_close)
        self.visible(".cm-content")

    def until(self, condition, timeout=5, what=None):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            QTest.qWait(30)
            if condition():
                return
        self.fail(f"Timed out waiting for {what or condition}. JS errors {self.errors}")

    def js(self, code):
        loop = QEventLoop()
        data = []

        def done(value):
            data.append(value)
            loop.quit()

        self.window.page.runJavaScript(code, done)
        timer = QTimer()
        timer.setSingleShot(True)
        timer.timeout.connect(loop.quit)
        timer.start(3000)
        loop.exec_()
        timer.stop()
        self.assertTrue(data, f"No JS result from {code}")
        return data[0]

    def visible(self, selector):
        self.until(
            lambda: self.js(
                f"!!document.querySelector({json.dumps(selector)})?.getBoundingClientRect().height"
            ),
            what=f"{selector} to be visible",
        )

    def point(self, selector):
        self.visible(selector)
        # A settings page can be taller than the inspector. Scroll its control
        # into the visible area before sending a real pointer event.
        self.js(f"""
          (() => {{
            const item = document.querySelector({json.dumps(selector)})
            if (!item.closest('.settings-page')) return
            const rect = item.getBoundingClientRect()
            if (rect.top < document.querySelector('.settings-bar').getBoundingClientRect().bottom ||
                rect.bottom > document.querySelector('#inspector-body').getBoundingClientRect().bottom)
              item.scrollIntoView({{block:'center'}})
          }})()
        """)
        rect = self.js(
            "(()=>{const r=document.querySelector("
            + json.dumps(selector)
            + ").getBoundingClientRect();return [r.left + r.width/2,r.top+r.height/2]})()"
        )
        return QPoint(int(rect[0]), int(rect[1]))

    def mouse(self, selector, modifier=None):
        QTest.mouseClick(
            self.window.view.focusProxy(),
            Qt.LeftButton,
            modifier or Qt.NoModifier,
            self.point(selector),
        )
        QTest.qWait(50)

    def hover(self, selector):
        QTest.mouseMove(self.window.view.focusProxy(), self.point(selector))
        QTest.qWait(150)

    def wheel(self, selector, notches, modifier=None):
        obj = self.window.view.focusProxy()
        pos = self.point(selector)
        for _ in range(abs(notches)):
            self.app.sendEvent(
                obj,
                QWheelEvent(
                    QPointF(pos),
                    QPointF(obj.mapToGlobal(pos)),
                    QPoint(),
                    QPoint(0, 120 if notches > 0 else -120),
                    Qt.NoButton,
                    modifier or Qt.NoModifier,
                    Qt.NoScrollPhase,
                    False,
                ),
            )
            QTest.qWait(60)
        QTest.qWait(150)

    def drag(self, selector, dx, dy):
        obj = self.window.view.focusProxy()
        origin = self.point(selector)
        dest = origin + QPoint(dx, dy)
        QTest.mousePress(obj, Qt.LeftButton, Qt.NoModifier, origin)
        QTest.qWait(35)
        self.app.sendEvent(
            obj,
            QMouseEvent(
                QEvent.MouseMove,
                dest,
                obj.mapToGlobal(dest),
                Qt.NoButton,
                Qt.LeftButton,
                Qt.NoModifier,
            ),
        )
        QTest.qWait(60)
        QTest.mouseRelease(obj, Qt.LeftButton, Qt.NoModifier, dest)
        QTest.qWait(60)

    def key(self, key, modifier=None):
        QTest.keyClick(self.window.view.focusProxy(), key, modifier or Qt.NoModifier)
        QTest.qWait(40)

    def type(self, text):
        QTest.keyClicks(self.window.view.focusProxy(), text)
        QTest.qWait(60)

    def create(self, name):
        self.mouse(".new-note")
        self.visible(".modal input")
        self.type(name)
        self.key(Qt.Key_Return)
        self.until(lambda: self.js("document.activeElement.classList.contains('cm-content')"))
        return self.vault / (name + ".md")

    def tree_options(self, path):
        row = f".tree-row[data-path='{path}']"
        self.visible(row)
        self.js(f"document.querySelector({json.dumps(row + ' .tree-item')}).focus()")
        self.mouse(row + " .tree-options")

    def test_browser_editor_start_create_autosave_and_switch(self):
        """Route fetch requests from the compiled browser UI through the HTTP handler."""
        from PyQt5.QtCore import QUrl
        from PyQt5.QtWebEngineWidgets import QWebEngineView

        if __package__:
            from .test_browser import Exchange
        else:
            from test_browser import Exchange

        exchange = Exchange(Workspace(self.vault, self.config))
        view = QWebEngineView()
        self.window = SimpleNamespace(view=view, page=view.page())
        self.addCleanup(QTest.qWait, 80)
        self.addCleanup(view.deleteLater)
        self.addCleanup(view.close)
        # Embed styles for the socket-free test. The normal page requests them by URL.
        page = exchange.send("/")[1].decode().replace('src="kite.svg"', "")
        page = re.sub(r"<link [^>]*>|<script [^>]*></script>", "", page)
        css = "".join(
            exchange.send("/" + name + ".css")[1].decode()
            for name in ("shell", "controls", "editor", "settings", "paper")
        )
        css = re.sub(r"@font-face\s*\{[^}]+\}", "", css)
        page = page.replace("</head>", f"<style>{css}</style></head>")
        loaded = []
        view.loadFinished.connect(loaded.append)
        view.resize(1280, 800)
        view.show()
        view.activateWindow()
        view.setHtml(page, QUrl(exchange.url))
        self.until(lambda: loaded)
        self.assertTrue(loaded[0])
        self.js("""
            window.pending = []
            const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'src')
            Object.defineProperty(HTMLImageElement.prototype,'src',{
                ...src, set(value) { if (value !== 'kite.svg') src.set.call(this,value) }
            })
            window.fetch = (url,opts) => new Promise(resolve => {
                pending.push({url,body:opts.body,headers:{...opts.headers,Origin:location.origin},resolve})
            })
        """)
        self.js(exchange.send("/editor.js")[1].decode())

        def process(condition):
            def step():
                item = self.js("pending[0] && JSON.stringify(pending[0])")
                if item:
                    data = json.loads(item)
                    status, reply = exchange.send(data["url"], data["body"], data["headers"])
                    self.assertEqual(status, 200, reply)
                    self.js(
                        "pending.shift().resolve({ok:true,status:200,json:async()=>("
                        + reply.decode()
                        + ")})"
                    )
                return condition()

            self.until(step)

        process(lambda: self.js("!!document.querySelector('.cm-content')"))
        self.assertFalse(self.js("location.hash"))
        self.mouse(".new-note")
        self.type("Browser note")
        self.key(Qt.Key_Return)
        process(lambda: self.js("document.activeElement.classList.contains('cm-content')"))
        self.type("Saved in the right folder")
        note = self.vault / "Browser note.md"
        process(lambda: note.is_file() and "Saved in the right folder" in note.read_text())
        self.js("""
            window.downloads = {}
            HTMLAnchorElement.prototype.click = function() {
              window.downloads[this.download] = this.href.startsWith('blob:')
            }
            window.print = () => {
              window.printed = document.querySelector('.print-sheets').textContent
            }
        """)
        for label, ext in (("Markdown", "md"), ("HTML", "html"), ("PDF", "pdf")):
            self.mouse(".export-tool")
            self.mouse(f"[aria-label='Export as {label}']")
            if ext == "pdf":
                self.until(lambda: self.js("window.printed?.includes('Saved in the right folder')"))
                self.assertFalse(self.js("!!document.querySelector('.print-sheets')"))
            else:
                self.until(lambda ext=ext: self.js(f"downloads['Browser note.{ext}']"))
        self.mouse(".show-settings")
        self.mouse(".settings-nav [aria-label=Appearance]")
        self.mouse("button.accent-option[aria-label='Cyan']")
        self.assertFalse(self.js("!!document.querySelector('.modal')"))
        self.assertEqual("#00ffff", self.js("document.documentElement.dataset.accent"))
        process(
            lambda: (
                self.js("!pending.length")
                and exchange.server.session.workspace.preferences.get("accentColor") == "#00ffff"
            )
        )
        other = self.directory / "Second folder"
        other.mkdir()
        (other / "Read me.md").write_text("# A second vault")
        self.key(Qt.Key_O, Qt.ControlModifier)
        self.visible(".modal input")
        self.type(str(other))
        self.key(Qt.Key_Return)
        process(lambda: self.js("document.querySelector('.md-h1')?.innerText === 'A second vault'"))
        self.assertEqual("#00ffff", self.js("document.documentElement.dataset.accent"))
        self.assertTrue(note.is_file())

    def test_sidebar_handles_settings_tab_and_file_menu(self):
        (self.vault / "Plan.md").write_text("# Plan")
        (self.vault / "Work").mkdir()
        self.start()
        self.assertTrue(
            self.js("""
            (() => {
              const rect = s => document.querySelector(s).getBoundingClientRect()
              const a = rect('#toggle-left'), b = rect('#toggle-right')
              return a.y === b.y && a.height === b.height && b.left > rect('#topbar').right
                && a.y === rect('.logo').y && a.y === rect('.export-tool').y - 1
            })()
        """)
        )
        for side, distance in (("left", -190), ("right", 190)):
            self.drag("#resize-" + side, distance, 0)
            self.visible(f"#toggle-{side}[aria-expanded=false] .i-panel-{side}-open")
            self.mouse("#toggle-" + side)
            self.visible(f"#toggle-{side}[aria-expanded=true] .i-panel-{side}-close")
        for selector in (".tree-row.current .tree-options", ".folder .tree-options"):
            self.js(f"document.querySelector('{selector}').click()")
            self.visible(".menu")
            box = "document.querySelector('.menu').getBoundingClientRect()"
            before = self.js(f"[{box}.x,{box}.y]")
            QTest.mouseMove(self.window.view.focusProxy(), self.point(".menu"))
            QTest.qWait(170)
            self.assertEqual(before, self.js(f"[{box}.x,{box}.y]"))
            self.assertGreater(before[0], 100)
            self.key(Qt.Key_Escape)
        self.mouse(".show-settings")
        self.mouse(".settings-nav [aria-label=Editor]")
        for panel in ("tags", "outline", "backlinks"):
            self.mouse(f"[data-panel={panel}]")
            self.visible(".settings-tab [aria-pressed=false]")
            self.assertTrue(self.js("""
                Array.from(document.querySelectorAll('#inspector-tabs .inspector-tab')).every(tab =>
                  getComputedStyle(tab.closest('.settings-tab') || tab).backgroundColor !== 'rgba(0, 0, 0, 0)' &&
                  tab.querySelector('.icon').getBoundingClientRect().width > 0 &&
                  (tab.querySelector('span').offsetWidth > 0) === (tab.getAttribute('aria-pressed') === 'true'))
            """))
        self.mouse("[data-panel=settings]")
        self.visible("[aria-label='Editor font']")
        self.mouse("[aria-label='Close settings']")
        self.visible("[data-panel=backlinks][aria-pressed=true]")
        self.assertFalse(self.js("!!document.querySelector('.settings-tab')"))

    def test_live_width_numbering_and_click_to_edit(self):
        note = self.vault / "Story.md"
        text = "# Story\n\n## A\n\n### B\n\n> Quote\n\n```js\nlet a = 1\n```\n\n## C\n\nEnd"
        note.write_text(text)
        self.start()
        self.mouse(".show-settings")
        self.mouse(".settings-nav [aria-label=Editor]")
        self.mouse(".setting-choices.width [data-value=full]")
        self.assertTrue(
            self.js("""
          document.querySelector('.cm-scroller').clientWidth -
            document.querySelector('.cm-content').offsetWidth <= 40
        """)
        )
        self.mouse("[aria-label='Numbered headings']")
        self.mouse("[data-panel=outline]")
        numbers = "Array.from(document.querySelectorAll('.heading-number'),n=>n.textContent.trim())"
        self.assertEqual(self.js(numbers), ["1", "1.1", "1.1.1", "1.2"])
        self.assertEqual(self.js("document.querySelector('.outline-entry').innerText"), "1 Story")
        html = self.export_note("HTML", "html").read_text()
        self.assertIn('<span class="heading-number">1.1.1 </span>B', html)
        self.assertEqual(note.read_text(), text)
        self.assertEqual(self.js("document.querySelector('#line-count').textContent"), "15 lines")
        self.mouse(".md-h2")
        self.visible(".md-h2 .md-syntax")
        self.assertFalse(self.js("!!document.querySelector('.md-h1 .md-syntax')"))
        self.mouse(".md-quote")
        self.visible(".md-quote .md-syntax")
        self.assertFalse(self.js("!!document.querySelector('.md-h2 .md-syntax')"))
        self.mouse(".md-code:not(.md-code-top):not(.md-code-bottom)")
        self.assertIn("```js", self.js("document.querySelector('.md-code-top').innerText"))
        self.assertEqual(note.read_text(), text)
        self.mouse(".md-h2")
        self.key(Qt.Key_Home)
        self.key(Qt.Key_Delete)
        self.until(lambda: self.js(numbers) == ["1", "2", "2.1.1", "2.2"])
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.assertEqual(self.js(numbers), ["1", "1.1", "1.1.1", "1.2"])
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.key(Qt.Key_Return)
        self.assertEqual(self.js("document.querySelector('#line-count').textContent"), "16 lines")
        self.mouse("#toolbar .insert")
        self.mouse(".menu [aria-label='Table']")
        self.until(lambda: self.js("document.querySelectorAll('.md-table').length") == 1)

    def test_copy_partial_table_into_prose(self):
        note = self.vault / "Data.md"
        note.write_text(
            "Intro\n\n| A | B | C |\n| --- | --- | --- |\n| x | y | z |\n| p | q | r |\n\nEnd"
        )
        self.start()
        for col, expected in ((1, [["y"], ["q"]]), (2, [["y", "z"], ["q", "r"]])):
            self.mouse("td[data-row='1'][data-col='1'] textarea")
            self.mouse(f"td[data-row='2'][data-col='{col}'] textarea", Qt.ShiftModifier)
            self.key(Qt.Key_C, Qt.ControlModifier)
            self.mouse(".cm-line")
            self.key(Qt.Key_End, Qt.ControlModifier)
            self.key(Qt.Key_V, Qt.ControlModifier)
            self.until(lambda: self.js("document.querySelectorAll('.md-table').length") == 2)
            self.assertEqual(
                self.js("document.querySelectorAll('.md-table')[1].grid.data.rows"), expected
            )
            self.key(Qt.Key_Z, Qt.ControlModifier)
            self.until(lambda: self.js("document.querySelectorAll('.md-table').length") == 1)

    def test_location_docks_dividers_and_closing_settings(self):
        for i in range(22):
            (self.vault / f"Folder {i:02}").mkdir()
        self.start()
        self.mouse(".new-note")
        self.type("Nested")
        self.mouse(".modal [aria-label=Location]")
        self.visible("[role=listbox]")
        self.assertTrue(
            self.js("""
            (() => {
              const box = document.querySelector('[aria-expanded=true].dropdown').getBoundingClientRect()
              const menu = document.querySelector('[role=listbox]').getBoundingClientRect()
              return Math.abs(menu.left - box.left) < 1 && Math.abs(menu.width-box.width) < 1
                && menu.top >= 0 && menu.bottom <= innerHeight
                && (menu.top >= box.bottom || menu.bottom <= box.top)
            })()
        """)
        )
        self.key(Qt.Key_End)
        self.key(Qt.Key_Return)
        self.assertEqual(self.js("document.querySelector('.modal .dropdown').value"), "Folder 21")
        self.mouse(".modal .primary")
        self.until(lambda: (self.vault / "Folder 21/Nested.md").is_file())
        self.mouse("[data-panel=backlinks]")
        self.mouse(".show-settings")
        self.mouse("[aria-label='Close settings']")
        self.visible("[data-panel=backlinks][aria-pressed=true]")
        self.assertFalse(self.js("!!document.querySelector('.settings-tab')"))
        self.mouse("[aria-label='Split editor']")
        self.visible(".split-rail")
        for separator, distance in (
            (".split-rail", -65),
            ("#resize-right", -32),
            ("#resize-left", 24),
        ):
            self.drag(separator, distance, 0)
            self.assertTrue(
                self.js("""
                (() => {
                  const rect = s => document.querySelector(s).getBoundingClientRect()
                  const split = rect('.split-rail')
                  return ['#resize-left','#resize-right'].every(s =>
                    rect(s).top === split.top && rect(s).bottom === split.bottom)
                    && Math.abs(rect('.pane').right - rect('.tab-group').right) < .1
                })()
            """),
                separator,
            )
        self.visible("#toolbar[data-side=top]")
        page_position = self.point(".page-tool")
        self.assertTrue(
            self.js("""
            (() => {
                const bar = document.querySelector('#toolbar')
                const rect = s => document.querySelector(s).getBoundingClientRect()
                return rect('.toolbar-grip').left === rect('#topbar').left
                    && rect('.toolbar-grip').width < rect('.toolbar-grip').height
                    && bar.offsetWidth === document.querySelector('#main').clientWidth
                    && bar.offsetHeight === parseInt(getComputedStyle(bar).getPropertyValue('--top'))
            })()
        """)
        )

        def dock_at(x, y):
            point = self.js(f"""
                (() => {{
                    const r = document.querySelector('#main').getBoundingClientRect()
                    return [r.left + {x}, r.top + {y}]
                }})()
            """)
            self.js("""
                document.addEventListener('pointermove', () => {
                    const guides = document.querySelector('.toolbar-docks')
                    if (guides.hidden) return
                    window.dockRects = Array.from(guides.children, node => {
                        const r = node.getBoundingClientRect()
                        return [r.left, r.top, r.width, r.height]
                    })
                }, {once: true})
            """)
            delta = QPoint(*map(round, point)) - self.point(".toolbar-grip")
            self.drag(".toolbar-grip", delta.x(), delta.y())
            self.assertEqual(self.point(".page-tool"), page_position)
            self.visible("#toolbar [data-action=undo]")
            self.visible("#toolbar [data-action=redo]")
            self.assertTrue(
                self.js("""
                (() => {
                    const bar = document.querySelector('#toolbar')
                    const side = bar.dataset.side
                    const r = bar.getBoundingClientRect()
                    const target = window.dockRects[['top','left','right'].indexOf(side)]
                    if (![r.left,r.top,r.width,r.height].every((v,i) => v === target[i])) return false
                    if (side === 'top') return true
                    const grip = bar.querySelector('.toolbar-grip')
                    if (grip.offsetWidth <= grip.offsetHeight) return false
                    const centerY = node => {
                        const rect = node.getBoundingClientRect()
                        return rect.top + rect.height / 2
                    }
                    for (const tab of document.querySelectorAll('#inspector-tabs .inspector-tab')) {
                        if (centerY(grip) !== centerY(tab)) return false
                    }
                    const css = getComputedStyle(bar)
                    return bar.offsetHeight === document.querySelector('#panes').clientHeight
                        && bar.offsetWidth === parseInt(css.getPropertyValue('--top'))
                        && css.borderLeftWidth === (side === 'left' ? '0px' : '1px')
                        && css.borderRightWidth === (side === 'right' ? '0px' : '1px')
                        && css.borderTopWidth === '0px' && css.borderBottomWidth === '0px'
                })()
            """)
            )

        dock_at(28, "r.height/2")
        self.visible("#toolbar[data-side=left]")
        self.assertTrue(self.js("document.querySelector('.toolbar-docks').hidden"))
        prefs = self.config / "preferences.json"
        self.until(
            lambda: prefs.exists() and json.loads(prefs.read_text()).get("toolbarSide") == "left"
        )
        self.assertTrue(
            self.js("""
            (() => {
                const bar = document.querySelector('#toolbar')
                return bar.clientWidth < bar.clientHeight && bar.scrollWidth <= bar.clientWidth
            })()
        """)
        )
        dock_at("r.width - 28", "r.height/2")
        self.visible("#toolbar[data-side=right]")
        dock_at("r.width/2", 28)
        self.visible("#toolbar[data-side=top]")
        self.js("document.querySelector('.toolbar-grip').focus()")
        self.key(Qt.Key_Right)
        self.visible("#toolbar[data-side=right]")
        self.key(Qt.Key_Up)
        self.visible("#toolbar[data-side=top]")
        self.assertTrue(
            self.js("""
            (() => {
                const rect = s => document.querySelector(s).getBoundingClientRect()
                return rect('#status').width === rect('#main').width
                    && rect('#status').top === rect('#panes').bottom
            })()
        """)
        )

    def test_backlinks_and_undoable_merge_keep_original_and_relative_links(self):
        folder = self.vault / "Projects"
        folder.mkdir()
        source = folder / "Source.md"
        text = (
            "# Source\n\n[[Target#Plan|See plan]] or [[Target]]\n"
            "Also [Target](../Target.md)\n"
            "`[[Target]]` and ![image](../Target.md)\n"
            "~~~md\n[[Target]]\n~~~\n\n![Art](art.png)\n[Related](Other.md)\n"
            "[[Other]] and [[Other#Heading|Alias]] and `[[Other]]`"
        )
        source.write_text(text)
        (folder / "Other.md").write_text("A related note")
        (self.vault / "Other.md").write_text("A different note with the same name")
        target = self.vault / "Target.md"
        original = "# Plan\n\nFirst item\n"
        target.write_text(original)
        self.start()
        self.mouse(".tree-row[data-path='Target.md'] .tree-item")
        self.mouse("[data-panel=backlinks]")
        self.visible(".backlink")
        self.assertEqual(
            self.js("Array.from(document.querySelectorAll('.backlink-line'),x=>x.textContent)"),
            ["L3", "L4"],
        )
        self.mouse(".backlink")
        self.until(
            lambda: self.js("document.querySelector('#caret').textContent.includes('Ln 3,')")
        )
        self.mouse(".tree-row[data-path='Target.md'] .tree-item")
        self.tree_options("Projects/Source.md")
        self.mouse("[aria-label='Merge into current note…']")
        self.visible(".modal [aria-label='Source note']")
        self.mouse(".modal [aria-label=Separator]")
        self.mouse(".dropdown-option[data-value=rule]")
        self.mouse(".modal .primary")
        self.until(lambda: "Projects/Other.md" in target.read_text())
        result = target.read_text()
        self.assertIn("![Art](Projects/art.png)", result)
        self.assertIn("\n---\n\n# Source", result)
        self.assertIn("Also [Target](Target.md)", result)
        self.assertIn("[[Projects/Other.md|Other]] and [[Projects/Other.md#Heading|Alias]]", result)
        self.assertIn("`[[Other]]`", result)
        self.assertEqual(source.read_text(), text)
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.until(lambda: target.read_text() == original)

    def test_custom_icons_and_colors_follow_a_folder_rename(self):
        (self.vault / "Projects").mkdir()
        note = self.vault / "Projects/Example.md"
        note.write_text("Example")
        self.start()

        def customize(path, symbol, color, tint=False):
            self.tree_options(path)
            self.mouse("[aria-label='Icon and color…']")
            self.mouse(f".item-symbol[data-symbol={symbol}]")
            self.mouse(f".item-color[aria-label={color}]")
            if tint:
                self.mouse(".name-color")
            self.mouse(".style-dialog .primary")
            self.visible(f".tree-row[data-path='{path}'] .i-{symbol}")

        customize("Projects", "folder-heart", "Teal")
        customize("Projects/Example.md", "leaf", "Green", tint=True)
        self.visible(".tab .i-leaf")
        self.assertEqual(
            self.js("document.querySelector('.tab .label').style.color"),
            self.js("document.querySelector('.tab .i-leaf').style.color"),
        )
        self.tree_options("Projects")
        self.mouse(".menu [aria-label=Rename]")
        self.type("Research")
        self.key(Qt.Key_Return)
        self.visible(".tree-row[data-path=Research] .i-folder-heart")
        self.visible(".tree-row[data-path='Research/Example.md'] .i-leaf")
        state = Workspace(self.vault, self.config).state_path
        self.until(lambda: state.is_file() and "Research/Example.md" in state.read_text())
        styles = json.loads(state.read_text())["styles"]
        self.assertEqual(styles["Research"], {"symbol": "folder-heart", "color": "#118b99"})
        self.assertEqual(
            styles["Research/Example.md"], {"symbol": "leaf", "color": "#20996b", "colorName": True}
        )
        self.assertNotIn("Projects", styles)
        self.assertEqual((self.vault / "Research/Example.md").read_text(), "Example")

    def test_live_typing_checkboxes_split_and_search(self):
        self.start()
        self.assertFalse(list(self.vault.iterdir()))
        note = self.create("Market")
        self.type("## Saturday")
        self.key(Qt.Key_Return)
        self.key(Qt.Key_Return)
        self.type("- [ ] Bread")
        self.key(Qt.Key_Return)
        self.type("Apples")
        self.mouse(".task-box")
        self.until(lambda: "- [x] Bread\n- [ ] Apples" in note.read_text())
        self.mouse("[aria-label='Split editor']")
        self.visible(".pane + .split-rail")
        self.mouse(".view-mode")
        self.visible(".mode-source")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.type(" #food")
        self.until(
            lambda: self.js("document.querySelector('.mode-live .md-tag')?.innerText === '#food'")
        )
        self.mouse("[aria-label='Merge split panes']")
        self.key(Qt.Key_K, Qt.ControlModifier)
        self.type("Apples")
        self.until(
            lambda: self.js('document.querySelector(".quick-list")?.innerText.includes("Apples")')
        )
        self.assertIn("Apples", self.js("document.querySelector('.quick-list').innerText"))
        self.key(Qt.Key_Return)
        self.assertIn("Ln 6,", self.js("document.querySelector('#caret').innerText"))
        self.mouse("button[aria-label=Tags]")
        self.visible(".tag-entry[aria-label=food]")
        self.mouse("button[aria-label=Outline]")
        self.mouse(".outline-entry:last-child")
        self.assertIn("Ln 3,", self.js("document.querySelector('#caret').innerText"))

    def test_type_a_quote_and_pipe_table_without_the_toolbar(self):
        self.start()
        note = self.create("Notes")
        for line in ["> quote", "", "a | b", "--- | ---", "one | two", ""]:
            if line:
                self.type(line)
            self.key(Qt.Key_Return)
        self.type("after")
        self.visible(".md-table")
        expected = "# Notes\n\n> quote\n\na | b\n--- | ---\none | two\n\nafter"
        self.until(lambda: expected == note.read_text())
        self.mouse(".md-quote")
        self.key(Qt.Key_End)
        self.type(" extended")
        self.mouse("td[data-col='1'] textarea")
        self.key(Qt.Key_End)
        self.type(" plus")
        self.until(lambda: "two plus" in note.read_text())
        self.assertIn("quote extended\n\n| a | b |", note.read_text())
        self.assertTrue(note.read_text().endswith("\n\nafter"))

    def drag_note(self, path, target, alt=False):
        selector = ".tree-row[data-path=" + json.dumps(path) + "]"
        self.visible(selector)
        self.visible(target)
        self.js(f"""
            (() => {{
              const source = document.querySelector({json.dumps(selector)})
              const target = document.querySelector({json.dumps(target)})
              const dataTransfer = new DataTransfer()
              const rect = target.getBoundingClientRect()
              const send = (node,type) => node.dispatchEvent(new DragEvent(type,
                {{bubbles:true,cancelable:true,dataTransfer,altKey:{json.dumps(alt)},
                 clientX:rect.left+15,clientY:rect.top+8}}))
              send(source,'dragstart')
              send(target,'dragover')
              send(target,'drop')
              send(source,'dragend')
            }})()
        """)

    def test_move_open_note_drag_and_undo(self):
        (self.vault / "Field work").mkdir()
        (self.vault / "Map.md").write_text("# Map\n")
        original = (
            "# Today\n\n[Map](./Map#north)\n\n![Site|480](assets/photo.png)\n\n"
            "`[Map](Map.md)`\n\n```python\nprint('[Map](Map.md)')\n```\n\n"
        )
        note = self.vault / "Today.md"
        note.write_text(original)
        self.start()
        self.mouse(".tree-row[data-path='Today.md'] .tree-item")
        self.mouse("[aria-label='Add to favorites']")
        self.mouse("[aria-label='Split editor']")
        self.mouse(".pane.active .md-h1")
        self.key(Qt.Key_End)
        self.type(" update")
        self.drag_note("Today.md", ".tree-row.folder")
        moved = self.vault / "Field work" / note.name
        self.until(lambda: moved.exists() and not note.exists())
        self.visible(".tree-row[data-path='Field work/Today.md'].current")
        self.assertEqual(
            2,
            self.js(
                """document.querySelectorAll('.tab[data-path="Field work/Today.md"]').length"""
            ),
        )
        self.assertEqual(
            2,
            self.js(
                """document.querySelectorAll('.tree-row[data-path="Field work/Today.md"]').length"""
            ),
        )
        self.assertEqual(
            original.replace("Today", "Today update")
            .replace("(./Map#", "(../Map.md#")
            .replace("(assets/", "(../assets/"),
            moved.read_text(),
        )
        self.mouse(".toast-action")
        self.until(lambda: note.exists() and not moved.exists())
        self.assertEqual(original.replace("Today", "Today update"), note.read_text())
        self.mouse(".pane.active .md-h1")
        self.key(Qt.Key_End)
        self.type(" two")
        self.until(lambda: "Today update two" in note.read_text())

    def test_tree_drag_to_split_pane_link_and_vault_root(self):
        (self.vault / "Folder").mkdir()
        item = self.vault / "Folder" / "Plan A.md"
        item.write_text("# Plan A\n")
        base = self.vault / "Page.md"
        base.write_text("# Page\n\nHere\n")
        self.start()
        self.mouse(".tree-row[data-path='Page.md'] .tree-item")
        self.mouse("[aria-label='Split editor']")
        if not self.js("!!document.querySelector('.tree-row.nested')"):
            self.mouse(".tree-row.folder .tree-item")
        self.drag_note("Folder/Plan A.md", ".pane:first-child .cm-content")
        self.visible(".pane:first-child.active")
        self.visible('.tab-group:first-child .tab.selected[data-path="Folder/Plan A.md"]')
        self.assertEqual(
            "Plan A", self.js("document.querySelector('.pane:first-child .md-h1').innerText")
        )
        self.assertEqual(
            "Page", self.js("document.querySelector('.pane:last-child .md-h1').innerText")
        )
        self.drag_note("Folder/Plan A.md", ".pane:last-child .cm-line:nth-child(3)", alt=True)
        self.until(lambda: "[Plan A](Folder/Plan%20A.md)" in base.read_text())
        self.drag_note("Folder/Plan A.md", ".vault-choice")
        self.until(lambda: (self.vault / "Plan A.md").exists() and not item.exists())
        self.visible('.tab-group:first-child .tab.selected[data-path="Plan A.md"]')

    def test_drag_over_closed_folder_and_collision(self):
        folder = self.vault / "Archive"
        (folder / "May").mkdir(parents=True)
        src = self.vault / "Daily.md"
        dest = folder / src.name
        dest.write_text("# Already here")
        src.write_text("# Daily")
        self.start()
        self.drag_note(src.name, '.tree-row[data-path="Archive"]')
        self.visible(".toast.error")
        self.assertEqual(dest.read_text(), "# Already here")
        self.assertEqual(src.read_text(), "# Daily")
        self.js("""
            window.transfer = new DataTransfer()
            window.sendDrag = (node,type) => node.dispatchEvent(new DragEvent(type,
              {bubbles:true,cancelable:true,dataTransfer:window.transfer}))
            const src = document.querySelector('.tree-row[data-path="Daily.md"]')
            sendDrag(src,'dragstart')
            sendDrag(document.querySelector('.tree-row[data-path="Archive"]'),'dragover')
        """)
        self.visible('.tree-row[data-path="Archive/May"]')
        self.js("""
            const dest = document.querySelector('.tree-row[data-path="Archive/May"]')
            sendDrag(dest,'dragover')
            sendDrag(dest,'drop')
            sendDrag(src,'dragend')
        """)
        self.until(lambda: (folder / "May" / src.name).exists() and not src.exists())
        self.assertEqual(dest.read_text(), "# Already here")
        self.visible('.tree-row[data-path="Archive/May/Daily.md"]')
        self.assertFalse(self.js("!!document.querySelector('.note-target,.drag-source')"))

    def test_drag_tab_to_split_preserves_history(self):
        self.start()
        first = self.create("One")
        self.mouse("[aria-label='Split editor']")
        second = self.create("Two")
        self.type("added text")
        self.js("""
            (() => {
                const tab = document.querySelector('.tab-group.active .tab.selected')
                const target = document.querySelector('.tab-group .tab')
                const dataTransfer = new DataTransfer()
                const send = (node,type) => node.dispatchEvent(new DragEvent(type,
                  {bubbles:true,cancelable:true,dataTransfer,clientX:0}))
                send(tab,'dragstart')
                send(target,'dragover')
                send(target,'drop')
                send(tab,'dragend')
            })()
        """)
        self.visible('.tab-group:first-child.active .tab:first-child[data-path="Two.md"]')
        self.assertIn("added text", second.read_text())
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.until(lambda: second.read_text() == "# Two\n\n")
        self.key(Qt.Key_Z, Qt.ControlModifier | Qt.ShiftModifier)
        self.until(lambda: "added text" in second.read_text())
        self.assertEqual(first.read_text(), "# One\n\n")
        self.assertEqual(2, self.js("document.querySelectorAll('.pane .cm-content').length"))

    def test_slash_table_selection_editing_and_sizes(self):
        self.start()
        note = self.create("Grid")
        self.type("/tab")
        self.visible(".block-choice")
        self.key(Qt.Key_Return)
        self.visible(".md-table .grid-input")
        self.type("Alpha")
        self.mouse("td[data-row='1'][data-col='0'] textarea")
        self.mouse("td[data-row='2'][data-col='1'] textarea", Qt.ShiftModifier)
        self.assertEqual(4, self.js("document.querySelectorAll('.grid .selected').length"))
        self.app.clipboard().setText("A\tB\nC\tD")
        self.key(Qt.Key_V, Qt.ControlModifier)
        self.key(Qt.Key_C, Qt.ControlModifier)
        self.assertEqual(self.app.clipboard().text(), "A\tB\nC\tD")
        self.hover("th[data-col='0'] textarea")
        self.mouse(".col-grip")
        self.assertEqual(3, self.js("document.querySelectorAll('.grid .selected').length"))
        self.mouse("[aria-label='Move column right']")
        self.hover("td[data-row='1'] textarea")
        self.mouse("td[data-row='1'] .row-grip")
        self.mouse("[aria-label='Move row down']")
        self.drag("th .col-resize", 36, 0)
        self.drag("td .row-resize", 0, 32)
        self.mouse(".add-col")
        self.mouse(".add-row")
        self.until(
            lambda: "paperkite-table" in note.read_text() and "| D | C |  |  |" in note.read_text()
        )
        text = note.read_text()
        self.assertIn("| Column 2 | Alpha | Column 3 |  |", text)
        self.assertIn("| B | A |  |  |", text)
        sizes = json.loads(text.split("<!-- paperkite-table ")[1].split(" -->")[0])
        self.assertGreater(sizes["heights"][1], 50)
        self.assertGreater(sizes["widths"][0], sizes["widths"][1])
        self.assertEqual(4, len(sizes["heights"]))
        self.assertEqual(4, len(sizes["widths"]))
        self.mouse(".view-mode")
        self.mouse(".view-mode")
        self.visible(".md-table")
        self.assertEqual(
            sizes["heights"], self.js("document.querySelector('.md-table').grid.data.heights")
        )

    def test_table_undo_redo_keeps_surrounding_markdown(self):
        self.start()
        note = self.create("Numbers")
        self.mouse(".table-tool")
        self.visible(".md-table")
        self.type("First")
        self.hover("th[data-col='0'] textarea")
        self.mouse(".col-grip")
        self.mouse("[aria-label='Move column right']")
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.key(Qt.Key_Z, Qt.ControlModifier)
        header = "# Numbers\n\n| Column 1 | Column 2 | Column 3 |"
        body = "\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n\n"
        self.until(lambda: note.read_text() == header + body)
        self.key(Qt.Key_Z, Qt.ControlModifier | Qt.ShiftModifier)
        self.key(Qt.Key_Z, Qt.ControlModifier | Qt.ShiftModifier)
        self.until(
            lambda: note.read_text() == "# Numbers\n\n| Column 2 | First | Column 3 |" + body
        )

    def test_inline_formatting_in_selected_table_cells(self):
        note = self.vault / "Items.md"
        note.write_text(
            "# Items\n\n| A | B | C |\n| --- | --- | --- |\n"
            "| Some | Text | Here |\n| #idea | $x^2$ | [Link](Items.md) |\n\nAfter."
        )
        self.start()
        self.visible(".cell-preview .katex")
        self.visible(".cell-preview .md-link")
        self.visible(".cell-preview .md-tag")
        self.mouse("td[data-row='1'][data-col='0'] textarea")
        self.key(Qt.Key_A, Qt.ControlModifier)
        self.key(Qt.Key_B, Qt.ControlModifier)
        self.mouse("td[data-row='1'][data-col='1'] textarea")
        self.mouse("td[data-row='1'][data-col='2'] textarea", Qt.ShiftModifier)
        self.visible("#toolbar .grid-actions")
        self.mouse("button[data-action='italic']")
        self.key(Qt.Key_Escape)
        self.visible("#toolbar .alignment")
        self.assertTrue(self.js("!!document.querySelector('#toolbar .insert')"))
        self.until(lambda: "| **Some** | *Text* | *Here* |" in note.read_text())
        self.key(Qt.Key_W, Qt.ControlModifier)
        self.visible(".empty-editor")
        self.mouse(".tree-row .tree-item")
        self.visible(".cell-preview .md-strong")
        self.assertEqual(
            2, self.js("document.querySelectorAll('.cell-preview .md-emphasis').length")
        )
        self.assertTrue(note.read_text().startswith("# Items\n\n"))
        self.assertTrue(note.read_text().endswith("\n\nAfter."))

    def test_drag_grips_and_copy_rectangular_selection(self):
        note = self.vault / "Data.md"
        note.write_text(
            "# Data\n\n| 1 | 2 | 3 |\n| --- | --- | --- |\n| A | B | C |\n| D | E | F |"
        )
        self.start()
        self.mouse("td textarea")

        def drag_between(start, end):
            delta = self.point(end) - self.point(start)
            self.drag(start, delta.x(), delta.y())

        self.hover("th[data-col='0'] textarea")
        drag_between("th[data-col='0'] .col-grip", "th[data-col='2'] .col-grip")
        self.hover("td[data-row='1'] textarea")
        drag_between("td[data-row='1'] .row-grip", "td[data-row='2'] .row-grip")
        drag_between(
            "td[data-row='1'][data-col='1'] textarea",
            "td[data-row='2'][data-col='2'] textarea",
        )
        self.key(Qt.Key_C, Qt.ControlModifier)
        self.assertEqual(self.app.clipboard().text(), "F\tD\nC\tA")
        self.assertEqual(self.js("document.querySelector('#caret').textContent"), "B2 – C3")
        self.until(lambda: note.read_text().endswith("| E | F | D |\n| B | C | A |"))
        self.assertIn("| 2 | 3 | 1 |", note.read_text())

    def test_grips_follow_the_cell_under_the_pointer(self):
        note = self.vault / "Data.md"
        note.write_text("# Data\n\n| 1 | 2 |\n| --- | --- |\n| A | B |\n| C | D |\n\nAfter.")
        self.start()
        shown = """Array.from(document.querySelectorAll('.grid-grip'))
          .filter(grip => getComputedStyle(grip).opacity === '1')
          .map(grip => grip.getAttribute('aria-label')).join()"""
        self.hover("td[data-row='1'][data-col='1']")
        self.until(lambda: self.js(shown) == "Select column 2,Select row 2")
        self.hover("td[data-row='2'][data-col='0']")
        self.until(lambda: self.js(shown) == "Select column 1,Select row 3")
        self.hover("td[data-row='2'] .row-grip")
        self.assertEqual("Select column 1,Select row 3", self.js(shown))
        self.hover(".md-h1")
        self.until(lambda: self.js(shown) == "")

    def test_grip_follows_the_pointer_while_a_row_or_column_moves(self):
        note = self.vault / "Data.md"
        note.write_text("# Data\n\n| 1 | 2 | 3 |\n| --- | --- | --- |\n| A | B | C |\n| D | E | F |")
        self.start()
        obj = self.window.view.focusProxy()
        state = """(() => {
          const grips = Array.from(document.querySelectorAll('.grid-grip'))
            .filter(grip => getComputedStyle(grip).opacity === '1')
          const {left,top,right,bottom} = document.querySelector('.grid').getBoundingClientRect()
          const accent = document.createElement('i')
          accent.style.color = 'var(--accent)'
          document.body.append(accent)
          const moving = document.querySelector('.grid-grip.moving')
          const colored = !!moving &&
            getComputedStyle(moving).backgroundColor === getComputedStyle(accent).color
          accent.remove()
          const plus = Array.from(document.querySelectorAll('.add-col,.add-row'))
            .filter(node => getComputedStyle(node).opacity !== '0').length
          return {colored, plus, table:{left,top,right,bottom}, grips:grips.map(grip => {
            const {left,top,right,bottom} = grip.getBoundingClientRect()
            return {name:grip.getAttribute('aria-label'),x:(left+right)/2,y:(top+bottom)/2,left,top,right,bottom}
          }), picked:Array.from(document.querySelectorAll('.selected textarea')).map(n => n.value).join('')}
        })()"""

        def move(pos):
            self.app.sendEvent(
                obj,
                QMouseEvent(
                    QEvent.MouseMove, pos, obj.mapToGlobal(pos),
                    Qt.NoButton, Qt.LeftButton, Qt.NoModifier,
                ),
            )
            QTest.qWait(80)
            return self.js(state)

        # At 100%, then on a zoomed note, where the page is scaled.
        for zoomed in (False, True):
            if zoomed:
                self.wheel("td[data-row='1'] textarea", 3, Qt.ControlModifier)
            for cell, grip, name, picked in (
                ("th[data-col='0'] textarea", "th[data-col='0'] .col-grip", "Select column 1", 3),
                ("td[data-row='1'] textarea", "td[data-row='1'] .row-grip", "Select row 2", 3),
            ):
                column = "column" in name
                before = note.read_text()
                self.hover(cell)
                start = self.point(grip)
                target = self.point("th[data-col='2']" if column else "td[data-row='2']")
                step = QPoint(target.x() - start.x(), 9) if column else QPoint(9, target.y() - start.y())
                axis = "x" if column else "y"
                QTest.mousePress(obj, Qt.LeftButton, Qt.NoModifier, start)
                QTest.qWait(35)
                for part in (0.3, 0.6, 1):
                    pos = QPoint(int(start.x() + step.x() * part), int(start.y() + step.y() * part))
                    now = move(pos)
                    self.assertEqual([name], [grip["name"] for grip in now["grips"]])
                    self.assertAlmostEqual(getattr(pos, axis)(), now["grips"][0][axis], delta=1.5)
                self.assertEqual(picked, len(now["picked"]))
                self.assertTrue(now["colored"])
                self.assertEqual(0, now["plus"])
                landing = now["picked"]
                # Past the end, the grip stops at the table's edge.
                now = move(pos + (QPoint(2000, 0) if column else QPoint(0, 2000)))
                edge = "right" if column else "bottom"
                self.assertAlmostEqual(now["table"][edge], now["grips"][0][edge], delta=1.5)
                move(pos)
                QTest.mouseRelease(obj, Qt.LeftButton, Qt.NoModifier, pos)
                QTest.qWait(250)
                now = self.js(state)
                self.assertNotEqual(landing, now["picked"])
                self.assertEqual(0, self.js("document.querySelectorAll('.moving').length"))
                self.until(lambda: note.read_text() != before)

    def test_row_buttons_share_the_right_edge_and_add_after_an_item(self):
        note = self.vault / "Row.md"
        note.write_text(
            "# Row\n\n<!-- paperkite-row -->\n```mermaid\nflowchart TD\n  A --> B --> C\n```\n"
            "```mermaid\nflowchart LR\n  D --> E\n```\n<!-- /paperkite-row -->\n\nAfter.\n"
        )
        self.start()
        self.visible(".media-cell:nth-child(2) svg")
        row = self.js("document.querySelector('.media-row').getBoundingClientRect().top")
        for i in (1, 2):
            self.hover(f".media-cell:nth-child({i}) svg")
            cell, group, add, resize = self.js(f"""(cell =>
              ['','.media-tools','.add-beside','.image-handle'].map(
                selector => selector ? cell.querySelector(selector) : cell).map(node => {{
                const {{left,top,right,bottom}} = node.getBoundingClientRect()
                return {{left,top,right,bottom}}
              }}))(document.querySelector('.media-cell:nth-child({i})'))""")
            # Outside the item, on one right edge.
            for box in (group, add, resize):
                self.assertAlmostEqual(cell["right"] + 30, box["right"], delta=1)
            self.assertLessEqual(group["bottom"], row)
            self.assertGreater(add["left"], cell["right"])
            self.assertGreater(resize["left"], cell["right"])
            self.assertAlmostEqual(
                (cell["top"] + cell["bottom"]) / 2, (add["top"] + add["bottom"]) / 2, delta=1
            )
            self.assertLessEqual(add["bottom"], resize["top"] + 1)
            for name in ("add-beside", "image-handle", "media-tools"):
                self.assertTrue(
                    self.js(f"""(node => {{
                      const {{left,top,width,height}} = node.getBoundingClientRect()
                      return node.contains(document.elementFromPoint(left+width/2,top+height/2))
                    }})(document.querySelector('.media-cell:nth-child({i}) .{name}'))"""),
                    f"{name} is covered",
                )
        self.assertEqual(
            [
                "Move left",
                "Move right",
                "Reset size",
                "Copy diagram source",
                "Edit diagram",
                "Remove from row",
            ],
            self.js(
                "Array.from(document.querySelectorAll('.media-cell:first-child .media-tools button'),"
                "node => node.getAttribute('aria-label'))"
            ),
        )
        self.hover(".media-cell .preview-content")
        self.mouse(".media-cell .add-beside")
        self.mouse(".menu .choice:nth-child(2)")
        self.visible(".diagram-picker")
        self.key(Qt.Key_Return)
        self.visible(".media-cell:nth-child(2) .label-input")
        self.until(lambda: note.read_text().count("```mermaid") == 3)
        text = note.read_text()
        self.assertLess(text.index("A --> B"), text.index("Idea --> Draft"))
        self.assertLess(text.index("Idea --> Draft"), text.index("D --> E"))
        self.key(Qt.Key_Escape)
        self.hover(".media-cell .preview-content")
        self.mouse(".media-cell [aria-label='Move right']")
        self.until(
            lambda: note.read_text().index("Idea --> Draft") < note.read_text().index("A --> B")
        )
        self.visible(".media-cell:nth-child(3) svg")
        self.hover(".media-cell .preview-content")
        self.mouse(".media-cell [aria-label='Remove from row']")
        self.until(lambda: "Idea --> Draft" not in note.read_text())

    def test_ctrl_scroll_zooms_only_the_note_under_the_pointer(self):
        from PyQt5.QtGui import QColor, QImage

        image = QImage(200, 100, QImage.Format_RGB32)
        image.fill(QColor("#667788"))
        self.assertTrue(image.save(str(self.vault / "a.png")))
        lines = "\n\n".join(f"Line {i} of the note." for i in range(60))
        note = self.vault / "Zoom.md"
        note.write_text(f"# Zoom\n\n![A|200](a.png)\n\n{lines}\n")
        self.start()
        self.visible(".picture img")
        width = "document.querySelector('.picture').getBoundingClientRect().width"
        frame = """['#sidebar','#topbar','#toolbar','#status'].map(
            s => {const r = document.querySelector(s).getBoundingClientRect(); return [r.width,r.height]})"""
        # Empty at 100%, where there is nothing to reset.
        shown = """document.querySelector('#zoom-reset').hidden ? '' :
            document.querySelector('#zoom-level').textContent"""
        before = self.js(frame)
        self.assertEqual("", self.js(shown))
        # The window keeps its size wherever the pointer is.
        for selector in ("#sidebar", "#toolbar", "#status"):
            self.wheel(selector, 2, Qt.ControlModifier)
        self.assertEqual(1, self.window.view.zoomFactor())
        self.assertAlmostEqual(200, self.js(width), delta=1)
        self.wheel(".picture", 5, Qt.ControlModifier)
        self.until(lambda: self.js(shown) == "150%", what="zoom of 150%")
        self.assertAlmostEqual(300, self.js(width), delta=1)
        self.assertEqual(1, self.window.view.zoomFactor())
        self.assertEqual(before, self.js(frame))
        # A resized picture is saved at its own scale.
        self.hover(".picture")
        self.drag(".image-handle", 60, 20)
        self.until(lambda: "![A|240](a.png)" in note.read_text(), what="unzoomed width")
        self.mouse("#zoom-reset")
        self.until(lambda: self.js(shown) == "", what="zoom to reset")
        self.assertAlmostEqual(240, self.js(width), delta=1)
        # The percentage opens a list of levels, here with the pointer and then the keys.
        self.assertEqual("100%", self.js("document.querySelector('#zoom-level').textContent"))
        self.mouse("#zoom-level")
        self.visible(".zoom-menu")
        self.assertEqual(
            "50%,75%,100%*,125%,150%,200%,300%",
            self.js("""Array.from(document.querySelectorAll('.zoom-menu .choice')).map(
              n => n.textContent.trim()+(n.getAttribute('aria-checked') === 'true' ? '*' : '')).join()"""),
        )
        self.mouse(".zoom-menu [aria-label='125%']")
        self.until(lambda: self.js(shown) == "125%", what="zoom of 125%")
        self.assertFalse(self.js("!!document.querySelector('.zoom-menu')"))
        self.assertAlmostEqual(300, self.js(width), delta=1)
        self.mouse("#zoom-level")
        self.key(Qt.Key_Up)
        self.key(Qt.Key_Up)
        self.key(Qt.Key_Return)
        self.until(lambda: self.js(shown) == "75%", what="zoom of 75%")
        self.mouse("#zoom-reset")
        self.until(lambda: self.js(shown) == "", what="zoom to reset")
        self.wheel(".picture", -2, Qt.ControlModifier)
        self.until(lambda: self.js(shown) == "80%", what="zoom of 80%")
        self.key(Qt.Key_0, Qt.ControlModifier)
        self.until(lambda: self.js(shown) == "", what="Ctrl+0 to reset")
        # The text under the pointer stays there.
        self.js("document.querySelector('.cm-scroller').scrollTop = 900")
        QTest.qWait(300)
        self.js("""(() => {
          const box = document.querySelector('.cm-scroller').getBoundingClientRect(), y = box.top+300
          const line = Array.from(document.querySelectorAll('.cm-line')).find(
            n => n.textContent.startsWith('Line') && n.getBoundingClientRect().bottom > y)
          line.id = 'held'
          window.held = line.textContent
        })()""")
        top = """(n => (r => r.top+r.height/2)(n.getBoundingClientRect()))(
            Array.from(document.querySelectorAll('.cm-line')).find(n => n.textContent === window.held))"""
        old = self.js(top)
        self.wheel("#held", 6, Qt.ControlModifier)
        self.until(lambda: self.js(shown) == "160%", what="zoom of 160%")
        self.assertAlmostEqual(old, self.js(top), delta=12)
        # Each side of a split has its own zoom, even on the same note.
        zooms = """Array.from(document.querySelectorAll('.pane .cm-editor'))
            .map(n => n.dataset.zoom || '100').join()"""
        self.key(Qt.Key_Backslash, Qt.ControlModifier)
        self.until(lambda: self.js(zooms) == "160,100", what="a new side at 100%")
        self.assertEqual("", self.js(shown))
        self.wheel(".pane:last-child .cm-scroller", -2, Qt.ControlModifier)
        self.until(lambda: self.js(zooms) == "160,80", what="zoom of the right side")
        self.assertEqual("80%", self.js(shown))
        self.wheel(".pane:first-child .cm-scroller", 1, Qt.ControlModifier)
        self.until(lambda: self.js(zooms) == "170,80", what="zoom of the left side")
        self.mouse("#zoom-reset")
        self.until(lambda: self.js(zooms) == "170,100", what="reset of the right side only")
        self.create("Other")
        self.until(lambda: self.js(zooms) == "170,100", what="another note on the right")

    def test_fit_page_shows_one_whole_sheet_in_its_own_pane(self):
        lines = "\n\n".join(f"Line {i} of the note." for i in range(150))
        (self.vault / "Pages.md").write_text(f"# Pages\n\n{lines}\n")
        self.start()
        self.assertFalse(self.js("!!document.querySelector('.fit-page')"))
        self.mouse("[aria-label='Page view']")
        self.visible(".fit-page")
        self.until(lambda: self.js("document.querySelectorAll('.paper-sheet').length") > 3)
        zooms = """Array.from(document.querySelectorAll('.pane .cm-editor'))
            .map(n => Number(n.dataset.zoom || 100))"""
        # Which sheets are wholly in view in a pane, and how much of its height they fill.
        whole = """(index => {
          const pane = document.querySelectorAll('.pane .cm-scroller')[index].getBoundingClientRect()
          return Array.from(document.querySelectorAll('.pane')[index].querySelectorAll('.paper-sheet'))
            .map((n,i) => [i,n.getBoundingClientRect()])
            .filter(([,r]) => r.top >= pane.top && r.bottom <= pane.bottom+1 &&
              r.left >= pane.left && r.right <= pane.right+1)
            .map(([i,r]) => [i,r.height/pane.height])
        })"""
        self.assertEqual([], self.js(whole + "(0)"))
        self.js("""(() => {
          const pane = document.querySelector('.cm-scroller')
          pane.scrollTop = document.querySelectorAll('.paper-sheet')[2].offsetTop + 200
        })()""")
        QTest.qWait(300)
        self.mouse(".fit-page")
        self.until(lambda: [i for i, _ in self.js(whole + "(0)")] == [2], what="the third sheet")
        self.assertGreater(self.js(whole + "(0)")[0][1], 0.85)
        fitted = self.js(zooms)[0]
        self.assertLess(fitted, 100)
        self.assertEqual(f"{fitted}%", self.js("document.querySelector('#zoom-level').textContent"))
        # It follows the size of the pane.
        self.window.resize(1350, 650)
        self.until(lambda: self.js(zooms)[0] < fitted - 10, what="a smaller sheet")
        self.until(lambda: [i for i, _ in self.js(whole + "(0)")] == [2], what="the same sheet")
        self.window.resize(1350, 850)
        self.until(lambda: self.js(zooms)[0] == fitted, what="the first size again")
        # The sides of a split fit on their own.
        self.key(Qt.Key_Backslash, Qt.ControlModifier)
        self.until(lambda: len(self.js(zooms)) == 2 and self.js(zooms)[1] == 100)
        # A narrow pane shows a whole sheet at 100%, unless it is short too.
        self.window.resize(1350, 600)
        QTest.qWait(500)
        left = self.js(zooms)[0]
        self.assertLess(left, 100)
        self.assertEqual([2], [i for i, _ in self.js(whole + "(0)")])
        self.wheel(".pane:last-child .cm-scroller", 2, Qt.ControlModifier)
        self.until(lambda: self.js(zooms) == [left, 120], what="zoom of the right side")
        self.mouse(".fit-page")
        self.until(lambda: self.js(zooms) == [left, left], what="the right side to fit")
        self.assertEqual(1, len(self.js(whole + "(1)")))
        # The fit belongs to page view. Reset ends it.
        self.mouse("[aria-label='Continuous view']")
        self.until(lambda: self.js(zooms) == [100, 100], what="continuous view at 100%")
        self.assertFalse(self.js("!!document.querySelector('.fit-page')"))
        self.mouse("[aria-label='Page view']")
        self.until(lambda: self.js(zooms) == [left, left], what="the fitted pages again")
        self.mouse("#zoom-reset")
        self.until(lambda: self.js(zooms) == [left, 100], what="reset of the right side only")

    def test_rename_favorite_find_trash_and_restore(self):
        self.start()
        old = self.create("Plan")
        self.type("first step")
        self.key(Qt.Key_Return)
        self.type("second step")
        self.mouse("[aria-label='Add to favorites']")
        self.key(Qt.Key_F2)
        self.type("Roadmap")
        self.key(Qt.Key_Return)
        note = self.vault / "Roadmap.md"
        self.until(lambda: note.exists() and not old.exists())
        self.until(
            lambda: self.js(
                """document.querySelectorAll('.tree-row.current[data-path="Roadmap.md"]').length === 2"""
            )
        )
        self.key(Qt.Key_F, Qt.ControlModifier)
        self.type("second")
        self.key(Qt.Key_Return)
        self.visible(".cm-searchMatch-selected")
        self.key(Qt.Key_Escape)
        self.mouse("[aria-label='More actions']")
        self.mouse(".menu [aria-label='Move to trash']")
        self.mouse("button.destructive")
        self.visible(".toast-action")
        self.assertFalse(note.exists())
        self.mouse(".toast-action")
        self.visible('.tab.selected[data-path="Roadmap.md"]')
        self.assertEqual(note.read_text(), "# Plan\n\nfirst step\nsecond step")
        self.mouse(".add-tag")
        self.type("current")
        self.key(Qt.Key_Return)
        self.mouse(".tag-chip")
        self.visible(".quick-list .choice")
        self.assertIn("Roadmap", self.js("document.querySelector('.quick-list').innerText"))

    def test_tab_rename_asks_before_changing_the_file_type(self):
        self.start()
        old = self.create("test")
        self.type("print(1)")
        text = "# test\n\nprint(1)"
        self.until(lambda: old.read_text() == text)
        new = self.vault / "test.py"

        def rename(name):
            self.js("""document.querySelector('.tab.selected').dispatchEvent(
                new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:400,clientY:60}))""")
            self.mouse(".menu [aria-label=Rename]")
            self.visible(".modal input")
            self.type(name)

        rename("v1.2")
        self.assertEqual("Saves as v1.2.md", self.js("document.querySelector('.rename-hint').textContent"))
        self.key(Qt.Key_Escape)
        rename("test.py")
        self.key(Qt.Key_Return)
        self.visible(".modal[aria-label='Convert to Python?']")
        self.assertTrue(old.exists() and not new.exists())
        self.mouse(".modal .btn.secondary")
        self.assertTrue(old.exists() and not new.exists())
        rename("test.py")
        self.key(Qt.Key_Return)
        self.visible(".modal[aria-label='Convert to Python?']")
        self.key(Qt.Key_Return)
        self.visible(".tab.selected[data-path='test.py']")
        self.assertFalse(old.exists())
        self.assertEqual(text, new.read_text())
        self.visible(".mode-source")
        rename("test.md")
        self.key(Qt.Key_Return)
        self.visible(".modal[aria-label='Convert to Markdown?']")
        self.key(Qt.Key_Return)
        self.visible(".tab.selected[data-path='test.md']")
        self.visible(".mode-live .md-h1")

    def test_alignment_settings_unfold_from_one_row(self):
        self.start()
        self.mouse(".show-settings")
        self.mouse(".settings-nav [aria-label=Editor]")
        shown = "document.querySelector('.textAlign').offsetHeight > 0"
        self.visible(".settings-panel [aria-label=Alignment]")
        self.assertFalse(self.js(shown))
        self.mouse(".settings-panel [aria-label=Alignment]")
        self.assertTrue(self.js(shown))
        self.mouse(".tableAlign [data-value=right]")
        self.assertEqual("true", self.js("document.querySelector('.tableAlign [data-value=right]').getAttribute('aria-pressed')"))

    def test_smart_paste_and_block_selection_preserve_markdown(self):
        from PyQt5.QtCore import QMimeData

        note = self.vault / "Example.md"
        note.write_text("Introduction\n\n")
        self.start()
        self.mouse(".cm-line")
        self.key(Qt.Key_End, Qt.ControlModifier)
        clipboard = self.app.clipboard()

        def paste():
            data = QMimeData()
            data.setText("Original plain text")
            data.setHtml(
                "<h2>A response</h2><p>A <b>strong</b> <a href='https://example.org'>link</a></p>"
                "<script>unsafe()</script><ul><li>First</li><li>Second</li></ul>"
                "<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>"
                "<pre><button>Copy</button><code class='language-mermaid'>flowchart LR\n"
                "  A --&gt; B\n</code></pre><pre><code class='language-py'>print(3)</code></pre>"
            )
            clipboard.setMimeData(data)
            self.key(Qt.Key_V, Qt.ControlModifier)

        paste()
        diagram = "```mermaid\nflowchart LR\n  A --> B\n```"
        self.until(lambda: "print(3)" in note.read_text())
        text = note.read_text()
        self.assertIn("## A response", text)
        self.assertIn("**strong** [link](https://example.org)", text)
        self.assertIn("- First\n- Second", text)
        self.assertIn("| A | B |\n| --- | --- |\n| 1 | 2 |", text)
        self.assertIn(diagram, text)
        self.assertNotIn("unsafe", text)
        self.assertNotIn("Copy", text)
        self.visible(".md-mermaid .preview-content svg")
        self.key(Qt.Key_A, Qt.ControlModifier)
        self.visible(".md-mermaid.document-selected")
        self.visible(".md-code.document-code")
        self.assertEqual(4, self.js("document.querySelectorAll('.document-cell').length"))
        self.key(Qt.Key_C, Qt.ControlModifier)
        self.assertEqual(clipboard.text(), text)
        self.mouse(".md-mermaid .preview-content")
        self.key(Qt.Key_C, Qt.ControlModifier)
        self.assertEqual(clipboard.text(), "\n".join(diagram.split("\n")[1:-1]))
        self.key(Qt.Key_Escape)
        self.key(Qt.Key_Home, Qt.ControlModifier)
        styled = QMimeData()
        styled.setText("Bold")
        styled.setHtml('<span style="font-weight: 700">Bold</span>')
        clipboard.setMimeData(styled)
        self.key(Qt.Key_V, Qt.ControlModifier)
        self.until(lambda: note.read_text().startswith("**Bold**Introduction"))
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.until(lambda: note.read_text() == text)
        self.mouse(".show-settings")
        self.mouse(".settings-nav [aria-label=Editor]")
        self.mouse("[aria-label='Smart paste']")
        self.mouse("[aria-label='Close settings']")
        self.key(Qt.Key_Home, Qt.ControlModifier)
        paste()
        self.until(lambda: note.read_text().startswith("Original plain textIntroduction"))

    def test_selection_from_text_into_a_table_ends_on_the_target_cell(self):
        note = self.vault / "Table.md"
        note.write_text("Start\n\n| A | B |\n| --- | --- |\n| One | Two |\n| Three | Four |\n\nEnd")
        self.start()
        cell = self.point("td[data-row='1'][data-col='0']")
        origin = self.point(".cm-line")
        self.drag(".cm-line", cell.x() - origin.x(), cell.y() - origin.y())
        self.until(lambda: self.js("document.querySelectorAll('.document-cell').length") == 3)
        self.key(Qt.Key_C, Qt.ControlModifier)
        self.assertTrue(self.app.clipboard().text().endswith("| One |  |"))
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.key(Qt.Key_V, Qt.ControlModifier)
        self.until(lambda: self.js("document.querySelectorAll('.md-table').length") == 2)
        self.assertEqual(
            self.js("document.querySelectorAll('.md-table')[1].grid.data.rows"),
            [["A", "B"], ["One", ""]],
        )
        self.key(Qt.Key_Z, Qt.ControlModifier)
        source = "td[data-row='1'][data-col='1'] textarea"
        delta = self.point(".cm-line:last-child") - self.point(source)
        self.drag(source, delta.x(), delta.y())
        self.until(lambda: self.js("document.querySelectorAll('.document-cell').length") == 3)
        self.key(Qt.Key_C, Qt.ControlModifier)
        self.assertEqual(
            self.app.clipboard().text(), "|  | Two |\n| --- | --- |\n| Three | Four |\n\nEnd"
        )
        self.mouse(".cm-line")
        self.until(lambda: not self.js("!!document.querySelector('.document-cell')"))

    def export_note(self, label, extension):
        output = self.directory / ("Published." + extension)
        with patch.object(QFileDialog, "getSaveFileName", return_value=(str(output), "")):
            self.mouse(".export-tool")
            self.mouse(f"[aria-label='Export as {label}']")
            self.until(output.is_file, timeout=12)
            self.until(lambda: not self.js("document.body.classList.contains('exporting')"))
        return output

    def test_tab_bar_and_inspector_button_spacing(self):
        (self.vault / "Spacing.md").write_text("Text")
        self.start()
        spacing = """
            (() => {
              const box = node => node.getBoundingClientRect()
              const row = (selector,buttons) => {
                const bar = document.querySelector(selector)
                const items = Array.from(bar.querySelectorAll(buttons),box).filter(r => r.width)
                const bounds = box(bar)
                const left = bounds.left + bar.clientLeft
                const top = bounds.top + bar.clientTop
                return items.length >= 2 && items.every((r,i) =>
                  r.top - top === 10 && top + bar.clientHeight - r.bottom === 10 &&
                  (!i || r.left - items[i-1].right === 10)) &&
                  (selector === '#topbar'
                    ? left + bar.clientWidth - items[items.length-1].right === 10
                    : items[0].left - left === 10 && items[items.length-1].right <= left + bar.clientWidth - 10)
              }
              const active = document.querySelector('#inspector-tabs [aria-pressed=true]')
              return row('#topbar','#workspace-actions button') &&
                row('#inspector-tabs','.panel-group button, .settings-tab') &&
                box(active).width <= box(active.querySelector('span')).width + 42
            })()
        """
        self.until(lambda: self.js(spacing))
        self.mouse(".show-settings")
        self.visible(".settings-tab")
        self.until(lambda: self.js(spacing))
        self.assertTrue(self.js("""
            (() => {
              const pair = document.querySelector('.settings-tab')
              const tab = pair.firstElementChild.getBoundingClientRect()
              const close = pair.lastElementChild.getBoundingClientRect()
              const fills = Array.from(document.querySelectorAll('.panel-group button'),
                button => getComputedStyle(button).backgroundColor)
              const style = getComputedStyle(pair)
              const other = getComputedStyle(document.querySelector('#utilities .split-button'))
              return new Set(fills).size === 3 && tab.right === close.left && tab.height === close.height &&
                style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
                getComputedStyle(pair.firstElementChild).backgroundColor === 'rgba(0, 0, 0, 0)' &&
                style.borderRadius === other.borderRadius && style.padding === other.padding
            })()
        """))
        divider = """
            (() => {
              const rule = getComputedStyle(document.querySelector('.settings-tab .icon-button'), '::before')
              return [rule.width,rule.height]
            })()
        """
        self.assertEqual(self.js(divider), ["1px", "16px"])
        self.mouse("#toggle-right")
        self.visible(".right-rail .panel-tabs")
        self.assertEqual(self.js(divider), ["16px", "1px"])
        self.assertTrue(self.js("""
            (() => {
              const rail = document.querySelector('#inspector-tabs')
              const box = rail.getBoundingClientRect()
              const tabs = Array.from(rail.querySelectorAll('.panel-group button, .settings-tab'), b => b.getBoundingClientRect())
              return tabs.every((r,i) => r.left - box.left === 10 && box.right - r.right === 10 &&
                r.top - (i ? tabs[i-1].bottom : box.top) === 10)
            })()
        """))

    def test_more_actions_clears_tab_bar_and_fits_shortcuts(self):
        (self.vault / "Menu.md").write_text("Text")
        self.start()
        self.mouse("[aria-label='More actions']")
        self.visible(".note-menu [aria-label='Markdown source']")
        self.assertTrue(self.js("""
            (() => {
              const menu = document.querySelector('.note-menu')
              const box = menu.getBoundingClientRect()
              const bar = document.querySelector('#topbar').getBoundingClientRect()
              return box.width >= 300 && box.top >= bar.bottom + 8 &&
                box.bottom <= innerHeight - 8 && menu.scrollHeight <= menu.clientHeight &&
                [...menu.querySelectorAll('.label')].every(el =>
                  el.scrollWidth <= el.clientWidth && !el.textContent.endsWith('…'))
            })()
        """))
        self.js("document.querySelector('.note-menu').style.width = '180px'")
        item = ".note-menu [aria-label='Markdown source']"
        self.until(lambda: self.js(f"""
            (() => {{
              const label = document.querySelector("{item} .label")
              return label.scrollWidth > label.clientWidth && getComputedStyle(label).textOverflow === 'ellipsis'
            }})()
        """))
        QTest.mouseMove(self.window.view.focusProxy(), self.point(item))
        self.visible("#tooltip")
        self.assertEqual(self.js("document.querySelector('#tooltip').textContent"), "Markdown source")

    def test_cleanup_note_in_page_view_is_one_undo(self):
        note = self.vault / "Spacing.md"
        text = "\n\nFirst\n\n\n\nSecond\n\n"
        note.write_text(text)
        self.start()
        self.mouse(".page-tool")
        self.visible(".paper-sheet")
        self.mouse("#workspace-actions [aria-label='Remove extra blank lines']")
        self.until(lambda: note.read_text() == "First\n\nSecond")
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.until(lambda: note.read_text() == text)

    def test_plus_buttons_follow_the_edges_of_a_resized_table(self):
        (self.vault / "Data.md").write_text("# Data\n\n| A | B |\n| --- | --- |\n| C | D |\n\nAfter.\n")
        self.start()
        self.hover("td[data-row='1'] textarea")
        self.drag("th[data-col='0'] .col-resize", -120, 0)
        boxes = """['.grid','.add-col','.add-row'].map(s => {
          const {left,top,right,bottom} = document.querySelector(s).getBoundingClientRect()
          return {left,top,right,bottom}
        })"""

        def check():
            QTest.qWait(300)
            grid, column, row = self.js(boxes)
            self.assertAlmostEqual(grid["right"] + 2, column["left"], delta=2)
            self.assertAlmostEqual(grid["top"], column["top"], delta=1.5)
            self.assertAlmostEqual(grid["bottom"], column["bottom"], delta=1.5)
            self.assertAlmostEqual(grid["bottom"] + 2, row["top"], delta=2)
            self.assertAlmostEqual(grid["left"], row["left"], delta=1)
            self.assertAlmostEqual(grid["right"], row["right"], delta=1)
            return grid["right"] - grid["left"]

        width = check()
        # A page stretches the table to its own width.
        self.mouse("[aria-label='Page view']")
        self.visible(".paper-sheet")
        self.assertNotAlmostEqual(width, check(), delta=20)
        self.wheel(".cm-scroller", -2, Qt.ControlModifier)
        check()

    def test_page_reflow_and_pdf_pagination(self):
        note = self.vault / "Pages.md"
        text = "# Pages\n\n" + "\n".join(f"Line {i}" for i in range(1, 76))
        note.write_text(text)
        self.start()
        self.mouse(".page-tool")
        self.visible(".page-gap")

        def first_break():
            return self.js("document.querySelector('.page-gap')?.nextElementSibling?.textContent")

        first = first_break()
        self.assertRegex(first, r"^Line \d+$")
        self.key(Qt.Key_Home, Qt.ControlModifier)
        for _ in range(4):
            self.key(Qt.Key_Return)
        self.until(lambda: note.read_text() == "\n\n\n\n" + text)
        self.assertLess(int(first_break().split()[1]), int(first.split()[1]))
        original_pages = self.js("document.querySelectorAll('.paper-sheet').length")
        self.assertGreaterEqual(original_pages, 2)
        self.mouse(".show-settings")
        self.mouse(".settings-nav [aria-label=Editor]")
        self.mouse("[aria-label='Page zoom']")
        self.mouse(".dropdown-option[data-value='1.25']")
        self.until(lambda: self.js("document.querySelector('.cm-scroller').scrollWidth > 800"))
        self.assertEqual(
            original_pages, self.js("document.querySelectorAll('.paper-sheet').length")
        )
        self.assertTrue(
            self.js("""
            (() => {
              const scroller = document.querySelector('.cm-scroller')
              scroller.scrollLeft = 120
              return scroller.scrollLeft > 0
            })()
        """)
        )
        self.mouse("[aria-label='Paper size']")
        self.mouse(".dropdown-option[data-value=a5]")
        self.mouse("[aria-label='Close settings']")
        count = "document.querySelectorAll('.paper-sheet').length"
        self.until(lambda: self.js(count) > original_pages)
        pages = self.js(count)
        pdf = self.export_note("PDF", "pdf").read_bytes()
        self.assertTrue(pdf.startswith(b"%PDF-"))
        self.assertEqual(len(re.findall(rb"/Type\s*/Page\b", pdf)), pages)
        self.assertFalse(self.js("!!document.querySelector('.print-sheets')"))
        self.mouse(".page-tool")
        self.assertFalse(self.js("!!document.querySelector('.page-gap,.paper-stack')"))
        self.assertEqual(note.read_text(), "\n\n\n\n" + text)

    def test_enter_below_code_keeps_page_aligned(self):
        # Offscreen headings differ in height from CodeMirror's line estimates.
        # Enter on the last sheet leaves every preceding break unchanged.
        note = self.vault / "Code.md"
        sheet = "# Heading\n\n" * 6 + "<!-- paperkite-page-break -->\n"
        text = sheet * 5 + "```css\n.example { color: red }\n```\n\nEnd"
        note.write_text(text)
        self.start()
        self.mouse(".page-tool")
        self.visible(".paper-sheet:nth-child(6)")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.visible(".page-mode .md-code-top")

        def aligned():
            return self.js("""
                (() => {
                  const editor = document.querySelector('.page-mode')
                  const sheet = editor.querySelector('.paper-sheet:last-child')
                  const code = editor.querySelector('.md-code-top')
                  if (!sheet || !code) return false
                  const box = sheet.getBoundingClientRect()
                  const scale = box.width / sheet.offsetWidth
                  const margin = parseFloat(editor.style.getPropertyValue('--paper-margin'))
                  const gap = parseFloat(editor.style.getPropertyValue('--paper-gap'))
                  const previous = sheet.previousElementSibling.getBoundingClientRect()
                  return Math.abs(box.top - previous.bottom - gap*scale) < 1 &&
                    Math.abs(code.getBoundingClientRect().top - box.top - margin*scale) < 3
                })()
            """)

        self.until(aligned)
        self.key(Qt.Key_Return)
        self.until(lambda: note.read_text() == text + "\n")
        self.assertTrue(aligned())

    def test_manual_page_break_across_split_and_merge(self):
        note = self.vault / "Manual.md"
        note.write_text("First\n\nSecond")
        self.start()
        self.mouse(".page-tool")
        self.mouse("[aria-label='Split editor']")
        self.mouse(".show-settings")
        self.mouse(".settings-nav [aria-label=Editor]")
        self.mouse("[aria-label='Enter on an empty line starts a new page']")
        self.mouse("[aria-label='Close settings']")
        self.mouse(".page-mode .cm-line")
        self.key(Qt.Key_Home, Qt.ControlModifier)
        self.key(Qt.Key_Down)
        self.key(Qt.Key_Return)
        saved = "First\n<!-- paperkite-page-break -->\nSecond"
        self.until(lambda: note.read_text() == saved)

        def aligned(count):
            return self.js("""
                (() => {
                  const editors = Array.from(document.querySelectorAll('.page-mode'))
                  return editors.length === %d && editors.every(editor => {
                    const sheets = editor.querySelectorAll('.paper-sheet')
                    if (sheets.length !== 2) return false
                    const box = node => node.getBoundingClientRect()
                    const scale = box(sheets[0]).width / sheets[0].offsetWidth
                    const gap = parseFloat(editor.style.getPropertyValue('--paper-gap'))
                    return Math.abs(box(sheets[1]).top - box(sheets[0]).bottom - gap*scale) < 3
                  })
                })()
            """ % count)

        self.until(lambda: aligned(2))
        self.mouse("[aria-label='Merge split panes']")
        self.until(lambda: aligned(1))
        pdf = self.export_note("PDF", "pdf").read_bytes()
        self.assertEqual(len(re.findall(rb"/Type\s*/Page\b", pdf)), 2)
        self.mouse(".page-mode .cm-line")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.key(Qt.Key_Home)
        self.key(Qt.Key_Backspace)
        self.until(lambda: note.read_text() == "First\nSecond")
        self.key(Qt.Key_Return, Qt.ControlModifier)
        self.until(lambda: note.read_text() == saved)
        self.until(lambda: aligned(1))

    def test_page_continuation_retains_a_single_editable_cell(self):
        values = " ".join(f"entry{i}" for i in range(1, 551))
        note = self.vault / "Long table.md"
        note.write_text(f"Title\n\n| Key | Values |\n| --- | --- |\n| A | {values} |\n\nEnd")
        self.start()
        self.mouse(".page-tool")
        part = "td:nth-child(2) .cell-part:nth-child(2)"
        self.visible(part)
        contents = self.js("""
            Array.from(document.querySelectorAll('td:nth-child(2) .cell-part'),p=>p.textContent).join('')
        """)
        self.assertEqual(contents, values)
        self.js(f"document.querySelector('{part}').scrollIntoView()")
        self.mouse(part)
        self.type("INSERTED")
        self.until(lambda: "INSERTED" in note.read_text())
        self.assertTrue(self.js("document.activeElement.matches('textarea.grid-input')"))
        self.assertEqual(
            note.read_text().replace("INSERTED", "").splitlines()[4], f"| A | {values} |"
        )
        self.key(Qt.Key_Escape)
        self.js("document.querySelector('.add-col').click()")
        self.visible("td:nth-child(3) .cell-part:nth-child(2)")
        self.assertEqual(3, self.js("document.querySelectorAll('td').length"))
        self.key(Qt.Key_Escape)
        self.mouse(".page-tool")
        self.assertFalse(self.js("!!document.querySelector('.cell-part,.page-continuation')"))

    def test_alignment_follows_enter_home_and_backspace(self):
        note = self.vault / "Layout.md"
        note.write_text("Original\n\n")
        self.start()
        self.mouse(".cm-line")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.mouse(".alignment")
        self.mouse(".menu [aria-label='Align center']")
        self.type("First")
        self.key(Qt.Key_Return)
        self.type("Second")
        self.assertEqual(2, self.js("document.querySelectorAll('.md-align-center').length"))
        self.key(Qt.Key_Home)
        self.key(Qt.Key_Backspace)
        self.key(Qt.Key_Home)
        self.key(Qt.Key_Home)
        self.assertEqual("Ln 3, Col 1", self.js("document.querySelector('#caret').textContent"))
        self.type("Both ")
        self.until(
            lambda: (
                note.read_text() == "Original\n\n<!-- paperkite-align center -->Both FirstSecond"
            )
        )
        self.key(Qt.Key_Home)
        self.key(Qt.Key_Backspace)
        self.until(lambda: note.read_text() == "Original\n\nBoth FirstSecond")

    def test_alignment_and_portable_exports(self):
        from PyQt5.QtGui import QImage

        image = QImage(120, 60, QImage.Format_RGB32)
        image.fill(Qt.darkCyan)
        self.assertTrue(image.save(str(self.vault / "photo.png")))
        text = (
            "# Title\n\n[Reference](https://example.org)\n\n![Photo](photo.png)\n\n"
            "```mermaid\ngraph LR\n  A --> B\n```\n\n$$x^2$$\n\n"
            "- [x] Complete\n\n<script>unsafe()</script> [invalid](javascript:alert)\n"
        )
        note = self.vault / "Export.md"
        note.write_text(text)
        self.start()
        self.visible(".md-mermaid svg")
        self.mouse(".md-h1")
        for label, value in (
            ("Align right", "right"),
            ("Justify", "justify"),
            ("Align center", "center"),
        ):
            self.mouse(".alignment")
            self.mouse(f".menu [aria-label='{label}']")
            self.visible(f".md-h1.md-align-{value}")
        saved = text.replace("# Title", "# <!-- paperkite-align center -->Title")
        self.until(lambda: note.read_text() == saved)
        self.assertEqual(self.export_note("Markdown", "md").read_text(), saved)
        html = self.export_note("HTML", "html").read_text()
        self.assertIn("md-align-center", html)
        self.assertIn('href="https://example.org"', html)
        self.assertIn("data:image/png;base64,", html)
        self.assertIn("data:font/woff2;base64,", html)
        self.assertIn('class="katex"', html)
        self.assertIn('class="preview-block md-mermaid"', html)
        self.assertTrue(re.search(r'<input [^>]*class="task-box"[^>]* checked', html))
        tick = re.search(r"\.task-box:checked::after\s*\{([^}]*)\}", html)
        self.assertIsNotNone(tick)
        self.assertIn("var(--on-green)", tick.group(1))
        self.assertIn("&lt;script&gt;unsafe()", html)
        self.assertNotIn("<script", html)
        self.assertNotIn("javascript:alert", html)
        # Editor-only CSS may name the attribute; no exported element may carry it.
        self.assertNotRegex(html, r"<[^>]*\scontenteditable")
        self.assertEqual(note.read_text(), saved)
        self.mouse(".alignment")
        self.mouse(".menu [aria-label='Align left']")
        self.until(lambda: note.read_text() == text)

    def test_rich_blocks_render_offline(self):
        sample = self.vault / "Reference.md"
        sample.write_text(
            "# Reference\n\n> [!TIP] Check the shape.\n\n$$\nx^2+y^2=1\n$$\n\n"
            "```mermaid\nflowchart LR\n A[Left] --> B[Right]\n```\n\n"
            "```python\nprint(123)\n```\n\n---\n\n> Quote\n\n1. Hello\n2. World\n"
        )
        self.start()
        for selector in [
            ".md-callout",
            ".katex",
            ".md-mermaid .preview-content svg",
            ".code-lang",
            ".syn-number",
            ".horizontal-rule",
            ".md-quote",
            ".list-number",
        ]:
            self.visible(selector)
        self.assertIn(
            "Right",
            self.js("document.querySelector('.md-mermaid .preview-content svg').textContent"),
        )
        self.mouse(".md-math .edit-block")
        self.visible(".code-input")
        self.type("a+b")
        self.key(Qt.Key_Return, Qt.ControlModifier)
        self.until(lambda: "$$\na+b\n$$" in sample.read_text())

    def test_flowchart_text_is_edited_on_the_drawing(self):
        note = self.vault / "Flow.md"
        head = "# Flow\n\n```mermaid width=500\nflowchart LR\n  %% keep\n"
        tail = "\n```\n\nAfter.\n"
        note.write_text(
            head + "  Idea --> Draft[First draft] -->|ok| Done\n  subgraph Team work\n    Done\n  end" + tail
        )
        self.start()
        self.visible(".md-mermaid.labeled svg")
        self.mouse(".node[id*='flowchart-Idea']")
        self.visible(".label-input")
        self.assertEqual("Idea", self.js("document.activeElement.value"))
        field = "(node => {const {left,right,top,bottom} = node.getBoundingClientRect(); return [(left+right)/2,(top+bottom)/2]})"
        for a, b in zip(
            self.js(field + "(document.querySelector('.label-editor'))"),
            self.js(field + "(document.querySelector('.node[id*=\"flowchart-Idea\"]'))"),
        ):
            self.assertAlmostEqual(a, b, delta=2)
        # The note and the drawing follow the typing, and the field stays open.
        self.type('Say "go" (now)')
        self.until(lambda: 'Idea["Say #quot;go#quot; (now)"] --> Draft[First draft]' in note.read_text())
        drawn = "document.querySelector('.md-mermaid .preview-content svg').textContent"
        self.until(lambda: 'Say "go" (now)' in self.js(drawn))
        self.assertEqual('Say "go" (now)', self.js("document.activeElement.value"))
        self.assertIn("Flowchart", self.js("document.querySelector('.diagram-type').innerText"))
        # Once redrawn, the box fits the text and the field covers no more than the box.
        self.until(
            lambda: self.js(
                "document.querySelector('.label-editor').offsetWidth <= 4 +"
                "document.querySelector('.node[id*=\"flowchart-Idea\"]').getBoundingClientRect().width"
            )
        )
        # Tab goes to the next box and Escape puts its text back.
        self.key(Qt.Key_Tab)
        self.until(lambda: self.js("document.activeElement.value") == "First draft")
        self.type("Mistake")
        self.until(lambda: "Mistake" in note.read_text())
        self.key(Qt.Key_Escape)
        self.until(lambda: "Mistake" not in note.read_text())
        self.assertFalse(self.js("!!document.querySelector('.label-input')"))
        # A cancelled edit leaves nothing to undo: this takes back the first box.
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.until(lambda: "  Idea --> Draft" in note.read_text())
        self.key(Qt.Key_Z, Qt.ControlModifier | Qt.ShiftModifier)
        self.until(lambda: "(now)" in note.read_text())
        self.until(lambda: "(now)" in self.js(drawn))
        # Labels of arrows and groups.
        self.until(lambda: "Mistake" not in self.js(drawn))
        self.mouse(".md-mermaid .edgeLabel [data-id^='L_Draft']")
        self.until(lambda: self.js("document.activeElement.value") == "ok")
        self.type("approved")
        self.key(Qt.Key_Return)
        self.until(lambda: "-->|approved| Done" in note.read_text())
        self.until(lambda: "approved" in self.js(drawn))
        self.mouse(".md-mermaid .cluster-label")
        self.until(lambda: self.js("document.activeElement.value") == "Team work")
        self.type("The team")
        self.key(Qt.Key_Return)
        expected = (
            head + '  Idea["Say #quot;go#quot; (now)"] --> Draft[First draft] -->|approved| Done\n'
            '  subgraph "The team"\n    Done\n  end' + tail
        )
        self.until(lambda: note.read_text() == expected)
        # Emptying the label of an arrow removes it.
        self.until(lambda: "The team" in self.js(drawn))
        self.mouse(".md-mermaid .edgeLabel [data-id^='L_Draft']")
        self.visible(".label-input")
        self.key(Qt.Key_Delete)
        self.key(Qt.Key_Return)
        self.until(lambda: "Draft[First draft] --> Done" in note.read_text())
        # Each label is one step for Undo, however long the typing took.
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.until(lambda: note.read_text() == expected)
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.until(lambda: note.read_text() == expected.replace('"The team"', "Team work"))
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.until(lambda: "  Idea --> Draft[First draft] -->|ok| Done" in note.read_text())
        # Undo in the toolbar takes back what is being typed.
        self.until(lambda: "First draft" in self.js(drawn) and 'Say "go"' not in self.js(drawn))
        self.mouse(".node[id*='flowchart-Draft']")
        self.visible(".label-input")
        self.type("Oops")
        self.until(lambda: "Oops" in note.read_text())
        self.mouse("#toolbar [data-action=undo]")
        self.until(lambda: "Draft[First draft] -->|ok| Done" in note.read_text())
        self.assertFalse(self.js("!!document.querySelector('.label-input')"))

    def test_flowchart_clicks_outside_text_and_unusual_notation_open_the_source(self):
        note = self.vault / "Source.md"
        text = (
            "# Source\n\n```mermaid\nflowchart LR\n  A[One] ---> B[Two]\n```\n\n"
            "```mermaid\nflowchart LR\n  C@{ shape: rect, label: Three } --> D\n```\n"
        )
        note.write_text(text)
        self.start()
        self.until(lambda: self.js("document.querySelectorAll('.md-mermaid .preview-content svg').length") == 2)
        self.visible(".md-mermaid.labeled")
        self.assertEqual(1, self.js("document.querySelectorAll('.md-mermaid.labeled').length"))
        self.mouse(".node[id*='flowchart-D']")
        self.visible(".md-mermaid.editing .block-input")
        self.assertFalse(self.js("!!document.querySelector('.label-input')"))
        self.key(Qt.Key_Escape)
        # The middle of the first diagram is its arrow.
        self.mouse(".md-mermaid.labeled .preview-content")
        self.visible(".md-mermaid.labeled.editing .block-input")
        # With the source open, a box selects its text there.
        self.mouse(".labeled .node[id*='flowchart-B']")
        self.assertEqual(
            "Two",
            self.js(
                "(i => i.value.slice(i.selectionStart,i.selectionEnd))(document.activeElement)"
            ),
        )
        # Leaving a label by clicking in the note keeps what was typed.
        self.key(Qt.Key_Escape)
        self.mouse(".labeled .node[id*='flowchart-A']")
        self.visible(".label-input")
        self.type("Start")
        self.mouse(".cm-line")
        self.until(lambda: not self.js("!!document.querySelector('.label-input')"))
        self.until(lambda: note.read_text() == text.replace("A[One]", "A[Start]"))

    def test_diagram_types_from_the_picker_slash_menu_and_toolbar(self):
        self.start()
        note = self.create("Types")
        self.type("/mermaid")
        self.visible(".block-choice")
        self.key(Qt.Key_Return)
        self.visible(".diagram-picker")
        self.assertEqual(12, self.js("document.querySelectorAll('.diagram-choice').length"))
        # Escape leaves the note as it was.
        self.key(Qt.Key_Escape)
        self.assertFalse(self.js("!!document.querySelector('.diagram-picker')"))
        self.assertNotIn("```", note.read_text())
        self.type("/mermaid")
        self.visible(".block-choice")
        self.key(Qt.Key_Return)
        self.visible(".diagram-picker")
        self.key(Qt.Key_Return)
        self.until(lambda: self.js("document.activeElement.value") == "Idea")
        self.key(Qt.Key_Escape)
        # An untouched example changes type in place.
        self.hover(".md-mermaid .preview-content")
        self.mouse(".md-mermaid .edit-block")
        self.mouse(".diagram-type")
        self.visible(".diagram-picker .diagram-choice.current")
        self.key(Qt.Key_Right)
        self.key(Qt.Key_Return)
        self.visible(".md-mermaid.editing .block-input")
        self.until(lambda: "sequenceDiagram" in note.read_text())
        self.assertNotIn("flowchart", note.read_text())
        self.assertIn("Sequence", self.js("document.querySelector('.diagram-type').innerText"))
        # An edited one stays, and the new diagram goes below it.
        self.type("sequenceDiagram")
        self.key(Qt.Key_Return)
        self.type("A->>B: Mine")
        self.until(lambda: "A->>B: Mine" in note.read_text())
        self.mouse(".diagram-type")
        self.visible(".diagram-picker")
        self.assertIn("below", self.js("document.querySelector('.diagram-picker').innerText"))
        self.key(Qt.Key_P)
        self.key(Qt.Key_Return)
        self.until(lambda: "pie title" in note.read_text())
        text = note.read_text()
        self.assertLess(text.index("A->>B: Mine"), text.index("pie title"))
        self.assertEqual(2, text.count("```mermaid"))
        self.visible(".md-mermaid.editing .block-input")
        self.key(Qt.Key_Escape)
        self.type("/gantt")
        self.visible(".block-choice")
        self.key(Qt.Key_Return)
        self.until(lambda: "dateFormat" in note.read_text())
        self.assertFalse(self.js("!!document.querySelector('.diagram-picker')"))

    def test_inline_math_and_mermaid_from_slash_and_palette(self):
        self.start()
        note = self.create("Inline")
        self.type("/math")
        self.visible(".block-choice")
        self.key(Qt.Key_Return)
        self.visible(".md-math.editing .block-input")
        self.assertFalse(self.js("!!document.querySelector('.modal')"))
        self.type("x^{")
        self.visible(".md-math .preview-error")
        self.type("3}")
        self.visible(".md-math .katex")
        self.visible(".active-block")
        self.assertIn("Math block", self.js("document.querySelector('.active-block').innerText"))
        self.mouse(".copy-block")
        self.assertEqual("x^{3}", self.app.clipboard().text())
        self.until(lambda: "$$\nx^{3}\n$$" in note.read_text())
        self.key(Qt.Key_Escape)
        self.assertFalse(self.js("!!document.querySelector('.block-input')"))
        self.key(Qt.Key_P, Qt.ControlModifier | Qt.ShiftModifier)
        self.type("Insert Mermaid diagram")
        self.key(Qt.Key_Return)
        self.visible(".diagram-picker")
        self.assertFalse(self.js("!!document.querySelector('.modal')"))
        self.key(Qt.Key_Return)
        self.visible(".md-mermaid .label-input")
        self.key(Qt.Key_Escape)
        self.hover(".md-mermaid .preview-content")
        self.mouse(".md-mermaid .edit-block")
        self.visible(".md-mermaid.editing .block-input")
        self.type("no such diagram")
        self.visible(".md-mermaid .preview-error")
        self.key(Qt.Key_A, Qt.ControlModifier)
        self.type("flowchart LR")
        self.key(Qt.Key_Return)
        self.type("Start --> Result")
        self.visible(".md-mermaid .preview-content svg")
        self.until(
            lambda: (
                "Result"
                in self.js("document.querySelector('.md-mermaid .preview-content').textContent")
            )
        )
        self.mouse(".md-mermaid .block-done")
        self.until(lambda: "```mermaid\nflowchart LR\nStart --> Result\n```" in note.read_text())
        self.assertFalse(self.js("!!document.querySelector('.block-input,.modal')"))
        self.assertIn("$$\nx^{3}\n$$", note.read_text())
        # Qt reports a pointer only when it moves, and this diagram is centered on the last one.
        self.hover(".md-math .preview-content")
        self.hover(".md-mermaid .preview-content")
        self.mouse(".md-mermaid .edit-block")
        self.type("graph TD")
        self.key(Qt.Key_Return)
        self.type("A --> B")
        self.key(Qt.Key_Return, Qt.ControlModifier)
        self.until(lambda: "graph TD\nA --> B" in note.read_text())
        # The new drawing has another size. Point at it once it has replaced the old one.
        self.until(
            lambda: (
                "Result"
                not in self.js("document.querySelector('.md-mermaid .preview-content').textContent")
            )
        )
        self.hover(".md-mermaid .preview-content")
        self.mouse(".md-mermaid .edit-block")
        self.mouse("[aria-label='Remove block']")
        self.until(lambda: "mermaid" not in note.read_text())
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.until(lambda: "graph TD\nA --> B" in note.read_text())

    def test_autosave_is_off_until_turned_on(self):
        self.autosave(False)
        plan, other = self.vault / "Plan.md", self.vault / "Other.md"
        other.write_text("other")
        plan.write_text("plan")
        os.utime(other, (1, 1))
        self.start()
        self.mouse(".cm-content .cm-line:last-child")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.type(" one")
        QTest.qWait(1200)
        self.assertEqual("plan", plan.read_text())
        self.visible(".tab.dirty")
        self.assertIn("Unsaved", self.js("document.querySelector('.save-indicator').textContent"))
        self.key(Qt.Key_S, Qt.ControlModifier)
        self.until(lambda: plan.read_text() == "plan one")
        self.until(lambda: not self.js("!!document.querySelector('.tab.dirty')"))
        # Renaming another note leaves these edits alone. Renaming this one saves them.
        self.type(" two")
        self.tree_options("Other.md")
        self.mouse("[aria-label='Rename']")
        self.visible(".modal input")
        self.key(Qt.Key_A, Qt.ControlModifier)
        self.type("Moved.md")
        self.key(Qt.Key_Return)
        self.until(lambda: (self.vault / "Moved.md").exists())
        self.assertEqual("plan one", plan.read_text())
        # Turning autosave on saves what was waiting, then follows typing. The choice is kept.
        self.assertNotIn("Autosave", self.js("document.querySelector('#status').textContent"))
        self.key(Qt.Key_Comma, Qt.ControlModifier)
        self.mouse(".settings-nav [aria-label=Editor]")
        self.visible("[aria-label=Autosave][aria-checked=false]")
        self.mouse("[aria-label=Autosave]")
        self.until(lambda: plan.read_text() == "plan one two")
        self.visible("[aria-label=Autosave][aria-checked=true]")
        self.mouse(".cm-content .cm-line:last-child")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.type(" three")
        self.until(lambda: plan.read_text() == "plan one two three")
        prefs = self.config / "preferences.json"
        self.until(lambda: json.loads(prefs.read_text()).get("autoSave") is True)

    def test_long_folder_scrolls_and_searches_alone(self):
        for folder, count in (("Big", 9), ("Small", 5)):
            (self.vault / folder).mkdir()
            for i in range(1, count + 1):
                (self.vault / folder / f"{folder} {i}.md").write_text(f"needle {i}")
        (self.vault / "Big/Deep").mkdir()
        (self.vault / "Big/Deep/Inner.md").write_text("needle inner")
        (self.vault / "Outer.md").write_text("needle outer")
        self.start()
        for folder in ("Small", "Big"):
            self.mouse(f".tree-row[data-path='{folder}'] .tree-item")
        self.visible(".tree-files[data-folder=Big]")
        # Five files fit without a scroller. Of nine, five show, with dots in the sixth place.
        self.assertEqual(1, self.js("document.querySelectorAll('.tree-files').length"))
        shown = """(() => {
          const box = document.querySelector('.tree-files').getBoundingClientRect()
          return Array.from(document.querySelectorAll('.tree-files .tree-row')).filter(row => {
            const r = row.getBoundingClientRect()
            return r.top >= box.top - 1 && r.bottom <= box.bottom + 1
          }).map(row => row.dataset.path)
        })()"""
        self.assertEqual([f"Big/Big {i}.md" for i in range(1, 6)], self.js(shown))
        lefts = """['.tree-files .tree-row','.tree-row.nested:not(.folder)'].map(s => {
          const all = Array.from(document.querySelectorAll(s))
          const r = all[all.length-1].getBoundingClientRect()
          return [r.left,r.width]
        })"""
        first, last = self.js(lefts)
        self.assertEqual(first, last)
        self.assertEqual("4 more files", self.js("document.querySelector('.tree-more').dataset.tip"))
        self.mouse(".tree-more")
        self.until(lambda: self.js("document.querySelector('.tree-more').style.visibility") == "hidden")
        self.assertEqual([f"Big/Big {i}.md" for i in range(5, 10)], self.js(shown))
        # Opening a file redraws the tree and keeps the place.
        self.mouse(".tree-row[data-path='Big/Big 9.md'] .tree-item")
        self.visible(".tree-row.current[data-path='Big/Big 9.md']")
        self.assertIn("Big/Big 9.md", self.js(shown))
        # The folder menu searches only that folder, with the same popup as Ctrl+K.
        self.tree_options("Big")
        self.mouse(".menu [aria-label='Search in folder']")
        self.visible(".quick .choice")
        titles = "Array.from(document.querySelectorAll('.quick .choice'), c => c.getAttribute('aria-label'))"
        self.assertEqual(10, len(self.js(titles)))
        self.type("needle")
        self.until(lambda: "Search results in Big" in self.js("document.querySelector('.quick').textContent"))
        self.assertEqual({"Inner", *(f"Big {i}" for i in range(1, 10))}, set(self.js(titles)))
        self.key(Qt.Key_A, Qt.ControlModifier)
        self.type("inner")
        self.until(lambda: self.js(titles) == ["Inner"])
        self.key(Qt.Key_Return)
        self.visible(".tree-row.current[data-path='Big/Deep/Inner.md']")

    def test_closing_with_autosave_off_asks_first(self):
        self.autosave(False)
        plan, other = self.vault / "Plan.md", self.vault / "Other.md"
        plan.write_text("plan")
        other.write_text("other")
        os.utime(plan, (1, 1))
        self.start()

        def edit(path, text):
            self.mouse(f".tree-row[data-path='{path}'] .tree-item")
            self.until(lambda: self.js("document.querySelector('.tab.selected').dataset.path") == path)
            self.mouse(".pane.active .cm-content .cm-line:last-child")
            self.key(Qt.Key_End, Qt.ControlModifier)
            self.type(text)
            self.visible(".tab.selected.dirty")

        tabs = "document.querySelectorAll('.tab').length"
        edit("Plan.md", " draft")
        count = self.js(tabs)
        self.key(Qt.Key_W, Qt.ControlModifier)
        self.mouse(".unsaved [aria-label=Cancel]")
        self.assertEqual(count, self.js(tabs))
        self.visible(".tab.selected.dirty")
        self.key(Qt.Key_W, Qt.ControlModifier)
        self.mouse(".unsaved [aria-label='Don’t save']")
        self.until(lambda: not self.js("!!document.querySelector('.tab[data-path=\"Plan.md\"]')"))
        self.assertEqual("plan", plan.read_text())
        # Reopening shows the file, not the discarded text.
        edit("Plan.md", " again")
        self.assertIn("plan again", self.js("document.querySelector('.cm-content').innerText"))
        self.window.close()
        self.visible(".unsaved")
        self.key(Qt.Key_Escape)
        self.until(lambda: not self.js("!!document.querySelector('.unsaved')"))
        self.assertTrue(self.window.isVisible())
        self.assertEqual("plan", plan.read_text())
        self.window.close()
        self.mouse(".unsaved .primary")
        self.until(lambda: not self.window.isVisible())
        self.assertEqual("plan again", plan.read_text())
        self.assertEqual("other", other.read_text())

    def test_quit_without_saving_when_autosave_is_off(self):
        self.autosave(False)
        note = self.vault / "Plan.md"
        note.write_text("plan")
        self.start()
        self.mouse(".cm-content .cm-line:last-child")
        self.type("x")
        self.window.close()
        self.mouse(".unsaved [aria-label='Don’t save']")
        self.until(lambda: not self.window.isVisible())
        self.assertEqual("plan", note.read_text())

    def test_external_edit_and_close_flush(self):
        self.start()
        note = self.create("Plans")
        note.write_text("outside edit")
        self.type("inside edit")
        self.visible(".conflict")
        self.assertEqual("outside edit", note.read_text())
        self.mouse(".conflict .primary")
        self.key(Qt.Key_Return)
        copy = self.vault / "Plans copy.md"
        self.until(lambda: copy.exists() and "inside edit" in copy.read_text())
        self.mouse(".cm-content .cm-line:last-child")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.type(" on close")
        self.window.close()
        self.until(lambda: not self.window.isVisible())
        self.assertEqual("outside edit", note.read_text())
        self.assertIn("inside edit on close", copy.read_text())

    def test_external_reload_and_missing_file_recovery(self):
        note = self.vault / "Field.md"
        note.write_text("# Before\n")
        self.start()
        note.write_text("# After\n\nNew text")
        self.key(Qt.Key_F5)
        self.until(lambda: self.js("document.querySelector('.md-h1')?.innerText === 'After'"))
        note.unlink()
        self.mouse(".cm-content .cm-line:last-child")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.type(" still in the editor")
        self.visible(".conflict")
        self.assertIn("moved or deleted", self.js("document.querySelector('.conflict').innerText"))
        self.mouse(".conflict .primary")
        self.key(Qt.Key_Return)
        copy = self.vault / "Field copy.md"
        self.until(lambda: copy.exists() and "still in the editor" in copy.read_text())
        self.assertFalse(note.exists())
        self.assertEqual("# After\n\nNew text still in the editor", copy.read_text())

    def test_image_picker_clipboard_and_corner_resize(self):
        from PyQt5.QtGui import QColor, QImage

        image = QImage(420, 160, QImage.Format_RGB32)
        image.fill(QColor("#667788"))
        asset = self.directory / "Blue sky.png"
        self.assertTrue(image.save(str(asset)))
        self.start()
        note = self.create("Images")
        with patch.object(QFileDialog, "getOpenFileName", return_value=(str(asset), "")):
            self.mouse(".image-tool")
            self.visible(".picture img")
        self.hover(".picture")
        self.drag(".image-handle", -100, -40)
        self.until(lambda: "![Blue sky|320](assets/Blue%20sky.png)" in note.read_text())
        self.assertEqual((self.vault / "assets" / asset.name).read_bytes(), asset.read_bytes())
        self.hover(".picture")
        self.drag(".image-handle", 40, 20)
        self.until(lambda: "![Blue sky|360](assets/Blue%20sky.png)" in note.read_text())
        self.hover(".picture")
        self.mouse(".picture .image-reset")
        self.until(lambda: "![Blue sky](assets/Blue%20sky.png)" in note.read_text())
        self.mouse(".cm-content .cm-line:last-child")
        self.app.clipboard().setImage(image)
        self.key(Qt.Key_V, Qt.ControlModifier)
        self.until(lambda: self.js("document.querySelectorAll('.picture img').length === 2"))

    def test_folder_palette_settings_vault_switch_and_restore(self):
        other = self.directory / "Other"
        other.mkdir()
        (other / "Other.md").write_text("# Welcome\n\n")
        self.start()
        self.key(Qt.Key_N, Qt.ControlModifier | Qt.ShiftModifier)
        self.type("Journal")
        self.key(Qt.Key_Return)
        self.visible(".tree-row.folder")
        self.create("Monday")
        note = self.vault / "Journal" / "Monday.md"
        self.assertTrue(note.exists())
        self.type("last change")
        with patch.object(QFileDialog, "getExistingDirectory", return_value=str(other)):
            self.key(Qt.Key_O, Qt.ControlModifier)
            self.until(lambda: "Other" in self.window.windowTitle())
        self.assertIn("last change", note.read_text())
        self.mouse(".vault-choice")
        self.mouse(".menu .row-button:last-child")
        self.until(lambda: "Monday" in self.window.windowTitle())
        self.key(Qt.Key_P, Qt.ControlModifier | Qt.ShiftModifier)
        self.type("settings")
        self.key(Qt.Key_Return)
        self.visible(".settings-open #inspector .settings-panel")
        self.mouse(".settings-nav [aria-label=Appearance]")
        self.mouse(".setting-choice[data-value='dark']")
        self.until(lambda: self.js("document.documentElement.dataset.theme === 'dark'"))
        self.assertFalse(self.js("!!document.querySelector('.modal')"))

    def test_shared_header_and_color_levels(self):
        note = self.vault / "Example.md"
        markdown = (
            "# Example\n\n> [!TIP] A hint\n\n#fieldwork #ocean\n\n"
            "| Topic |\n| --- |\n| #fieldwork |\n"
        )
        note.write_text(markdown)
        self.start()
        self.assertEqual("#0080ff", self.js("document.documentElement.dataset.accent"))
        self.assertTrue(
            self.js("""
          (() => {
            const rect = selector => document.querySelector(selector).getBoundingClientRect()
            const sheet = rect('#sheet'), top = rect('#topbar')
            const main = rect('#main'), right = rect('#inspector')
            const content = main.top + parseFloat(getComputedStyle(document.querySelector('#main')).paddingTop)
            return sheet.top > 0 && sheet.right < innerWidth && top.left > sheet.left
              && top.right > right.left && top.right < sheet.right
              && Math.abs(top.bottom - content) < .1 && Math.abs(content - right.top) < .1 && main.right === right.left
          })()
        """)
        )

        def background(selector):
            return self.js(
                f"getComputedStyle(document.querySelector({json.dumps(selector)})).backgroundColor"
            )

        def color(selector):
            return self.js(
                f"getComputedStyle(document.querySelector({json.dumps(selector)})).color"
            )

        def check_brand():
            large, small = self.js("""
                Array.from(document.querySelectorAll('.logo path'), p => getComputedStyle(p).fill)
            """)
            self.assertEqual(large, color(".wordmark-kite"))
            self.assertNotEqual(large, small)
            return large

        self.assertEqual(color(".wordmark"), "rgb(0, 0, 0)")
        previous_brand = check_brand()
        clear = "rgba(0, 0, 0, 0)"
        self.assertEqual(background(".tree-row.current"), background("#panes"))
        # Utility controls are bare glyphs; only the primary action of an area is filled.
        for selector in (".new-note", ".new-folder", ".show-settings", ".history"):
            self.assertEqual(clear, background(selector))
        # Search and vault are white boxes; New note/New folder and Palette/Settings are accent pairs.
        self.assertNotEqual(clear, background(".search-button"))
        self.assertNotEqual(clear, background(".split-button"))
        self.assertTrue(self.js("!!document.querySelector('.panel-group [data-panel=tags]')"))
        self.assertNotEqual(clear, background(".insert"))
        self.assertNotEqual(background(".insert"), background(".outline-entry.active"))
        bold = "[data-action=bold]"
        for action in ("italic", "link", "image", "table", "quote", "highlight", "callout", "divider"):
            self.assertEqual(clear, background(f"[data-action={action}]"))
        # Only tools whose color describes their result get a hue of their own.
        for action in ("link", "highlight"):
            self.assertNotEqual(color(f"[data-action={action}]"), color(bold))
        for action in ("italic", "image", "table", "quote", "callout", "divider"):
            self.assertEqual(color(f"[data-action={action}]"), color(bold))
        self.assertNotEqual(background(".md-callout"), background("#main"))
        self.mouse("[data-panel=tags]")
        self.visible(".tag-entry[aria-label=fieldwork]")
        original = background(".md-tag[data-tag=fieldwork]")
        self.assertNotEqual(original, background(".md-tag[data-tag=ocean]"))
        for selector in (
            ".cell-preview .md-tag",
            ".tag-chip",
            ".tag-entry[aria-label=fieldwork] .icon",
        ):
            self.assertEqual(original, background(selector))

        self.mouse(".show-settings")
        self.mouse(".settings-nav [aria-label=Appearance]")
        for name, accent in (
            ("Violet", "#8000ff"), ("Charcoal", "#202020"), ("Pearl", "#dfdfdf"), ("Azure", "#0080ff")
        ):
            self.mouse(f".accent-option[aria-label={name}]")
            self.assertEqual(accent, self.js("document.documentElement.dataset.accent"))
            current_brand = check_brand()
            self.assertEqual(current_brand, background(".accent-option[aria-pressed=true]"))
            self.assertNotEqual(previous_brand, current_brand)
            previous_brand = current_brand
            self.assertEqual(original, background(".md-tag[data-tag=fieldwork]"))
            # Insert uses the contrast-adjusted accent, with a white label in light mode.
            self.until(lambda: color(".insert") == "rgb(255, 255, 255)")
        self.mouse(".setting-choice[data-value=dark]")
        self.assertEqual(color(".wordmark"), "rgb(255, 255, 255)")
        self.assertEqual(previous_brand, check_brand())
        self.assertNotEqual(original, background(".md-tag[data-tag=fieldwork]"))
        self.mouse("[aria-label='Split editor']")
        self.visible(".pane + .split-rail + .pane")
        # Qt updates innerWidth before delivering the resize event to the editor.
        # Measure the controls after the application's resize listener has run.
        self.js("window.addEventListener('resize', () => { window.measuredWidth = innerWidth })")
        for width in (1400, 1050, 750):
            self.window.resize(width, 780)
            self.until(lambda width=width: self.js("window.measuredWidth") == width)
            self.assertTrue(
                self.js("""
              ['#topbar','#toolbar','#inspector-tabs','.panel-tabs','.accent-grid']
                .every(selector => {
                  const node = document.querySelector(selector)
                  return node.clientWidth > 0 && node.scrollWidth <= node.clientWidth + 1
                })
            """),
                width,
            )
        self.assertEqual(note.read_text(), markdown)

    def test_split_panes_stack_and_resize_in_narrow_browser_layout(self):
        (self.vault / "Plan.md").write_text("# Plan\n\nA note in both panes.\n")
        self.start()
        self.mouse("[aria-label='Split editor']")
        self.visible(".split-rail")
        # The same editor can open in a browser narrower than the desktop minimum.
        self.window.setMinimumSize(320, 400)
        self.window.resize(390, 800)
        self.visible(".stacked .split-rail")
        self.assertLess(self.point(".pane:first-child").y(), self.point(".pane:last-child").y())
        self.assertEqual(self.point(".pane:first-child").x(), self.point(".pane:last-child").x())
        before = self.point(".split-rail").y()
        self.drag(".split-rail", 0, -45)
        self.assertLess(self.point(".split-rail").y(), before - 30)
        self.window.resize(1100, 800)
        self.visible(".split:not(.stacked) .split-rail")
        self.assertLess(self.point(".pane:first-child").x(), self.point(".pane:last-child").x())
        self.assertEqual(self.point(".pane:first-child").y(), self.point(".pane:last-child").y())
        self.assertEqual(self.js("document.querySelectorAll('.pane .md-h1').length"), 2)

    def test_save_dot_tracks_edits_before_line_number(self):
        note = self.vault / "Draft.md"
        note.write_text("Draft")
        self.start()
        self.visible("#status > .save-indicator + #caret")
        self.visible(".save-dot:not(.pending)")
        self.mouse(".cm-content")
        dot_left = "document.querySelector('.save-dot').getBoundingClientRect().left"
        initial = self.js(dot_left)
        self.type("xxxxxxxxxx")
        self.visible(".save-dot.pending")
        self.assertEqual(self.js(dot_left), initial)
        self.mouse(".save-indicator")
        self.visible(".save-dot:not(.pending)")
        self.assertEqual(self.js(dot_left), initial)
        self.assertIn("x", note.read_text())

    def test_top_bar_buttons_have_independent_preferences(self):
        (self.vault / "Plan.md").write_text("# Plan")
        self.start()
        order = "#workspace-actions > .top-star + .page-tool + .export-tool + .cleanup-tool + [aria-label='Split editor']"
        self.visible(order)
        self.mouse(".show-settings")
        self.mouse("[aria-label='Formatting toolbar']")
        self.visible(order)
        prefs = self.config / "preferences.json"
        buttons = [
            ("Favorite button", "favoriteButton", ".top-star"),
            ("Page view button", "pageViewButton", ".page-tool"),
            ("Export button", "exportButton", ".export-tool"),
        ]
        for label, key, selector in buttons:
            switch = f"[aria-label='{label}']"
            self.mouse(switch)
            self.assertFalse(self.js(f"!!document.querySelector('#workspace-actions {selector}')"))
            for _, _, other in buttons:
                if other != selector:
                    self.visible("#workspace-actions " + other)
            self.until(
                lambda key=key: prefs.exists() and json.loads(prefs.read_text()).get(key) is False
            )
            self.mouse(switch)
            self.visible(order)
        self.mouse(".page-tool")
        self.visible(".cm-editor.page-mode")
        self.visible(".page-tool[aria-pressed=true]")
        self.mouse(".page-tool")
        self.visible(".page-tool[aria-pressed=false]")

    def test_tab_bar_optional_buttons(self):
        (self.vault / "Plan.md").write_text("# Notes\n\nan plan")
        self.start()
        self.visible("#navigation-actions .history")
        for selector in (".mode-tool", ".find-tool"):
            self.assertFalse(self.js(f"!!document.querySelector('#workspace-actions {selector}')"))
        self.mouse(".show-settings")
        prefs = self.config / "preferences.json"
        saved = lambda key, value: self.until(
            lambda: prefs.exists() and json.loads(prefs.read_text()).get(key) == value
        )

        self.mouse("[aria-label='Mode button']")
        saved("modeButton", True)
        self.visible("#workspace-actions .top-star + .mode-tool[aria-pressed=false] + .page-tool")
        self.mouse(".mode-tool")
        self.visible(".mode-tool[aria-pressed=true]")
        self.visible(".view-mode")
        self.assertIn("Source", self.js("document.querySelector('.view-mode').textContent"))
        self.mouse(".mode-tool")
        self.visible(".mode-tool[aria-pressed=false]")

        self.mouse("[aria-label='Find button']")
        saved("findButton", True)
        self.visible("#workspace-actions .export-tool + .cleanup-tool + .find-tool + [aria-label='Split editor']")
        self.mouse(".find-tool")
        self.visible(".cm-search.find-box")
        self.type("an")
        self.until(lambda: self.js("document.querySelector('.find-count').textContent") == "1 of 2")
        self.key(Qt.Key_Return)
        self.until(lambda: self.js("document.querySelector('.find-count').textContent") == "2 of 2")
        self.mouse(".find-option[aria-label='Match whole word']")
        self.until(lambda: self.js("document.querySelector('.find-count').textContent") == "1 of 1")
        self.mouse(".find-expand")
        self.visible(".find-replace .find-input")
        self.type("AN")
        self.mouse(".find-action[aria-label='Replace all']")
        self.until(lambda: (self.vault / "Plan.md").read_text() == "# Notes\n\nAN plan")
        self.key(Qt.Key_Escape)
        self.assertFalse(self.js("!!document.querySelector('.cm-search')"))

        theme = "document.documentElement.dataset.theme"
        self.mouse("[aria-label='Color mode button']")
        saved("colorModeButton", True)
        self.visible(".color-mode-tool[data-mode=light]")
        self.mouse(".color-mode-tool")
        self.visible(".color-mode-tool[data-mode=dark]")
        self.assertEqual("dark", self.js(theme))
        saved("theme", "dark")
        self.mouse(".color-mode-tool")
        self.visible(".color-mode-tool[data-mode=system]")
        self.mouse(".color-mode-tool")
        self.visible(".color-mode-tool[data-mode=light]")
        self.assertEqual("light", self.js(theme))

        self.assertEqual(
            self.js("Array.from(document.querySelectorAll('.settings-heading'),h=>h.textContent)").count(
                "Tab bar buttons"
            ),
            1,
        )
        self.assertEqual("Page view", self.js(
            "document.querySelector(\"[aria-label='Page view button'] .setting-label\").textContent"))

        self.mouse("[aria-label='Back and forward buttons']")
        saved("navigationButtons", False)
        self.assertFalse(self.js("!!document.querySelector('#navigation-actions .history')"))

        self.mouse("[aria-label='Split button']")
        saved("splitButton", False)
        self.assertFalse(self.js("!!document.querySelector(\"[aria-label='Split editor']\")"))
        self.mouse("[aria-label='More actions']")
        self.mouse(".menu [aria-label='Split editor']")
        # While split, the button stays so the panes can be merged.
        self.visible("[aria-label='Merge split panes']")
        self.mouse("[aria-label='Merge split panes']")
        self.assertFalse(self.js("!!document.querySelector(\"[aria-label='Split editor']\")"))

    def test_settings_live_profile_accent_typography_and_preferences(self):
        note = self.vault / "Page.md"
        note.write_text("# Style\n\nA line of text.\n")
        self.start()
        self.mouse(".show-settings")
        self.visible("#inspector .settings-panel")
        self.assertFalse(self.js("!!document.querySelector('.modal')"))
        self.assertEqual(
            self.js(
                "Array.from(document.querySelectorAll('.settings-nav button'),b=>b.textContent)"
            ),
            ["General", "Appearance", "Editor", "Files"],
        )
        self.assertFalse(self.js("!!document.querySelector('[aria-label=\"Compact file tree\"]')"))
        self.mouse(".settings-nav [aria-label=Appearance]")
        self.mouse(".accent-option[aria-label='Orange']")
        self.assertEqual("#ff8000", self.js("document.documentElement.dataset.accent"))
        opposite = "document.querySelector('[aria-label=\"Opposite hex code\"]').value"
        small = "getComputedStyle(document.querySelector('.logo path:last-child')).fill"
        self.assertEqual(self.js(opposite), "#0080FF")
        self.mouse("[aria-label='Opposite hex code']")
        self.key(Qt.Key_A, Qt.ControlModifier)
        self.type("FA256B")
        self.assertEqual(self.js(small), "rgb(250, 37, 107)")
        self.mouse(".reset-opposite")
        self.assertEqual(self.js(small), "rgb(0, 128, 255)")
        self.assertEqual(self.js(opposite), "#0080FF")
        # The workspace frame stays a neutral gray with only a hint of the accent.
        self.assertEqual(
            "#f0edea",
            self.js(
                "getComputedStyle(document.documentElement).getPropertyValue('--backdrop').trim()"
            ),
        )
        self.assertEqual(
            "rgb(255, 255, 255)",
            self.js("getComputedStyle(document.querySelector('#panes')).backgroundColor"),
        )
        self.assertEqual(
            "rgb(241, 241, 242)",
            self.js("getComputedStyle(document.querySelector('#main')).backgroundColor"),
        )
        self.mouse(".settings-nav [aria-label=Editor]")
        self.mouse("[aria-label='Editor font']")
        self.assertGreater(self.js("document.querySelectorAll('.dropdown-option').length"), 6)
        self.mouse(".dropdown-option[data-value=serif]")
        self.assertEqual("serif", self.js("document.documentElement.dataset.font"))
        self.assertIn("Georgia", self.js("getComputedStyle(document.querySelector('.wordmark')).fontFamily"))
        self.assertTrue(self.js("""
            (() => {
              const word = document.querySelector('.wordmark')
              const style = getComputedStyle(word)
              const ctx = document.createElement('canvas').getContext('2d')
              ctx.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily
              const p = ctx.measureText('P')
              const logo = document.querySelector('.logo')
              const height = logo.getScreenCTM().d * logo.viewBox.baseVal.height
              return Math.abs(p.actualBoundingBoxAscent + p.actualBoundingBoxDescent - height) <= 1
                && word.getBoundingClientRect().right < document.querySelector('#toggle-left').getBoundingClientRect().left
            })()
        """))
        self.js("""
            (() => {
              const input = document.querySelector('.font-size')
              input.value=19
              input.dispatchEvent(new Event('input'))
            })()
        """)
        self.assertEqual(
            "19px", self.js("getComputedStyle(document.querySelector('.cm-editor')).fontSize")
        )
        self.mouse(".settings-nav [aria-label=Appearance]")
        self.mouse("[aria-label='Accent hex code']")
        self.key(Qt.Key_A, Qt.ControlModifier)
        self.type("103250")
        self.assertEqual("#103250", self.js("document.documentElement.dataset.accent"))
        self.assertFalse(self.js("!!document.querySelector('[aria-label=\"Page hex code\"]')"))
        self.mouse(".settings-nav [aria-label=General]")
        self.mouse("[aria-label='Formatting toolbar']")
        self.assertTrue(self.js("document.querySelector('#toolbar').hidden"))
        self.mouse("[aria-label='Status bar']")
        self.assertTrue(self.js("document.querySelector('#status').hidden"))
        self.mouse(".account")
        self.type("Taylor Morgan")
        self.assertEqual("TM", self.js("document.querySelector('.avatar').textContent"))
        prefs = self.config / "preferences.json"
        self.until(lambda: prefs.is_file() and "Taylor Morgan" in prefs.read_text())
        data = json.loads(prefs.read_text())
        self.assertEqual(data["accentColor"], "#103250")
        self.assertNotIn("paperColor", data)
        self.assertEqual(data["font"], "serif")
        self.assertEqual(data["size"], 19)
        self.assertFalse(data["toolbar"])
        self.assertFalse(data["statusBar"])
        self.mouse(".restore-settings")
        self.assertEqual("#0080ff", self.js("document.documentElement.dataset.accent"))
        self.visible("#toolbar")
        self.visible("#status")
        self.assertEqual(
            "Taylor Morgan", self.js("document.querySelector('.profile-name').textContent")
        )
        self.assertEqual(note.read_text(), "# Style\n\nA line of text.\n")

    def test_rail_and_settings_when_window_is_narrow(self):
        self.start()
        self.mouse("[aria-label='Hide sidebar']")
        self.visible("#workspace.rail .new-note")
        self.assertEqual(0, self.js("document.querySelector('#navigation').offsetWidth"))
        self.assertLessEqual(self.js("document.querySelector('#sidebar').offsetWidth"), 60)
        self.assertTrue(
            self.js("""
          ['.new-note','.new-folder','.search-button','#utilities button','.show-settings','.account']
            .every(s => {const r=document.querySelector(s).getBoundingClientRect()
              return r.width>=30 && r.x>=0 && r.right<=60})
        """)
        )
        self.mouse(".search-button")
        self.visible(".quick-input")
        self.key(Qt.Key_Escape)
        self.create("Rail")
        self.mouse("[aria-label='Show sidebar']")
        self.visible(".tree-row.current")
        self.mouse("[aria-label='Hide note sidebar']")
        self.key(Qt.Key_Comma, Qt.ControlModifier)
        self.mouse(".settings-nav [aria-label=Appearance]")
        self.visible(".settings-open #inspector .accent-grid")
        self.window.resize(750, 580)
        self.visible("#workspace.rail #inspector .settings-panel")
        self.assertTrue(self.js("""
            (() => {
              const boxes = Array.from(document.querySelectorAll('.accent-option'),
                item => item.getBoundingClientRect())
              return boxes.length === 12 && boxes.slice(0,6).every((box,i) =>
                box.top === boxes[0].top && box.left === boxes[i+6].left && box.bottom < boxes[i+6].top)
            })()
        """))
        self.mouse(".accent-option[aria-label='Violet']")
        self.assertEqual("#8000ff", self.js("document.documentElement.dataset.accent"))
        self.mouse("[data-panel='outline']")
        self.visible(".outline-entry")
        self.mouse("[data-panel='tags']")
        self.visible(".all-tags")
        self.mouse("[aria-label='Hide note sidebar']")
        self.mouse(".show-settings")
        self.visible(".settings-open #inspector .settings-panel")

    def test_source_settings_and_split_stay_in_sync(self):
        note = self.vault / "Live.md"
        note.write_text("# Hello\n\n$$x$$\n\n")
        self.start()
        self.mouse("[aria-label='Split editor']")
        self.mouse(".view-mode")
        self.visible(".mode-source .cm-lineNumbers")
        self.mouse(".show-settings")
        self.mouse(".settings-nav [aria-label=Editor]")
        self.js("document.querySelector('[aria-label=\"Source line numbers\"]').click()")
        self.assertFalse(self.js("!!document.querySelector('.cm-lineNumbers')"))
        self.mouse(".md-math .edit-block")
        self.type("a^2")
        self.visible(".md-math.editing .katex")
        self.assertIn(
            "$$a^2$$", self.js("document.querySelector('.mode-source .cm-content').innerText")
        )
        self.mouse(".settings-nav [aria-label=Appearance]")
        self.mouse(".accent-option[aria-label='Cyan']")
        self.assertEqual("a^2", self.js("document.querySelector('.md-math .block-input').value"))
        self.mouse(".md-math .block-done")
        self.until(lambda: "$$a^2$$" in note.read_text())
        self.mouse("[data-panel='outline']")
        self.mouse(".show-settings")
        self.mouse(".settings-nav [aria-label=Editor]")
        self.js("document.querySelector('[aria-label=\"Source line numbers\"]').click()")
        self.visible(".mode-source .cm-lineNumbers")
        self.assertFalse(self.js("!!document.querySelector('.modal')"))

    def test_setting_search_scope_and_mode_specific_editor_colors(self):
        original = self.vault / "Draft.md"
        original.write_text("# My draft\n\nThis #project")
        other = self.directory / "Other"
        other.mkdir()
        (other / "Other.md").write_text("# Other")
        self.start()
        self.mouse(".show-settings")
        self.mouse(".settings-query")
        self.type("drc")
        self.visible(".file-format:not([hidden])")
        self.assertTrue(
            self.js(
                "document.querySelector('.file-format:not([hidden])').innerText.includes('.drc')"
            )
        )
        self.assertEqual(
            1, self.js("document.querySelectorAll('.file-format:not([hidden])').length")
        )
        self.key(Qt.Key_Escape)
        self.visible(".settings-nav [aria-label=General][aria-pressed=true]")
        self.type("current line")
        self.mouse("[aria-label='Highlight current line']")
        self.visible(".cm-activeLine")
        self.mouse(".settings-nav [aria-label=Appearance]")
        self.mouse(".editor-option[aria-label=Linen]")
        editor = "getComputedStyle(document.querySelector('#panes')).backgroundColor"
        self.assertEqual("rgb(252, 247, 238)", self.js(editor))
        self.mouse(".setting-choice[data-value=dark]")
        self.mouse(".editor-option[aria-label=Midnight]")
        self.assertEqual("rgb(20, 32, 51)", self.js(editor))
        self.mouse(".setting-choice[data-value=light]")
        self.assertEqual("rgb(252, 247, 238)", self.js(editor))
        self.mouse("[aria-label='This vault']")
        self.mouse(".settings-nav [aria-label=Editor]")
        self.mouse("[aria-label='Increase font size (px)']")
        self.mouse("[aria-label='Decrease line height']")
        self.mouse("[aria-label='Code font']")
        self.mouse(".dropdown-option[data-value=courier]")
        self.assertIn("Courier", self.js("getComputedStyle(document.querySelector('.wordmark-kite')).fontFamily"))
        self.mouse("[aria-label='Show line numbers']")
        self.visible(".mode-live .cm-lineNumbers")
        self.mouse("[aria-label='Close settings']")
        noteSize = "getComputedStyle(document.querySelector('.cm-editor')).fontSize"
        self.assertEqual(self.js(noteSize), "17px")
        with patch.object(QFileDialog, "getExistingDirectory", return_value=str(other)):
            self.key(Qt.Key_O, Qt.ControlModifier)
            self.until(lambda: "Other" in self.window.windowTitle())
        self.assertEqual(self.js(noteSize), "16px")
        self.assertEqual(self.js(editor), "rgb(252, 247, 238)")
        self.assertFalse(self.js("!!document.querySelector('.cm-lineNumbers')"))
        self.mouse(".vault-choice")
        self.mouse(".menu .row-button:last-child")
        self.until(lambda: "Draft" in self.window.windowTitle())
        self.assertEqual(self.js(noteSize), "17px")
        self.visible(".mode-live .cm-lineNumbers")
        self.assertEqual(
            self.js("document.documentElement.style.getPropertyValue('--leading')"), "1.65"
        )
        self.assertIn(
            "Courier", self.js("document.documentElement.style.getPropertyValue('--code-font')")
        )
        self.mouse(".show-settings")
        self.visible("[aria-label='This vault'][aria-pressed=true]")
        self.mouse(".restore-settings")
        self.assertEqual(self.js(noteSize), "16px")
        self.assertEqual(original.read_text(), "# My draft\n\nThis #project")

    def test_source_files_use_highlighting_and_plain_text_editing(self):
        samples = {
            "py": ('#comment\nclass Sample:\n    def gain(self):\n        return "value"', "class"),
            "tck": ('proc sample {x} {\n  puts "text"\n}', "proc"),
            "il": ("; comment\nprocedure(test() 1)", "procedure"),
            "sp": ("* SPICE\n.subckt inv a b\nM1 a b gnd gnd nmos l=180n\n.ends", ".subckt"),
            "tran": (".tran 1n 10u", ".tran"),
            "tb": (".include inc.sp\nV1 a 0 dc 1.2", ".include"),
            "cdl": (".subckt buffer a b\n.ends", ".subckt"),
            "scs": ("simulator lang=spectre\ntran1 tran stop=1n", "simulator"),
            "va": ("module amp(in,out);\n  analog V(out) <+ V(in);\nendmodule", "analog"),
            "drc": ("LAYER metal 21\nINTERNAL metal < 0.16", "LAYER"),
            "lef": ("LAYER metal\n WIDTH 1.2 ;\nEND metal", "LAYER"),
        }
        (self.vault / "Draft.md").write_text("# My draft")
        for suffix, (source, _) in samples.items():
            (self.vault / ("sample." + suffix)).write_text(source)
        self.start()
        for suffix, (source, keyword) in samples.items():
            with self.subTest(suffix=suffix):
                self.mouse(f".tree-row[data-path='sample.{suffix}'] .tree-item")
                self.visible(".code-file .cm-lineNumbers")
                self.until(
                    lambda keyword=keyword: (
                        self.js(
                            "Array.from(document.querySelectorAll('.code-file .syn-keyword'),n=>n.textContent)"
                        ).count(keyword)
                        > 0
                    )
                )
                self.assertTrue(self.js("document.querySelector('#toolbar').hidden"))
                self.assertFalse(
                    self.js(
                        "!!document.querySelector('.page-tool,.export-tool,.view-mode,.md-tag,.md-h1')"
                    )
                )
                self.assertEqual((self.vault / ("sample." + suffix)).read_text(), source)
        self.mouse(".tree-row[data-path='sample.py'] .tree-item")
        self.mouse(".outline-entry[aria-label=gain]")
        self.key(Qt.Key_M, Qt.ControlModifier | Qt.ShiftModifier)
        self.visible(".code-file .cm-lineNumbers")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.key(Qt.Key_Return)
        self.key(Qt.Key_Home)
        self.key(Qt.Key_Home)
        self.type("#example")
        self.mouse("[aria-label='Split editor']")
        self.assertEqual(2, self.js("document.querySelectorAll('.code-file').length"))
        self.mouse(".pane:last-child .cm-content")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.type(" 42")
        self.key(Qt.Key_S, Qt.ControlModifier)
        self.until(lambda: (self.vault / "sample.py").read_text().endswith("#example 42"))
        self.assertTrue(
            self.js(
                "document.querySelector('.pane:first-child .cm-content').innerText.includes('#example 42')"
            )
        )
        self.mouse(".tree-row[data-path='Draft.md'] .tree-item")
        self.visible(".mode-live .md-h1")
        self.visible("#toolbar .insert")
        self.mouse(".pane:first-child .cm-content")
        self.key(Qt.Key_P, Qt.ControlModifier | Qt.ShiftModifier)
        self.type("numbered list")
        self.visible(".quick-list .no-results")
        self.key(Qt.Key_Escape)

    def test_gds_read_only_controls_layers_and_split(self):
        raw = (Path(__file__).parent / "samples/layout.gds.in").read_bytes()
        chip = self.vault / "chip.gds"
        chip.write_bytes(raw)
        (self.vault / "bad.gds").write_bytes(b"invalid")
        (self.vault / "Note.md").write_text("# A note")
        self.start()
        self.mouse(".tree-row[data-path='chip.gds'] .tree-item")
        self.visible(".layout-canvas")
        self.assertFalse(
            self.js(
                "!!document.querySelector('.cm-content,.save-indicator,.view-mode,.export-tool')"
            )
        )
        self.assertEqual(
            "2 µm × 800 nm", self.js("document.querySelector('.layout-info').innerText")
        )
        self.assertEqual(4, self.js("document.querySelectorAll('.layer-row').length"))
        self.mouse("[aria-label='Layer 1/0']")
        self.visible("[aria-label='Layer 1/0'][aria-pressed=false]")
        self.mouse("[aria-label='Zoom in']")
        # The readout is painted on the next animation frame, which software GL can delay.
        self.until(
            lambda: self.js("document.querySelector('.layout-zoom').innerText") == "133%",
            what="zoom readout 133%",
        )
        self.drag(".layout-canvas", 30, 40)
        self.mouse("[aria-label='Fit layout']")
        self.mouse(".layout-cell")
        self.mouse(".dropdown-option[data-value=CORE]")
        self.assertEqual(2, self.js("document.querySelectorAll('.layer-row').length"))
        self.mouse(".all-layers")
        self.visible(".layer-row[aria-pressed=true]")
        self.mouse("[aria-label='Split editor']")
        self.assertEqual(2, self.js("document.querySelectorAll('.layout-canvas').length"))
        self.mouse(".tree-row[data-path='Note.md'] .tree-item")
        self.visible(".mode-live .md-h1")
        self.mouse(".layout-canvas")
        self.visible(".layout-legend")
        self.key(Qt.Key_S, Qt.ControlModifier)
        self.key(Qt.Key_M, Qt.ControlModifier | Qt.ShiftModifier)
        self.mouse(".tree-row[data-path='bad.gds'] .tree-item")
        self.visible(".layout-empty")
        self.assertEqual(chip.read_bytes(), raw)
        self.assertEqual((self.vault / "bad.gds").read_bytes(), b"invalid")


    # Outside notes, locks and single notes ---------------------------------

    def banner(self):
        return self.js("document.querySelector('.pane.active .note-banner')?.innerText || ''")

    def outside_status(self):
        return self.js("""(() => {
          const status = document.querySelector('#status')
          return status.querySelector('.outside-chip') ? status.querySelector('.crumbs').dataset.tip + ' ' + status.textContent : ''
        })()""")

    def read_only(self):
        return self.js(
            "document.querySelector('.pane.active .cm-content')?.getAttribute('aria-readonly') === 'true'"
        )

    def test_outside_note_asks_opens_read_only_and_allows_editing(self):
        other = self.directory / "Other"
        other.mkdir()
        plan = other / "Plan.md"
        plan.write_text("# Plan\n\nOutside text\n")
        (self.vault / "Inside.md").write_text("# Inside\n\nSee [the plan](../Other/Plan.md) now\n")
        self.start()
        self.mouse("[data-link='../Other/Plan.md']")
        self.visible(".outside-dialog .open-read-only")
        self.assertIn(plan.as_posix(), self.js("document.querySelector('.outside-path').textContent"))
        self.assertTrue(self.js("document.activeElement.classList.contains('open-read-only')"))
        self.key(Qt.Key_Return)
        self.visible("#status .outside-chip")
        self.assertIn("Read-only", self.outside_status())
        self.assertIn(plan.as_posix(), self.outside_status())
        self.until(lambda: self.js("document.querySelector('.tab.selected')?.dataset.path") == plan.as_posix())
        self.visible(".tab.selected .i-external-link")
        self.until(self.read_only, what="outside note opened read-only")
        self.assertEqual("", self.banner())
        self.mouse("#status .allow-editing")
        self.until(lambda: "Editing" in self.outside_status(), what="status bar to show Editing")
        self.until(lambda: not self.read_only(), what="editor to become editable")
        self.js("document.querySelector('.pane.active .cm-content').focus()")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.type(" more")
        self.until(lambda: "more" in plan.read_text(), what="outside edit saved")
        self.assertTrue(plan.read_text().startswith("# Plan"))

    def test_outside_dialog_cancel_and_always_allowed_folder(self):
        other = self.directory / "Other"
        other.mkdir()
        (other / "A.md").write_text("# A")
        (other / "B.md").write_text("# B")
        (self.vault / "Inside.md").write_text("# Inside\n\nFirst [A](../Other/A.md)\n\nThen [B](../Other/B.md)\n")
        self.start()
        self.mouse("[data-link='../Other/A.md']")
        self.visible(".outside-dialog")
        self.mouse(".outside-dialog .btn.quiet")
        self.until(lambda: not self.js("!!document.querySelector('.outside-dialog')"))
        self.assertEqual(1, self.js("document.querySelectorAll('.tab').length"))
        self.mouse("[data-link='../Other/A.md']")
        self.visible(".outside-dialog .outside-trust")
        self.mouse(".outside-dialog .outside-trust")
        self.mouse(".outside-dialog .open-read-only")
        self.visible("#status .outside-chip")
        self.mouse(".tab[data-path='Inside.md'] .tab-open")
        self.mouse("[data-link='../Other/B.md']")
        # The folder is allowed, so B opens read-only without asking.
        self.until(lambda: (other / "B.md").as_posix() in self.outside_status(), what="B to open without a dialog")
        self.assertFalse(self.js("!!document.querySelector('.outside-dialog')"))
        self.assertIn("Read-only", self.outside_status())
        trusted = json.loads((self.config / "trusted.json").read_text())
        self.assertEqual(list(trusted.values()), [[other.as_posix()]])
        self.mouse(".show-settings")
        self.mouse(".settings-panel [aria-label='Always allowed folders']")
        self.visible(".trusted-folder")
        self.mouse(".settings-panel [aria-label='Allowed this session']")
        self.visible(".allowed-note")
        self.assertEqual(["A.md", "B.md"], self.js(
            "Array.from(document.querySelectorAll('.allowed-note .allowed-name > :first-child'), n => n.textContent)"))
        self.mouse(".trusted-folder .untrust")
        self.visible(".trusted-empty")
        self.assertEqual(json.loads((self.config / "trusted.json").read_text()), {})

    def test_file_settings_list_what_the_vault_holds(self):
        (self.vault / "Note.md").write_text("# Note")
        (self.vault / "amp.sp").write_text("* amp")
        (self.vault / "models.lib").write_text("* lib")
        (self.vault / "models.lib").chmod(0o444)
        self.start()
        self.mouse(".show-settings")
        self.mouse(".settings-nav [aria-label=Files]")
        shown = "Array.from(document.querySelectorAll('.file-format'), n => n).filter(n => n.offsetHeight).length"
        self.assertEqual(2, self.js(shown))
        self.mouse("[aria-label='SPICE & CDL extensions']")
        rows = "Array.from(document.querySelectorAll('.extension-row')).filter(n => n.offsetHeight).map(n => n.querySelector('code').textContent)"
        self.assertEqual([".sp", ".lib"], self.js(rows))
        # The disk says read-only, so Write is off and cannot be switched on.
        state = "(() => { const c = document.querySelector(\"[aria-label='Write %s files']\"); return [c.getAttribute('aria-checked'),c.disabled] })()"
        self.assertEqual(["false", True], self.js(state % ".lib"))
        self.assertEqual(["true", False], self.js(state % ".sp"))
        self.assertEqual(["mixed", False], self.js(state % "all SPICE & CDL"))
        self.mouse(".more-types")
        self.assertEqual(13, self.js(shown))
        self.mouse(".more-types")
        self.assertEqual(2, self.js(shown))
        # A type that is switched off is not offered in the link picker's folders either.
        self.mouse("[aria-label='Read .sp files']")
        self.mouse(".tree-row[data-path='Note.md'] .tree-item")
        self.visible(".tab.selected[data-path='Note.md']")
        self.mouse(".pane.active .cm-content")
        self.until(lambda: self.js("document.activeElement.classList.contains('cm-content')"))
        self.key(Qt.Key_L, Qt.ControlModifier)
        self.visible(".link-dialog")
        self.mouse(".browse-folders")
        self.until(lambda: "models.lib" in self.js("document.querySelector('.link-list').innerText"), what="folder listing")
        self.assertNotIn("amp.sp", self.js("document.querySelector('.link-list').innerText"))

    def test_highlight_colors_pop_up_on_hover(self):
        note = self.vault / "Note.md"
        note.write_text("Alpha beta\n\n- one\n- two\n")
        self.start()
        self.mouse(".pane.active .cm-content .cm-line")
        self.key(Qt.Key_Home)
        for _ in range(5):
            self.key(Qt.Key_Right, Qt.ShiftModifier)
        def hover():
            QTest.mouseMove(self.window.view.focusProxy(), self.point("#toolbar [data-action=italic]"))
            QTest.qWait(60)
            QTest.mouseMove(self.window.view.focusProxy(), self.point(".highlight-tool"))
            self.visible(".color-strips")
        hover()
        self.assertEqual(5, self.js("document.querySelectorAll('.color-strip').length"))
        self.mouse(".color-strip.green")
        self.until(lambda: "==Alpha==<!-- green --> beta" in note.read_text(), what="green highlight")
        self.assertFalse(self.js("!!document.querySelector('.color-strips')"))
        self.assertEqual("Alpha beta", self.js("document.querySelector('.cm-line').textContent"))
        self.assertEqual("Alpha", self.js("document.querySelector('.md-highlight-green').textContent"))
        # The button repeats the last color, so it takes this highlight off again.
        self.mouse(".highlight-tool")
        self.until(lambda: note.read_text().startswith("Alpha beta"), what="highlight to go")
        # Leaving without a choice closes the popup and changes nothing.
        hover()
        QTest.mouseMove(self.window.view.focusProxy(), self.point(".pane.active .cm-content"))
        self.until(lambda: not self.js("!!document.querySelector('.color-strips')"), what="popup to close")
        # Several lines each get their own highlight, after the list notation.
        self.key(Qt.Key_A, Qt.ControlModifier)
        hover()
        self.mouse(".color-strip.pink")
        self.until(lambda: note.read_text() == "==Alpha beta==<!-- pink -->\n\n- ==one==<!-- pink -->\n- ==two==<!-- pink -->\n",
                   what="every line highlighted")
        self.assertIn("pink", (self.config / "preferences.json").read_text())

    def test_highlight_spans_tables_and_leaves_code_alone(self):
        table = "| Action | Key |\n| --- | --- |\n| Search | a\\|b |\n|  | Ctrl |\n"
        text = "# Title\n\n" + table + "\nSome text\n\n```python\nx = 10\n```\n"
        note = self.vault / "Note.md"
        note.write_text(text)
        self.start()
        self.mouse(".pane.active .md-h1")
        self.key(Qt.Key_A, Qt.ControlModifier)
        self.mouse(".highlight-tool")
        marked = (
            "# ==Title==\n\n| ==Action== | ==Key== |\n| --- | --- |\n| ==Search== | ==a\\|b== |\n|  | ==Ctrl== |\n"
            "\n==Some text==\n\n```python\nx = 10\n```\n"
        )
        self.until(lambda: note.read_text() == marked, what="marks inside cells only")
        self.assertEqual(5, self.js("document.querySelectorAll('.md-table .md-highlight').length"))
        self.assertTrue(self.js("!!document.querySelector('.md-code')"))
        self.assertIn("Title", self.js("document.querySelector('#inspector-body').innerText"))
        self.assertNotIn("==", self.js("document.querySelector('#inspector-body').innerText"))
        self.mouse(".highlight-tool")
        self.until(lambda: note.read_text() == text, what="marks removed again")

    def test_same_color_repairs_a_table_and_code_broken_by_highlights(self):
        lines = ["| A | B |", "| --- | --- |", "| c | d |", "", "```python", "x = 10", "```"]
        note = self.vault / "Note.md"
        note.write_text("\n".join(f"=={line}==" if line else "" for line in lines) + "\n")
        self.start()
        self.mouse(".pane.active .cm-line")
        self.key(Qt.Key_A, Qt.ControlModifier)
        self.mouse(".highlight-tool")
        self.until(lambda: note.read_text() == "\n".join(lines) + "\n", what="plain table and code")
        self.visible(".md-table")

    def test_highlight_goes_with_its_text(self):
        note = self.vault / "Note.md"
        note.write_text("See ==ab==<!-- pink --> here\n\n| h |\n| --- |\n| ==c== |\n")
        self.start()
        self.mouse(".pane.active .cm-line")
        self.key(Qt.Key_Home)
        for _ in range(4):
            self.key(Qt.Key_Right)
        self.until(lambda: self.js("!!document.querySelector('.md-highlight-pink')"))
        text = note.read_text
        # Select the marked words themselves and type a space over them.
        self.js("""(() => {
          const node = document.querySelector('.md-highlight-pink').firstChild, range = document.createRange()
          range.selectNodeContents(node)
          getSelection().removeAllRanges(); getSelection().addRange(range)
        })()""")
        QTest.qWait(80)
        self.key(Qt.Key_Space)
        self.until(lambda: re.match(r"See +here\n", text()), what="mark to go with its text")
        self.key(Qt.Key_Z, Qt.ControlModifier)
        self.until(lambda: "==ab==<!-- pink -->" in text(), what="one undo to bring both back")
        # The same in a table cell.
        self.mouse(".md-table td[data-row='1'] textarea, .md-table td textarea")
        self.js("(() => { const t = Array.from(document.querySelectorAll('.md-table textarea')).find(t => t.value === '==c=='); t.focus(); t.setSelectionRange(2,3) })()")
        self.key(Qt.Key_Delete)
        self.until(lambda: "==c==" not in text() and "| ==== |" not in text(), what="cell mark to go")
        # An opened highlight that is never used leaves nothing behind.
        self.mouse(".pane.active .cm-line")
        self.key(Qt.Key_End)
        self.mouse(".highlight-tool")
        self.key(Qt.Key_Home)
        self.until(lambda: "====" not in self.js("document.querySelector('.cm-line').textContent"), what="unused mark to go")

    def test_batch_move_keeps_links_and_undoes_together(self):
        (self.vault / "Box").mkdir()
        texts = {"A.md": "# A\n\n[B](B.md) [D](D.md)\n", "B.md": "# B\n\n[A](A.md)\n", "C.md": "# C\n", "D.md": "# D\n"}
        for name, text in texts.items():
            (self.vault / name).write_text(text)
        self.start()
        row = ".tree-row[data-path='%s'] .tree-item"
        self.mouse(row % "A.md")
        self.visible(".tab.selected[data-path='A.md']")
        self.mouse(row % "C.md", Qt.ShiftModifier)
        self.assertEqual(3, self.js("document.querySelectorAll('.tree-row.picked').length"))
        self.visible(".pick-bar")
        self.drag_note("B.md", ".tree-row.folder")
        self.until(lambda: all((self.vault / "Box" / n).exists() for n in ("A.md", "B.md", "C.md")), what="three moves")
        self.visible(".tree-row[data-path='Box/C.md']")
        self.assertFalse((self.vault / "A.md").exists())
        self.assertEqual("# A\n\n[B](B.md) [D](../D.md)\n", (self.vault / "Box/A.md").read_text())
        self.assertEqual(texts["B.md"], (self.vault / "Box/B.md").read_text())
        self.assertFalse(self.js("!!document.querySelector('.pick-bar')"))
        self.mouse(".toast-action")
        self.until(lambda: all((self.vault / n).exists() for n in texts), what="undo")
        self.visible(".tree-row[data-path='C.md']")
        self.assertEqual(texts, {n: (self.vault / n).read_text() for n in texts})
        # One name is taken in the folder, so nothing moves at all.
        (self.vault / "Box/C.md").write_text("other")
        self.key(Qt.Key_F5)
        self.until(lambda: self.js("!!document.querySelector(\".tree-row[data-path='Box/C.md']\")"), what="refresh")
        self.mouse(row % "B.md")
        self.visible(".tab.selected[data-path='B.md']")
        self.mouse(row % "C.md", Qt.ControlModifier)
        self.drag_note("C.md", ".tree-row.folder")
        self.until(lambda: "Nothing was moved" in (self.js("document.querySelector('.toast')?.innerText") or ""), what="refusal")
        self.assertTrue((self.vault / "B.md").exists() and (self.vault / "C.md").exists())
        # Dropped on the tab bar, the selection opens as tabs.
        self.drag_note("C.md", ".tab-group")
        self.visible(".tab.selected[data-path='C.md']")
        self.assertTrue(self.js("['A.md','B.md','C.md'].every(p => document.querySelector(`.tab[data-path='${p}']`))"))
        self.assertFalse(self.js("!!document.querySelector('.pick-bar')"))

    def test_copy_whole_note_from_every_menu(self):
        text = "# One\n\n**bold** and [[Two]]\n\n"
        (self.vault / "One.md").write_text(text)
        (self.vault / "Two.md").write_text("# Two\n")
        self.start()
        self.mouse(".tree-row[data-path='One.md'] .tree-item")
        self.visible(".tab.selected[data-path='One.md']")
        clipboard = self.app.clipboard()
        def copied(expected, what):
            self.until(lambda: clipboard.text() == expected, what=what)
            clipboard.setText("cleared")
        self.mouse("#toolbar .copy-note")
        copied(text, "toolbar copy")
        self.mouse("[aria-label='More actions']")
        self.mouse(".menu [aria-label='Copy whole note']")
        copied(text, "More actions copy")
        for menu in (".tab[data-path='One.md']", ".tree-row[data-path='One.md']"):
            self.js(f"document.querySelector(\"{menu}\").dispatchEvent(new MouseEvent('contextmenu',{{bubbles:true,cancelable:true,clientX:120,clientY:120}}))")
            self.visible(".menu [aria-label='Copy whole note']")
            self.mouse(".menu [aria-label='Copy whole note']")
            copied(text, menu)
        # A note that is not open can be copied from the tree.
        self.js("document.querySelector(\".tree-row[data-path='Two.md'] .tree-options\").click()")
        self.visible(".menu [aria-label='Copy whole note']")
        self.mouse(".menu [aria-label='Copy whole note']")
        copied("# Two\n", "closed note copy")
        self.key(Qt.Key_P, Qt.ControlModifier | Qt.ShiftModifier)
        self.visible(".quick-input")
        self.type("copy whole")
        self.key(Qt.Key_Return)
        copied(text, "palette copy")
        # The slash command removes itself and copies what was just typed.
        self.mouse(".pane.active .cm-content")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.type("new /copy")
        self.visible(".slash-list")
        self.key(Qt.Key_Return)
        copied(text + "new ", "slash copy")

    def test_edge_strip_meets_the_tab_bar_and_scroller_has_no_ring(self):
        self.config.mkdir(exist_ok=True)
        (self.config / "preferences.json").write_text(json.dumps({"toolbar": False}))
        self.start()
        strip = """(() => {
          const pane = document.querySelector('.pane'), bar = document.querySelector('#topbar')
          if (!pane.classList.contains('edge-strip')) return null
          return pane.getBoundingClientRect().left + parseFloat(getComputedStyle(pane,'::before').width)
            - bar.getBoundingClientRect().left
        })()"""
        self.assertAlmostEqual(0, self.js(strip), delta=0.1)
        # The bar keeps its round corner; the editor fills the space behind it.
        rounded = "getComputedStyle(document.querySelector('#topbar')).borderBottomLeftRadius"
        fill = "getComputedStyle(document.querySelector('#panes'),'::before').content"
        self.assertNotEqual("0px", self.js(rounded))
        self.assertNotEqual("none", self.js(fill))
        # Source view has line numbers, which take the strip's place.
        self.key(Qt.Key_M, Qt.ControlModifier | Qt.ShiftModifier)
        self.visible(".mode-source .cm-gutters")
        self.assertIsNone(self.js(strip))
        self.assertNotEqual("0px", self.js(rounded))
        self.assertEqual("none", self.js(fill))
        self.assertEqual("none", self.js("""(() => {
          const scroller = document.querySelector('.pane.active .cm-scroller')
          scroller.focus()
          return document.activeElement === scroller ? getComputedStyle(scroller).outlineStyle : 'not focused'
        })()"""))

    def test_emulated_opengl_is_not_used(self):
        from paperkite import desktop

        def chosen(emulated, shared=2**30, **env):
            with (
                patch.dict(os.environ, env, clear=True),
                patch.object(desktop, "emulated_gl", return_value=emulated),
                patch.object(desktop, "shared_memory", return_value=shared),
            ):
                desktop.choose_renderer()
                return os.environ.get("QT_QUICK_BACKEND"), os.environ.get("QTWEBENGINE_CHROMIUM_FLAGS")

        self.assertEqual(("software", "--disable-gpu"), chosen(True))
        self.assertEqual(("software", "--a --disable-gpu"), chosen(True, QTWEBENGINE_CHROMIUM_FLAGS="--a"))
        self.assertEqual((None, None), chosen(True, 2**26))
        self.assertEqual((None, None), chosen(False))
        self.assertEqual(("rhi", None), chosen(True, QT_QUICK_BACKEND="rhi"))

    def test_short_tab_names_fit_without_scrolling(self):
        for name in ("a", "b"):
            (self.vault / f"{name}.md").write_text(name)
        self.start()
        for name in ("a", "b"):
            self.mouse(f".tree-row[data-path='{name}.md'] .tree-item")
            self.visible(f".tab.selected[data-path='{name}.md']")
        fits = "(() => { const s = document.querySelector('.tab-strip'); return s.scrollWidth <= s.clientWidth && s.scrollLeft === 0 })()"
        self.assertTrue(self.js(fits))
        self.mouse(".tab[data-path='a.md'] .tab-open")
        self.visible(".tab.selected[data-path='a.md']")
        self.assertTrue(self.js(fits))

    def test_many_tabs_shrink_to_icons_and_close_on_a_rest(self):
        names = [f"Note number {i:02}" for i in range(18)]
        for name in names:
            (self.vault / f"{name}.md").write_text(name)
        self.start()
        shape = """(() => {
          const strip = document.querySelector('.tab-strip')
          const tabs = Array.from(strip.children), box = n => n.getBoundingClientRect()
          const others = tabs.filter(t => !t.classList.contains('selected')).map(t => Math.round(box(t).width))
          return {count:tabs.length, min:Math.min(...others), max:Math.max(...others), height:box(tabs[0]).height,
            active:box(strip.querySelector('.selected')).width, fits:strip.scrollWidth <= strip.clientWidth,
            compact:strip.querySelectorAll('.compact').length}
        })()"""
        def open_notes(some):
            for name in some:
                row = f".tree-row[data-path='{name}.md'] .tree-item"
                self.js(f"document.querySelector({json.dumps(row)}).scrollIntoView({{block:'center'}})")
                self.mouse(row)
                self.visible(f".tab.selected[data-path='{name}.md']")
        open_notes(names[:7])
        some = self.js(shape)
        self.assertTrue(some["fits"])
        self.assertEqual(0, some["compact"])
        self.assertLessEqual(some["max"] - some["min"], 1)
        self.assertLess(some["max"], 110)
        open_notes(names[7:])
        many = self.js(shape)
        self.assertEqual((18, 17, 30, 30), (many["count"], many["compact"], many["min"], many["height"]))
        self.assertGreaterEqual(many["active"], 100)
        # Out of room even for squares: only whole tabs show, and a list holds them all.
        cut = """(() => {
          const strip = document.querySelector('.tab-strip'), area = strip.getBoundingClientRect()
          return Array.from(strip.children, t => t.getBoundingClientRect()).filter(r =>
            r.right > area.left+1 && r.left < area.right-1 && (r.left < area.left-1 || r.right > area.right+1)).length
        })()"""
        self.window.resize(1150, 850)
        self.visible(".all-tabs")
        self.assertFalse(self.js(shape)["fits"])
        self.until(lambda: self.js(cut) == 0, what="only whole tabs")
        self.mouse(".all-tabs")
        self.visible(".menu .choice")
        self.assertEqual(18, self.js("document.querySelectorAll('.menu .choice').length"))
        self.mouse(f".menu .choice[aria-label='{names[3]}']")
        self.visible(f".tab.selected[data-path='{names[3]}.md']")
        self.assertEqual(0, self.js(cut))
        self.window.resize(1500, 850)
        self.until(lambda: self.js(shape)["fits"], what="all tabs to fit again")
        self.assertTrue(self.js("document.querySelector('.all-tabs').hidden"))
        # A quick click in the middle of an icon opens its note.
        target = f".tab[data-path='{names[9]}.md']"
        self.mouse(target)
        self.visible(f".tab.selected[data-path='{names[9]}.md']")
        # Pointing at an icon turns it into a close button at once. It closes after a moment.
        target = f".tab[data-path='{names[6]}.md']"
        QTest.mouseMove(self.window.view.focusProxy(), self.point(target))
        self.until(lambda: self.js(f"getComputedStyle(document.querySelector({json.dumps(target + ' .tab-close')})).opacity") == "1",
                   what="close button to replace the icon")
        QTest.qWait(320)
        self.mouse(target)
        self.until(lambda: self.js("document.querySelectorAll('.tab').length") == 17, what="tab to close")
        self.assertFalse(self.js(f"!!document.querySelector({json.dumps(target)})"))
        # More room gives the names back.
        self.window.resize(2600, 850)
        self.until(lambda: self.js(shape)["compact"] == 0, what="names to return")

    def test_link_picker_finds_notes_and_walks_folders(self):
        (self.vault / "Ideas").mkdir()
        (self.vault / "Ideas" / "Blue sky.md").write_text("# Blue")
        other = self.directory / "Other"
        other.mkdir()
        (other / "Plan.md").write_text("# Plan")
        note = self.vault / "Inside.md"
        note.write_text("# Inside\n\n")
        self.start()
        self.mouse(".tree-row[data-path='Inside.md'] .tree-item")
        self.js("document.querySelector('.pane.active .cm-content').focus()")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.key(Qt.Key_L, Qt.ControlModifier)
        self.visible(".link-dialog .link-list .choice")
        self.type("blue")
        self.until(lambda: self.js("document.querySelector('.link-list .highlight')?.innerText || ''").startswith("Blue sky"))
        self.key(Qt.Key_Return)
        self.until(lambda: "[Blue sky](Ideas/Blue%20sky.md)" in note.read_text(), what="vault link saved")
        self.key(Qt.Key_L, Qt.ControlModifier)
        self.mouse(".link-dialog .browse-folders")
        self.mouse(".link-list .choice[aria-label='..']")
        self.mouse(".link-list .choice[aria-label=Other]")
        self.mouse(".link-list .choice[aria-label='Plan.md']")
        self.until(lambda: "[Plan](../Other/Plan.md)" in note.read_text(), what="outside link saved")
        # Addresses can still be typed as they are.
        self.key(Qt.Key_L, Qt.ControlModifier)
        self.visible(".link-dialog")
        self.type("https://example.org/a")
        self.key(Qt.Key_Return)
        self.until(lambda: "(https://example.org/a)" in note.read_text(), what="web link saved")

    def test_double_bracket_suggests_notes(self):
        for folder in ("One", "Two"):
            (self.vault / folder).mkdir()
            (self.vault / folder / "Same.md").write_text(folder)
        (self.vault / "Weekly log.md").write_text("log")
        note = self.vault / "Inside.md"
        note.write_text("# Inside\n\n")
        self.start()
        self.mouse(".tree-row[data-path='Inside.md'] .tree-item")
        self.js("document.querySelector('.pane.active .cm-content').focus()")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.type("[[wee")
        self.visible(".note-list .choice.highlight")
        self.key(Qt.Key_Return)
        self.until(lambda: note.read_text().endswith("[[Weekly log]]"), what="wiki link saved")
        self.type(" [[two")
        self.visible(".note-list .choice.highlight")
        self.key(Qt.Key_Return)
        # Two notes share this name, so the link names the folder.
        self.until(lambda: note.read_text().endswith(" [[Two/Same]]"), what="link with a folder")

    def test_links_show_what_they_lead_to(self):
        (self.vault / "Here.md").write_text("# Here")
        (self.vault / "Inside.md").write_text(
            "# Inside\n\n[[Here]] [gone](Gone.md) [out](../Other/Plan.md) [web](https://example.org)\n")
        self.start()
        self.mouse(".tree-row[data-path='Inside.md'] .tree-item")
        self.visible(".md-link-note")
        self.assertEqual(["Here", "gone", "out", "web"], self.js(
            "['note','missing','outside','web'].map(k => document.querySelector('.md-link-'+k)?.textContent)"))
        self.assertEqual(3, self.js("document.querySelectorAll('.cm-content .link-icon').length"))
        (self.vault / "Gone.md").write_text("# Back")
        self.key(Qt.Key_F5)
        self.until(lambda: not self.js("!!document.querySelector('.md-link-missing')"), what="link to a new note")
        self.mouse(".link-icon-note")
        self.visible(".tab.selected[data-path='Here.md']")

    def test_outside_note_lists_backlinks(self):
        other = self.directory / "Other"
        other.mkdir()
        plan = other / "Plan.md"
        plan.write_text("# Plan\n")
        (other / "Sibling.md").write_text("Back to [the plan](Plan.md)\n")
        (self.vault / "Inside.md").write_text("# Inside\n\nSee [it](../Other/Plan.md)\n")
        self.start()
        self.mouse("[data-panel=backlinks]")
        self.mouse(".md-link-outside")
        self.mouse(".outside-dialog .open-read-only")
        rows = "Array.from(document.querySelectorAll('.backlink'), n => n.dataset.tip)"
        self.until(lambda: self.js(rows) == ["Inside.md"], what="backlink from the vault")
        # The folder's other notes are read only after the person allows it.
        self.mouse(".include-folder")
        self.until(lambda: sorted(self.js(rows)) == sorted(["Inside.md", (other / "Sibling.md").as_posix()]),
                   what="backlink from the outside folder")
        self.assertFalse(self.js("!!document.querySelector('.include-folder')"))
        self.mouse(f".backlink[data-tip='{(other / 'Sibling.md').as_posix()}']")
        self.visible(f".tab.selected[data-path='{(other / 'Sibling.md').as_posix()}']")

    def test_link_to_outside_file_inserts_a_relative_path(self):
        other = self.directory / "Other"
        other.mkdir()
        (other / "Plan.md").write_text("# Plan")
        note = self.vault / "Inside.md"
        note.write_text("# Inside\n\n")
        self.start()
        self.js("document.querySelector('.pane.active .cm-content').focus()")
        self.key(Qt.Key_End, Qt.ControlModifier)
        with patch.object(QFileDialog, "getOpenFileName", return_value=(str(other / "Plan.md"), "")):
            self.key(Qt.Key_P, Qt.ControlModifier | Qt.ShiftModifier)
            self.type("outside file")
            self.key(Qt.Key_Return)
            self.until(lambda: "[Plan](../Other/Plan.md)" in note.read_text(), what="link saved")

    def test_locked_note_shows_a_padlock_and_opens_read_only_until_released(self):
        (self.vault / "Open.md").write_text("# Open")
        held = self.vault / "Held.md"
        held.write_text("# Held\n\ntext")
        swap = self.vault / ".Held.md.swp"
        swap.write_text("")
        self.start()
        self.visible(".tree-row[data-path='Held.md'] .lock-mark")
        self.assertFalse(self.js("!!document.querySelector(\".tree-row[data-path='Open.md'] .lock-mark\")"))
        self.mouse(".tree-row[data-path='Held.md'] .tree-item")
        self.visible(".pane.active .note-banner.locked")
        self.assertIn("Open in vim (.Held.md.swp)", self.banner())
        self.assertTrue(self.js("document.querySelector('.note-banner .allow-editing').disabled"))
        self.visible(".tab.selected .lock-mark")
        self.visible(".status-chip.lock-chip")
        self.until(self.read_only, what="locked note read-only")
        swap.unlink()
        self.key(Qt.Key_F5)
        self.until(lambda: not self.js("!!document.querySelector('.pane.active .note-banner')"),
                   what="banner to clear after the lock is released")
        self.until(lambda: not self.read_only(), what="editor editable after release")
        self.assertTrue(swap.parent.exists())

    @unittest.skipIf(os.geteuid() == 0, "root ignores file permissions")
    def test_unreadable_note_shows_permission_denied_and_recovers(self):
        (self.vault / "Readable.md").write_text("# Readable")
        secret = self.vault / "Secret.md"
        secret.write_text("# Secret")
        secret.chmod(0)
        self.addCleanup(secret.chmod, 0o644)
        self.start()
        self.visible(".tree-row.denied[data-path='Secret.md'] .lock-mark")
        self.mouse(".tree-row[data-path='Secret.md'] .tree-item")
        self.visible(".pane.active .denied-view")
        self.visible(".status-chip.lock-chip")
        secret.chmod(0o644)
        self.key(Qt.Key_F5)
        self.until(lambda: not self.js("!!document.querySelector('.pane.active .denied-view')"),
                   what="denied view to clear")
        self.visible(".pane.active .cm-content")

    @unittest.skipIf(os.geteuid() == 0, "root ignores file permissions")
    def test_read_only_vault_disables_changes(self):
        (self.vault / "A.md").write_text("# A\n\ntext")
        self.vault.chmod(0o555)
        self.addCleanup(self.vault.chmod, 0o755)
        self.start()
        self.visible(".read-only-notice")
        self.assertTrue(self.js("document.querySelector('.new-note').disabled"))
        self.visible(".pane.active .note-banner.locked")
        self.assertFalse(self.js("!!document.querySelector('.note-banner .allow-editing')"))
        self.visible(".status-chip.lock-chip")
        self.until(self.read_only, what="read-only vault note")
        self.key(Qt.Key_N, Qt.ControlModifier)
        self.visible(".toast.error")
        self.assertFalse(self.js("!!document.querySelector('.modal')"))

    def test_single_note_layout_neighbours_and_open_folder(self):
        folder = self.directory / "Single"
        folder.mkdir()
        note = folder / "test.md"
        note.write_text("# Test\n\nGo to [Next](Next.md) here\n")
        (folder / "Next.md").write_text("# Next")
        self.start(only=note)
        self.until(lambda: self.js("document.querySelector('#workspace').classList.contains('single')"))
        self.assertEqual("none", self.js("getComputedStyle(document.querySelector('#sidebar')).display"))
        self.visible(".single-crumbs")
        self.assertEqual("test.md", self.js("document.querySelector('.single-name').textContent"))
        self.assertEqual(0, self.js("document.querySelectorAll('.tab').length"))
        self.assertEqual(1, self.js("document.querySelectorAll('.panel-group .inspector-tab').length"))
        self.visible(".status-chip.single-chip")
        self.assertEqual("test.md · Paper Kite", self.window.windowTitle())
        self.js("document.querySelector('.pane.active .cm-content').focus()")
        self.key(Qt.Key_End, Qt.ControlModifier)
        self.type(" saved")
        self.until(lambda: "saved" in note.read_text(), what="single note saved")
        # Neighbours are outside the single note and ask first.
        self.mouse("[data-link='Next.md']")
        self.visible(".outside-dialog .open-read-only")
        self.mouse(".outside-dialog .open-read-only")
        self.until(lambda: self.js("document.querySelectorAll('.tab').length") == 2,
                   what="tab strip with two notes")
        self.mouse("#status .open-folder")
        self.until(lambda: not self.js("document.querySelector('#workspace').classList.contains('single')"),
                   what="folder opened as a vault")
        self.visible(".tree-row[data-path='Next.md']")
        self.visible(".tree-row[data-path='test.md']")

    def test_missing_single_note_is_created_only_after_asking(self):
        note = self.directory / "new.md"
        self.start(only=note, ready=False)
        self.visible(".create-note-dialog .create-note")
        self.assertFalse(note.exists())
        self.mouse(".create-note-dialog .create-note")
        self.visible(".cm-content")
        self.assertEqual("# new\n\n", note.read_text())

    def test_missing_single_note_cancel_closes_without_creating(self):
        note = self.directory / "new.md"
        self.start(only=note, ready=False)
        self.visible(".create-note-dialog .create-note")
        self.mouse(".create-note-dialog .btn.secondary")
        self.until(lambda: not self.window.isVisible(), what="window to close")
        self.assertFalse(note.exists())


if __name__ == "__main__":
    unittest.main()
