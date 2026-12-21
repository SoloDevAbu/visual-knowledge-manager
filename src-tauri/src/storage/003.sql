ALTER TABLE preferences ADD COLUMN layout TEXT;
ALTER TABLE workspaces ADD COLUMN icon INTEGER NOT NULL DEFAULT 0;
ALTER TABLE workspaces ADD COLUMN color INTEGER NOT NULL DEFAULT 0;
CREATE INDEX workspace_name ON workspaces(title COLLATE NOCASE,id);

CREATE TABLE containers (
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces,
    kind TEXT NOT NULL CHECK(kind IN ('project','folder','collection')),
    parent TEXT, title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 256),
    icon INTEGER NOT NULL, color INTEGER NOT NULL,
    position INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    CHECK(parent IS NULL OR kind='folder'),
    UNIQUE(workspace,id), FOREIGN KEY(workspace,parent) REFERENCES containers(workspace,id)
) STRICT;
CREATE INDEX branches ON containers(workspace,parent,position,id);
CREATE INDEX groups ON containers(workspace,kind,position,id);

ALTER TABLE boards ADD COLUMN parent TEXT REFERENCES containers(id);
ALTER TABLE boards ADD COLUMN icon INTEGER NOT NULL DEFAULT 0;
ALTER TABLE boards ADD COLUMN color INTEGER NOT NULL DEFAULT 0;
ALTER TABLE boards ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
ALTER TABLE boards ADD COLUMN opened INTEGER;
ALTER TABLE boards ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
UPDATE boards SET position=rowid;
-- Phase 1 writes still create root boards.
CREATE TRIGGER board_order AFTER INSERT ON boards WHEN NEW.position=0 BEGIN
  UPDATE boards SET position=(SELECT coalesce(max(position),0)+1 FROM boards
    WHERE workspace=NEW.workspace AND parent IS NEW.parent) WHERE id=NEW.id;
END;
CREATE TRIGGER board_owner BEFORE UPDATE OF parent,workspace ON boards
WHEN NEW.parent IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM containers WHERE id=NEW.parent AND workspace=NEW.workspace AND kind!='collection')
BEGIN SELECT RAISE(ABORT,'owner'); END;
CREATE TRIGGER board_insert BEFORE INSERT ON boards
WHEN NEW.parent IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM containers WHERE id=NEW.parent AND workspace=NEW.workspace AND kind!='collection')
BEGIN SELECT RAISE(ABORT,'owner'); END;
CREATE INDEX board_parent ON boards(parent);
CREATE INDEX board_ordering ON boards(workspace,parent,position,id);
CREATE INDEX board_global_order ON boards(workspace,position,id);
CREATE INDEX board_names ON boards(workspace,title COLLATE NOCASE,id);
CREATE INDEX board_created ON boards(workspace,created_at,id);
CREATE INDEX board_modified ON boards(workspace,updated_at,id);
CREATE INDEX child_names ON boards(workspace,parent,title COLLATE NOCASE,id);
CREATE INDEX child_created ON boards(workspace,parent,created_at,id);
CREATE INDEX child_modified ON boards(workspace,parent,updated_at,id);
CREATE INDEX board_history ON boards(workspace,opened,id) WHERE opened IS NOT NULL;
CREATE INDEX board_stars ON boards(workspace,title COLLATE NOCASE,id) WHERE favorite=1;

CREATE TABLE collection_boards (
    workspace TEXT NOT NULL,
    collection TEXT NOT NULL, board TEXT NOT NULL,
    PRIMARY KEY(collection,board),
    FOREIGN KEY(workspace,collection) REFERENCES containers(workspace,id),
    FOREIGN KEY(workspace,board) REFERENCES boards(workspace,id)
) STRICT;
CREATE INDEX board_collections ON collection_boards(board,collection);
