# Trash and recovery

Trash belongs to the local profile. A workspace's trash lists its deleted boards, folders, projects, manual collections, items, bookmarks and assets. A separate list holds deleted workspaces so they remain accessible even when the library is empty.

- **Canvas Delete** removes a placement. Its knowledge item and other placements remain. Undo and board history cover that edit.
- **Delete board** removes the board and its placements, retaining shared knowledge items. Restore recreates its camera, collection membership when available, drawings, organization, live connectors and visual relationships.
- **Delete folder or project** requires an empty container. Deleting a manual collection never deletes member boards. Restoring a board or folder whose parent no longer exists places it at the workspace root.
- **Delete workspace** in the ordinary organizer still requires an empty workspace. The explicit whole-workspace action in Trash also handles populated workspaces. Restore the workspace before managing its older trash. Session selection and capture routing are not rewound.
- **Unplaced items and unreferenced assets** are eligible for deletion. A placement in a recoverable board protects its item, and recoverable file references and saved templates protect their assets. After placement removal, file cards are still items. Remove a file card from the library and purge that item before attempting to remove the last referenced asset. If a revision or a reference changes before deletion, reload the list.

## Storage and retention

Schema 14 creates `trash_entries`, indexed shadow tables and `trash_settings`. The writer archives dependent rows in the same immediate transaction as deletion. The original workspace and former parent names, stable target ID and deletion time are recorded. Lists return up to 25 entries and restore or purge accepts 1–50 distinct IDs. A stale, invalid or foreign ID aborts the entire batch. Bulk restore processes later deletions first so parents usually come back before their children.

Restore inserts the original identities with advanced revisions. It rebuilds search mappings, spatial bounds and mentions through the same triggers as ordinary writes. SQLite-internal sequence numbers are fresh to avoid collisions. Annotation pages are matched by workspace, asset, digest and page. The bookmark trigram projection is re-created. Missing peers, removed tags, obsolete collection memberships and disconnected session-only wires are skipped. Identity collisions fail the transaction. Restore associated entries together where possible.

The default retention is 30 days, configurable from 1 to 3,650 days. Each maintenance pass expires up to 25 entries. Explicit permanent deletion requires confirmation. Purging a workspace also discards its older trash and persistent history. Purging an individual entry removes history belonging directly to that target. Board history may still contain historical placement references. Existing backups and migration snapshots are independent copies.

Trash is sensitive plaintext. Purging removes database records, not every physical copy of the data. There is no secure erase. Managed objects remain in their existing hash store, including while in trash. Purging the last reference can leave unregistered bytes for diagnostics. Neither restoration nor purging deletes, replaces or writes external linked files. Backup verification includes the managed inventory of trashed workspaces and assets.
