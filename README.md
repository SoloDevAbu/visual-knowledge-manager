# Visual Knowledge Manager

Local-first desktop foundation for Windows 10/11 x64 and Apple Silicon macOS. Organize boards into workspaces, projects, nested folders and collections. Arrange plain text cards, rich notes and local files on an infinite canvas with a saved view for each board. No account or network connection is required at runtime.

With [platform prerequisites](docs/development.md) installed, run `npm ci` and `npm run desktop`. For the browser shell alone, use `npm run dev`. Browser preview starts empty and discards changes on reload.

Create a workspace, then use **New board** or **New project**. Drag a board to a project, folder, collection or Overview. Use the action menu for keyboard-accessible moves and sibling ordering. Board filters match the start of the name. Favorites and Recent span the active workspace.

Use Ctrl on Windows or Cmd on macOS with N for a board, Shift+N for a folder, and B for the sidebar. Use arrows, Enter, F2, Shift+F10 and Escape to navigate, open, rename, manage and cancel. Commit inline renames with Enter.

On a board, pan with Space + drag or the middle mouse button. Zoom around the pointer with the wheel or pinch. Use two-finger scrolling to pan. Focus the canvas for arrows (Shift moves farther, selection nudges a card), +/−, 0 to reset, F to fit and G to toggle dots. Trackpad detection is approximate because webviews expose wheel deltas without a device type.

### Rich notes

Double-click an empty spot or choose **Note card**. Tab from the title into the body. Double-click an existing note or select it and press Enter. Use Ctrl/Cmd with B, I, U, E, K or Shift+X for bold, italic, underline, inline code, links or strike. The toolbar adds headings, lists, quotes, alignment, color and highlights. Links are editable without contacting their destinations.

Changes autosave. Ctrl/Cmd+Enter saves and closes. Escape offers to discard pending changes. For edits already saved, close and use board Undo to reverse the session. A failed save keeps the editor open. Retry, save an independent copy or copy the text out before quitting. [Light theme](docs/screenshots/advanced-light.png) · [Dark theme](docs/screenshots/advanced-dark.png)

### Writing in a note

- Type `/` at the start of a paragraph or use **Insert block**. Choose a block with arrows and Enter. Use **Block actions** to move, duplicate or delete a top-level block. Alt+↑/↓ moves it and Ctrl/Cmd+Shift+D duplicates it.
- Type `#`, `##`, `###`, `>`, `-`, `1.`, `---` or `[ ]` followed by a space. Use Ctrl/Cmd+Shift+9 for a task, Enter to continue, Tab and Shift+Tab to nest and Ctrl/Cmd+Shift+Enter to check it. Use paired asterisks, underscores, double tildes or backticks for inline formatting.
- Insert a table, drag column edges, Tab between cells and select across cells for **Table actions**. Paste a tab-separated rectangle from a spreadsheet.
- Start a line with three backticks and a language such as `rust`, then press Enter. Click the code to choose a language, copy, wrap or number lines. Tab indents selected lines.
- Type `[[` and choose an existing note. Clicking its label saves your draft and opens the target, even after a rename. The label retains its original text.
- Use **Markdown source** to switch views or **Block actions** to paste or copy Markdown. Review any simplification warning first. Structured notes can hold formatting and merged cells that Markdown cannot express.

### Editing a board

- Double-click empty space for a note, or use the text or note button at the top. Double-click a card to edit. Save with Ctrl/Cmd+Enter in the text area.
- Click, Shift-click or drag an empty area to select. Drag the selection or its eight handles. Shift constrains proportions. Use Alt/Option to bypass smart guides and optional grid snapping. Escape cancels a gesture or clears selection.
- Use arrows to move 1 unit or Shift+arrows for 10. Right-click or use **Arrange and more** to align, distribute or change layers. Delete or Backspace removes placements.
- With Ctrl/Cmd use A to select all, G to group, Shift+G to ungroup, D to duplicate, X/C/V to cut, copy or paste, Z to undo and Shift+Z to redo. Ctrl+Y also redoes. Text fields keep their normal shortcuts.
- Text and note card copies have independent text. Bookmark card copies share one entry. Duplicating a whole board shares its underlying items. The internal clipboard stays within one workspace. Session history is limited to four recent boards. See [storage limits](docs/storage.md#schema-5).

[Editing in light mode](docs/screenshots/editing-light.png) · [Editing in dark mode](docs/screenshots/editing-dark.png)

[Light canvas](docs/screenshots/canvas-light.png) · [Dark canvas](docs/screenshots/canvas-dark.png) · [Synthetic rendering fixture](docs/screenshots/canvas-fixture.png)

### Local files

On desktop, drop local files onto a board or use the paperclip to import managed copies. For links to originals, choose **Assets → Linked file** before importing. Open a board, then select an asset in the library to add a card. Double-click a file card or tap Space with one selected to preview it. Use **File details** to verify, rename or repair the link. Deleting a card or undoing placement keeps the file in Assets. [File cards](docs/screenshots/files-light.png) · [Asset library](docs/screenshots/files-dark.png) (illustrative test data).

Use ← and → for neighboring imports, F for fullscreen and Escape to close. Images support wheel zoom, drag and rotation. Play audio or video explicitly. On PDFs, use Ctrl/Cmd+F to search and Enter in the page field to jump. [Formats and limits](docs/previews.md) · [Image viewer](docs/screenshots/preview-light.png) · [PDF reader](docs/screenshots/preview-dark.png)

### Bookmarks

On a board use **New bookmark**, right-click an empty area, paste one HTTP(S) URL or drop a website link where the desktop webview supplies one. Save it to create a local card. Double-click the card for details, overrides, refresh, copy and **Open website**. The **Bookmarks** sidebar library also works without a board. Open the destination board before adding an existing entry.

Automatic retrieval starts off. Turn it on explicitly under **Settings → Bookmark metadata settings**. A manual refresh contacts the website and possible redirect and image hosts. Previously saved metadata and cached pictures work offline. See the [security limits](docs/security.md) and [storage behavior](docs/storage.md).

[Light theme](docs/screenshots/light.png) · [Dark theme](docs/screenshots/dark.png)

- [Development and validation](docs/development.md)
- [Architecture and technology choices](docs/architecture.md)
- [Storage and migrations](docs/storage.md)
- [Performance and measurement](docs/performance.md)
- [Abu Store, licensing and secure updates](docs/distribution.md)
- [GitHub Actions](docs/ci.md)
- [Security and privacy](docs/security.md)
- [Roadmap](docs/roadmap.md)

See [Import and export](docs/import-export.md) for formats, limits and portable workspace transfers.
