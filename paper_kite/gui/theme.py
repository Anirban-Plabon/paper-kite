"""One set of design tokens for the Qt window (QSS) and the editor (CSS variables).

The look follows paper-pile: cool neutral greys, one blue accent, Lucide line icons, Inter at
13 px for the interface, 8 px corners on controls and 12 px on popups, 28 px tree rows and a 41 px
tab strip. Buttons are slightly raised (white face, 1 px border, a darker bottom edge,
semi-bold label), not flat and not heavy.
"""

from __future__ import annotations

from pathlib import Path

UI_FONT = "Inter"
UI_PX = 13

LIGHT = {
    "bg": "#ffffff",          # the card: editor, toolbar, active tab
    "window": "#f4f4f5",      # behind the card: sidebar and window edge
    "side": "#f7f7f8",        # small panels inside the card (properties, code headers)
    "text": "#18181b",
    "muted": "#71717a",
    "faint": "#a1a1aa",
    "border": "#e4e4e7",
    "on_logo": "#ffffff",
    "avatar_bg": "#e4e4e7",
    "accent": "#3b82f6",
    "accent_rgb": "59, 130, 246",
    "on_accent": "#ffffff",
    "wiki": "#7c3aed",
    "link": "#2563eb",
    "selection": "#d3e3fd",
    "active_line": "rgba(0, 0, 0, 0.025)",
    "code_bg": "#f3f4f6",
    "hover": "rgba(127, 127, 127, 0.12)",
    "row_sel": "#ffffff",     # a selected row is a white pill, as in the reference design
    "btn": "#ffffff",
    "btn_hover": "#fafafa",
    "btn_down": "#f4f4f5",
    "btn_border": "#e4e4e7",
    "btn_edge": "#d4d4d8",    # the slightly darker bottom edge that lifts the button
    "banner_bg": "#fff4e5",
    "banner_border": "#f0c36d",
    "banner_fg": "#5c3b00",
    "mark": "rgba(255, 212, 0, 0.40)",
    "desk": "#e8eaed",
    "tag": "#0f766e",
    "tag_bg": "rgba(15, 118, 110, 0.10)",
    "syn_keyword": "#7c3aed", "syn_string": "#15803d", "syn_number": "#b45309",
    "syn_comment": "#a1a1aa", "syn_func": "#2563eb", "syn_type": "#c2410c", "syn_prop": "#a16207",
    "code_surface": "#ffffff", "lineno": "#8b5cf6",
}

DARK = {
    "bg": "#1d1e22",
    "window": "#131417",
    "side": "#232428",
    "text": "#e4e4e7",
    "muted": "#9a9aa3",
    "faint": "#6b6b74",
    "border": "#2e3036",
    "on_logo": "#131417",
    "avatar_bg": "#34363c",
    "accent": "#3b82f6",
    "accent_rgb": "59, 130, 246",
    "on_accent": "#ffffff",
    "wiki": "#b79cff",
    "link": "#6ea8fe",
    "selection": "#264f78",
    "active_line": "rgba(255, 255, 255, 0.03)",
    "code_bg": "#2a2d33",
    "hover": "rgba(127, 127, 127, 0.16)",
    "row_sel": "#26272c",
    "btn": "#26272c",
    "btn_hover": "#2c2d32",
    "btn_down": "#202125",
    "btn_border": "#36383f",
    "btn_edge": "#0e0f11",
    "banner_bg": "#3a2e14",
    "banner_border": "#7a5c1e",
    "banner_fg": "#f1d9a0",
    "mark": "rgba(255, 196, 0, 0.30)",
    "desk": "#141517",
    "tag": "#5eead4",
    "tag_bg": "rgba(94, 234, 212, 0.12)",
    "syn_keyword": "#c792ea", "syn_string": "#a5d6a7", "syn_number": "#f0a35e",
    "syn_comment": "#7f848e", "syn_func": "#82aaff", "syn_type": "#f78c6c", "syn_prop": "#e5c07b",
    "code_surface": "#1d1e22", "lineno": "#a78bfa",
}


def tokens(theme: str) -> dict:
    return DARK if theme == "dark" else LIGHT


def css_vars(theme: str, font_family: str, font_size: int) -> dict:
    """Variables for editor.css (each becomes --pk-<key>)."""
    t = tokens(theme)
    keys = ("bg", "text", "muted", "link", "wiki", "code_bg", "selection", "active_line", "border",
            "accent", "accent_rgb", "btn", "btn_border", "btn_edge", "side", "faint", "hover", "tag", "tag_bg", "mark", "desk", "code_surface", "lineno",
            "syn_keyword", "syn_string", "syn_number", "syn_comment", "syn_func", "syn_type", "syn_prop")
    out = {k.replace("_", "-"): t[k] for k in keys}
    out["size"] = f"{int(font_size)}px"
    if font_family:
        out["font"] = f'"{font_family}", "Inter", sans-serif'
    return out


