-- Explicit integer keys survive VACUUM. Board number is a third R-tree axis.
CREATE TABLE board_views (
    number INTEGER PRIMARY KEY,
    workspace TEXT NOT NULL, board TEXT NOT NULL UNIQUE,
    x REAL NOT NULL DEFAULT 0, y REAL NOT NULL DEFAULT 0,
    zoom REAL NOT NULL DEFAULT 1, grid INTEGER NOT NULL DEFAULT 1,
    revision INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(workspace,board) REFERENCES boards(workspace,id) ON DELETE CASCADE
) STRICT;
INSERT INTO board_views(workspace,board) SELECT workspace,id FROM boards;
CREATE TRIGGER view_insert AFTER INSERT ON boards BEGIN
    INSERT INTO board_views(workspace,board) VALUES(NEW.workspace,NEW.id);
END;

CREATE TABLE placement_keys (
    number INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE REFERENCES placements(id)
) STRICT;
INSERT INTO placement_keys(id) SELECT id FROM placements;
CREATE VIRTUAL TABLE placement_bounds USING rtree(number, b0,b1, x0,x1, y0,y1);
INSERT INTO placement_bounds
    SELECT k.number,v.number,v.number,p.x,p.x+p.width,p.y,p.y+p.height
    FROM placements p JOIN placement_keys k ON p.id=k.id
    JOIN board_views v ON v.board=p.board;
CREATE INDEX placement_stack ON placements(board,z,id);

CREATE TRIGGER bounds_insert AFTER INSERT ON placements BEGIN
    INSERT INTO placement_keys(id) VALUES(NEW.id);
    INSERT INTO placement_bounds
        SELECT k.number,v.number,v.number,NEW.x,NEW.x+NEW.width,NEW.y,NEW.y+NEW.height
        FROM placement_keys k,board_views v WHERE k.id=NEW.id AND v.board=NEW.board;
END;
CREATE TRIGGER bounds_update AFTER UPDATE OF x,y,width,height,board ON placements BEGIN
    INSERT OR REPLACE INTO placement_bounds
        SELECT k.number,v.number,v.number,NEW.x,NEW.x+NEW.width,NEW.y,NEW.y+NEW.height
        FROM placement_keys k,board_views v WHERE k.id=NEW.id AND v.board=NEW.board;
END;
CREATE TRIGGER bounds_delete AFTER DELETE ON placements BEGIN
    DELETE FROM placement_bounds WHERE number=(SELECT number FROM placement_keys WHERE id=OLD.id);
    DELETE FROM placement_keys WHERE id=OLD.id;
END;
