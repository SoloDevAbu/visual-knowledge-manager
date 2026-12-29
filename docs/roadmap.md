# Development roadmap

The revised roadmap has 22 milestones, counting 0 through 19 and the two standalone audits. Later audits are part of their milestones.

| Phase | Focus                                                                                      |
| ----- | ------------------------------------------------------------------------------------------ |
| 0–4.1 | Desktop foundation, storage, workspace management, infinite canvas, interactions and audit |
| 5–9   | Notes, media, documents and bookmarks                                                      |
| 9.1   | Comprehensive performance, memory, multimedia, storage, security and architecture audit    |
| 10    | Visual connections, bidirectional links and interactive knowledge graph                    |
| 11    | Freehand drawing, shapes, annotations, advanced canvas organization and audit              |
| 12    | Universal full-text search, tags and smart collections                                     |
| 13    | Global quick capture, reusable templates, productivity tools and audit                     |
| 14    | Import, export and migration                                                               |
| 15    | Backup, recovery, version history and data integrity audit                                 |
| 16    | UI refinement, accessibility, native integration and performance audit                     |
| 17    | Commercial distribution, licensing, updates, signing and packaging                         |
| 18    | Comprehensive QA and release candidate                                                     |
| 19    | Production release v1.0.0                                                                  |

Each phase retains offline functionality, expands regression tests and benchmarks, and reviews security, license and migration implications. Phase 1 adds persistent storage and benchmarks. Phase 2 connects workspace and board management to these operations.

Phase 3 starts from the dedicated board view, loading placements by viewport and keeping the renderer separate from library navigation. Phase 4 adds element creation and manipulation, selection, snapping, grouping, clipboard operations and undo/redo.

For the Phase 4.1 audit, profile frame presentation and graphics memory on WebView2 and Apple Silicon WKWebView. Check the small-scene promotion threshold, long edit sessions, shared item conflicts, very dense groups, cap feedback and keyboard/IME accessibility before expanding card content.

Phase 5 adds structured notes, local formatting, autosave and session history. Phase 6 extends the same editor with Markdown, tasks, tables, offline code highlighting and stable note references. Phase 7 adds local managed and linked files, an asset library and canvas file cards. Phase 8 adds read-only local previews and media controls. Phase 9 adds workspace bookmarks, opt-in metadata retrieval and bounded cached previews. Verify real file drops, codecs and seeking on both platforms before release. Keep media bytes out of note JSON and canvas projections.
