# Local storage

## Lifecycle and recovery

Tauri owns one worker pool per app. The renderer calls initialize and receives the native version and saved preferences. Only the writer opens or upgrades workspace.sqlite3 under the existing local app data directory. Fresh databases are built in a private temporary file in that directory and published without overwriting an existing file. A missing database with orphan journal files, an empty or unrecognized database, corruption or a newer version is an error. Never delete these files to resolve startup errors.

Version 1 is the Phase 0 preferences table. Before upgrading, an immediate transaction blocks other writers. A second connection uses SQLite online backup to capture committed pages including the WAL. The snapshot is checked, flushed and published as `workspace-*.v1.backup.sqlite3`, `workspace-*.v2.backup.sqlite3`, `workspace-*.v3.backup.sqlite3`, `workspace-*.v4.backup.sqlite3`, `workspace-*.v5.backup.sqlite3`, `workspace-*.v6.backup.sqlite3`, `workspace-*.v7.backup.sqlite3` or `workspace-*.v8.backup.sqlite3` before any schema mutation. Backups remain local and are not pruned. Ordered migration SQL, user_version changes and validation share a transaction. Errors roll back the upgrade. Version 2 preserves existing keys and values, adds revisioned preferences and creates the tables below. On ordinary reopen the app verifies the schema and reads one preference row without scanning the library.

Use the explicit diagnose request for SQLite quick_check and foreign_key_check. Cancel interrupts diagnostic SQL cooperatively, including queued checks. It does not cancel committed mutations. For lock contention, close other instances and retry. For I/O errors, check permissions and free space. If damage is suspected, stop writers and preserve the entire directory including WAL, SHM and backups before seeking recovery. Migration snapshots protect upgrades only. Use [Data recovery](recovery.md) for regular backups, verification, persistent history and restoration.

## Records and queries

| Table              | Responsibility                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| preferences        | Theme key with optional last workspace and board. Reset clears the selection and restores light while retaining an incremented revision. Other legacy keys are preserved. |
| workspaces, boards | Workspace titles and owned boards                                                                                                                                         |
| items              | Owned title, format version 1 and opaque UTF-8 content up to 64 KiB                                                                                                       |
| placements         | Board and item pair plus finite world coordinates, positive dimensions and integer stacking order. Many placements can share one item.                                    |
| relationships      | Unique directed item pairs with forward and reverse indexes                                                                                                               |
| assets, asset_refs | Per-workspace digest, byte length and media type plus item references. Version 8 adds file metadata and card references.                                                  |

IDs are client-supplied 128-bit identifiers encoded as 32 lowercase hex characters. Use a fresh random ID for each record and never recycle deleted IDs. Composite foreign keys prevent cross-workspace references. Deletions require dependents to be removed explicitly. Content is never duplicated per placement. Records carry Unix millisecond timestamps and integer revisions. Create with expected 0, update or delete with the current revision. A conflict aborts the entire batch. Callers must reload before resolving conflicts. Item metadata pages return null content. Request an individual detail to read its body. Use the previous page's last ID as an exclusive cursor within the same collection and owner. Each page reflects a new snapshot, so concurrent inserts before a cursor require refreshing.

## Schema 3

The ordered upgrade extends existing workspace and board rows in place. Old boards become root boards ordered initially by rowid. Workspaces and boards gain icon and color choices. Preferences gain validated layout JSON with defaults for old rows. Board selection updates recent history in the same commit. Opening a board does not change its editing revision.

Projects and collections are root containers. Folders can belong to the workspace, a project or another folder. Composite keys and board ownership triggers enforce workspace isolation. A bounded recursive check rejects cycles, collection parents and moves exceeding 64 container levels including descendants. Positions persist among siblings. Reordering swaps adjacent positions and advances both revisions. Name, time and position queries break ties by ID. The filter is an escaped prefix with SQLite's ASCII case folding. Cursor pages are live, so refresh after external edits.

Collection membership is unique by collection and board. A membership change checks and advances the board revision. Deleting a collection removes only references. Deleting a board removes its placements and memberships, retaining items. Affected active preferences change atomically. Other nonempty parents cannot be deleted, including workspaces with underlying items or assets. Schema 14 archives supported deletions in [Trash](trash.md). Duplication creates fresh board and placement IDs in a single writer transaction with a 100,000-placement ceiling. It shares item IDs and omits memberships, favorites and history.

## Schema 4

