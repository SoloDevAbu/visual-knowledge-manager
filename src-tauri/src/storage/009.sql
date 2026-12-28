-- Missing choice means offline. The switch is application wide.
CREATE TABLE bookmark_privacy (id INTEGER PRIMARY KEY CHECK(id=1), automatic INTEGER NOT NULL CHECK(automatic IN (0,1))) STRICT;
CREATE TABLE bookmarks (
 seq INTEGER PRIMARY KEY, item TEXT NOT NULL UNIQUE, workspace TEXT NOT NULL,
 original TEXT NOT NULL, normalized TEXT NOT NULL, domain TEXT NOT NULL,
 title TEXT NOT NULL, custom_title TEXT, custom_description TEXT,
 metadata TEXT, image TEXT, icon TEXT,
 status TEXT NOT NULL DEFAULT 'offline',
 favorite INTEGER NOT NULL DEFAULT 0,
 created INTEGER NOT NULL, accessed INTEGER NOT NULL DEFAULT 0,
 attempted INTEGER, fetched INTEGER, revision INTEGER NOT NULL DEFAULT 1,
 FOREIGN KEY(workspace,item) REFERENCES items(workspace,id)
) STRICT;
CREATE INDEX bookmark_duplicates ON bookmarks(workspace,normalized,item);
CREATE INDEX bookmark_names ON bookmarks(workspace,title COLLATE NOCASE,item);
CREATE INDEX bookmark_recent ON bookmarks(workspace,accessed DESC,item DESC);
CREATE INDEX bookmark_created ON bookmarks(workspace,created DESC,item DESC);
CREATE VIRTUAL TABLE bookmark_search USING fts5(value, tokenize='trigram', detail=full);
-- A bookmark owns its content projection. Generic card writes increment the
-- item revision. Bookmark mutations use their own independent revision.
CREATE TRIGGER protect_bookmark BEFORE UPDATE ON items
WHEN NEW.revision<>OLD.revision AND EXISTS(SELECT 1 FROM bookmarks WHERE item=OLD.id)
BEGIN SELECT RAISE(ABORT,'bookmark'); END;
