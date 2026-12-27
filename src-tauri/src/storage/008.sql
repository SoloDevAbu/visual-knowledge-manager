-- Legacy metadata rows have no filesystem authority. Only imported assets
-- have a file record. A null source denotes managed storage.
CREATE TABLE file_assets (
 id TEXT PRIMARY KEY, workspace TEXT NOT NULL, name TEXT NOT NULL,
 hash TEXT NOT NULL CHECK(length(hash)=64), source TEXT,
 status TEXT NOT NULL CHECK(status IN ('available','missing','changed','denied')),
 FOREIGN KEY(workspace,id) REFERENCES assets(workspace,id)
) STRICT;
CREATE INDEX file_hash ON file_assets(workspace,hash) WHERE source IS NULL;
CREATE INDEX file_names ON file_assets(workspace,name COLLATE NOCASE,id);
CREATE INDEX asset_sizes ON assets(workspace,bytes,id);
CREATE INDEX asset_dates ON assets(workspace,created_at,id);
CREATE TABLE file_cards (
 item TEXT PRIMARY KEY REFERENCES items, ref TEXT NOT NULL UNIQUE REFERENCES asset_refs
) STRICT;
CREATE TRIGGER protect_file_ref BEFORE UPDATE ON asset_refs
WHEN EXISTS (SELECT 1 FROM file_cards WHERE ref=OLD.id)
BEGIN SELECT RAISE(ABORT,'immutable reference'); END;
-- No binary reclamation in this phase. Count a managed hash only once.
CREATE TABLE file_totals (
 workspace TEXT PRIMARY KEY REFERENCES workspaces,
 bytes INTEGER NOT NULL CHECK(bytes>=0)
) STRICT;
