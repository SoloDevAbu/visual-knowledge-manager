-- Isolated Phase 13 extension. No shared user_version allocation.
CREATE TABLE IF NOT EXISTS capture_entries(
 seq INTEGER PRIMARY KEY,
 workspace TEXT NOT NULL, item TEXT NOT NULL UNIQUE,
 kind TEXT NOT NULL CHECK(kind IN ('text','note','bookmark','file')),
 state TEXT NOT NULL CHECK(state IN ('inbox','archived','filed')),
 receipt BLOB NOT NULL,
 FOREIGN KEY(workspace,item) REFERENCES items(workspace,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS capture_recent ON capture_entries(workspace,state,seq DESC);
CREATE TABLE IF NOT EXISTS capture_destination(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 board TEXT REFERENCES boards(id) ON DELETE SET NULL
) STRICT;
