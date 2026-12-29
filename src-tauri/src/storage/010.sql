-- Mentions follow document revisions, including undo. A missing target remains
-- visible as a broken reference. Lookups also qualify the target by workspace.
CREATE TABLE mentions (
 workspace TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL,
 PRIMARY KEY(workspace,source,target),
 FOREIGN KEY(workspace,source) REFERENCES items(workspace,id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE INDEX mentioned ON mentions(workspace,target,source);
CREATE VIEW document_links AS
 SELECT i.workspace,d.item AS source,j.atom AS target
 FROM note_documents d JOIN items i ON i.id=d.item, json_tree(d.document) j
 WHERE j.key='item' AND j.type='text' AND json_extract(d.document,substr(j.path,1,length(j.path)-6)||'.type')='reference';
INSERT OR IGNORE INTO mentions SELECT * FROM document_links;
CREATE TRIGGER mention_insert AFTER INSERT ON note_documents BEGIN
 INSERT OR IGNORE INTO mentions SELECT * FROM document_links WHERE source=NEW.item;
END;
CREATE TRIGGER mention_update AFTER UPDATE OF document ON note_documents BEGIN
 DELETE FROM mentions WHERE workspace=(SELECT workspace FROM items WHERE id=OLD.item) AND source=OLD.item;
 INSERT OR IGNORE INTO mentions SELECT * FROM document_links WHERE source=NEW.item;
END;
CREATE TRIGGER mention_delete AFTER DELETE ON note_documents BEGIN
 DELETE FROM mentions WHERE workspace=(SELECT workspace FROM items WHERE id=OLD.item) AND source=OLD.item;
END;
CREATE TABLE visual_origins (edge TEXT PRIMARY KEY REFERENCES relationships ON DELETE CASCADE) STRICT;
-- Placement IDs survive absence during undo. Only matching endpoint identities
-- on this board can become visible again.
CREATE TABLE connectors (
 seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
 board TEXT NOT NULL REFERENCES boards ON DELETE CASCADE,
 edge TEXT NOT NULL REFERENCES relationships,
 a TEXT NOT NULL, b TEXT NOT NULL, style TEXT NOT NULL,
 revision INTEGER NOT NULL, UNIQUE(board,a,b)
) STRICT;
CREATE INDEX connector_a ON connectors(a);
CREATE INDEX connector_b ON connectors(b);
CREATE INDEX connector_edge ON connectors(edge);
CREATE TRIGGER stable_edge BEFORE UPDATE OF source,target,workspace ON relationships
WHEN EXISTS(SELECT 1 FROM connectors WHERE edge=OLD.id)
BEGIN SELECT RAISE(ABORT,'attached'); END;
CREATE VIRTUAL TABLE wire_bounds USING rtree(seq,b0,b1,x0,x1,y0,y1);
CREATE VIEW wire_boxes AS
 SELECT c.seq,v.number AS board_no,v.number AS board_hi,min(p.x,q.x)-CASE WHEN json_extract(c.style,'$.route')=1 THEN 0.18*abs(p.y+p.height/2-q.y-q.height/2) ELSE 0 END AS x0,max(p.x+p.width,q.x+q.width)+CASE WHEN json_extract(c.style,'$.route')=1 THEN 0.18*abs(p.y+p.height/2-q.y-q.height/2) ELSE 0 END AS x1,
 min(p.y,q.y)-CASE WHEN json_extract(c.style,'$.route')=1 THEN 0.18*abs(p.x+p.width/2-q.x-q.width/2) ELSE 0 END AS y0,max(p.y+p.height,q.y+q.height)+CASE WHEN json_extract(c.style,'$.route')=1 THEN 0.18*abs(p.x+p.width/2-q.x-q.width/2) ELSE 0 END AS y1
 FROM connectors c JOIN relationships r ON r.id=c.edge JOIN board_views v ON v.board=c.board AND v.workspace=r.workspace
 JOIN placements p ON p.board=c.board AND p.id=c.a AND p.item=r.source
 JOIN placements q ON q.board=c.board AND q.id=c.b AND q.item=r.target;
CREATE TRIGGER wire_insert AFTER INSERT ON connectors BEGIN
 INSERT INTO wire_bounds SELECT * FROM wire_boxes WHERE seq=NEW.seq;
 SELECT CASE WHEN changes()=0 THEN RAISE(ABORT,'invalid endpoints') END;
END;
CREATE TRIGGER wire_delete AFTER DELETE ON connectors BEGIN
 DELETE FROM wire_bounds WHERE seq=OLD.seq;
 DELETE FROM relationships WHERE id=OLD.edge AND EXISTS(SELECT 1 FROM visual_origins WHERE edge=OLD.edge)
 AND NOT EXISTS(SELECT 1 FROM connectors WHERE edge=OLD.edge);
END;
CREATE TRIGGER wire_hide BEFORE DELETE ON placements BEGIN
 DELETE FROM wire_bounds WHERE seq IN (SELECT seq FROM connectors WHERE a=OLD.id OR b=OLD.id);
END;
CREATE TRIGGER wire_restore AFTER INSERT ON placements BEGIN
 INSERT INTO wire_bounds SELECT * FROM wire_boxes WHERE seq IN (SELECT seq FROM connectors WHERE a=NEW.id OR b=NEW.id);
END;
CREATE TRIGGER wire_move AFTER UPDATE OF board,item,x,y,width,height ON placements BEGIN
 DELETE FROM wire_bounds WHERE seq IN (SELECT seq FROM connectors WHERE a=OLD.id OR b=OLD.id);
 INSERT INTO wire_bounds SELECT * FROM wire_boxes WHERE seq IN (SELECT seq FROM connectors WHERE a=NEW.id OR b=NEW.id);
END;
CREATE VIEW graph_nodes AS SELECT i.workspace,i.id,i.title,
 CASE WHEN EXISTS(SELECT 1 FROM bookmarks b WHERE b.item=i.id) THEN 'bookmark'
 WHEN EXISTS(SELECT 1 FROM file_cards f WHERE f.item=i.id) THEN 'file'
 WHEN EXISTS(SELECT 1 FROM note_documents d WHERE d.item=i.id) OR EXISTS(SELECT 1 FROM placements p WHERE p.item=i.id AND p.style=2) THEN 'note'
 ELSE 'text' END AS kind FROM items i;
CREATE VIEW graph_links AS
 SELECT r.workspace,r.source,r.target,'link' AS kind,r.id,
 EXISTS(SELECT 1 FROM connectors c JOIN wire_bounds k ON k.seq=c.seq WHERE c.edge=r.id AND json_extract(c.style,'$.both')) AS both,
 EXISTS(SELECT 1 FROM visual_origins WHERE edge=r.id) AS visual
 FROM relationships r
 UNION ALL SELECT r.workspace,r.target,r.source,'link',r.id,1,1
 FROM relationships r WHERE EXISTS(SELECT 1 FROM connectors c JOIN wire_bounds k ON k.seq=c.seq WHERE c.edge=r.id AND json_extract(c.style,'$.both'))
 AND NOT EXISTS(SELECT 1 FROM relationships reverse WHERE reverse.source=r.target AND reverse.target=r.source)
 UNION ALL SELECT workspace,source,target,'mention',source||target,0,0 FROM mentions;
CREATE TRIGGER wire_reconnect AFTER UPDATE OF edge,a,b ON connectors BEGIN
 DELETE FROM wire_bounds WHERE seq=OLD.seq;
 INSERT INTO wire_bounds SELECT * FROM wire_boxes WHERE seq=NEW.seq;
 SELECT CASE WHEN changes()=0 THEN RAISE(ABORT,'invalid endpoints') END;
 DELETE FROM relationships WHERE id=OLD.edge AND EXISTS(SELECT 1 FROM visual_origins WHERE edge=OLD.edge)
 AND NOT EXISTS(SELECT 1 FROM connectors WHERE edge=OLD.edge);
END;
-- Only a permanent item deletion may retire its dormant visual history.
-- Live placements and independent logical links still restrict deletion.
CREATE TRIGGER retire_hidden BEFORE DELETE ON items BEGIN
 DELETE FROM connectors WHERE edge IN (
    SELECT id FROM relationships WHERE source=OLD.id OR target=OLD.id
 ) AND NOT EXISTS(SELECT 1 FROM wire_bounds WHERE seq=connectors.seq);
END;
