# Development roadmap

| Phases  | Focus                                        |
| ------- | -------------------------------------------- |
| 0–4.1   | Desktop foundation, then infinite canvas     |
| 5–9.1   | Notes, media, documents and bookmarks        |
| 10–14.1 | Connections, knowledge graphs and drawing    |
| 15–19.1 | Search, capture and productivity             |
| 20–23.1 | Export, backup and data protection           |
| 24–27.1 | UI refinement and performance                |
| 28–33   | Commercialization, QA and production release |

Each phase retains offline functionality, expands regression tests and benchmarks, and reviews security, license and migration implications. Phase 1 adds persistent storage and benchmarks. Phase 2 connects workspace and board management to these operations.

Phase 3 starts from the dedicated board view, loading placements by viewport and keeping the renderer separate from library navigation. Phase 4 adds element creation and manipulation, selection, snapping, grouping, clipboard operations and undo/redo.

For the Phase 4.1 audit, profile frame presentation and graphics memory on WebView2 and Apple Silicon WKWebView. Check the small-scene promotion threshold, long edit sessions, shared item conflicts, very dense groups, cap feedback and keyboard/IME accessibility before expanding card content.

Phase 5 adds structured notes, local formatting, autosave and session history. Phase 6 extends the same editor with Markdown, tasks, tables, offline code highlighting and stable note references. Phase 7 adds local managed and linked files, an asset library and canvas file cards. Phase 8 adds read-only local previews and media controls. Phase 9 adds workspace bookmarks, opt-in metadata retrieval and bounded cached previews. Verify real file drops, codecs and seeking on both platforms before release. Keep media bytes out of note JSON and canvas projections.
