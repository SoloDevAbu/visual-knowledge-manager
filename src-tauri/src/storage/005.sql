-- Presentation belongs to the placement. The body stays on the shared item.
ALTER TABLE placements ADD COLUMN style INTEGER NOT NULL DEFAULT 0 CHECK(style BETWEEN 0 AND 2);
ALTER TABLE placements ADD COLUMN color INTEGER NOT NULL DEFAULT 0 CHECK(color BETWEEN 0 AND 5);
ALTER TABLE placements ADD COLUMN cluster TEXT CHECK(cluster IS NULL OR length(cluster)=32);
CREATE INDEX placement_groups ON placements(board,cluster,id) WHERE cluster IS NOT NULL;
