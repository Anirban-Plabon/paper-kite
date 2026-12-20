# Why Paper Kite reads as childish and GitHub doesn't: a color report

Sources: the GitHub Universe recap page (raw HTML and inline SVGs), `gitstyle.png` (GitHub dashboard), `docs/workspace.png`, `web/theme.js`, and `paperkite/static/{shell,editor}.css`. Hue, chroma (max − min of RGB) and luminance (Y) were computed for every color mentioned.

## TL;DR

**The problem is not how saturated Paper Kite's colors are.** GitHub's colors are as strong or stronger. What differs is **where color goes, how much of it there is, and whether it means anything.**

| | GitHub | Paper Kite |
|---|---|---|
| Brightest colors | `#FF7DED`, `#5FED83`, `#583AF7` (chroma 0.5–0.75) | `#fed6cd`, `#cdd4fe` (chroma ≈ 0.19) |
| Where the color sits | Illustration panels, status badges | **Buttons**: every sidebar, tab-bar and toolbar control |
| What a color means | Status (open / merged / closed / attention) | Position ("the 2nd button is mint, the 3rd is amber") |
| Idle icon button | Bare gray glyph, no fill, no border | Pastel tile + 1px ring |
| Chrome background | Neutral `#f6f8fa` / white | Accent-tinted gradient (27% accent mix) |
| Text on a tint | Hue-matched dark ink | Near-black `--ink` |

GitHub keeps strong color in a few large, flat places and leaves the interface gray. Paper Kite spreads soft color across about 20 small controls. Many small colored chips look like a crayon box; a few large color blocks look designed.

---

## 1. What the Universe page actually does

Colors pulled from the page's inline SVGs:

| Color | Chroma | Used for |
|---|---|---|
| `#FF7DED` hot pink | 0.51 | Full-bleed illustration panel |
| `#5FED83` neon green | 0.56 | Illustration panel |
| `#583AF7` electric violet | 0.74 | Illustration panel + pixel grid |
| `#C05200` burnt orange | 0.75 | Pixel squares on pink |
| `#BBA00A` mustard, `#FFE2F3` blush | — | Pixel checkerboards |
| `#168FFB` blue | — | Illustration glyph |

These colors are louder than anything in Paper Kite, and the page still doesn't look childish. Four rules hold it together:

1. **Color is quarantined.** It lives in rectangular art panels. No button, link or nav item uses it. Everything you can click is black, white or gray.
2. **Few, large color fields.** A handful of big flat blocks, not dozens of chips. Large blocks read as art direction; many small blocks read as decoration.
3. **Geometry is hard-edged.** Square pixel grids and sharp rectangles. Hard edges make color look like graphic design. Soft pastels inside rounded pills make it look like a toy.
4. **The product shots show the real Primer UI.** The "merge status" card your friend pointed to is a screenshot (`Stacked-PRs.webp`) of real GitHub UI. It shows Primer's semantic system: green = open, purple = merged, blue = active, gray = every structural button.

`gitstyle.png` (your dashboard) shows the same rule in the app itself. The header icons, the `+` and the send button are bare gray glyphs. Color appears only in links (blue), the `Preview`/`New` outline pills, and the 3px left bar on **Home**. It's about 98% neutral.

## 2. Where Paper Kite's color comes from

### 2.1 Color by position, not by meaning (the main cause)

`shell.css:390-409` gives almost every control its own pastel:

```
Search → sky        Note → mint         Folder → amber
Palette → lilac     Settings → pink     Vault → amber
Back → sky          Forward → pink      New tab → mint
Outline → sky       Tags → lilac        Backlinks → pink
Star → amber        Page view → lilac   Export → mint
Toggle sidebars → blue                  Split → blue
Toolbar: link sky, image pink, table mint, quote lilac,
         highlight amber, callout butter, divider blue
```

Nothing in this mapping means anything. Back and Forward are opposite directions of one action, yet one is blue and the other pink. Outline, Tags and Backlinks are three tabs of one panel, in three colors. Users learn that color carries no information, so it reads as decoration. Decoration on tools is what feels "kiddy".

In the toolbar the hues also sit right next to each other (I → S → highlight → checklist → quote → link → image → table). That puts a rainbow along the top edge of the editor.

### 2.2 Every control is a filled tile

```css
/* shell.css:386-389 */
#topbar .icon-button:not(.tab-close), #toggle-left, #toggle-right, .sidebar-action,
#toolbar .tool, ... , .tab {
  background: var(--action-bg,var(--surface)); box-shadow: inset 0 1px var(--line);
}
```

