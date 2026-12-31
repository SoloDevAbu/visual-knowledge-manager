# Desktop integration

Windows and macOS expose **Workspace** and **Tools** menus in addition to the command palette. The Mac keeps its standard Edit, Window and application menus. Application shortcuts remain configurable in one place. Quick capture remains a separate restricted window. Its system shortcut works while the main app runs. No tray daemon or login item is installed.

## Local state and exit

- A normal close saves the main window's physical origin, logical client size and maximized flag to a small, atomically replaced `window.json` in local app data. Restoration clamps dimensions and position to the display work area, accounting for scaling and window decorations. A removed monitor falls back to the primary display. Minimized and fullscreen closes keep the previous normal geometry.
- Close or Quit with a visible capture asks the auxiliary window to dismiss. Pending input must be saved or explicitly discarded. Close the main window again after resolving capture. Normal exit still waits for active note acknowledgments. Force termination can lose unacknowledged input.
- Workspace tabs share one active editor. Device geometry and capture shortcuts stay local and do not travel in portable packages.

## Open With

Bundled installations declare the **.vkm** viewer association. Windows uses the official `tauri-plugin-single-instance` 2.5.5 (MIT or Apache-2.0) to forward subsequent launches. It is a Windows-only dependency. macOS delivers document URLs and Dock reopen events to the main application. Opening a package focuses the main window and requests review. Import requires confirmation and creates a new workspace.

The first document in an OS open request is considered. The latest unclaimed request replaces the previous one and expires after 30 minutes. Rust validates an absolute package path again at claim time, including file type, application data exclusion and symlink checks. The main window receives only the ordinary transfer capability. No general file permissions are added. For files not accepted by Open With, use **Import and export → Package** and select a local copy. See [package validation and limits](portable.md).

## Target-device verification

1. On a disposable Windows x64 or Apple Silicon installation, open a generated .vkm from Explorer or Finder with the app closed, then already open. Confirm only one main window, review before import, cancellation without changes and safe rejection of a damaged copy.
2. Move and resize the window on a scaled secondary monitor. Restart, then disconnect that display and restart again. Check access to title bar, menus, dialog actions and capture controls.
3. With a note open and a capture draft present, test window close and platform Quit. Verify discard confirmation, failed-save recovery and persistence after relaunch. Exercise menu items with a screen reader and keyboard.
4. After Phase 15 integration, repeat with backup and recovery running. Verify history and recovery dialogs cannot be displaced by secondary launches or lose pending work.

Hosted compile and launch tests cannot establish physical multi-monitor, accessibility technology or installed file-handler behavior.
