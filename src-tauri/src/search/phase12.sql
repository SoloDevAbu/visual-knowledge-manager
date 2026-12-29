-- Schema 11 runs inside the verified migration in storage.rs.
CREATE TABLE search_text(
 asset TEXT PRIMARY KEY REFERENCES file_assets ON DELETE CASCADE,
 hash TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT, failed INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX search_queue ON search_text(asset) WHERE body IS NULL AND failed=0;
CREATE INDEX search_failed ON search_text(asset) WHERE failed=1;
CREATE VIEW search_source(scope,id,w,kind,title,body,created,modified,media,bytes,domain) AS
 SELECT 'workspace',id,id,'workspace',title,'',created_at,updated_at,NULL,NULL,NULL FROM workspaces
 UNION ALL SELECT 'container',id,workspace,kind,title,'',created_at,updated_at,NULL,NULL,NULL FROM containers
 UNION ALL SELECT 'board',id,workspace,'board',title,'',created_at,updated_at,NULL,NULL,NULL FROM boards
 UNION ALL SELECT 'item',i.id,i.workspace,
 CASE WHEN b.item IS NOT NULL THEN 'bookmark' WHEN c.item IS NOT NULL THEN 'card' ELSE 'note' END,
 coalesce(b.title,i.title),coalesce(n.plain_text,i.content)||coalesce(' '||b.domain||' '||b.original,''),
 i.created_at,max(i.updated_at,coalesce(b.fetched,0)),NULL,NULL,b.domain
 FROM items i LEFT JOIN note_documents n ON n.item=i.id LEFT JOIN bookmarks b ON b.item=i.id LEFT JOIN file_cards c ON c.item=i.id
 UNION ALL SELECT 'asset',a.id,a.workspace,'file',f.name,
 a.media_type||' '||a.bytes||' '||f.status||' '||coalesce(t.body,''),
 a.created_at,a.updated_at,a.media_type,a.bytes,NULL FROM assets a JOIN file_assets f ON f.id=a.id LEFT JOIN search_text t ON t.asset=a.id AND t.hash=f.hash AND t.revision=a.revision AND f.status='available';

CREATE TABLE search_docs(
 seq INTEGER PRIMARY KEY, scope TEXT NOT NULL,id TEXT NOT NULL,w TEXT NOT NULL,
 kind TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL,modified INTEGER NOT NULL,
 media TEXT,bytes INTEGER,domain TEXT, extra TEXT NOT NULL DEFAULT '',
 UNIQUE(scope,id),UNIQUE(w,seq)
) STRICT;
CREATE INDEX search_recent ON search_docs(w,modified DESC,seq);
CREATE INDEX search_kind ON search_docs(w,kind,modified DESC,seq);
CREATE INDEX search_all ON search_docs(modified DESC,seq);
CREATE VIRTUAL TABLE search_fts USING fts5(title,body,extra,content='search_docs',content_rowid='seq',prefix='2 3');
CREATE TRIGGER search_insert AFTER INSERT ON search_docs BEGIN
 INSERT INTO search_fts(rowid,title,body,extra) VALUES(new.seq,new.title,new.body,new.extra);
END;
CREATE TRIGGER search_delete AFTER DELETE ON search_docs BEGIN
 INSERT INTO search_fts(search_fts,rowid,title,body,extra) VALUES('delete',old.seq,old.title,old.body,old.extra);
END;
CREATE TRIGGER search_update AFTER UPDATE OF title,body,extra ON search_docs
WHEN old.title<>new.title OR old.body<>new.body OR old.extra<>new.extra BEGIN
 INSERT INTO search_fts(search_fts,rowid,title,body,extra) VALUES('delete',old.seq,old.title,old.body,old.extra);
 INSERT INTO search_fts(rowid,title,body,extra) VALUES(new.seq,new.title,new.body,new.extra);
END;

CREATE TABLE search_tags(w TEXT REFERENCES workspaces ON DELETE CASCADE,id TEXT,name TEXT NOT NULL COLLATE NOCASE,color TEXT,PRIMARY KEY(w,id),UNIQUE(w,name)) STRICT;
CREATE TABLE search_links(w TEXT,seq INTEGER,tag TEXT,PRIMARY KEY(w,seq,tag),
 FOREIGN KEY(w,seq) REFERENCES search_docs(w,seq) ON DELETE CASCADE,
 FOREIGN KEY(w,tag) REFERENCES search_tags(w,id) ON DELETE CASCADE) STRICT;
CREATE INDEX search_usage ON search_links(w,tag,seq);
CREATE TABLE search_fields(w TEXT,seq INTEGER,name TEXT,kind TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(w,seq,name),
 FOREIGN KEY(w,seq) REFERENCES search_docs(w,seq) ON DELETE CASCADE) STRICT;
CREATE INDEX search_properties ON search_fields(w,name,kind,value,seq);
CREATE VIEW search_extra AS
 SELECT l.seq,t.name AS term FROM search_links l JOIN search_tags t ON t.w=l.w AND t.id=l.tag
 UNION ALL SELECT seq,name||' '||value FROM search_fields;
CREATE INDEX search_links_seq ON search_links(seq);
CREATE INDEX search_fields_seq ON search_fields(seq);
CREATE TABLE search_saved(w TEXT REFERENCES workspaces ON DELETE CASCADE,id TEXT,name TEXT NOT NULL,smart INTEGER NOT NULL,query TEXT NOT NULL,PRIMARY KEY(w,id)) STRICT;
CREATE TABLE search_history(w TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE,term TEXT NOT NULL,UNIQUE(w,term)) STRICT;
