-- Keep the v1 items.content compatibility projection small. A row here
-- is authoritative for the document, using the parent item's revision.
CREATE TABLE note_documents (
    item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    format_version INTEGER NOT NULL CHECK(format_version=2),
    document TEXT NOT NULL CHECK(length(CAST(document AS BLOB))<=163840),
    plain_text TEXT NOT NULL CHECK(length(CAST(plain_text AS BLOB))<=163840)
) STRICT;
