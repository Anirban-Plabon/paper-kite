"""Tier 3 core: page breaks, tidy, Smart Paste, note colours, templates, comments, embeds,
view state, gallery, profile."""

from datetime import datetime

from paper_kite.core.gallery import list_images
from paper_kite.core.notecolor import note_color, with_color
from paper_kite.core.notetext import embed_targets, section, strip_comments
from paper_kite.core.pages import break_lines, insert_break, move_page_break
from paper_kite.core.paste import html_to_md, needs_own_lines, normalize, smart_paste
from paper_kite.core.profile import initials
from paper_kite.core.templates import list_templates, new_template, render_template
from paper_kite.core.tidy import tidy
from paper_kite.core.viewstate import ViewState


def test_break_lines_rules():
    text = "a\n\n---/\n\nb\ntext\n---/\nc\n\n```\n\n---/\n\n```\n"
    assert break_lines(text) == [3]  # glued to text, or in code: not a break
    assert break_lines('x\n\n<div style="page-break-after: always"></div>\n\ny') == [3]


def test_insert_and_move_break():
    text = "one\ntwo\nthree\nfour"
    new, at = insert_break(text, 3)
    assert new == "one\ntwo\n\n---/\n\nthree\nfour" and at == 4
    moved = move_page_break(new, 4, 7)  # page should start at "four" (line 7 now)
    assert moved == "one\ntwo\n\nthree\n\n---/\n\nfour"  # the paragraphs it split stay apart
    assert move_page_break(new, 4, 5) is None  # already starts there
    added = move_page_break(text, None, 2)
    assert added == "one\n\n---/\n\ntwo\nthree\nfour"


def test_tidy():
    messy = ("---\ntitle: x  \n---\n\n\n#  Title   \nText  \nmore\n\n\n\nSub\n===\n* a\n\n\n* b\n***\n"
             "|a|b|\n|-|-|\n|1|22|\n```\n  keep   \n\n\n```\n")
    assert tidy(messy) == ("---\ntitle: x  \n---\n\n# Title\n\nText  \nmore\n\n# Sub\n\n* a\n\n* b\n\n---\n\n"
                           "| a   | b   |\n| --- | --- |\n| 1   | 22  |\n\n```\n  keep   \n\n\n```\n")
    assert tidy("#tag line\n") == "#tag line\n"  # a tag, not a heading
    assert tidy(tidy(messy)) == tidy(messy)


def test_smart_paste():
    md = html_to_md("<h2>T</h2><p>a <strong>b</strong> <em>c</em> <a href='https://x.y'>l</a></p>"
                    "<ol><li>x</li><li>y</li></ol><table><tr><th>h</th></tr><tr><td>v</td></tr></table>"
                    "<script>bad()</script><button>Copy</button>")
    assert md == "## T\n\na **b** *c* [l](https://x.y)\n\n1. x\n2. y\n\n| h |\n| --- |\n| v |"
    assert html_to_md('<pre><code class="language-js">let a = 1;</code></pre>') == "```js\nlet a = 1;\n```"
    assert normalize(r"x \(a\) `\(b\)`") == r"x $a$ `\(b\)`"
    assert smart_paste("", "plain") == "plain"
    assert needs_own_lines("# h") and not needs_own_lines("word")


def test_note_color():
    assert note_color("---\ncolor: red\n---\nx") == "red"
    assert note_color("---\ncolor: blue\n---\nx") == ""  # not one of the four
    assert with_color("x", "green") == "---\ncolor: green\n---\nx"
    assert with_color("---\ntags: a\ncolor: red\n---\nx", "") == "---\ntags: a\n---\nx"
    assert with_color("---\ncolor: red\n---\nx", "") == "x"
    assert with_color("---\ntags: a\n---\nx", "gray") == "---\ntags: a\ncolor: gray\n---\nx"


def test_templates(vault):
    now = datetime(2026, 12, 10, 9, 5)
    assert render_template("# {{title}} {{date}} {{time}} {{date:DD MMMM YYYY}} {{other}}", "Plan", now) == \
        "# Plan 2026-12-10 09:05 10 December 2026 {{other}}"
    rel = new_template(vault, "Meeting")
    assert rel == ".template/Meeting.md" and list_templates(vault) == [rel]


def test_comments_and_embeds():
    text = "a %%note%% b %%{red} x%% `%%code%%`\n%%only a comment%%\n```\n%%kept%%\n```"
    assert strip_comments(text) == "a  b  `%%code%%`\n```\n%%kept%%\n```"
    doc = "# A\nx\n## B\ny\n# C\nz"
    assert section(doc, "B") == "## B\ny"
    assert section(doc, "A") == "# A\nx\n## B\ny"
    assert section(doc, "nope") is None
    assert embed_targets("![[One]]\ntext ![[Two]]\n  ![[Three#Part]]  \n```\n![[Four]]\n```") == ["One", "Three#Part"]


def test_view_state(tmp_path):
    vs = ViewState(tmp_path / "view.json")
    vs.set_alignment("a/n.md", "center", {"Paragraph:x": "right", "bad": "nope"})
    vs.set_look("a", color="red", icon="star")
    vs.toggle_pin("a")
    vs.renamed("a", "b")
    again = ViewState(tmp_path / "view.json")
    assert again.alignment("b/n.md") == {"note": "center", "blocks": {"Paragraph:x": "right"}}
    assert again.look("b") == {"color": "red", "icon": "star"} and again.pinned == ["b"]
    again.removed("b")
    assert again.look("b") == {} and again.pinned == [] and again.alignment("b/n.md")["note"] is None


def test_gallery(vault):
    (vault.root / ".image").mkdir()
    (vault.root / ".image" / "a.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (vault.root / "projects" / "b.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    texts = {"Home.md": "![x](.image/a.png)", "projects/Ideas.md": "![[b.png]]"}
    imgs = {i.rel: i.used_by for i in list_images(vault, texts)}
    assert imgs == {".image/a.png": ["Home.md"], "projects/b.png": ["projects/Ideas.md"]}


def test_initials():
    assert initials("Ada Lovelace") == "AL" and initials("plato") == "P" and initials("") == ""
