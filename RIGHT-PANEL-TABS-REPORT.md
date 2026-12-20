# More tabs and buttons: what users may want to add, and how to let them choose

Sources: `web/shell.js` (`inspector()`, `inspectorBody()`, `topActions()`, `status()`, `loadBacklinks()`), `web/actions.js`, `web/settings.js`, `web/theme.js`, `paperkite/static/shell.css`, `README.md`.

## TL;DR

- **Right sidebar:** users will most likely ask for **Tasks**, then **Outgoing links** and **Properties**. All three can be built from data Paper Kite already has.
- **Tab bar:** the most wanted extra button is a **Mode button** (Live / Source). It already exists in the status bar and as Ctrl+Shift+M, but not on the tab bar. **Find in note** and **Focus mode** come next.
- **Choice button:** don't add these for everyone. Put a **"+" choice button** at the end of the right sidebar's tab box. It opens a checklist of available panels, and a checked panel gets a tab. Add a **"Customize tab bar…"** row at the bottom of the `…` menu for the tab-bar buttons. Mirror both lists in Settings → General.
- **Defaults:** today's tabs and buttons stay on, and every new one starts off. Existing users see no change until they opt in.
- **Space limits the count.** At the default sidebar width (254px) the tab box holds **4 panels** before it overflows, and the tab bar has room for about **2 more buttons** before note tabs get squeezed, especially in split view.

---

## 1. What exists today

| Place | Items | Can the user choose? |
|---|---|---|
| Right sidebar tab box (`shell.js:710`) | Outline (Layers for GDS), Tags, Backlinks, and Settings while it's open | No, fixed |
| Tab bar (`shell.js:439-468`) | Favorite, Page view, Export | Yes, Settings → General → Tab bar |
| | Split, `…` More actions | No, always shown |
| Status bar (`shell.js:1055`) | Live preview / Source / Page view **mode switch**, line count, save state | Status bar can be hidden as a whole |

There is already a pattern for this: optional buttons that default to on and are switched in Settings (`favoriteButton`, `pageViewButton`, `exportButton` in `theme.js:41`). The recommendation below reuses it.

## 2. Right sidebar: tabs users may want to add

Scored by how often note-app users ask for it, how well it fits Paper Kite, and how much new code it needs.

| Candidate tab | What it shows | Demand | Data source in Paper Kite | Build cost | Recommend |
|---|---|---|---|---|---|
| **Tasks** | Every open `- [ ]` in the vault, grouped by note. Click to jump, tick to complete | **High** | A vault line scan like `request('link_lines')` (`shell.js:1081`). The editor already toggles checkboxes | Medium: one backend scan + a list | **Yes, first** |
| **Outgoing links** | Links *from* the current note, with broken links flagged | Medium | Parse the open note with the link parsing in `inline.js` (`backlinksByNote`, `fileLinks`); `ws.files` tells which links resolve | **Low**: no backend | **Yes** |
| **Properties** | Front-matter fields of the note as an editable form | Medium | The `frontmatter` block kind already exists (`workspace.js:320`) | Medium: a YAML subset editor | **Yes, later** |
| Unlinked mentions | Notes that mention this note's title without linking | Medium | Same scan as Backlinks | Low | As a **section inside Backlinks**, not a new tab |
| Images / attachments | Images and files used in the note | Low–medium | Parse the open note | Low | Maybe |
| Recent files | Last opened or edited files | Low | `ws.entries` sorted by `modified` (`workspace.js:100`); already shown in quick search | Low | No: it duplicates Ctrl+K |
| Favorites | Starred notes | Low | Already in the left sidebar | — | No |
| Graph view | Note-link graph | High in Obsidian-style tools | Backlink data exists | **High**: new renderer | No, for now |
| Calendar / daily notes | Date picker that opens daily notes | Medium | No daily-note feature yet | High | No |

**Who uses which tab:**
- **Tasks:** people who use Paper Kite as a to-do or project log.
- **Outgoing links and Properties:** people who link notes heavily.
- **Code and SPICE/Verilog users:** probably none of them; Outline (symbols) is enough. That is another reason to make every new tab opt-in.

## 3. Tab bar: buttons users may want to add

| Candidate button | Action | Demand | Already exists as | Recommend |
|---|---|---|---|---|
| **Mode** (Live ⇄ Source) | `ws.mode()` | **High** | Status bar switch + Ctrl+Shift+M. **It disappears when the status bar is hidden**, and then only the shortcut is left | **Yes**: a segmented `pencil-line` / `code` toggle |
| **Find in note** | `openSearchPanel(ws.view)` | Medium | Ctrl+F, `…` menu (`actions.js:184`) | Yes |
| **Focus mode** | Hide both sidebars and the toolbar; click again to restore | Medium | Two separate sidebar toggles | Yes: one-click writing view |
| Light / dark | Switch `theme` | Medium | Settings → Appearance | Maybe; belongs on the left rail rather than per note |
| Text width | Cycle comfortable / wide / full | Low | Settings → Editor | Maybe |
| Copy path / link | `ws.native.copy(path)` | Low | Tree context menu | No |
| Close all tabs | `closeTab` loop | Low | Tab context menu | No |
| Print | — | Low | Export → PDF | No |

