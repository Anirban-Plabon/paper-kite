# Paper Kite

Paper Kite is a local Markdown editor for Python 3.12 with a desktop window and a browser mode. Run `paperkite` in a folder to open it as a vault. Your notes are UTF-8 files you can open with any text editor.

![Paper Kite showing the note tree, live editor, outline and tags](docs/workspace.png)

## Test before installing

On Ubuntu or WSL, run this in the project directory.

```bash
bash test.sh
```

This opens the editor directly from the source files in your browser. The script creates an isolated Python 3.12 environment without pip, a sample vault in `.test-env/Notes`, and separate settings in `.test-env/config`. It leaves the wheel and your normal environment alone. Changes in the sample vault persist between runs. If you use **Open vault** to select a real folder, edits there will change its files.

Keep the terminal open. If the browser does not appear, open the full local link printed in the terminal. Wait for **Saved**, then press Ctrl+C to stop. Use `bash test.sh --check` to run the Python browser and vault tests without opening a browser.

## Open your own notes

From the project directory on Ubuntu or WSL, run these commands to create a notes folder and open it. This uses the Python 3.12 standard library and the editor bundled in this project. You can skip pip and apt.

```bash
mkdir -p "$HOME/Notes"
python3.12 -m paperkite --browser "$HOME/Notes"
```

Keep the terminal open while you edit. On WSL the app tries to open your Windows browser. If it doesn't appear, open the complete local URL printed in the terminal, including the part after `#`. That link gives access to your local session, so keep it private. Wait for **Saved** before stopping the app with Ctrl+C.

## Install the paperkite command

For a permanent command in your Ubuntu or WSL shell, run the included installer from the project directory. It installs the supplied wheel offline into `.venv` and links its executable to `$HOME/.local/bin/paperkite`. It leaves system Python alone. Keep the project at the same path.

```bash
bash install.sh
export PATH="$HOME/.local/bin:$PATH"
mkdir -p "$HOME/Notes"
cd "$HOME/Notes"
paperkite
```

If your shell already includes `$HOME/.local/bin` on its PATH, you can skip the export. In future, run `paperkite` from any notes directory or pass a folder such as `paperkite "$HOME/Notes"`. To use the project environment just for this shell, run `source .venv/bin/activate` in the project directory.

### Window options

- The app uses browser mode in WSL, Linux root shells, and environments without Qt. The Python process handles the files and listens only on the local loopback address. No account, external service, Node.js installation or downloaded JavaScript is required.
- Use `paperkite --browser` to choose browser mode or `paperkite --no-open` to print the launch link. Use **Open vault** to enter a folder on the machine running Python. In WSL, use a Linux path. Browser-reserved shortcuts may require using the matching toolbar or menu command.
- Pass a note instead of a folder to open just that note, as in `paperkite ~/test/hh/test.md`. The note list is hidden and the top bar shows the note's folder with **Open folder as vault**. Search (Ctrl+K) finds text in the note. If the note does not exist, Paper Kite asks before creating it: `y` or **Create** makes it, anything else creates nothing. A folder or note you cannot read is refused with *Permission denied* before any window opens.
- For a native window on a graphical desktop, use a regular user account and a Python 3.12 environment with PyQt5 and PyQtWebEngine. From the project directory, install with `python3.12 -m pip install ".[desktop]"` inside a virtual environment. Then run `paperkite --desktop`. On Windows, use `py -3.12` in place of `python3.12`.

## Write and organize

