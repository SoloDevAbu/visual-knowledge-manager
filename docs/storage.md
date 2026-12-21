# Local storage

## Lifecycle and recovery

Tauri owns one worker pool per app. The renderer calls initialize and receives the native version and saved preferences. Only the writer opens or upgrades workspace.sqlite3 under the existing local app data directory. Fresh databases are built in a private temporary file in that directory and published without overwriting an existing file. A missing database with orphan journal files, an empty or unrecognized database, corruption or a newer version is an error. Never delete these files to resolve startup errors.

Version 1 is the Phase 0 preferences table. Before upgrading, an immediate transaction blocks other writers. A second connection uses SQLite online backup to capture committed pages including the WAL. The snapshot is checked, flushed and published as `workspace-*.v1.backup.sqlite3` or `workspace-*.v2.backup.sqlite3` before any schema mutation. Backups remain local and are not pruned. Ordered migration SQL, user_version changes and validation share a transaction. Errors roll back the upgrade. Version 2 preserves existing keys and values, adds revisioned preferences and creates the tables below. On ordinary reopen the app verifies the schema and reads one preference row without scanning the library.

Use the explicit diagnose request for SQLite quick_check and foreign_key_check. Cancel interrupts diagnostic SQL cooperatively, including queued checks. It does not cancel committed mutations. For lock contention, close other instances and retry. For I/O errors, check permissions and free space. If damage is suspected, stop writers and preserve the entire directory including WAL, SHM and backups before seeking recovery. Backups here protect migrations only. There is no automatic restore, encryption, history or routine backup manager.

## Records and queries

| Table              | Responsibility                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| preferences        | Theme key with optional last workspace and board. Reset clears the selection and restores light while retaining an incremented revision. Other legacy keys are preserved. |
| workspaces, boards | Workspace titles and owned boards                                                                                                                                         |
| items              | Owned title, format version 1 and opaque UTF-8 content up to 64 KiB                                                                                                       |
| placements         | Board and item pair plus finite world coordinates, positive dimensions and integer stacking order. Many placements can share one item.                                    |
| relationships      | Unique directed item pairs with forward and reverse indexes                                                                                                               |
| assets, asset_refs | Per-workspace digest, byte length and media type plus item references. Binary file handling is deferred.                                                                  |

IDs are client-supplied 128-bit identifiers encoded as 32 lowercase hex characters. Use a fresh random ID for each record and never recycle deleted IDs. Composite foreign keys prevent cross-workspace references. Deletions require dependents to be removed explicitly. Content is never duplicated per placement. Records carry Unix millisecond timestamps and integer revisions. Create with expected 0, update or delete with the current revision. A conflict aborts the entire batch. Callers must reload before resolving conflicts. Item metadata pages return null content. Request an individual detail to read its body. Use the previous page's last ID as an exclusive cursor within the same collection and owner. Each page reflects a new snapshot, so concurrent inserts before a cursor require refreshing.

## Schema 3

The ordered upgrade extends existing workspace and board rows in place. Old boards become root boards ordered initially by rowid. Workspaces and boards gain icon and color choices. Preferences gain validated layout JSON with defaults for old rows. Board selection updates recent history in the same commit. Opening a board does not change its editing revision.

Projects and collections are root containers. Folders can belong to the workspace, a project or another folder. Composite keys and board ownership triggers enforce workspace isolation. A bounded recursive check rejects cycles, collection parents and moves exceeding 64 container levels including descendants. Positions persist among siblings. Reordering swaps adjacent positions and advances both revisions. Name, time and position queries break ties by ID. The filter is an escaped prefix with SQLite's ASCII case folding. Cursor pages are live, so refresh after external edits.

Collection membership is unique by collection and board. A membership change checks and advances the board revision. Deleting a collection removes only references. Deleting a board removes its placements and memberships, retaining items. Affected active preferences change atomically. Other nonempty parents cannot be deleted, including workspaces with underlying items or assets. No trash or undo is available. Duplication creates fresh board and placement IDs in a single writer transaction with a 100,000-placement ceiling. It shares item IDs and omits memberships, favorites and history.

## Execution limits

- One FIFO writer and two shared read workers sleep on bounded channels. Each queue admits 16 waiting jobs and returns busy on overflow. Read-only connections open lazily. Rust-only blocking jobs share read capacity. Worker panics fail the request and discard the affected connection. Exit stops admission, cancels diagnostics, drains accepted writes and joins workers.
- WAL, synchronous FULL, foreign keys, 750 ms busy timeout, 1 MiB suggested page cache and 32 cached statements per connection. Acknowledged transactions survive a normal restart and SQLite handles incomplete writes. Filesystem durability and available space still matter.
- Typed storage requests cap encoded JSON at 256 KiB and responses at 512 KiB. At most 100 changes per standard batch or 100 records per page. No raw SQL, paths, file bytes or bulk exports in IPC. FTS5 is tested but no search index is maintained yet.
- New direct production dependencies were already locked. Serde and serde_json use MIT or Apache-2.0, Tokio synchronization is MIT and tempfile is MIT or Apache-2.0. rusqlite adds its backup and hooks features.
