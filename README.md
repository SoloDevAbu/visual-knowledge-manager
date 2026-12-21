# Visual Knowledge Manager

Local-first desktop foundation for Windows 10/11 x64 and Apple Silicon macOS. Phase 2 adds workspace, project, folder, board and collection management with native persistence. Open a board to see its empty working area. No account or network connection is required at runtime. Canvas and knowledge features are future work.

With [platform prerequisites](docs/development.md) installed, run `npm ci` and `npm run desktop`. For the browser shell alone, use `npm run dev`. Browser preview starts empty and discards changes on reload.

Create a workspace, then use **New board** or **New project**. Drag a board to a project, folder, collection or Overview. Use the action menu for keyboard-accessible moves and sibling ordering. Board filters match the start of the name. Favorites and Recent span the active workspace.

Use Ctrl on Windows or Cmd on macOS with N for a board, Shift+N for a folder, and B for the sidebar. Use arrows, Enter, F2, Shift+F10 and Escape to navigate, open, rename, manage and cancel. Commit inline renames with Enter.

[Light theme](docs/screenshots/light.png) · [Dark theme](docs/screenshots/dark.png)

- [Development and validation](docs/development.md)
- [Architecture and technology choices](docs/architecture.md)
- [Storage and migrations](docs/storage.md)
- [Performance and measurement](docs/performance.md)
- [GitHub Actions](docs/ci.md)
- [Security and privacy](docs/security.md)
- [Roadmap](docs/roadmap.md)
