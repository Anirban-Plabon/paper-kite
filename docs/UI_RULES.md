# paper-kite UI rules (learned from paper-pile)

paper-pile's look was reached through many rounds of user corrections (Oct–Nov 2026). The
corrections are recorded in its `app.css` comments ("user 2026-11-18: …"), its
`docs/TRACKER.md` decision log and its `CLAUDE.md` gotchas. This file turns them into rules for
paper-kite. Each rule names the paper-pile correction it comes from. "T1" = applied in Tier 1;
"T2" / "T3" = applies when that feature is built.

## 0. The reference design (user, 2026-12-10)

The user sent a screenshot of a chat app and asked for "the view somehow like this". Where it
speaks, it wins over the older rules below:

| Rule | Status |
|---|---|
| The editor area is a white card (14 px corners, 1 px border) floating on the grey window (8 px gap); no hard pane borders. | applied |
| The sidebar has labelled rows (icon + text); the first ("New note") is a white raised pill; a muted section heading ("Notes") folds the list. | applied |
| A selected list row is a white raised pill, not a tinted fill. | applied |
| Tabs are pills in the card's toolbar; toolbar buttons are bordered squares. No status bar: a quiet footer line inside the card. | applied |
| Profile card at the bottom of the sidebar (avatar, name, vault, chevron) with a row of small icon buttons below. | applied |
| Code blocks: a white bordered box, a header row with the language, purple line numbers. Headings weight 600; rules 1 px. | applied |

## 1. One of everything (consistency)

