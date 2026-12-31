//! Every identifier and selector below is a compile-time constant. Snapshot
//! the dependent rows before SQLite starts cascading or retiring visual edges.
use crate::error::{Error, Result};
use rusqlite::{params, Connection};

pub(super) const TABLES: &[&str] = &[
    "workspaces",
    "containers",
    "boards",
    "board_views",
    "collection_boards",
    "items",
    "note_documents",
    "bookmarks",
    "assets",
    "file_assets",
    "file_cards",
    "asset_refs",
    "placements",
    "relationships",
    "visual_origins",
    "connectors",
    "annotation_pages",
    "annotation_marks",
    "capture_entries",
    "board_templates",
    "search_saved",
    "search_tags",
    "search_history",
    "fields",
    "links",
];

fn source(kind: &str) -> Result<(&'static str, &'static str)> {
    Ok(match kind {
        "workspace" => (
            "workspace",
            "SELECT title,'All workspaces' FROM workspaces WHERE id=?1 AND id=?2",
        ),
        "board" => (
            "board",
            "SELECT title,(SELECT title FROM containers WHERE id=b.parent)
                               FROM boards b WHERE workspace=?1 AND id=?2",
        ),
        "project" | "folder" | "collection" => (
            "container",
            "SELECT title,(SELECT title FROM containers WHERE id=c.parent)
             FROM containers c WHERE workspace=?1 AND id=?2",
        ),
        "bookmark" | "item" => (
            "item",
            "SELECT title,NULL FROM items WHERE workspace=?1 AND id=?2",
        ),
        "asset" => (
            "asset",
            "SELECT coalesce((SELECT name FROM file_assets WHERE id=?2),digest),NULL
                               FROM assets WHERE workspace=?1 AND id=?2",
        ),
        _ => return Err(Error::Invalid),
    })
}

pub(super) fn take(tx: &Connection, w: &str, id: &str, kind: &str) -> Result<()> {
    let (scope, sql) = source(kind)?;
    let (title, parent): (String, Option<String>) =
        tx.query_row(sql, [w, id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let location: String =
        tx.query_row("SELECT title FROM workspaces WHERE id=?", [w], |r| r.get(0))?;
    let location = match parent {
        Some(p) if scope != "workspace" => format!("{location} / {p}"),
        Some(p) => p,
        None => location,
    };
    let kind = if scope == "item"
        && tx
            .prepare_cached("SELECT 1 FROM bookmarks WHERE item=?")?
            .exists([id])?
    {
        "bookmark"
    } else {
        kind
    };
    let key: String = tx.query_row(
        "INSERT INTO trash_entries VALUES(
        lower(hex(randomblob(16))),?1,?2,?3,?4,?5,CAST(unixepoch('subsec')*1000 AS INTEGER))
        RETURNING id",
        params![w, kind, id, title, location],
        |r| r.get(0),
    )?;
    let all = scope == "workspace";
    // Capture owners first. Later selectors refer to the already archived keys,
    // never to IDs supplied by the renderer as a list of unrelated records.
    let copy = |table: &'static str, filter: &'static str, owner: &str| -> Result<()> {
        tx.execute(
            &format!("INSERT INTO trash_{table} SELECT ?1,* FROM {table} WHERE {filter}"),
            [&key, owner],
        )?;
        Ok(())
    };
    if all {
        copy("workspaces", "id=?2", w)?;
        for table in [
            "containers",
            "boards",
            "board_views",
            "collection_boards",
            "items",
            "bookmarks",
            "assets",
            "file_assets",
            "asset_refs",
            "placements",
            "relationships",
            "annotation_pages",
            "capture_entries",
            "board_templates",
        ] {
            copy(table, "workspace=?2", w)?;
        }
        for table in ["search_tags", "search_saved", "search_history"] {
            copy(table, "w=?2", w)?;
        }
    } else {
        match scope {
            "board" => {
                copy("boards", "id=?2", id)?;
                for table in ["board_views", "placements", "collection_boards"] {
                    copy(table, "board=?2", id)?;
                }
                // Only visual-only edges may be automatically retired when a
                // board goes away. Independent logical links live on.
                copy(
                    "relationships",
                    "id IN (SELECT edge FROM connectors WHERE board=?2)
                    AND EXISTS(SELECT 1 FROM visual_origins WHERE edge=relationships.id)",
                    id,
                )?;
            }
            "container" => {
                copy("containers", "id=?2", id)?;
                if kind == "collection" {
                    copy("collection_boards", "collection=?2", id)?;
                }
            }
            "item" => {
                copy("items", "id=?2", id)?;
                for table in ["bookmarks", "capture_entries", "asset_refs"] {
                    copy(table, "item=?2", id)?;
                }
                copy("relationships", "source=?2 OR target=?2", id)?;
            }
            "asset" => {
                copy("assets", "id=?2", id)?;
                copy("file_assets", "id=?2", id)?;
                copy("annotation_pages", "asset=?2", id)?;
            }
            _ => return Err(Error::Invalid),
        }
    }
    if all || scope == "item" {
        for table in ["file_cards", "note_documents"] {
            copy(
                table,
                "item IN (SELECT id FROM trash_items WHERE trash=?2)",
                &key,
            )?;
        }
    }
    if all || scope == "asset" {
        copy(
            "annotation_marks",
            "layer IN (SELECT number FROM trash_annotation_pages WHERE trash=?2)",
            &key,
        )?;
    }
    if all || scope == "board" {
        // Detached undo-only connectors have no live endpoints to restore.
        copy(
            "connectors",
            "board IN (SELECT id FROM trash_boards WHERE trash=?2)
          AND EXISTS(SELECT 1 FROM wire_bounds WHERE seq=connectors.seq)",
            &key,
        )?;
    }
    if all || matches!(scope, "item" | "board") {
        copy(
            "visual_origins",
            "edge IN (SELECT id FROM trash_relationships WHERE trash=?2)",
            &key,
        )?;
    }
    for (table, fields) in [("links", "x.tag"), ("fields", "x.name,x.kind,x.value")] {
        tx.execute(
            &format!(
                "INSERT INTO trash_{table}
            SELECT ?1,d.scope,d.id,{fields} FROM search_docs d
            JOIN search_{table} x ON x.seq=d.seq AND x.w=d.w
            WHERE d.w=?2 AND (?3='workspace' OR (d.scope=?3 AND d.id=?4))"
            ),
            params![key, w, scope, id],
        )?;
    }
    Ok(())
}

pub(super) fn clear(tx: &Connection, key: &str) -> Result<()> {
    for table in TABLES {
        tx.prepare_cached(&format!("DELETE FROM trash_{table} WHERE trash=?"))?
            .execute([key])?;
    }
    tx.execute("DELETE FROM trash_entries WHERE id=?", [key])?;
    Ok(())
}