- **Start writing.** An empty vault opens an editable guide. It becomes a file only when you edit it or explicitly save it. Use **New note** to start a separate file. Choose a name and location, then type under the heading.
- **Navigate.** Expand a folder to make it the default for new notes. The plus beside **Files** creates a note at the root. Right-click a note or folder for its actions. The star adds a favorite. Choose **Vault** at the lower left to open a different folder or return to a recent vault.
- **Browse and search a folder.** An open folder shows five files at a time. Dots in the sixth place mean there are more: scroll the list, or click the dots. To search one folder and its subfolders, choose **Search in folder** from its **…** menu or right-click menu.
- **Move a note.** Drag a file from the tree or Favorites onto a folder. Pause over a closed folder to expand it. Drop onto **Files** or **Vault** to move to the root. You can also choose **More actions → Move to folder** or **Move to folder…** in the command palette. Paper Kite refuses name collisions and offers **Undo** after a move.
- **Move or open several files at once.** Ctrl+click files in the tree to select them, or Shift+click to select everything in between. Drag any of them onto a folder to move them all, or onto the tab bar or an editor pane to open them all as tabs. The bar above the tree does the same with buttons, and Esc clears the selection. A batch moves completely or not at all, links between the moved notes keep working, and one **Undo** puts everything back. Middle-click a file to open it in a split.
- **Open or link a note.** Drop a file from the tree onto an editor pane or its tab strip to open it there. Hold Alt while dropping into the text to insert a relative Markdown link.
- **Keep many notes open.** Tabs shrink evenly as you open more, down to a square with only the note's icon. Click an icon to open its note, or point at it and it becomes a close button. A click made just as you arrive still opens the note. When even the icons run out of room, scroll over the tabs or choose **All open notes** beside **+**.
- **Resize or collapse a sidebar.** Drag its handle toward the edge of the window to hide it. Use the buttons beside Paper Kite and the tab bar to reopen the sidebars, or press Ctrl+Shift+L and Ctrl+Shift+R. The narrow rail keeps search, new note, new folder, open vault, command palette, settings and profile available.
- **Split a tab.** Click the split icon above the editor. Open another note in the active pane, or switch one pane to **Source** to see the same note in two modes. Narrow windows stack the panes and their tab groups vertically. Drag the dividers to resize. Drag tabs to reorder them or move them between panes. Click the split icon again to merge.
- **Jump to a section.** Click a heading in **Outline**. Type `#research` or `#work/project` to add a tag. Choose a tag under **Tags** to search the vault. The plus beside a note's tags appends a tag to the note.
- **Use Markdown.** Choose **Insert** or open the `/` menu on a blank line. Click a heading, quote or code block to edit its Markdown in place. Use the toolbar for headings, formatting, links, lists, tasks and quotes. Use `/divider` for a rule, `> [!TIP]` for a tip or `> [!WARNING]` for a warning. Click a callout icon to change its type or a checkbox to toggle it.
- **Copy a whole note.** Choose **Copy whole note** in the formatting toolbar, More actions, the command palette, or the right-click menu of a file or tab, or type `/copy`. It copies the Markdown, including changes not saved yet.
- **Highlight in five colors.** Point at the highlighter in the toolbar and choose a strip: yellow, green, blue, pink or purple. Clicking the button repeats the last color. The same color again removes the highlight, and another color replaces it. Yellow is saved as `==text==`; other colors add a comment, as in `==text==<!-- green -->`, which other Markdown apps hide. A selection can span headings, lists and tables: each line and each table cell gets its own highlight, while code, equations and pictures stay as they are. Deleting the highlighted text removes its highlight too.
- **Close pairs as you type.** Typing `(`, `[`, `{`, `"` or a backtick adds its closer, so `[[` becomes `[[]]` for a note link. Type the closer to step over it. Backspace between an empty pair removes both. Select text and type `*`, `_`, `~`, `=` or `$` to wrap it. Type the mark again for `**bold**`, `~~strike~~` or `==highlight==`. With nothing selected these marks stay single, so lists, prices and names like `snake_case` are unaffected. Press Enter after an opening ```` ``` ````, `~~~` or `$$` line to add the closing fence. Code files close the pairs of their format. Single quotes close in SPICE, Spectre, VHDL and Python but not in SKILL, Tcl or Verilog, where `'` starts a symbol or literal. Fenced code in a note uses the pairs of its language. Turn this off with **Settings → Editor → Auto-close pairs**.
- **Align text.** Use **Text alignment** to align a paragraph or selection left, center, right or justified. Enter keeps the alignment of a paragraph. Non-default alignment uses a small HTML comment such as `<!-- paperkite-align center -->`. Source view shows it, and aligning left removes it. Pictures, narrow tables and diagrams each have their own default under **Settings → Editor → Layout → Alignment** (**Pictures**, **Tables** and **Diagrams**), and all three start centered. Rows of pictures and diagrams follow the **Pictures** setting. Click a picture, or select a range that includes pictures, tables and diagrams, to align them with the same menu. While you edit a diagram, the toolbar offers **Diagram alignment**. A picture keeps its comment after the image, a table in its `paperkite-table` comment, and a diagram in its fence, as in ```` ```mermaid align=right ````.
- **Link notes.** Both `[label](../Plan.md)` and `[[Plan|label]]` open local notes. Type `[[` to pick from matching notes, or press Ctrl+L to find a note by name, browse folders, or enter a web address. Use a folder path to distinguish notes with the same name. A link shows an icon for a note, and turns amber when its note does not exist. **Backlinks** shows mentions of the open note elsewhere in the vault. Select a result to jump to its source line. [See a backlink example](docs/backlinks.png).
- **Link to a note outside the vault.** A relative link that climbs above the vault, such as `[Plan](../../Shared/Plan.md)`, or a `file:///` link opens a note anywhere on the computer. Paper Kite asks first, showing the full path: **Open read-only** (the default) or **Open and allow editing**. Tick **Always allow this folder** to open its other notes read-only without asking. **Settings → General → Privacy** lists the allowed folders and the outside notes opened this session; remove a folder there. For an outside note, the status bar shows the full path with **Allow editing** and **Open folder as vault**, even when the status bar is turned off in Settings. Editing permission lasts until Paper Kite closes. To add such a link, choose **Insert → Link to outside file**. Outside notes are not searched or tagged. **Backlinks** also covers outside notes you have opened this session; choose **Include this folder** there to cover the rest of an outside note's folder, which also adds it to the always-allowed folders.
- **Locked files.** A padlock marks a note you can read but not change: a read-only file, a note in a read-only folder, an immutable file, or a note another editor has open (vim `.name.swp`, LibreOffice `.~lock.name#`, Emacs `.#name`). It opens read-only with the reason in a banner, and rename, move and trash are disabled. A file you cannot read keeps its padlock and shows *Permission denied*. A read-only vault folder opens with every note read-only. Paper Kite never changes permissions or removes another editor's lock file. Press F5 after a lock clears.
- **Merge two notes.** Open the destination and choose **More actions → Merge note**. Pick the source, the start or end of the destination, and a blank line or horizontal rule. You can also right-click the source in the tree and choose **Merge into current note…**. The source stays in place. Ctrl+Z undoes the merge in one step.
- **Customize a file or folder.** Right-click the item and choose **Icon and color…**. Pick a symbol and a preset or custom color, then optionally turn on **Also color the name**. These choices stay in the vault session and follow moves and renames made in Paper Kite.
- **Dock the formatting toolbar.** Drag its grip to the top (default), left or right placeholder. Click the grip to cycle positions or focus it and press Up, Left or Right. Paper Kite remembers your choice. Undo and Redo move with the formatting tools. The top bar shows Back and Forward, then Favorite, Page view and Export before Split. In **Settings → General → Tab bar buttons** you can show or hide each of them and add a **Mode** button that switches between live preview and Markdown source, a **Find** button or a **Color mode** button that cycles Light, Dark and System. The **Remove extra blank lines** button sits in the tab bar by default. Turn off **Clean up** there to hide it. **Trim blank lines** in the command palette still removes them. While the editor is split, the Split button stays so you can merge. With it hidden, choose **More actions → Split editor**.

## Live settings

Press `Ctrl+,` or choose **Settings** in the lower left. Your edits save locally as you go. Switch to Outline, Tags or Backlinks without losing your place in Settings. Close the Settings tab with its × to return to the previous panel. Escape also closes it while you are working in the panel. Click your avatar to jump to the profile.

The status bar shows the total number of Markdown lines, including blank lines. Wrapping a long line leaves the count unchanged. You can also find the total in **Outline → Note details**.

**Ctrl+scroll** over a note zooms that note between 50% and 300%, with its pictures, tables and diagrams. In page view it zooms the sheets without moving any page breaks. Each side of a split has its own zoom, even when both show the same note, and the sidebars, tabs and toolbar keep their size. The status bar shows the percentage. Click it to choose a level from 50% to 300%. While a note is zoomed, a reset button sits beside it. Click that or press Ctrl+0 to return to 100%. Zoom is for viewing only: it changes nothing in the file and is forgotten when the tab closes. To change the text size for good, use **Settings → Editor**.

- **General** includes the local profile, vault location, file extensions, toolbar position and visibility, status bar visibility, and which buttons the tab bar shows. Resetting display preferences preserves your name and notes.
- **Appearance** includes Light, Dark and System modes. Choose an accent swatch or enter a six-digit hex code. The large logo square and “Kite” use the exact accent. The small square uses the opposite hue by default. Set **Opposite color** to customize it, or use the reset arrow or any preset swatch to restore automatic pairing. The accent also tints the workspace around the editor, marks the current note and colors the Insert button and switches. The editor page stays neutral. Existing custom sidebar colors become accents on upgrade.
- **Editor** controls fonts, size, spacing, text width, source line numbers, smart paste, auto-closing pairs and page layout. The sidebar logo uses **Font family** for “Paper” and **Code font** for “Kite”. Inter is bundled. Other choices use local fonts with fallbacks. Choose **Text width → Full width** to use the space between the pane edges with a small writing margin. Page view keeps its paper margins.
- **Files** controls which file types Paper Kite can open and edit. It lists the types found in this vault; choose **Show other file types** for the rest. **Write** is unavailable for a type whose files are all read-only on disk. Leave only **Read** checked for viewing. Checking **Write** also enables **Read**. Clearing **Read** clears both boxes, closes matching tabs, and prevents those files from reopening. Pending edits are saved first; with autosave off, save them yourself before changing access. GDSII supports viewing only. These settings apply to the editor and leave filesystem permissions unchanged.
- **Numbered headings** adds hierarchical numbers to H1, H2 and H3 in live preview, the outline, page view, HTML and PDF. For example, the first H3 under section 1.3 reads 1.3.1. Numbers update as headings change. Markdown files keep the original headings.

**Smart paste** converts formatted web or chat selections into Markdown, including headings, lists, emphasis, links, tables and code fences. It prefers Markdown supplied by the clipboard. Use plain-text paste or switch to **Source** for unconverted text. You can turn smart paste off in **Settings → Editor**.

![Accent colors in the Settings tab](docs/settings.png)

## Page view and export

Click the book in the top bar or choose **Page view** from **More actions**. Keep typing on the sheets. Enter adds real line breaks and moves following text onto the next sheet as space runs out. Backspace closes the space again. Automatic page boundaries add nothing to the Markdown file.

Press **Ctrl+Enter** (**Cmd+Enter** on Mac) in body text to start a new page. To use **Enter** on an empty line, enable **Settings → Editor → Page view → Page break on Enter**. Backspace at the start of the next page removes the manual break. Manual breaks are saved as `<!-- paperkite-page-break -->` lines and carry through to PDF. Both panes share page settings. Automatic zoom fits each pane independently.

In **Settings → Editor → Page view**, choose A4, A5, US Letter or US Legal and a margin of 12, 20 or 25 mm. **Automatic** fits the width of the pane up to actual size. **Whole page** fits the sheet vertically as well. Fixed zoom levels allow horizontal scrolling in narrow panes. Zoom only changes the on-screen size.

In page view, the **Fit page** button beside the zoom percentage shows one whole sheet in the pane you are working in. The sheet keeps fitting as the pane changes size, until you zoom or reset it.

![Page view with the Editor preferences open](docs/pages.png)

Use the download icon or **More actions → Export note**. You can also search for an export format in the command palette.

| Format | What you get |
| --- | --- |
| PDF | The current page layout, including paper size, margins, fonts and rendered blocks. The desktop app opens a save dialog. In browser mode choose **Save as PDF** in the print dialog, keep scale at 100% and disable browser headers and footers. |
| HTML | A standalone page with embedded styles, bundled fonts, local images, diagrams and math. Links to other notes remain relative. |
| Markdown | A UTF-8 copy of the current source, including comments, code fences and relative attachment paths. Keep referenced image files with the copy. |

## Tables and images

Insert a table with `/table` or type a Markdown pipe table with a header separator. Click a cell to edit. Tab moves between cells, Enter moves down, and Shift reverses either direction. Tab at the end adds a row. Escape exits the table.

- Drag the right edge of a cell to change column width or its bottom edge to change row height.
- Point at a cell to show the grip above its column and the grip beside its row. Click a grip to select the column or row. Drag the grip or use the arrow buttons to move it. The grip follows the pointer while you drag, and the tint shows where the row or column will land. The top row is always the Markdown header.
- Drag across cells, Shift-click, or use Shift with arrow keys to select a rectangle. Copy, cut, paste and Delete work on the selection. Paste tab-separated rows from a spreadsheet to expand a table.
- Drag a selection from outside the table to highlight individual cells as you pass through them. With smart paste on, copied cells paste as an editable table even when the selection includes surrounding text. The first copied row becomes the header. Unselected corners stay blank.
- Select text in a cell or a range of cells and apply inline formatting with the toolbar. Leave a cell to see its styled text, links and inline math. Alt-click a link or tag to edit its Markdown.
- Hover for the plus buttons or open table options to insert and remove rows or columns, align columns, reset sizes or remove the table. **Place table left, center or right** positions a table that is narrower than the text. Tables are centered by default.

The toolbar shows table controls while editing a cell. The status bar identifies the selected cell or range. Press Escape to return to the note.

![A four-cell selection with the table toolbar and vault tags in dark mode](docs/table.png)

Use `/image`, paste an image, or drop an image into the note. Paper Kite copies it into an `assets` folder beside the note. Hover it for its buttons, which stand outside the picture: reset size and edit above its top right corner, add beside the middle of its right edge and resize beside its bottom right corner. Drag the resize button to change its size. The reset button returns a resized picture to natural size.

Hover a picture or a Mermaid diagram and click its plus to add a picture or diagram beside it. A row holds up to three items, packed side by side and placed like the text. They shrink together when the row runs out of room. Drag the resize button in the bottom right corner of any picture or diagram, in a row or on its own, to resize it. A diagram's width is saved in its fence, as in ```` ```mermaid width=420 ````. A diagram also has a button to copy its source. In a row, the group above an item has buttons to move it left or right and to remove it. Removing the second-to-last item turns the row back into a single block. Click a diagram in a row, or its pencil, to edit its source. A row is stored between `<!-- paperkite-row -->` and `<!-- /paperkite-row -->`, so other Markdown readers show its items one after another.

Tables use standard pipe syntax. Custom dimensions live in a `<!-- paperkite-table … -->` comment below the table. Image widths use the optional suffix in `![Coast|320](assets/coast.jpg)`. Other Markdown editors may ignore sizing or show the suffix as part of the alt text.

## Code, math and diagrams

Use `/code` to insert a fenced block. Click its language name to change languages. Python, JavaScript, TypeScript, HTML, CSS, SQL, JSON, C/C++, Java, YAML and shell have syntax highlighting.

Use `/math` for a KaTeX equation or type `$x^2$` inline. Use `/mermaid` to draw a diagram and pick one of twelve types, or go straight to a type with `/flowchart`, `/sequence` or `/gantt`. Each starts from a small example. The source opens inside the note with a live preview underneath. Click a rendered block or its pencil to edit it again. Changes autosave as you type. **Done**, Ctrl+Enter and Escape close the source field and keep the edits. Undo reverses edits. In Markdown source mode, the commands insert editable fences directly.

**Edit a flowchart on the drawing.** Click a box, the label of an arrow or the title of a group and type. The note and the drawing follow as you go. Enter keeps the text, Escape puts the old text back, Shift+Enter starts a new line, and Tab goes to the next box. Clearing the label of an arrow removes it. One Undo takes back the whole edit. Only that text changes in the Markdown: arrows, comments and spacing stay as they were, and quotes are added when Mermaid needs them. Click elsewhere on the diagram, or its pencil, for the source. While the source is open, clicking a box selects its text there. Flowcharts with newer notation such as `A@{ shape: rect }`, and the other diagram types, are edited in their source.

While you edit a diagram, the formatting toolbar shows its type. Choose another type there to replace an untouched example, or to start a new diagram below one you have changed.

Use the copy button to copy the source inside an equation or diagram. Select across rendered blocks to copy the underlying Markdown with its delimiters.

![Editing a Mermaid flowchart inline with the left sidebar collapsed](docs/inline.png)

````markdown
$$
\int_0^1 x^2\,dx = \frac{1}{3}
$$

```mermaid
flowchart LR
    Collect --> Write --> Review
```
````

![A split view with a survey table, equation, Mermaid flowchart and Python block](docs/split.png)

[See the same notes stacked in a narrow window](docs/stacked.png)

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| New note, new folder | Ctrl+N, Ctrl+Shift+N |
| New tab, close tab | Ctrl+T, Ctrl+W |
| Cycle tabs, select tab | Ctrl+Tab, Ctrl+1 through Ctrl+9 |
| Split or merge panes | Ctrl+\ |
| Search the vault | Ctrl+K or Ctrl+P |
| Find in note | Ctrl+F |
| In Find: next, previous, select all matches | Enter, Shift+Enter, Alt+Enter |
| In Find: match case, whole word, regular expression | Alt+C, Alt+W, Alt+R |
| In Replace: replace, replace all | Enter, Ctrl+Alt+Enter |
| Command palette | Ctrl+Shift+P |
| Open a vault | Ctrl+O |
| Save now | Ctrl+S |
| Toggle live preview and source | Ctrl+Shift+M |
| Toggle left or right sidebar | Ctrl+Shift+L, Ctrl+Shift+R |
| Bold, italic, inline code | Ctrl+B, Ctrl+I, Ctrl+E |
| Strikethrough, link | Ctrl+Shift+X, Ctrl+L |
| Heading level | Ctrl+Alt+1 through Ctrl+Alt+6 |
| Undo, redo | Ctrl+Z, Ctrl+Shift+Z |
| Back, forward | Alt+Left, Alt+Right |
| Zoom the note, reset zoom | Ctrl+scroll, Ctrl+0 |
| Rename file, refresh vault | F2, F5 |
| Settings | Ctrl+, |

Use Command in place of Ctrl on macOS.

## Storage and recovery

Paper Kite reads `.md`, `.markdown` and `.mdown` files up to 16 MB. It skips hidden entries, symbolic links, directory junctions and common dependency folders. It displays local PNG, JPEG, BMP, WebP and GIF images up to 24 MB. Remote images and embedded HTML are not executed or downloaded.

Autosave is off by default. Press Ctrl+S to save. A dot on the tab and **Unsaved** in the status bar mark a note with unsaved changes, and Paper Kite asks before closing a tab, the window or the vault would lose them. Turn on **Settings → Editor → Autosave** to save after each short pause in typing instead. With autosave off, renaming, moving or deleting a note first saves that note, and search, tags and backlinks use the last saved text.

Paper Kite checks on window activation or F5 for changes from other applications. If another editor has saved a different version, choose **Save a copy** to keep both versions. Choose another location for the copy if the original folder is gone. Rename a file with F2, or by right-clicking its tab or its name in the tree. The dialog shows the extension. Changing it to another type, such as `test.md` to `test.py`, asks before converting the file. A name without a supported extension keeps the current one. Renaming a file leaves its contents and links in other notes alone.

Moving a note updates its relative inline Markdown links to recognized notes, notes outside the vault and local images. Image files remain in place. Links in other notes, reference definitions and wiki links are left unchanged. If those links include the old folder path, update them manually.

Deleted items move to `.paperkite-trash` inside the vault. Click **Undo** in the notification or recover the file from that folder. Deleting a folder moves all its contents, including non-Markdown files. Preferences, recent vaults and notes, always-allowed folders and per-vault tab sessions are stored under the OS application configuration directory, separate from the Markdown files.

## Development

Python handles vault operations and storage. Qt WebChannel connects the native window to CodeMirror 6. Browser mode uses the same editor and file operations through a local HTTP session. Browser assets in `paperkite/static` are ready to use. To change the JavaScript, rebuild from `web/` with Python 3.12 and Node.js 20 or later.

```sh
cd web
npm ci
npm run build
cd ..
python3.12 -m unittest discover -s tests -v
node --test tests/*.test.mjs
```

The desktop integration tests are opt-in. They drive Qt with keyboard and mouse events and use the clipboard. On Linux, run them with an offscreen Qt platform.

```sh
PAPERKITE_GUI_TESTS=1 QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software QTWEBENGINE_CHROMIUM_FLAGS=--disable-gpu python3.12 -m unittest discover -s tests -v
```

Third-party JavaScript and font notices are in [THIRD_PARTY.txt](paperkite/static/THIRD_PARTY.txt).