| Rule | Where it came from | Status |
|---|---|---|
| One icon style: Lucide line icons, stroke 1.75. Never mix solid and outline icons. | 2026-10-17: "mixed solid/outline icons e.g. in the slash menu" | T1 |
| One set of corner radii: popups / menus / dialogs 12 px, controls (buttons, inputs, rows, tabs) 8 px, hover boxes 6 px, small inline bits (code, chips) 4–6 px. | 2026-10-17: "popups not rounded enough"; 2026-11-18: hover box "too rounded, takes more room than it needs" | T1 |
| Icon buttons are rounded rectangles, never circles. | 2026-10-17 | T1 |
| One tooltip style (themed box), never the system's yellow tooltip. | 2026-10-17: "native yellow unstyled boxes in the Qt window" | T1 (QToolTip in QSS) |
| Every hover shape in a bar is the same box as a tab's hover. | 2026-11-06: "+ button hover doesn't match the curvature of tab" | T1 |
| Lists of rows (tree, outline, switcher, backlinks) share one row box: same height, same hover inset. | 2026-11-18: "the outline hover box is not the same as the tree's" | T1 tree + switcher; T2 outline, backlinks, search results, tags (QTreeWidget#rows uses the tree's row rules) |
| A thing that does not apply right now is hidden, not greyed out. | 2026-11-11: "while already new … icon will not be visible" | T1 (source toggle with no note open) |

## 2. Room to breathe (density)

| Rule | Where it came from | Status |
|---|---|---|
| Tree rows 28 px (24 was "congested"). Row text 13 px. | 2026-11-18 | T1 |
| Bars: 30 px square buttons, 16–18 px icons, at least 4 px apart; one centre line for everything in a bar. | 2026-11-06: "the top bar looks so congested" | T1 |
| The same gap on both sides inside a tab (icon to left edge = name to right edge, about 10 px). | 2026-11-06: "spacing from icon to tab line on the left and tab name to right is not equal" | T1 |
| Many tabs shrink to about 96 px (name cut with "…") before the strip scrolls. | 2026-11-06: "when too many tabs make them like 12-oct-…" | T1 |
| An inactive tab shows its × only on hover; the open tab always shows it. | 2026-11-06 | T1 |
| Text rows in boxes (properties, settings) line-height ≥ 1.8; 1.6 was "congested". | 2026-11-20 | T2 (properties box: 1.8) |
| Pickers and dialogs: roomy padding, search field on top. | 2026-11-06, 2026-11-28: "everything congested" in Open vault | T1 (quick switcher, settings) |

## 3. Exact shapes in the editor

| Rule | Where it came from | Status |
|---|---|---|
| Bullets are CSS shapes in whole pixels (7 px dot), never a font glyph: a glyph's size and roundness depend on the font, and 6.5 px drew a lopsided dot. Levels: filled dot, ring, small square. | 2026-11-19 / 2026-11-28: "why the bullet points does not look round?" | T1 |
| The bullet replaces the marker **and** its space, so the gap to the text does not depend on the font. Nested bullets step 15 px. | 2026-11-20 (P36.17, P37.1) | T1 |
| Lists look the same while a line is being edited as when it is rendered: a bullet keeps its dot and its 15 px indent on the caret's line, and Backspace after the dot removes the whole marker. Ctrl+E shows the raw `- `. | 2026-11-28: lists aligned the same "even in the edit view" | T1 (`tests/editor_checks.py`) |
| Checkbox 14 × 14 px, the tick drawn on the box's own pixel grid (dead centre), level with the text. | 2026-11-28 | T1 |
| Quote bar in the accent colour with rounded ends. | 2026-11-22 | T1 |
| Inline code: a 6 px rounded rectangle, 6 px padding left / right, 2 px above / below — not a thin pill. | 2026-11-20 | T1 |
| Callouts use their own colours, never the accent. | 2026-11-22 | T2 (plain / ok / warn / bad, as in paper-pile) |
| Code blocks are always left-aligned, whatever the note's alignment. | 2026-11-28 | T3 (align.js skips code, tables, math) |
| Never vertical `margin` on editor lines (CodeMirror does not measure it; clicks drift). Use padding, and write line padding as `#editor .cm-line.<class>` or CodeMirror's own `.cm-line` padding wins. | paper-pile gotchas | T1 |

## 4. Calm (no noise, no idle work)

| Rule | Where it came from | Status |
|---|---|---|
| No decorative dividers between things that are already grouped. | 2026-11-09: a divider under chips "looked unprofessional" | T1 |
| Switching tabs never flashes boxes or backgrounds; only text may fade. | 2026-11-28: "random boxes in the tab area while switching" | T1 (no tab animations) |
| Theme switches do not animate. | paper-pile gotcha | T1 |
| Nothing animates while the user is idle. The caret stops blinking after a few seconds of rest — on a remote display every blink is a repaint sent over the network. | P38.4 idle budget (caret blink ≈ 1.2 % CPU) | T1 |
| Animate only opacity / transform, never a size the editor measures; durations from one token. | 2026-10-22 (P15 Motion) | T2 / T3: nothing animates (page lines, popups, folds appear at once) |
| A clean note changed outside the app reloads silently (no message); only a real conflict shows a banner. | 2026-10-14 (P2.5) | T1 |
| Scrollbars: a thin rounded (not pill) thumb. | 2026-11-09 | T1 |

| Settings apply as soon as they change; the dialog has one Done button, no OK / Cancel. | 2026-10-16: "instant save" in paper-pile's Settings redesign | T1 |
| Interface text uses greyscale smoothing, not subpixel: coloured edges tinted whole words ("Ctrl+N" looked blue) and smear over remote displays. | paper-kite 2026-12-09 | T1 |

| In split view the side without the focus keeps its open tab but drops the accent line, so one glance tells which side Ctrl+O, Ctrl+W, export act on. | paper-kite 2026-12-10 | T2 |
| Popups in the page (slash menu, comment popup) and in Qt (menus) share one shape: 12 px corners, 8 px rows, hover box. | 2026-10-17 "popups not rounded enough" | T2 / T3 |
| The profile picture is round inside the profile card (the card is the button, a rounded rectangle). | user's reference design 2026-12-10 | T3 |
| Page view and printing share one layout (paginate.js), so a page line is where the PDF page starts. | paper-pile PLAN §4.17 | T3 |

## 5. Words

| Rule | Where it came from | Status |
|---|---|---|
| Help texts are a few words; none where the label already says it; defaults go in the field's placeholder. | 2026-10-31: "the descriptions are too verbose" | T1 (settings) |
| Messages say what happened and what to do, in one line where possible. | 2026-11-06 | T1 (banner, status) |
| Never name a control by a label it no longer has ("the Open vault button" after it became an icon). Put the action next to the thing instead (Vault … Change…). | paper-kite 2026-12-09 | T1 |

## How to check a UI change

- Look at it in **both themes**, with **one tab and many tabs**, and with the files pane open and closed.
- Compare boxes, gaps and radii with their neighbours — most paper-pile corrections were "this
  one is 2 px off from that one".
- Run `pytest` (the window scenarios take screenshots: `PAPER_KITE_KEEP_SHOTS=<dir>`).
