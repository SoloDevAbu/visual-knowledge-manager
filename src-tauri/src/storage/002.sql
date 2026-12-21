CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 256),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, revision INTEGER NOT NULL
) STRICT;

CREATE TABLE boards (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL REFERENCES workspaces,
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 256),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, revision INTEGER NOT NULL,
    UNIQUE(workspace, id)
) STRICT;

CREATE TABLE items (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL REFERENCES workspaces,
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 256),
    format_version INTEGER NOT NULL CHECK(format_version = 1),
    content TEXT NOT NULL CHECK(length(CAST(content AS BLOB)) <= 65536),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, revision INTEGER NOT NULL,
    UNIQUE(workspace, id)
) STRICT;

CREATE TABLE placements (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL, board TEXT NOT NULL, item TEXT NOT NULL,
    x REAL NOT NULL, y REAL NOT NULL,
    width REAL NOT NULL CHECK(width > 0), height REAL NOT NULL CHECK(height > 0),
    z INTEGER NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, revision INTEGER NOT NULL,
    FOREIGN KEY(workspace, board) REFERENCES boards(workspace, id),
    FOREIGN KEY(workspace, item) REFERENCES items(workspace, id)
) STRICT;
CREATE INDEX board_placements ON placements(board, id);
CREATE INDEX item_placements ON placements(item, id);

CREATE TABLE relationships (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, revision INTEGER NOT NULL,
    CHECK(source <> target), UNIQUE(source, target),
    FOREIGN KEY(workspace, source) REFERENCES items(workspace, id),
    FOREIGN KEY(workspace, target) REFERENCES items(workspace, id)
) STRICT;
CREATE INDEX outgoing ON relationships(source, id);
CREATE INDEX incoming ON relationships(target, id);

CREATE TABLE assets (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL REFERENCES workspaces,
    digest TEXT NOT NULL, bytes INTEGER NOT NULL CHECK(bytes >= 0),
    media_type TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, revision INTEGER NOT NULL,
    UNIQUE(workspace, digest), UNIQUE(workspace, id)
) STRICT;

CREATE TABLE asset_refs (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL, item TEXT NOT NULL, asset TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, revision INTEGER NOT NULL,
    FOREIGN KEY(workspace, item) REFERENCES items(workspace, id),
    FOREIGN KEY(workspace, asset) REFERENCES assets(workspace, id),
    UNIQUE(item, asset)
) STRICT;
CREATE INDEX item_refs ON asset_refs(item, id);
CREATE INDEX asset_usage ON asset_refs(asset, id);

-- Preserve all legacy keys and values, including unrecognized preferences.
ALTER TABLE preferences RENAME TO legacy_preferences;
CREATE TABLE preferences (
    key TEXT PRIMARY KEY, value TEXT NOT NULL,
    workspace TEXT REFERENCES workspaces, board TEXT,
    created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    revision INTEGER NOT NULL DEFAULT 1,
    CHECK(board IS NULL OR workspace IS NOT NULL),
    FOREIGN KEY(workspace, board) REFERENCES boards(workspace, id)
) STRICT;
INSERT INTO preferences(key,value) SELECT key,value FROM legacy_preferences;
DROP TABLE legacy_preferences;