Even the "neutral" buttons get a `--surface` fill and a 1px ring. In the screenshot that's about 35 framed tiles before you count any text. GitHub icon buttons have no fill and no border until you hover them. Rows of bordered, filled, rounded keys look like a toy keyboard, whatever color they are.

### 2.3 The chrome itself is tinted

`theme.js:150-153`: `backdrop = mix(white, accent, .27)`, which fades to 10%. The sidebar and frame are blue-washed. On top of that, the accent also colors:

- the wordmark and logo
- the **H1** (`editor.css:23`, `color: var(--accent-ink)`)
- table headers (`editor.css:171`, accent-faint fill + accent-ink text)
- the file count badge, list bullets, heading numbers, the Insert button, the Outline tab and the active row

The accent is the background and also half the foreground, so nothing is calm for the colors to stand out against. GitHub's chrome is neutral and its blue is saved for links and selection.

### 2.4 Pastels sit in the "candy zone"

Light colors with real chroma (roughly Y 0.65–0.85, chroma > 0.15) read as candy:

| Token | Chroma | Y | Zone |
|---|---|---|---|
| `--periwinkle-bg #cdd4fe` | 0.19 | 0.67 | candy |
| `--peach-bg #fed6cd` | 0.19 | 0.74 | candy |
| `--lilac-bg #e9e0fd` | 0.11 | 0.78 | borderline |
| `--mint-bg #ccf6de` | 0.17 | 0.84 | candy |
| `--butter-bg #ffefce` | 0.19 | 0.87 | borderline |
| `--blue-bg #edf5ff` | 0.07 | 0.91 | ✓ wash |
| `--green-bg #ebf7f2` | 0.05 | 0.91 | ✓ wash |
| `--pink-bg #fbeaf4` | 0.07 | 0.86 | ✓ wash |

You already have two families: real washes (`*-bg` for blue, green, amber, pink) and candy pastels (lilac, sky, peach, mint, butter, periwinkle). The candy family drives tags (`theme.js:52` hashes every tag into one of six), callouts, and half the buttons. The **Field reminder** callout in the screenshot is `--mint-bg` across the full text width. It's the largest single color area in the app, and it's candy.

### 2.5 Black text on tint makes stickers

Tag chips (`shell.css:629`) and callout titles (`editor.css:80`, `--key: var(--ink)`) put near-black text on a pastel. Pastel + black text + full pill radius = sticker. GitHub labels and alerts use a **hue-matched** dark ink, sometimes with a matching border, so the badge reads as one tinted object.

GitHub's markdown alerts (`> [!TIP]`) have **no background fill at all**: just a 4px colored left border, a colored icon and a colored title. Paper Kite fills the whole block.

### 2.6 Shape adds to the bubbly feel

- Tag chips: `border-radius: 999px`, 32px tall, set at the note's font size
- Callouts: 12px radius
- Buttons: 7–8px radius
- Avatar: periwinkle circle

GitHub uses 6px for buttons and cards and saves full pills for small labels. Paper Kite's radii aren't extreme on their own, but together with fill on everything they push the look toward bubbly.

### 2.7 What's already right

- **Inks are already 600/700 strength.** `--blue #306cae`, `--green #19775f`, `--amber #a86510` all reach about 5:1 on white, comparable to Primer. The suggestion to "drop luminance" is already done for inks.
- **The left accent bar already exists** (`shell.css:281`, a 4px bar on `.tree-row.current`). It also appears on *hover*, which adds noise, and it's 4px against GitHub's thinner bar.
- The `tones()` engine in `theme.js` (readability clamping, derived line/stroke/surface) is more capable than a fixed token list. Build on it; don't replace it.

## 3. Assessing the suggestion you were given

| Claim | Verdict |
|---|---|
| 1. "Deep ink on an 8% wash, not bright fills" | **Half right.** Your inks are already deep. The real issue is that the washes go on *buttons* and include candy pastels. Also, the suggested `#fff8c5` amber wash is the most saturated color in either palette (chroma 0.23), so "8% wash" doesn't describe it. |
| 2. "3–4 semantic hues, utility chrome slate" | **Correct, and the most important change.** It fixes 2.1 and 2.2 together. |
| 3. "Left accent bar for active state" | **Already there.** Tune it: 2–3px wide, current row only (not hover), neutral fill. Apply the same pattern to settings tabs and menu selection. |
| The token block | **Don't paste it in as-is.** Hard-coded Primer hex values would bypass your 12 accents, editor colors and dark mode. Map the *roles* onto `tones()` instead. |
| "Purple = AI/slash blocks" | Paper Kite has no AI feature. Pick roles from what the app actually has (below). |