The verified migration backfills one board_views row per board, placement_keys for stable integer IDs and a three-dimensional placement_bounds R-tree (board number, x, y). No geometry, item or preference rows are rewritten. Board creation initializes a fresh view. Board deletion removes its view by foreign key. Placement triggers maintain bounds inside the existing write transaction, including set-based duplication. Explicit integer keys survive VACUUM. The bundled SQLite permits these R-tree triggers with trusted_schema off.

Viewport reads validate workspace and board, use outward-rounded index candidates, then compare exact bounds against the original doubles. Above 512 candidates the planner switches to a board-scoped stack index to avoid re-sorting every page. Keyset pages contain at most 100 IDs, item references and geometry records. Legacy placements omit item bodies. Fit computes four aggregate bounds in SQLite on explicit request. Pages observe independent snapshots.

Camera center, zoom and grid visibility have an independent optimistic revision. Saves debounce at 250 ms with a 1.2 s maximum dirty interval. Blur, page hiding and unmount also request a flush. Reopening waits for pending saves. Errors offer reload from the last acknowledgement. Worker shutdown drains accepted writes. Forced termination or a webview destroyed before IPC delivery can lose the latest unacknowledged motion. Browser preview holds up to 64 views for the current session.

## Schema 5

The verified upgrade adds style (0 legacy, 1 text, 2 note), one of six color indices and a nullable board-scoped group ID to placements. A partial index supports group lookup. Existing placements retain dimensions, item relationships, R-tree keys and cameras. Card content lives in version 1 items. Card projections include item revision, title and plain text capped at 256 and 1,500 UTF-8 bytes respectively. These limits keep 100-row pages inside the 512 KiB response budget. New cards have a 96 × 56 world-unit minimum. Legacy geometry can retain smaller sizes.

The editor serializes gestures across board switches. A single pending command on the writer accepts up to 100 geometry or metadata changes per client chunk (50 with legacy bodies, one with structured documents), validates identity, offsets, total and board ownership, and applies all chunks in one immediate transaction on final receipt. No database lock spans requests. Rejected continuations at the writer consume staging. After a 30-second gap the writer drops abandoned staging, then sleeps indefinitely. A new first chunk replaces any pending command. A missing chunk, interruption or failed revision check leaves no partial writes. Existing placement triggers maintain the R-tree. A stationary edit checks original bounds in its UPDATE predicate and omits spatial columns so the trigger can skip work. Group transformations and removals check for missing members inside the same transaction. Restoring a removed placement reuses its original identity with a higher revision. Camera and preferences have separate revision streams. Reopening waits for queued submissions. A forced shutdown before final submission may lose a pending gesture.

Selections and commands are capped at 12,000 placements. Over-limit operations stop with feedback. Group and marquee pages are independent reads. Duplicates and revision conflicts fail explicitly. A selection is not a database snapshot across other processes. Unrelated additions during selection can require reselection. Session undo has a separate memory limit. Card duplication and paste generate new item, placement and group identities. Copies of legacy placements retain item references. Duplicating a whole board keeps shared items, copies styles and scopes groups to the new board. Edits to shared content appear on reopening other boards. Deleting or cutting a placement and undoing creation retain its knowledge item, even if it becomes unplaced. Automatic garbage collection and permanent item deletion are outside this phase.

## Schema 6

Migration 006 adds a strict one-to-one item extension, note_documents, with format_version 2, validated ProseMirror JSON and full plain_text derived in Rust. The parent retains workspace, title, timestamps and authoritative revision. Its version 1 content column remains a compatibility projection of up to 320 Unicode scalar values. The migration leaves existing rows, placements and shared references untouched. Legacy note lines become paragraphs on open. The first committed edit upgrades the body. Undo restores the original text in the new representation. Style 1 plain cards remain unchanged.

Viewport and stack queries only check for the extension and read the short projection. The note request checks workspace, board placement and item revision before returning one validated document. The edit transaction verifies item and placement revisions, derives plain text, checks the preview and updates all three rows together. Ordinary item writes cannot overwrite a structured note. Stationary saves skip R-tree updates. Clipboard hydration reads full notes only for explicit copies, under the existing 200 KiB aggregate limit.

Each structured body is limited to 160 KiB of UTF-8 JSON including markup and escaping, nesting depth 16. Staged gestures accept at most 200 KiB of documents. The request and response ceilings below remain unchanged. Shorten oversized notes and retry or copy text out. Deleting a placement preserves shared content.

## Schema 7

