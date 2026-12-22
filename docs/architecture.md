# Architecture

## Implemented boundary

React renders the shell. Zustand holds a small view of the last acknowledged preferences and pending layout, selection and theme changes. Browser preview keeps changes in memory only. The native shell restores theme and optional workspace and board IDs together. While a save is pending, navigation and settings changes coalesce. A single loop sends only the latest outstanding change using the last confirmed revision. Save failure restores the acknowledged preferences and reports recovery guidance. Closing before an acknowledgement may lose a pending UI change.

src/data defines typed requests and projections. Only src/native invokes Tauri. Rust checks the calling window, validates closed request and field enums in worker and domain modules and owns the database path. See [storage](storage.md) for schema, transactions, queues and limits.

The shell routes to metadata projections. src/features/library requests the current trail, visible pages and expanded branches. The UI keeps at most 64 expanded branches, eight entries per sidebar page, six overview groups and eighteen boards per page. Fixed page windows bound DOM work without a scrolling virtualizer. Switching workspaces discards the tree and visible pages. Four simultaneous reads are allowed, queued reads are removed on unmount and late responses ignored. Mutations refresh the relevant list family and breadcrumb trail. A failed request offers retry or re-selection.

Browser preview uses a volatile session capped at 15,000 entries for interaction testing. It never writes native records and keeps preview cards only in memory. Only desktop IPC exercises migrations, ownership and transactional persistence.

## Canvas

Opening a board imports src/canvas/start. React provides the surrounding controls. The engine owns input, the camera, a retained spatial grid, the renderer and demand-driven animation frames. Pointer movement never updates React state. Closing disposes observers, listeners, timers, buffers and contexts. Idle boards schedule no frames. World coordinates stay in double precision until after subtracting the camera center and clipping. A device pixel ratio change resizes buffers, capped at 4,096 pixels per axis and 8,388,608 total pixels.

Query 160 CSS pixels beyond the viewport. Retain intersecting objects, exclude the previous complete rectangle from the next request, and discard obsolete pages. A cell index stores large objects separately. Exact culling and ascending (z, ID) order precede the batch. A 12,000-object cap bounds memory. If overscan saturates it, request the exact view once motion settles. A dense view shows the topmost subset with a zoom-in notice. Edits remove old cell memberships, patch complete windows in place and invalidate partial or saturated queries. Obsolete replies cannot repopulate edited IDs.