def qss(theme: str, art: Path) -> str:
    """The window's style sheet. `art` holds theme-coloured SVGs (tree chevrons) for url()."""
    t = dict(tokens(theme))
    t["chev_r"] = (art / "chevron-right.svg").as_posix()
    t["chev_d"] = (art / "chevron-down.svg").as_posix()
    t["font"] = UI_FONT
    t["px"] = UI_PX
    return """
* {{ font-family: "{font}"; font-size: {px}px; }}
QMainWindow {{ background: {window}; color: {text}; }}
QDialog {{ background: {bg}; color: {text}; }}
QWidget {{ color: {text}; }}
QWidget#window, QWidget#sidebar, QStackedWidget, QWidget#searchPanel {{ background: {window}; }}
QSplitter#outer::handle {{ background: transparent; }}
/* the card: editor, toolbar and footer on white, floating on the grey window */
QFrame#card {{ background: {bg}; border: 1px solid {border}; border-radius: 14px; }}
QFrame#card QStackedWidget, QWidget#pane, QWidget#tabStrip, QWidget#footer {{ background: {bg}; }}
QWidget#cardSide {{ background: {bg}; border-left: 1px solid {border}; }}
QWidget#cardSide QWidget#filesHead {{ background: {bg}; }}
QWidget#filesHead, QWidget#plainHead {{ background: transparent; }}
QLabel#vaultName {{ font-weight: 600; font-size: 14px; }}
QLabel#logo {{ background: {text}; border-radius: 12px; }}
QLabel#section {{ color: {muted}; font-size: 12px; font-weight: 600; }}
QLabel#footerText, QLabel#footerMsg {{ color: {muted}; font-size: 11px; }}
/* sidebar rows: icon + label; the first is a white raised pill */
QPushButton#nav {{ background: transparent; border: none; border-radius: 8px; padding: 0 10px; text-align: left;
  font-weight: 500; color: {text}; }}
QPushButton#nav:hover {{ background: {hover}; }}
QPushButton#navPrimary {{ background: {btn}; border: 1px solid {btn_border}; border-bottom-color: {btn_edge};
  border-radius: 10px; padding: 0 10px; text-align: left; font-weight: 600; }}
QPushButton#navPrimary:hover {{ background: {btn_hover}; }}
QFrame#profileCard {{ background: {btn}; border: 1px solid {btn_border}; border-bottom-color: {btn_edge}; border-radius: 12px; }}
QFrame#profileCard:hover {{ background: {btn_hover}; }}
QLabel#profileName {{ font-weight: 600; font-size: 12px; }}
QLabel#profileSub {{ color: {muted}; font-size: 11px; }}
QLabel#avatarDot {{ background: {avatar_bg}; border-radius: 15px; font-weight: 700; font-size: 11px; color: {text}; }}
/* square tool buttons in the card's toolbar */
QToolButton#tool {{ background: {btn}; border: 1px solid {btn_border}; border-bottom-color: {btn_edge}; border-radius: 8px; padding: 0; }}
QToolButton#tool:hover {{ background: {btn_hover}; }}
QToolButton#tool:pressed, QToolButton#tool:checked {{ background: {btn_down}; border-top-color: {btn_edge}; border-bottom-color: {btn_border}; }}
QLabel#muted, QLabel#hint {{ color: {muted}; }}
QLabel#title {{ font-size: 16px; font-weight: 600; }}
QLabel#empty {{ color: {muted}; font-size: 14px; }}
QToolTip {{ background: {text}; color: {bg}; border: none; padding: 4px 8px; border-radius: 6px; }}

/* Buttons: slightly raised. White face, 1 px border, darker bottom edge, semi-bold label. */
QPushButton, QToolButton#raised {{
  background: {btn}; color: {text}; border: 1px solid {btn_border}; border-bottom-color: {btn_edge};
  border-radius: 8px; padding: 5px 14px; font-weight: 600;
}}
QToolButton#raised {{ padding: 0; }}
QPushButton:hover, QToolButton#raised:hover {{ background: {btn_hover}; border-color: {btn_edge}; }}
QPushButton:pressed, QToolButton#raised:pressed, QToolButton#raised:checked {{
  background: {btn_down}; border-color: {btn_border}; border-top-color: {btn_edge};
}}
QPushButton:default {{ border-color: {accent}; }}
QPushButton#primary {{ background: {accent}; color: {on_accent}; border: 1px solid {accent};
  border-bottom-color: rgba(0, 0, 0, 0.25); }}
QPushButton#primary:hover {{ background: rgba({accent_rgb}, 0.9); }}
QPushButton:disabled, QToolButton:disabled {{ color: {faint}; }}
/* small icon buttons inside rows and tabs stay quiet until hovered */
QToolButton#avatar {{ background: {btn}; color: {accent}; border: 1px solid {btn_border}; border-bottom-color: {btn_edge};
  border-radius: 8px; font-weight: 700; font-size: 12px; padding: 0; }}
QToolButton#avatar:hover {{ background: {btn_hover}; }}
QToolButton#quiet {{ background: transparent; border: none; border-radius: 6px; padding: 2px; }}
QToolButton#quiet:hover {{ background: {hover}; }}

QLineEdit, QSpinBox, QComboBox, QFontComboBox {{
  background: {bg}; border: 1px solid {border}; border-radius: 8px; padding: 5px 8px;
  selection-background-color: {selection}; selection-color: {text};
}}
QLineEdit:focus, QSpinBox:focus, QComboBox:focus, QFontComboBox:focus {{ border-color: {accent}; }}
QComboBox::drop-down {{ border: none; width: 22px; }}
QComboBox::down-arrow {{ image: url({chev_d}); width: 12px; height: 12px; }}
QComboBox QAbstractItemView {{ background: {bg}; border: 1px solid {border}; border-radius: 8px;
  selection-background-color: {selection}; selection-color: {text}; outline: none; padding: 4px; }}
QSpinBox::up-button, QSpinBox::down-button {{ width: 0; border: none; }}

QTreeView {{ background: transparent; border: none; outline: none; padding: 2px 0 8px 0;
  show-decoration-selected: 0; selection-background-color: {row_sel}; selection-color: {text}; }}
QTreeView::item {{ height: 30px; border-radius: 8px; padding-left: 2px; border: 1px solid transparent; }}
QTreeView::item:hover, QTreeView::branch:hover {{ background: {hover}; }}
QTreeView::item:selected {{ background: {row_sel}; color: {text}; border: 1px solid {btn_border}; border-bottom-color: {btn_edge}; }}
QTreeView::branch:selected {{ background: transparent; }}
QTreeView::branch {{ background: transparent; border-radius: 6px; }}
QTreeView::branch:has-children:closed {{ image: url({chev_r}); }}
QTreeView::branch:has-children:open {{ image: url({chev_d}); }}

QListWidget {{ background: {bg}; border: none; outline: none; padding: 4px; }}
QListWidget::item {{ height: 30px; padding: 0 8px; border-radius: 6px; }}
QListWidget::item:hover {{ background: {hover}; }}
QListWidget::item:selected {{ background: rgba({accent_rgb}, 0.18); color: {text}; }}
QListWidget#switcher {{ padding: 0; }}
QTreeWidget#rows {{ padding: 4px 6px 12px 6px; }}
QTextBrowser#preview {{ background: {side}; border: 1px solid {border}; border-radius: 8px; padding: 6px;
  font-family: monospace; font-size: 12px; selection-background-color: {selection}; }}
QCheckBox {{ spacing: 8px; }}

/* tabs are pills: the open one white and slightly raised, the others plain text */
QTabBar {{ background: transparent; }}
QTabBar::tab {{ background: transparent; color: {muted}; height: 28px; padding: 0 6px 0 10px; margin: 0 2px;
  border: 1px solid transparent; border-radius: 8px; min-width: 80px; }}
QTabBar::tab:hover:!selected {{ background: {hover}; }}
QTabBar::tab:selected {{ background: {btn}; color: {text}; border: 1px solid {btn_border}; border-bottom-color: {btn_edge};
  font-weight: 600; }}
QTabBar::scroller {{ width: 24px; }}
/* split view: the side without the focus keeps its open tab as a quieter pill */
QWidget#tabStrip[inactive="true"] QTabBar::tab:selected {{ color: {muted}; border-color: {border}; font-weight: 500; }}

QSplitter::handle {{ background: {border}; }}
QFrame#card QSplitter::handle {{ background: {border}; }}
QStatusBar {{ background: {side}; color: {muted}; border-top: 1px solid {border}; min-height: 26px; font-size: 12px; }}
QStatusBar::item {{ border: none; }}
QStatusBar QLabel {{ color: {muted}; font-size: 12px; padding: 0 8px; }}

QMenu {{ background: {bg}; border: 1px solid {border}; border-radius: 12px; padding: 6px; }}
QMenu::item {{ padding: 6px 24px 6px 10px; border-radius: 8px; }}
QMenu::item:selected {{ background: {hover}; color: {text}; }}
QMenu::icon {{ padding-left: 8px; }}
QMenu::separator {{ height: 1px; background: {border}; margin: 5px 8px; }}

QFrame#banner {{ background: {banner_bg}; border-bottom: 1px solid {banner_border}; }}
QFrame#banner QLabel {{ color: {banner_fg}; }}
QFrame#errorPanel {{ background: {bg}; }}
QPlainTextEdit {{ background: {side}; border: 1px solid {border}; border-radius: 8px;
  font-family: monospace; font-size: 12px; selection-background-color: {selection}; }}

QScrollBar:vertical {{ background: transparent; width: 10px; margin: 2px; }}
QScrollBar::handle:vertical {{ background: rgba(127, 127, 127, 0.35); border-radius: 3px; min-height: 30px; }}
QScrollBar::handle:vertical:hover {{ background: rgba(127, 127, 127, 0.55); }}
QScrollBar:horizontal {{ background: transparent; height: 10px; margin: 2px; }}
QScrollBar::handle:horizontal {{ background: rgba(127, 127, 127, 0.35); border-radius: 3px; min-width: 30px; }}
QScrollBar::handle:horizontal:hover {{ background: rgba(127, 127, 127, 0.55); }}
QScrollBar::add-line, QScrollBar::sub-line, QScrollBar::add-page, QScrollBar::sub-page {{
  background: none; height: 0; width: 0; }}
""".format(**t)
