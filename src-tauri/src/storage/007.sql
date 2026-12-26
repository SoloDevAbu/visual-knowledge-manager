-- Retain v2 bodies byte-for-byte. Only subsequent edits use v3.
ALTER TABLE note_documents RENAME TO note_documents_v2;
CREATE TABLE note_documents (
    item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    format_version INTEGER NOT NULL CHECK(format_version IN (2,3)),
    document TEXT NOT NULL CHECK(length(CAST(document AS BLOB))<=163840),
    plain_text TEXT NOT NULL CHECK(length(CAST(plain_text AS BLOB))<=163840)
) STRICT;
INSERT INTO note_documents SELECT * FROM note_documents_v2;
DROP TABLE note_documents_v2;
CREATE INDEX note_titles ON items(workspace, title COLLATE NOCASE, id);
CREATE INDEX note_locations ON placements(item, board, id) WHERE style=2;