**Mode button details:** it's the only candidate that already has a working control elsewhere, so it costs almost nothing. Show it only for Markdown files, as the status bar does. Match its label states to the status bar: Live preview, Source, Page view.

## 4. The choice controls

### 4.1 Right sidebar: "+" at the end of the tab box

```
 Outline  [#] [🔗] [✓]                    [+]
                                           │
                    ┌──────────────────────┴───┐
                    │ Panels                   │
                    │ ✓ Outline        (fixed) │
                    │ ✓ Tags                   │
                    │ ✓ Backlinks              │
                    │ ✓ Tasks                  │
                    │ ☐ Outgoing links         │
                    │ ☐ Properties             │
                    │ ──────────────────────── │
                    │ ⚙ Panel settings…        │
                    └──────────────────────────┘
```

- **Button:** `iconButton('plus','Add or remove panels',…,'panel-choice',15)`. Last child of `.panel-tabs` with `margin-left:auto`. Gray glyph with no pastel tile, following COLOR-REPORT.md. Hidden in the collapsed `.right-rail`.
- **Rows:** `role="menuitemcheckbox"`. A click toggles the row and keeps the menu open. The current `menu()` (`ui.js:240`) closes on every click, so it needs a small checkbox variant.
- **Checking a panel:** adds the tab and opens it, so the user sees what they just added.
- **Unchecking the open panel:** switches to Outline.
- **Order:** follows the list. Drag-to-reorder isn't worth the cost.
- **Each new tab gets its own hue:** for example `--amber` for Tasks, like `shell.css:618-620`. If the color report's advice to go neutral is applied, the new tabs follow that instead.

### 4.2 Tab bar: "Customize tab bar…" in the `…` menu

The tab bar is the tightest row in the app. A permanent "+" there would take the space it is supposed to save. Instead, put the checklist behind the last row of the existing `…` menu (`actions.js:194` `noteMenu`):

```
 …  ▸  … existing items …
        ──────────────────
        ⚙ Customize tab bar…   →  ✓ Favorite  ✓ Page view  ✓ Export
                                  ☐ Mode     ☐ Find      ☐ Focus
```

### 4.3 Settings mirror

`settings.js:233`:
- Extend the **Tab bar** segment with `Mode button`, `Find button` and `Focus button`.
- Add a **Note panel** segment with `Tasks tab`, `Outgoing links tab` and `Properties tab`.

Settings search finds them automatically.

### 4.4 Preferences

Add to `defaults` in `theme.js:35`:

```js
tasksPanel:false, linksPanel:false, propertiesPanel:false,
modeButton:false, findButton:false, focusButton:false,
```

These are booleans, so `preferences()` already validates them (`theme.js:66`). Per-vault scope and Reset handle them without extra code.

## 5. Space budget

**Right tab box at the default width of 254px:**
- Usable after padding (14 + 10): **230px**
- Selected tab with label: about **86px**
- "+" button and gap: **38px**
- That leaves **106px for 3 icon tabs** (32px + 2px gap each)
- **Total: 4 panels fit.** With 5 or more, the selected tab must drop its label, the way `.has-settings` already does at `shell.css:648`. Alternatively the extra panels stay reachable only from the "+" list.

Recommendation: allow any number. When more than 4 are visible, apply the existing `.has-settings` rule (selected tab icon-only), so the row never wraps.

**Tab bar:**
- Note tabs share `#tab-groups` (`flex:1`) with `#workspace-actions`. Today the actions can take up to 5 buttons (~200px).
- Narrow windows already hide Page view, Export and Favorite (`shell.css:690`). New buttons need the same treatment, at the same breakpoint.
- With split panes the tab space halves. Suggest a soft limit: Settings warns, or narrow widths hide the buttons, once more than 2 extra buttons are on.

## 6. Suggested order of work

| Step | Scope | Size |
|---|---|---|
| 1 | Choice "+" button + checklist menu + prefs + Settings mirror (with only today's 3 tabs, it is the switch-off half) | ~70 lines |
| 2 | **Mode button** on the tab bar + "Customize tab bar…" | ~25 lines |
| 3 | **Outgoing links** panel (front-end only) | ~40 lines |
| 4 | **Tasks** panel (backend `task_lines` scan + list + tick to complete) | ~120 lines incl. Python |
| 5 | Find and Focus buttons | ~30 lines |
| 6 | Properties panel; Unlinked mentions inside Backlinks | Later |

Each step changes `web/*.js`, so `paperkite/static/editor.js` must be rebuilt with the Linux-filesystem + esbuild 0.25.12 recipe. Add browser tests to `tests/test_browser.py` for:
- adding a panel from "+"
- removing the open panel (falls back to Outline)
- the Mode button switching Live ⇄ Source
- choices surviving a restart
