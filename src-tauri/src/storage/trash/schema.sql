-- Group all rows of one deletion. No live foreign keys, so a missing
-- parent never cascades into the recovery store. Indexed shadow tables
-- preserve types (notably geometry, template bodies and binary receipts).
CREATE TABLE trash_entries(
 id TEXT PRIMARY KEY, workspace TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL,
 title TEXT NOT NULL, location TEXT NOT NULL, deleted INTEGER NOT NULL,
 UNIQUE(workspace,kind,target)
) STRICT;
CREATE INDEX trash_by_age ON trash_entries(deleted,id);
CREATE INDEX trash_by_workspace ON trash_entries(workspace,deleted,id);
CREATE INDEX trash_global ON trash_entries(deleted,id) WHERE kind='workspace';
CREATE TABLE trash_settings(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 3650)
) STRICT;
INSERT INTO trash_settings VALUES(1,30);

CREATE TABLE trash_workspaces AS SELECT CAST('' AS TEXT) AS trash,* FROM workspaces WHERE 0;
CREATE INDEX trash_workspaces_entry ON trash_workspaces(trash);
CREATE TABLE trash_containers AS SELECT CAST('' AS TEXT) AS trash,* FROM containers WHERE 0;
CREATE INDEX trash_containers_entry ON trash_containers(trash);
CREATE TABLE trash_boards AS SELECT CAST('' AS TEXT) AS trash,* FROM boards WHERE 0;
CREATE INDEX trash_boards_entry ON trash_boards(trash);
CREATE TABLE trash_board_views AS SELECT CAST('' AS TEXT) AS trash,* FROM board_views WHERE 0;
CREATE INDEX trash_board_views_entry ON trash_board_views(trash);
CREATE TABLE trash_collection_boards AS SELECT CAST('' AS TEXT) AS trash,* FROM collection_boards WHERE 0;
CREATE INDEX trash_collection_boards_entry ON trash_collection_boards(trash);
CREATE TABLE trash_items AS SELECT CAST('' AS TEXT) AS trash,* FROM items WHERE 0;
CREATE INDEX trash_items_entry ON trash_items(trash);
CREATE TABLE trash_note_documents AS SELECT CAST('' AS TEXT) AS trash,* FROM note_documents WHERE 0;
CREATE INDEX trash_note_documents_entry ON trash_note_documents(trash);
CREATE TABLE trash_bookmarks AS SELECT CAST('' AS TEXT) AS trash,* FROM bookmarks WHERE 0;
CREATE INDEX trash_bookmarks_entry ON trash_bookmarks(trash);
CREATE TABLE trash_assets AS SELECT CAST('' AS TEXT) AS trash,* FROM assets WHERE 0;
CREATE INDEX trash_assets_entry ON trash_assets(trash);
CREATE TABLE trash_file_assets AS SELECT CAST('' AS TEXT) AS trash,* FROM file_assets WHERE 0;
CREATE INDEX trash_file_assets_entry ON trash_file_assets(trash);
CREATE TABLE trash_file_cards AS SELECT CAST('' AS TEXT) AS trash,* FROM file_cards WHERE 0;
CREATE INDEX trash_file_cards_entry ON trash_file_cards(trash);
CREATE TABLE trash_asset_refs AS SELECT CAST('' AS TEXT) AS trash,* FROM asset_refs WHERE 0;
CREATE INDEX trash_asset_refs_entry ON trash_asset_refs(trash);
CREATE TABLE trash_placements AS SELECT CAST('' AS TEXT) AS trash,* FROM placements WHERE 0;
CREATE INDEX trash_placements_entry ON trash_placements(trash);
CREATE TABLE trash_relationships AS SELECT CAST('' AS TEXT) AS trash,* FROM relationships WHERE 0;
CREATE INDEX trash_relationships_entry ON trash_relationships(trash);
CREATE TABLE trash_visual_origins AS SELECT CAST('' AS TEXT) AS trash,* FROM visual_origins WHERE 0;
CREATE INDEX trash_visual_origins_entry ON trash_visual_origins(trash);
CREATE TABLE trash_connectors AS SELECT CAST('' AS TEXT) AS trash,* FROM connectors WHERE 0;
CREATE INDEX trash_connectors_entry ON trash_connectors(trash);
CREATE TABLE trash_annotation_pages AS SELECT CAST('' AS TEXT) AS trash,* FROM annotation_pages WHERE 0;
CREATE INDEX trash_annotation_pages_entry ON trash_annotation_pages(trash);
CREATE TABLE trash_annotation_marks AS SELECT CAST('' AS TEXT) AS trash,* FROM annotation_marks WHERE 0;
CREATE INDEX trash_annotation_marks_entry ON trash_annotation_marks(trash);
CREATE TABLE trash_capture_entries AS SELECT CAST('' AS TEXT) AS trash,* FROM capture_entries WHERE 0;
CREATE INDEX trash_capture_entries_entry ON trash_capture_entries(trash);
CREATE TABLE trash_board_templates AS SELECT CAST('' AS TEXT) AS trash,* FROM board_templates WHERE 0;
CREATE INDEX trash_board_templates_entry ON trash_board_templates(trash);
CREATE TABLE trash_search_saved AS SELECT CAST('' AS TEXT) AS trash,* FROM search_saved WHERE 0;
CREATE INDEX trash_search_saved_entry ON trash_search_saved(trash);
CREATE TABLE trash_search_tags AS SELECT CAST('' AS TEXT) AS trash,* FROM search_tags WHERE 0;
CREATE INDEX trash_search_tags_entry ON trash_search_tags(trash);
CREATE TABLE trash_search_history AS SELECT CAST('' AS TEXT) AS trash,* FROM search_history WHERE 0;
CREATE INDEX trash_search_history_entry ON trash_search_history(trash);

CREATE INDEX trash_parent ON trash_containers(trash,id);
CREATE INDEX trash_objects ON trash_assets(trash,id);
CREATE INDEX trash_shared_items ON trash_placements(workspace,item);
CREATE INDEX trash_shared_assets ON trash_asset_refs(workspace,asset);
CREATE INDEX trash_page ON trash_annotation_pages(trash,number);
-- Search sequence numbers can be reused. Save identity and scope instead.
CREATE TABLE trash_links(
 trash TEXT NOT NULL, scope TEXT NOT NULL, id TEXT NOT NULL, tag TEXT NOT NULL,
 PRIMARY KEY(trash,scope,id,tag)
) STRICT, WITHOUT ROWID;
CREATE TABLE trash_fields(
 trash TEXT NOT NULL, scope TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
 kind TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(trash,scope,id,name)
) STRICT, WITHOUT ROWID;