WebGL2 submits indexed quads in one draw. Small objects reduce to solid silhouettes. Canvas 2D handles unavailable or lost contexts while retaining the scene for restoration. Empty boards only draw the adaptive CSS grid. WebView2 and modern WKWebView both support WebGL2 subject to device and driver policy. No native GPU plugins or extended permissions. See [renderer comparison](performance.md#phase-3-canvas).

## Canvas editing

The board loads the engine and editing code together on demand. React owns tools, dialogs and discrete status changes. The controller in src/canvas/editing.tsx routes primary pointers to selection, marquee, move or resize. Middle mouse and Space delegate to the existing camera. Focused text controls retain native editing. Pointer capture, Escape, blur and disposal terminate gestures. A frame coalesces preview updates and edge panning. The final geometry crosses IPC on release.

Scene hit testing chooses the highest (z, ID) in the indexed cell and large-object bucket. Selections retain placements independently of culling. Marquee, group expansion and select-all fetch authoritative pages, including offscreen members. Six-pixel alignment checks use up to 256 nearby retained candidates. Distribution and alignment treat each group as a single box. New groups are flat. Layer steps swap neighboring slots and resolve ties with a bounded reorder. Exhausted signed layer ranges fail explicitly.

Small card-only views start on Canvas 2D. Crossing 32 visible cards or encountering legacy geometry requests WebGL2 once per mount. The indexed batch includes card colors. A transparent text canvas clips plain strings and masks lower labels in stack order. Text disappears below 48% zoom. Another transient canvas holds selection chrome, guides and drag previews, leaving stationary geometry untouched during a drag.

History stores before/after data for affected records only. Replaying a command uses latest acknowledged revisions, including the new revisions from undo and restore. Success advances history and invalidates redo after branching. Failed writes leave the command and scene unchanged. Reloading after a revision conflict starts a fresh history for that board. Consecutive nudges on the same selection coalesce within 450 ms. Keep 100 commands or 16 MiB of encoded command data per board, whichever comes first, for four recently used boards. Reject an oversized gesture before submitting it. Camera and selection changes never enter history.

## Design for later phases

Create the following modules when first used. Avoid empty adapters and feature dependencies today.

- Stream assets into a private temporary file, enforce quotas, hash while copying, verify type, then rename on the same volume into content-addressed storage. Commit references transactionally. Reconcile orphan files after crashes and garbage collect only outside undo and backup retention. Back up using SQLite online backup with a pinned asset manifest, checksums and restore tests in a fresh directory.
- Debounce autosave with a maximum dirty interval, flush on close, acknowledge commits and display failed saves. Recover committed revisions on restart. Journal pending long imports for resume or cleanup.
- Use src/editor for one active DOM editor positioned in screen coordinates. Store versioned structured documents with stable references and derived text. Render inactive summaries only.
- Persist graph edges relationally. Project bounded neighborhoods into an in-memory graph, lay out in src/workers, stream deltas and cluster dense areas. Maintain FTS5 on text changes transactionally with a rebuildable index. Limit ranked results, cancel stale queries and load bodies on demand.
- Use Web Workers for CPU-heavy UI computation. Use the bounded Rust executor for short blocking jobs and isolate long decoding and indexing workloads as needed. Pass cancellation tokens, coalesce progress, check revision before commit and release worker, texture, URL and event resources on teardown. Isolate platform paths, dialogs, shortcuts and media behind narrow Rust commands.

## Candidate review

Validate exact versions, transitive licenses and notices again at adoption. Browser libraries must run locally on both WKWebView and WebView2. Test GPU limits, IME, high DPI and memory on real target hardware.

| Candidate                       | Fit and tradeoffs                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PixiJS 8 (MIT)                  | Batched WebGL2 sprites and textures for both webviews. Probe context loss and cap texture memory. Avoid requiring WebGPU. Compare Canvas 2D for low-density scenes.                                                                                                                                                                                     |
| Tiptap core + ProseMirror (MIT) | Extensible schema, tables and history in a DOM overlay. Avoid paid extensions and cloud dependencies. Compare Lexical and test paste and composition in both engines.                                                                                                                                                                                   |
| Graphology + Sigma.js (MIT)     | Graph algorithms plus WebGL rendering. Bound copied subgraphs and move layouts off-thread. Reuse Pixi if a second GPU context costs too much.                                                                                                                                                                                                           |
| PDF.js (Apache-2.0)             | Bundle matched worker, fonts and CMaps locally. Render visible pages with bounded pixel area and review notices. PDFium adds native binaries and patching obligations.                                                                                                                                                                                  |
| Perfect Freehand (MIT)          | Pressure-sensitive outlines from pointer samples. Simplify and batch long strokes. Compare custom Canvas paths for simple pens.                                                                                                                                                                                                                         |
| Rust                            | rusqlite (MIT) bundles public-domain SQLite with FTS5 consistently on both hosts. Consider blake3 (Apache-2.0 option) for streaming deduplication, image (MIT/Apache-2.0) with restricted decoders, Tokio (MIT) for I/O and Rayon (MIT/Apache-2.0) for bounded CPU work. Prefer OS video codecs pending patent, FFmpeg build and redistribution review. |

Current UI uses MIT React, Zustand and Tailwind, ISC Lucide with upstream icon notices, and dual MIT/Apache-2.0 Tauri. Development tools include MIT Vite, ESLint, Prettier, Vitest and Testing Library plus Apache-2.0 TypeScript and Playwright. Preserve third-party notices and audit shipped dependencies before distribution.
