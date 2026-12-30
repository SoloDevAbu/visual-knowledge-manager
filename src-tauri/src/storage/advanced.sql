ALTER TABLE placements ADD COLUMN art TEXT CHECK(art IS NULL OR
 (length(CAST(art AS BLOB)) <= 32768 AND json_valid(art)));
CREATE INDEX board_containers ON placements(board,id)
 WHERE json_extract(art,'$.org.kind') IS NOT NULL;
