# Visual Knowledge Manager

Local-first desktop foundation for Windows 10/11 x64 and Apple Silicon macOS. Organize boards into workspaces, projects, nested folders and collections. Phase 3 adds an infinite canvas with a saved view for each board. No account or network connection is required at runtime. Placement editing starts in Phase 4.

With [platform prerequisites](docs/development.md) installed, run `npm ci` and `npm run desktop`. For the browser shell alone, use `npm run dev`. Browser preview starts empty and discards changes on reload.

Create a workspace, then use **New board** or **New project**. Drag a board to a project, folder, collection or Overview. Use the action menu for keyboard-accessible moves and sibling ordering. Board filters match the start of the name. Favorites and Recent span the active workspace.

Use Ctrl on Windows or Cmd on macOS with N for a board, Shift+N for a folder, and B for the sidebar. Use arrows, Enter, F2, Shift+F10 and Escape to navigate, open, rename, manage and cancel. Commit inline renames with Enter.

On a board, drag with the primary or middle mouse button to pan. Space + drag also works. Zoom around the pointer with the wheel or pinch. Use two-finger scrolling to pan. Focus the canvas for arrows (Shift moves farther), +/−, 0 to reset, F to fit and G to toggle dots. Trackpad detection is approximate because webviews expose wheel deltas without a device type.

[Light canvas](docs/screenshots/canvas-light.png) · [Dark canvas](docs/screenshots/canvas-dark.png) · [Synthetic rendering fixture](docs/screenshots/canvas-fixture.png)

[Light theme](docs/screenshots/light.png) · [Dark theme](docs/screenshots/dark.png)

- [Development and validation](docs/development.md)
- [Architecture and technology choices](docs/architecture.md)
- [Storage and migrations](docs/storage.md)
- [Performance and measurement](docs/performance.md)
- [GitHub Actions](docs/ci.md)
- [Security and privacy](docs/security.md)
- [Roadmap](docs/roadmap.md)
