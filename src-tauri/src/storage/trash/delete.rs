use super::{archive, usage};
use crate::{
    domain::{ensure, valid_id, valid_revision},
    error::{Error, Result},
};
use rusqlite::{params, Connection, OptionalExtension};

// An undoable placement removal is not the same operation as deleting an
// item. Do not strand a live or recoverable placement or a file card.
pub(super) const ITEM_FREE: &str = "NOT EXISTS(SELECT 1 FROM placements WHERE item=i.id)
  AND NOT EXISTS(SELECT 1 FROM trash_placements WHERE workspace=i.workspace AND item=i.id)";
pub(super) const ASSET_FREE:&str="NOT EXISTS(SELECT 1 FROM asset_refs WHERE asset=i.id)
  AND NOT EXISTS(SELECT 1 FROM trash_asset_refs WHERE workspace=i.workspace AND asset=i.id)
  AND NOT EXISTS(SELECT 1 FROM board_templates WHERE workspace=i.workspace AND instr(body,i.id)>0)
  AND NOT EXISTS(SELECT 1 FROM trash_board_templates WHERE workspace=i.workspace AND instr(body,i.id)>0)";

pub(super) fn unreferenced(tx: &Connection, w: &str, id: &str, kind: &str) -> Result<()> {
    let (table, free) = match kind {
        "item" | "bookmark" => ("items", ITEM_FREE),
        "asset" => ("assets", ASSET_FREE),
        _ => return Ok(()),
    };
    if !tx
        .prepare_cached(&format!(
            "SELECT 1 FROM {table} i WHERE workspace=? AND id=? AND {free}"
        ))?
        .exists([w, id])?
    {
        return Err(Error::Referenced);
    }
    Ok(())
}

pub(super) fn remove(tx: &Connection, w: &str, id: &str, kind: &str, rev: i64) -> Result<()> {
    ensure(valid_id(w) && valid_id(id) && valid_revision(rev))?;
    let sql = match kind {
        "workspace" if w == id => "SELECT revision FROM workspaces WHERE id=?1 AND id=?2",
        "item" => "SELECT revision FROM items WHERE workspace=?1 AND id=?2",
        "asset" => "SELECT revision FROM assets WHERE workspace=?1 AND id=?2",
        _ => return Err(Error::Invalid),
    };
    if tx
        .query_row(sql, [w, id], |r| r.get::<_, i64>(0))
        .optional()?
        != Some(rev)
    {
        return Err(Error::Conflict);
    }
    unreferenced(tx, w, id, kind)?;
    archive::take(tx, w, id, kind)?;
    match kind {
        "workspace" => workspace(tx, w)?,
        "item" => {
            tx.execute(
                "DELETE FROM connectors WHERE edge IN
                (SELECT id FROM relationships WHERE source=?1 OR target=?1)",
                [id],
            )?;
            tx.execute(
                "DELETE FROM relationships WHERE source=?1 OR target=?1",
                [id],
            )?;
            tx.execute(
                "DELETE FROM bookmark_search WHERE rowid=(SELECT seq FROM bookmarks WHERE item=?)",
                [id],
            )?;
            tx.execute("DELETE FROM bookmarks WHERE item=?", [id])?;
            tx.execute("DELETE FROM file_cards WHERE item=?", [id])?;
            tx.execute("DELETE FROM asset_refs WHERE item=?", [id])?;
            tx.execute("DELETE FROM items WHERE workspace=? AND id=?", [w, id])?;
        }
        "asset" => {
            tx.execute("DELETE FROM annotation_pages WHERE asset=?", [id])?;
            tx.execute("DELETE FROM file_assets WHERE id=?", [id])?;
            tx.execute("DELETE FROM assets WHERE workspace=? AND id=?", [w, id])?;
            usage(tx, w)?;
        }
        _ => return Err(Error::Invalid),
    }
    Ok(())
}

// Only the explicit delete-workspace operation can remove a populated
// workspace. The generic organization API still refuses nonempty parents.
fn workspace(tx: &Connection, w: &str) -> Result<()> {
    tx.execute(
        "UPDATE preferences SET workspace=NULL,board=NULL,revision=revision+1,
        updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE workspace=?",
        [w],
    )?;
    for table in [
        "collection_boards",
        "placements",
        "boards",
        "containers",
        "relationships",
    ] {
        tx.execute(&format!("DELETE FROM {table} WHERE workspace=?"), [w])?;
    }
    tx.execute(
        "DELETE FROM bookmark_search WHERE rowid IN (SELECT seq FROM bookmarks WHERE workspace=?)",
        [w],
    )?;
    tx.execute(
        "DELETE FROM file_cards WHERE item IN (SELECT id FROM items WHERE workspace=?)",
        [w],
    )?;
    for table in [
        "bookmarks",
        "asset_refs",
        "items",
        "annotation_pages",
        "file_assets",
        "assets",
        "file_totals",
    ] {
        tx.execute(&format!("DELETE FROM {table} WHERE workspace=?"), [w])?;
    }
    tx.execute("DELETE FROM workspaces WHERE id=?", [w])?;
    Ok(())
}

pub(super) fn purge(tx: &Connection, key: &str, w: &str, kind: &str, target: &str) -> Result<()> {
    if kind == "workspace" {
        // A purged workspace has no possible parent for older individual entries.
        // Keep this set-based so a large trash does not become a vector of IDs.
        for table in archive::TABLES {
            tx.execute(
                &format!(
                    "DELETE FROM trash_{table} WHERE trash IN
                    (SELECT id FROM trash_entries WHERE workspace=?)"
                ),
                [w],
            )?;
        }
        tx.execute("DELETE FROM trash_entries WHERE workspace=?", [w])?;
        tx.execute("DELETE FROM history_versions WHERE workspace=?", [w])?;
        return Ok(());
    }
    match kind {
        "item" | "bookmark" | "board" => {
            let prefix = if kind == "board" { "board" } else { "item" };
            tx.execute(
                "DELETE FROM history_versions WHERE workspace=? AND target=?",
                params![w, format!("{prefix}:{target}")],
            )?;
        }
        "asset" => {
            tx.execute(
                "DELETE FROM history_versions WHERE workspace=? AND target GLOB ?",
                params![w, format!("page:{target}:*")],
            )?;
        }
        _ => (),
    }
    archive::clear(tx, key)
}
