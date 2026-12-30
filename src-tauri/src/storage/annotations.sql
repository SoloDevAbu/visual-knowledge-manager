-- Durable markup lives beside the asset. A replacement digest opens a new
-- layer. Relinking the original bytes restores access to the previous layer.
CREATE TABLE annotation_pages (
  number INTEGER PRIMARY KEY,
  workspace TEXT NOT NULL, asset TEXT NOT NULL, digest TEXT NOT NULL,
  page INTEGER NOT NULL CHECK (page BETWEEN 0 AND 5000),
  revision INTEGER NOT NULL DEFAULT 0,
  UNIQUE(workspace,asset,digest,page),
  FOREIGN KEY(workspace,asset) REFERENCES assets(workspace,id)
) STRICT;
CREATE TABLE annotation_marks (
  layer INTEGER NOT NULL REFERENCES annotation_pages ON DELETE CASCADE,
  id TEXT NOT NULL, mark TEXT NOT NULL,
  PRIMARY KEY(layer,id),
  CHECK(length(CAST(mark AS BLOB)) <= 65536)
) STRICT, WITHOUT ROWID;
CREATE INDEX annotation_sizes ON annotation_marks(layer,length(CAST(mark AS BLOB)));