Migration 007 rebuilds only note_documents inside the verified upgrade transaction. It copies format 2 documents and plain text unchanged, widens the version check to 2 or 3 and writes format 3 on subsequent saves. Legacy cards still open through the original paths. No placement, ownership, revision or history semantics change. The editor warns above 144 KiB of serialized JSON. At 160 KiB the existing limit applies, including attributes, UTF-8 and escaping.

Rust and the editor validate rectangular spans, up to 40 rows, 16 columns and 400 grid positions per table. Derived text joins blocks with newlines, visits cell paragraphs in row order, includes literal code, prefixes tasks with `[ ]` or `[x]`, and emits `---` and `[[label]]` for dividers and references. The canvas still receives only 320 characters.

References store item IDs and insertion labels. The title and note placement indexes support prefix lookup of eight placed notes per request, preferring a placement on the current board. Native SQLite NOCASE folds ASCII. A document may reference up to 256 distinct items. Resolution is scoped to the workspace. Missing targets remain readable and report an error on navigation.

## Execution limits

- One FIFO writer and two shared read workers sleep on bounded channels. Each queue admits 16 waiting jobs and returns busy on overflow. Read-only connections open lazily. Rust-only blocking jobs share read capacity. Worker panics fail the request and discard the affected connection. Exit stops admission, cancels diagnostics, drains accepted writes and joins workers.
- WAL, synchronous FULL, foreign keys, 750 ms busy timeout, 1 MiB suggested page cache and 32 cached statements per connection. Acknowledged transactions survive a normal restart and SQLite handles incomplete writes. Filesystem durability and available space still matter.
- Typed storage requests cap encoded JSON at 256 KiB and responses at 512 KiB. At most 100 changes per standard batch or 100 records per page. No raw SQL, paths, original file bytes or bulk exports in IPC. FTS5 is tested but no search index is maintained yet.
- New direct production dependencies were already locked. Serde and serde_json use MIT or Apache-2.0, Tokio synchronization is MIT and tempfile is MIT or Apache-2.0. rusqlite adds its backup and hooks features.

## Version 8 · local files

The additive migration preserves legacy assets and gives them no filesystem authority. `file_assets` extends an asset with its original filename, SHA-256, last-known status and optional private source path. A null path means managed. `file_cards` binds a knowledge item to an immutable `asset_refs` row. One transaction registers the asset, metadata and unique managed byte count in `file_totals`. A second, undoable canvas command commits the items, references and placements together. If this fails, use **Assets → Unplaced**. Undo never removes imported bytes.

Managed content lives under `objects/<workspace>/<sha256>`. Stream into a locked part file under `incoming`, check source size and modification time, flush and rehash, then write a recovery receipt and publish without clobbering. A concurrent winner's object must verify. An immediate writer transaction resolves duplicates per workspace. The first managed library name survives, while individual cards may use different names. Relinking and conversion check revisions and retain IDs even when sharing stored bytes.

Startup skips locked parts, clears abandoned parts and rehashes receipt-backed objects before idempotent registration. Preserve the entire application data directory during recovery. SQLite snapshots alone exclude objects and originals. No garbage collector runs. Cancellation or database failure after publication can leave unregistered bytes reusable by a later import. Usage counts registered managed hashes once, excluding linked originals, caches, snapshots and unregistered bytes.

## Schema 9 · Bookmarks

The additive, backed-up migration adds bookmark_privacy, bookmarks and a local FTS5 trigram index. A composite workspace/item foreign key enforces ownership. A nonunique normalized URL index supports intentional independent copies. The original URL remains separate. URL normalization keeps query order and fragments. A successful refresh stores inert metadata, image keys and timestamps separately from user overrides. Failure retains the last good preview. Changing the normalized destination clears retrieved data. Clearing an override restores the retrieved value.

Only the bookmark writer can change the item's display projection. Metadata uses its own revision so a refresh cannot invalidate geometry history. Completion compares workspace, item and revision. Create the durable library entry first, then commit its placement through canvas history. Failed placement leaves a recoverable unplaced entry. Clipboard copies, board duplication and multiple placements share the item. Delete placements with canvas Delete and undo normally. Permanent library removal requires confirmation and an unreferenced item. The transaction removes the search row and item together. Library edits and permanent removals are outside canvas undo.

Sort indexes use a stable item tie breaker. Pages contain 20 entries. Quoted trigram matching covers title, domain and original URL. One- or two-character filters fall back to substring matching within the workspace. SQLite NOCASE sorting primarily folds ASCII. FTS content, metadata and originals are sensitive plaintext, including backups.

## Schema 10

