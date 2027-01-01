-- A version marks the instant immediately before an edit. Board and page
-- versions contain only first-before images of changed rows. NULL means a row
-- was originally absent. Never cascade from live data (trash may restore it).
CREATE TABLE history_versions(
 id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, target TEXT NOT NULL,
 time INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
 name TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL
) STRICT;
CREATE INDEX history_target ON history_versions(workspace,target,id DESC);
CREATE TABLE history_parts(
 version INTEGER NOT NULL REFERENCES history_versions ON DELETE CASCADE,
 slot TEXT NOT NULL, body TEXT, PRIMARY KEY(version,slot)
) STRICT, WITHOUT ROWID;
-- Scoped to a single writer transaction. 1 suspends journaling for trash
-- and independent copies. 2 records a restore in its own forced group.
CREATE TABLE history_pause(mode INTEGER PRIMARY KEY CHECK(mode IN (1,2))) STRICT;

-- Evict only a prefix. Retained deltas refer exclusively to newer groups.
CREATE TRIGGER history_bound AFTER INSERT ON history_versions BEGIN
 DELETE FROM history_versions WHERE id=(
   SELECT id FROM history_versions WHERE workspace=NEW.workspace AND target=NEW.target
   ORDER BY id DESC LIMIT 1 OFFSET 32);
END;

CREATE VIEW history_event(workspace,target,summary,slot,body) AS
 SELECT NULL,NULL,NULL,NULL,NULL WHERE 0;
CREATE TRIGGER history_record INSTEAD OF INSERT ON history_event
WHEN NOT EXISTS(SELECT 1 FROM history_pause WHERE mode=1)
BEGIN
 INSERT INTO history_versions(workspace,target,summary)
 SELECT NEW.workspace,NEW.target,NEW.summary
 WHERE NOT EXISTS(SELECT 1 FROM history_pause) AND NOT coalesce((
   SELECT name='' AND summary=NEW.summary AND
     CAST(unixepoch('subsec')*1000 AS INTEGER)-time BETWEEN 0 AND 119999
   FROM history_versions WHERE workspace=NEW.workspace AND target=NEW.target
   ORDER BY id DESC LIMIT 1),0);
 INSERT INTO history_parts(version,slot,body) VALUES(
   (SELECT id FROM history_versions WHERE workspace=NEW.workspace AND target=NEW.target
    ORDER BY id DESC LIMIT 1),NEW.slot,NEW.body)
 ON CONFLICT(version,slot) DO NOTHING;
END;

-- The editor writes items.revision before replacing a structured document.
-- Bookmark edits have their own revision and project back into items.
CREATE VIEW history_content AS
 SELECT i.id,i.workspace,json_object('title',i.title,'content',i.content,
    'format',d.format_version,'document',d.document,'plain',d.plain_text,
    'asset',r.asset,'url',b.original,'label',b.custom_title,
    'description',b.custom_description,'favorite',b.favorite) AS body
 FROM items i LEFT JOIN note_documents d ON d.item=i.id
 LEFT JOIN bookmarks b ON b.item=i.id
 LEFT JOIN file_cards f ON f.item=i.id LEFT JOIN asset_refs r ON r.id=f.ref;
CREATE TRIGGER history_item BEFORE UPDATE OF revision ON items
WHEN OLD.revision<>NEW.revision
BEGIN
 INSERT INTO history_event SELECT OLD.workspace,'item:'||OLD.id,'Item edited','',body
 FROM history_content WHERE id=OLD.id;
END;
CREATE TRIGGER history_bookmark BEFORE UPDATE OF original,custom_title,custom_description,favorite ON bookmarks
WHEN OLD.title<>'' AND (OLD.original<>NEW.original OR OLD.custom_title IS NOT NEW.custom_title
 OR OLD.custom_description IS NOT NEW.custom_description OR OLD.favorite<>NEW.favorite)
BEGIN
 INSERT INTO history_event SELECT OLD.workspace,'item:'||OLD.item,'Bookmark edited','',body
 FROM history_content WHERE id=OLD.item;
END;

CREATE VIEW history_geometry AS
 SELECT id,board,workspace,json_array(item,x,y,width,height,z,created_at,revision,style,color,cluster,art) AS body
 FROM placements;
CREATE TRIGGER history_add AFTER INSERT ON placements
WHEN NOT EXISTS(SELECT 1 FROM history_pause WHERE mode=1)
BEGIN
 INSERT INTO history_event VALUES(NEW.workspace,'board:'||NEW.board,'Elements added',NEW.id,NULL);
END;
-- A drawing edit updates the revision first, then placement art. Capture the
-- old art before either write. A stationary note edit belongs to the item.
CREATE TRIGGER history_move BEFORE UPDATE OF revision ON placements
WHEN OLD.art IS NOT NULL OR OLD.x<>NEW.x OR OLD.y<>NEW.y OR OLD.width<>NEW.width
 OR OLD.height<>NEW.height OR OLD.style<>NEW.style OR OLD.color<>NEW.color
 OR OLD.cluster IS NOT NEW.cluster OR OLD.z<>NEW.z OR OLD.item<>NEW.item OR OLD.board<>NEW.board
BEGIN
 INSERT INTO history_event SELECT OLD.workspace,'board:'||OLD.board,'Layout or drawing edited',OLD.id,body
 FROM history_geometry WHERE id=OLD.id;
 INSERT INTO history_event SELECT NEW.workspace,'board:'||NEW.board,'Elements added',NEW.id,NULL
 WHERE OLD.board<>NEW.board OR OLD.workspace<>NEW.workspace;
END;
CREATE TRIGGER history_remove BEFORE DELETE ON placements
WHEN NOT EXISTS(SELECT 1 FROM history_pause WHERE mode=1)
BEGIN
 INSERT INTO history_event SELECT OLD.workspace,'board:'||OLD.board,'Elements removed',OLD.id,body
 FROM history_geometry WHERE id=OLD.id;
END;

CREATE VIEW history_layers AS
 SELECT number,workspace,'page:'||asset||':'||digest||':'||page AS target FROM annotation_pages;
CREATE TRIGGER history_mark_add AFTER INSERT ON annotation_marks BEGIN
 INSERT INTO history_event SELECT workspace,target,'Annotations added',NEW.id,NULL
 FROM history_layers WHERE number=NEW.layer;
END;
CREATE TRIGGER history_mark_change BEFORE UPDATE ON annotation_marks BEGIN
 INSERT INTO history_event SELECT workspace,target,'Annotations edited',OLD.id,OLD.mark
 FROM history_layers WHERE number=OLD.layer;
END;
CREATE TRIGGER history_mark_remove BEFORE DELETE ON annotation_marks BEGIN
 INSERT INTO history_event SELECT workspace,target,'Annotations removed',OLD.id,OLD.mark
 FROM history_layers WHERE number=OLD.layer;
END;
