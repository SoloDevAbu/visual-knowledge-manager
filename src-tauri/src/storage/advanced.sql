-- Isolated until PR #13 lands. Apply only to disposable test fixtures.
ALTER TABLE placements ADD COLUMN art TEXT CHECK(art IS NULL OR
 (length(CAST(art AS BLOB)) <= 32768 AND json_valid(art)));
CREATE INDEX board_containers ON placements(board,id)
 WHERE json_extract(art,'$.org.kind') IS NOT NULL;