Migration 010 runs under the existing verified backup and rollback process. The directed relationships table and endpoint indexes remain authoritative. The mentions table indexes distinct source and target pairs from canonical reference nodes once on migration and transactionally on document changes. Deleting the source clears mentions. A missing target remains visible as unavailable. Navigation joins current workspace titles by ID and never parses note bodies.

Connectors store placement IDs, board, logical edge, revision and validated independent presentation. A second R-tree indexes board and conservative endpoint bounds, including the Bézier control offset. Triggers refresh affected entries on placement changes. Endpoint checks require matching board, workspace and item IDs. Bidirectionality projects reverse adjacency from an attached two-way connector. Multiple visuals reuse one ordered logical pair. A connector-created link is retired with its last visual, while a pre-existing link survives. Independent relationships restrict item deletion. Removing a placement hides the visual but retains its identity for undo. Permanent item deletion retires dormant visuals. Board deletion cascades its visuals. Board duplication remaps placement pairs in a transaction-local table, with fresh visual IDs and shared logical items.

Graph requests are capped at 32 KiB, replies at the existing 512 KiB. Neighbors accept at most 500 seed IDs. Metadata, adjacency and wire pages contain at most 100 rows, placement destinations 25. Wire mutations compare the last acknowledged revision in the write transaction. Browser preview uses volatile session data only.

## Schema 11 · Universal search

The verified upgrade installs the search projection, external-content FTS5 index, tag mappings, typed fields, saved queries, history and document queue. Source and extension triggers update the projection within each transaction. Scope plus entity ID distinguishes board, workspace, container, item and file identities. Composite foreign keys protect metadata ownership. Cascades remove mappings without removing tagged objects. The index contains local document text, including verified linked content. Protect the database and its backups like the source documents.

A fourth bounded worker owns a read-only connection for ranked queries, catalog reads and destination resolution. Cancellation interrupts SQLite using a progress callback. The writer owns annotation edits, document completion and explicit index maintenance. The file lane checks identity and revision between chunks. See [search](search.md) for limits and recovery.

## Schema 12 · drawings, organization and annotations

The verified upgrade runs after schema 11 installs search. It adds nullable placements.art (32 KiB of validated JSON), a partial board container index and two annotation tables. Existing placements retain null art. Item text, shared references, placement bounds, graph indexes and search triggers stay in place. A stroke uses a world-space placement box and up to 2,048 relative x/y/pressure triplets quantized to 0–4,095. Viewport and stack pages can return partial batches under the IPC ceiling. The client resumes with the final stacking key.

The outermost container placement doubles as the cluster key. Paths list ancestor placement IDs from the root, to depth 16. Before commit, each affected cluster must contain its ancestors, with matching path prefixes and visibility consistent with collapsed ancestors. Collapsing suppresses descendant geometry and attached connectors while retaining logical relationships. Dissolving restores nested clusters. Board duplication remaps container paths and wire endpoints. Placement copies clone only internal wires. Unlocking cannot also transform or repaint a locked element.

Annotation identity combines workspace, asset ID, digest and page (zero for images). The backend checks the current asset revision and digest, then uses optimistic page revisions. A replacement opens a separate layer and leaves the earlier marks intact. Reads are paginated. Each page holds up to 2,500 marks or 4 MiB, with 64 KiB per mark. No original file write or new filesystem capability is involved.

## Version 13 · productivity

The verified upgrade after version 12 adds capture_entries, capture_destination, board_templates and productivity_session. Upgrades publish the checked version 12 backup before changing the schema. There is no feature-time DDL. Capture entries reference ordinary workspace items and include the request digest for retry safety. The inbox index orders entries by workspace, state and sequence. Filing creates placements, and archiving changes inbox state only.

Template version 2 adds placement art. A bounded preview keeps gallery queries separate from layout bodies. Applying a layout allocates fresh identities and remaps mentions, hierarchy paths, hidden groups and connector endpoints in one transaction. Existing asset references resolve within the same workspace. Session data contains tab references and command preferences, with a 16 KiB limit. See [productivity](productivity.md) for limits and capture recovery.

## Version 14 · recovery

The verified upgrade from 13 publishes a checked v13 SQLite snapshot and installs the history and trash tables, indexes, views and triggers together. A failed upgrade rolls back both extensions. This migration leaves existing IDs, assets and graph and search structures intact. The profile lock is acquired before workers start. The backup vault uses a separate versioned format and destination. See [Recovery](recovery.md) and [Trash](trash.md).
