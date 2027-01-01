# Phase 13 productivity

## Capture and organize

With the desktop app running, press Ctrl/Cmd+Shift+Space from another application, or choose Quick capture from Commands. Set the system-wide binding independently under Settings → Keyboard shortcuts. An unavailable combination leaves the previous registration in place. Clearing the global binding disables it. On Linux the backend requires X11. Windows uses RegisterHotKey and macOS uses Carbon hotkeys. The app does not install a service or stay running after the main window closes.

Choose a note, plain text, HTTP(S) link or one local file. Use the file picker or drop the file. Copy selected text in its source app and use Paste or Ctrl/Cmd+V. Direct cross-application selection scraping would require additional platform access. Clipboard contents are never monitored. Choose a workspace, optional board and up to 32 existing tags. Save with Ctrl/Cmd+Enter. Escape dismisses an empty window and asks before discarding a draft. Desktop text drafts use [local checkpoints](recovery.md). Capture has its own HTML entry with shared React and base styles. It skips the main application shell and its initialization. A hidden, cleared window can be reused for 20 seconds before retirement.

Without a board, saves go to that workspace's Capture inbox. Open it from Commands. Filter by type, text, status or tag. Edit unplaced inbox records, tag or file selections, or move them to the archive. Restore archived entries to the inbox. Removing an inbox entry from view preserves its source and file references. Filed items use the ordinary board editors. Search resolves unplaced captured notes to the inbox and opens unplaced assets or bookmarks in their libraries.

![Quick capture in a Linux desktop webview](screenshots/capture-native.png)

![Workspace inbox with generated items](screenshots/inbox.png)

## Commands, tabs and shortcuts

Ctrl/Cmd+Shift+P opens the palette. Type part of an action name or a board prefix. Arrow keys select and Enter runs the action. Ctrl/Cmd+K retains universal search. The palette offers current workspace actions, recent visits and favorites. On a board, choose drawing tools, Shapes or Frames and layouts through the same controls as the canvas toolbar. Pin up to 12 commands. The first two available pins appear in wide headers. Settings → Keyboard shortcuts supports filtering, recording, clearing and resetting app commands. Native clipboard, common system and canvas bindings are reserved. Editable controls, open dialogs and composing events take precedence.

Opening another board adds a tab. Use Ctrl/Cmd+PageUp or PageDown to switch and Ctrl/Cmd+Shift+F4 to close. Drag a tab or focus it and use Shift+Left or Shift+Right to reorder. The session remembers the last 24 open boards in tab order. Opening a 25th evicts the leftmost tab. The existing app preference owns the active board. Each inactive tab holds identifiers and a display title, and the board owns its camera. Alt+Left or Alt+Right navigates the session history, including canvas locations before item jumps. Shift+F11 toggles distraction-free mode without writing layout preferences.

![Pinned command and open tabs](screenshots/commands.png)

## Board templates

Choose Board templates in the desktop palette. The gallery has ten starter layouts and a per-workspace Saved group. Create a board, append to the right of the current content, or save the current board for reuse. Saved templates can be renamed, duplicated or deleted. Built-ins and previews share a local JSON catalog. Custom snapshots are versioned, limited to 1–128 placements, 256 internal relationships, 256 connectors and 2 MiB. Catalog reads return at most 12 previews without document bodies.

Application runs in one writer transaction. It allocates fresh identities for items, placements, groups, relationships, connectors and file references. Repeated placements still share their new item. Structured mentions are rewritten by target ID. External references stay workspace-local. File cards reuse local assets by ID. Template application can fail if a referenced asset is no longer available. Bookmark copies do not fetch metadata. Search annotations and tag assignments are outside the layout snapshot.

![Template gallery](screenshots/templates.png)

## Storage and integration status

Schema 13 follows the advanced canvas migration in schema 12. All four tables and their indexes install inside the existing verified migration transaction. Compatible tables from early development builds keep their rows.

- src-tauri/src/inbox/inbox.sql stores workspace-scoped receipts, filing state and the last destination.
- src-tauri/src/templates/catalog.sql stores versioned local templates.
- src-tauri/src/native/productivity.sql stores one bounded snapshot of tab IDs, commands and bindings. The Rust reader checks board ownership and omits deleted entries. The global shortcut is stored separately by atomic file replacement in app configuration, so registration can run before the database opens.

The existing bounded storage workers handle requests. Index triggers run with the item transaction. Replaying the same capture ID and payload is safe. A changed payload with the same ID is rejected. File import uses the existing verified managed-copy path and recovery receipts. Asset registration precedes the item transaction, so interruption can leave a reusable unplaced asset. After a crash, review the offered text draft and reselect any destination, tags or file before saving.

Version 2 layouts include vectors, sticky notes, groups, sections, frames, layer order, visibility, locks and collapsed descendants. The gallery uses visible geometry and simplified silhouettes. Application revalidates the remapped hierarchy with the canvas writer. Previous version 1 layouts remain readable. Annotation layers belong to the underlying asset and page. Copies of a file card share those marks. Changes to a board invalidate its viewport, connectors and minimap together.

## Reproducing the audit

Use generated data only. The browser test uses simulated native responses, including a virtual 100,000-placement board and a restored 24-tab session. The two Linux desktop scripts use Xvfb and network-isolated WebKitGTK. The capture test uses a second X11 application, real clipboard paste, native hotkey dispatch and the floating window. Xvfb explicitly transfers keyboard focus after mapping. These tests do not establish foreground activation behavior on Windows or macOS.

```sh
npm run validate
npm run rust
node benchmarks/productivity.mjs
(cd src-tauri && cargo test --release --locked --test templates template_benchmark -- --ignored --nocapture)
(cd src-tauri && cargo test --release --locked --test inbox capture_during_indexing -- --ignored --nocapture)
(cd src-tauri && xvfb-run -a cargo test --locked --bin visual-knowledge-manager registration_and_conflict -- --ignored --nocapture)
npm run tauri -- build --no-bundle -- --locked
OMP_THREAD_LIMIT=1 xvfb-run -a dbus-run-session -- python3 -u benchmarks/capture.py
OMP_THREAD_LIMIT=1 xvfb-run -a dbus-run-session -- python3 -u benchmarks/linux.py
```

The existing shell and canvas limit stays at 100 KiB gzip. Four additional budgets cover the separately loaded productivity controller, history and dialogs (10 KiB), capture and its shared icons (5 KiB), inbox and its shared icons (5 KiB), and templates including all starter data (7 KiB). They allow modest growth above the measured production chunks. The startup probe rejects early loading of the dialogs, capture view, inbox or gallery.

The new Rust dependency global-hotkey 0.11 uses MIT or Apache-2.0. Additional platform dependencies include x11rb and x11rb-protocol (MIT or Apache-2.0), xkeysym (MIT, Apache-2.0 or Zlib), gethostname (Apache-2.0) and windows-sys and target crates (MIT or Apache-2.0). No new frontend packages or Tauri plugin permissions.