## 4. Recommendations, highest impact first

### R1. Strip color from utility controls (biggest win, roughly 15 lines of CSS)

Delete the `--action-bg` assignments in `shell.css:390-409`, and make idle icon buttons transparent with no ring:

```css
#topbar .icon-button:not(.tab-close), #toggle-left, #toggle-right, .sidebar-action,
#toolbar .tool, #toolbar .grid-actions .icon-button, .tree-heading .icon-button {
  background: transparent; box-shadow: none; color: var(--icon);
}
/* hover/active rules stay as they are: --hover fill, accent-soft when active */
```

Keep **one** filled button per region: the primary action (**Insert** in the toolbar, **New note** in the sidebar). Tabs keep a neutral fill only when selected. This step alone removes most of the childish feel.

### R2. Neutral chrome, accent only as a signal

- Backdrop: a neutral gray instead of `mix(white, accent, .27)`. A 3–4% accent hint is the most I'd keep, e.g. `mix('#f6f8fa', color, .03)`.
- H1: `--ink`, not `--accent-ink`. Table headers: `--surface` fill + `--ink` text.
- Wordmark: `--ink`. The logo can keep the accent as the brand mark.
- Use the accent for selection, focus, links, checkboxes, the primary button, the active bar and the active tab underline. Nothing else.

### R3. Merge the two pastel families into one semantic set

Keep four hues, each with an ink, a wash and a border, derived per theme:

| Role | Hue | Used for in Paper Kite |
|---|---|---|
| **accent** (user color) | Ocean by default | links, selection, active, primary |
| **success** | green | Saved dot, done tasks, TIP callout |
| **attention** | amber | WARNING callout, search match, highlight, favorites star |
| **danger** | red | errors, delete, CAUTION callout |
| (optional) **note** | violet | NOTE/IMPORTANT callout, code strings |

Drop `lilac/sky/peach/mint/butter/periwinkle-bg` as UI colors. Keep exact values close to what you have (`--green-bg #ebf7f2` etc. are already good washes), and add a matching `--*-line` at about 25–30% so tinted things get a hairline border.

### R4. Restyle callouts like GitHub alerts

```css
.note-surface .md-callout {
  background: transparent;            /* or a ≤4% wash */
  border-left: 3px solid var(--hue);  /* green / amber / red / accent / violet */
  border-radius: 0;
  --key: var(--hue);                  /* title + icon take the hue */
}
```

The mint slab becomes a quiet, clearly typed annotation.

### R5. Tags: hue-matched ink, a border, a smaller pill

Option A (most GitHub-like): every tag is neutral (`--surface` fill, `--line` border, `--soft` text, a muted `#` glyph). Colored tags stop competing with content.

Option B (keep per-tag color): keep `tagTint()`, but render each tint as **wash + same-hue 30% border + same-hue dark ink**, at 12px text, 22–24px tall, 6px radius, not 999px. That's how GitHub labels look.

### R6. Small shape and active-state cleanup

- Active row: neutral `--hover` fill + 3px accent bar. **No bar on hover.**
- Button and tab radius 6px, cards and callouts 6–8px.
- Avatar: neutral `--surface` circle with `--soft` initials.
- Settings tabs, slash-menu selection and palette selection: same neutral fill + left bar pattern.

### R7. Optional: a separate home for expressive color

If you like the Universe page's energy, put it where GitHub does: the **welcome page / empty vault guide / About screen**. One large flat illustration block in the accent (pixel-kite motif, hard edges) gives the app personality without touching the tools.

## 5. Expected result

After R1–R3 the screenshot would have:

- one filled blue button (**Insert**) and one solid accent mark (logo)
- color only in links, the checkbox, the active-row bar, the Saved dot, the callout's left border, and tags
- everything else ink, gray and white

That matches the dashboard in `gitstyle.png`, and the multicolor still exists but only where it says something.

## 6. Suggested order of work

1. R1 (utility controls neutral): about 20 minutes, the biggest visual change
2. R2 (neutral chrome / H1 / table header): `theme.js` `accentColors()` + 3 CSS lines
3. R4 (callouts): `editor.css:72-89`
4. R3 + R5 (palette merge, tags): touches `theme.js` `tagTint` and the tests in `tests/theme.test.mjs`
5. R6, R7 (polish)

Re-screenshot `docs/*.png` after each step to compare.
