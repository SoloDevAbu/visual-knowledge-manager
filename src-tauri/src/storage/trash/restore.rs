//! Restore by logical identities. Internal sequence numbers, FTS rows,
//! R-tree bounds, mentions and the extraction queue are derived anew.
use super::{archive, usage};
use crate::error::Result;
use rusqlite::Connection;

pub(super) fn restore(tx: &Connection, key: &str, w: &str, kind: &str) -> Result<()> {
    let run = |sql: &str| tx.execute(sql, [key]);
    let all = kind == "workspace";
    if all {
        run(
            "INSERT INTO workspaces SELECT id,title,created_at,updated_at,revision+1,icon,color
             FROM trash_workspaces WHERE trash=?1",
        )?;
        run(
            "INSERT INTO search_tags SELECT w,id,name,color FROM trash_search_tags WHERE trash=?1",
        )?;
        run("INSERT INTO search_saved SELECT w,id,name,smart,query FROM trash_search_saved WHERE trash=?1")?;
        run("INSERT INTO search_history SELECT w,term FROM trash_search_history WHERE trash=?1 ORDER BY rowid")?;
        run(
            "INSERT INTO board_templates SELECT id,workspace,name,preview,body,version
             FROM trash_board_templates WHERE trash=?1",
        )?;
    }
    if all || matches!(kind, "project" | "folder" | "collection") {
        // One set-based insert lets SQLite validate all parent FKs at the
        // statement boundary. An absent former parent falls back to root.
        run("INSERT INTO containers SELECT id,workspace,kind,
             CASE WHEN EXISTS(SELECT 1 FROM containers p WHERE p.id=c.parent AND p.workspace=c.workspace)
               OR EXISTS(SELECT 1 FROM trash_containers p WHERE p.trash=?1 AND p.id=c.parent)
             THEN parent END,title,icon,color,position,created_at,updated_at,revision+1
             FROM trash_containers c WHERE trash=?1")?;
    }
    if all || kind == "asset" {
        run("INSERT INTO assets SELECT id,workspace,digest,bytes,media_type,created_at,updated_at,revision+1
             FROM trash_assets WHERE trash=?1")?;
        run("INSERT INTO file_assets SELECT id,workspace,name,hash,source,status FROM trash_file_assets WHERE trash=?1")?;
        run("INSERT INTO annotation_pages(workspace,asset,digest,page,revision)
             SELECT workspace,asset,digest,page,revision+1 FROM trash_annotation_pages WHERE trash=?1")?;
        run("INSERT INTO annotation_marks
             SELECT n.number,m.id,m.mark FROM trash_annotation_marks m
             JOIN trash_annotation_pages p ON p.trash=m.trash AND p.number=m.layer
             JOIN annotation_pages n USING(workspace,asset,digest,page) WHERE m.trash=?1")?;
        usage(tx, w)?;
    }
    if all || matches!(kind, "item" | "bookmark") {
        run("INSERT INTO items SELECT id,workspace,title,format_version,content,created_at,updated_at,revision+1
             FROM trash_items WHERE trash=?1")?;
        run(
            "INSERT INTO note_documents SELECT item,format_version,document,plain_text
             FROM trash_note_documents WHERE trash=?1",
        )?;
        run(
            "INSERT INTO asset_refs SELECT id,workspace,item,asset,created_at,updated_at,revision+1
             FROM trash_asset_refs WHERE trash=?1",
        )?;
        run("INSERT INTO file_cards SELECT item,ref FROM trash_file_cards WHERE trash=?1")?;
        run("INSERT INTO bookmarks SELECT NULL,item,workspace,original,normalized,domain,title,custom_title,
             custom_description,metadata,image,icon,status,favorite,created,accessed,attempted,fetched,revision+1
             FROM trash_bookmarks WHERE trash=?1")?;
        run("INSERT INTO bookmark_search(rowid,value)
             SELECT b.seq,b.title||char(10)||b.domain||char(10)||b.original
             FROM bookmarks b JOIN trash_bookmarks old ON old.item=b.item WHERE old.trash=?1")?;
        run(
            "INSERT INTO capture_entries SELECT NULL,workspace,item,kind,state,receipt
             FROM trash_capture_entries WHERE trash=?1 ORDER BY seq",
        )?;
    }
    if all || kind == "board" {
        run(
            "INSERT INTO boards SELECT id,workspace,title,created_at,updated_at,revision+1,
             (SELECT id FROM containers p WHERE p.id=b.parent AND p.workspace=b.workspace),
             icon,color,favorite,opened,position FROM trash_boards b WHERE trash=?1",
        )?;
        run("UPDATE board_views AS v SET x=t.x,y=t.y,zoom=t.zoom,grid=t.grid,revision=t.revision+1
             FROM trash_board_views t WHERE t.trash=?1 AND v.board=t.board AND v.workspace=t.workspace")?;
        run(
            "INSERT INTO placements SELECT id,workspace,board,item,x,y,width,height,z,created_at,
             updated_at,revision+1,style,color,cluster,art FROM trash_placements WHERE trash=?1",
        )?;
    }
    if all || matches!(kind, "board" | "collection") {
        run("INSERT INTO collection_boards SELECT t.workspace,t.collection,t.board
             FROM trash_collection_boards t JOIN boards b ON b.workspace=t.workspace AND b.id=t.board
             JOIN containers c ON c.workspace=t.workspace AND c.id=t.collection WHERE t.trash=?1")?;
    }
    // Keep independent existing logical edges. Skip links to absent peers.
    run("INSERT INTO relationships
         SELECT t.id,t.workspace,t.source,t.target,t.created_at,t.updated_at,t.revision+1
         FROM trash_relationships t JOIN items a ON a.id=t.source AND a.workspace=t.workspace
         JOIN items b ON b.id=t.target AND b.workspace=t.workspace
         WHERE t.trash=?1 AND NOT EXISTS(SELECT 1 FROM relationships r
           WHERE r.source=t.source AND r.target=t.target)")?;
    run(
        "INSERT INTO visual_origins SELECT t.edge FROM trash_visual_origins t
         JOIN relationships r ON r.id=t.edge WHERE t.trash=?1
         AND NOT EXISTS(SELECT 1 FROM visual_origins v WHERE v.edge=t.edge)",
    )?;
    run(
        "INSERT INTO connectors SELECT NULL,t.id,t.board,r.id,t.a,t.b,t.style,t.revision+1
         FROM trash_connectors t JOIN placements a ON a.id=t.a AND a.board=t.board
         JOIN placements b ON b.id=t.b AND b.board=t.board
         JOIN relationships r ON r.source=a.item AND r.target=b.item
         WHERE t.trash=?1",
    )?;
    tx.execute(
        "INSERT INTO search_links SELECT d.w,d.seq,t.tag FROM trash_links t
        JOIN search_docs d ON d.id=t.id AND d.scope=t.scope
        JOIN search_tags g ON g.id=t.tag AND g.w=d.w WHERE t.trash=?1 AND d.w=?2",
        [key, w],
    )?;
    tx.execute(
        "INSERT INTO search_fields SELECT d.w,d.seq,t.name,t.kind,t.value
        FROM trash_fields t JOIN search_docs d ON d.id=t.id AND d.scope=t.scope
        WHERE t.trash=?1 AND d.w=?2",
        [key, w],
    )?;
    archive::clear(tx, key)
}
