use super::*;
use std::fmt::Write;

pub(super) fn key(db: &Connection) -> Result<String> {
    Ok(db
        .prepare_cached("SELECT lower(hex(randomblob(16)))")?
        .query_row([], |r| r.get(0))?)
}

#[derive(Clone, Copy)]
enum Target<'a> {
    Board(&'a str),
    Item(&'a str),
    Page(i64),
}

fn resolve<'a>(db: &Connection, w: &str, target: &'a str) -> Result<Target<'a>> {
    if let Some(board) = target.strip_prefix("board:") {
        ensure(valid_id(board))?;
        db.query_row(
            "SELECT 1 FROM boards WHERE workspace=? AND id=?",
            [w, board],
            |_| Ok(()),
        )?;
        return Ok(Target::Board(board));
    }
    if let Some(item) = target.strip_prefix("item:") {
        ensure(valid_id(item))?;
        db.query_row(
            "SELECT 1 FROM items WHERE workspace=? AND id=?",
            [w, item],
            |_| Ok(()),
        )?;
        return Ok(Target::Item(item));
    }
    let mut parts = target.split(':');
    let (Some("page"), Some(asset), Some(digest), Some(page), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return Err(Error::Invalid);
    };
    ensure(valid_id(asset) && digest.len() == 64 && digest.bytes().all(|c| c.is_ascii_hexdigit()))?;
    let number:i64=db.query_row(
        "SELECT p.number FROM annotation_pages p JOIN file_assets f ON f.id=p.asset AND f.workspace=p.workspace
         WHERE p.workspace=? AND p.asset=? AND p.digest=? AND p.digest=f.hash AND CAST(p.page AS TEXT)=?",
        [w,asset,digest,page],|r|r.get(0))?;
    Ok(Target::Page(number))
}

// Restrict the union to one workspace before matching, then return 20 labels.
// IDs come from live tables, never from text supplied in a checkpoint.
fn targets(db: &Connection, w: &str, filter: &str, offset: u32) -> Result<Value> {
    ensure(filter.len() <= 256)?;
    let mut stmt=db.prepare(
        "WITH candidates(target,kind,title) AS (
           SELECT 'board:'||id,'board',title FROM boards WHERE workspace=?1
           UNION ALL SELECT 'item:'||id,'item',title FROM items WHERE workspace=?1
           UNION ALL SELECT 'page:'||p.asset||':'||p.digest||':'||p.page, 'page',
             f.name||CASE WHEN p.page>0 THEN ' · Page '||p.page ELSE ' · Markup' END
           FROM annotation_pages p JOIN file_assets f ON f.id=p.asset AND f.workspace=p.workspace
           WHERE p.workspace=?1 AND p.digest=f.hash)
        SELECT target,kind,title FROM candidates c
        WHERE ?2='' OR instr(lower(title),lower(?2))
        ORDER BY (SELECT max(id) FROM history_versions h WHERE workspace=?1 AND h.target=c.target) DESC,
            title COLLATE NOCASE,target LIMIT 21 OFFSET ?3")?;
    let rows=stmt.query_map(params![w,filter,offset], |r|Ok(json!({
        "target":r.get::<_,String>(0)?, "kind":r.get::<_,String>(1)?, "title":r.get::<_,String>(2)?
    })))?;
    page(rows)
}
fn page(rows: impl Iterator<Item = rusqlite::Result<Value>>) -> Result<Value> {
    let mut values = rows.collect::<rusqlite::Result<Vec<Value>>>()?;
    let more = values.len() > 20;
    values.truncate(20);
    Ok(json!({"rows":values,"more":more}))
}
fn list(db: &Connection, w: &str, target: &str, offset: u32) -> Result<Value> {
    resolve(db, w, target)?;
    let mut stmt = db.prepare(
        "SELECT id,time,name,summary FROM history_versions
         WHERE workspace=? AND target=? ORDER BY id DESC LIMIT 21 OFFSET ?",
    )?;
    let rows = stmt.query_map(params![w, target, offset], |r| {
        Ok(json!({
            "id":r.get::<_,i64>(0)?, "time":r.get::<_,i64>(1)?,
            "name":r.get::<_,String>(2)?, "summary":r.get::<_,String>(3)?
        }))
    })?;
    page(rows)
}

fn checkpoint(db: &Connection, w: &str, target: &str, entity: Target, name: &str) -> Result<()> {
    ensure(title_ok(name))?;
    let summary = match entity {
        Target::Board(_) => "Board layout and drawings",
        Target::Page(_) => "Page annotations",
        Target::Item(_) => "Item content",
    };
    db.execute(
        "INSERT INTO history_versions(workspace,target,name,summary) VALUES(?,?,?,?)",
        params![w, target, name, summary],
    )?;
    if let Target::Item(id) = entity {
        db.execute("INSERT INTO history_parts SELECT ?1,'',body FROM history_content WHERE workspace=?2 AND id=?3",
            params![db.last_insert_rowid(),w,id])?;
    }
    Ok(())
}

// For each changed slot the earliest before-image at or after the checkpoint
// is authoritative. Group keys only, so pressure and document data need not
// be copied into the sorting b-tree.
const DELTAS: &str = "WITH first(slot,v) AS (
    SELECT p.slot,min(h.id) FROM history_versions h JOIN history_parts p ON p.version=h.id
    WHERE h.workspace=?1 AND h.target=?2 AND h.id>=?3 GROUP BY p.slot)
 SELECT f.slot,p.body FROM first f JOIN history_parts p ON p.version=f.v AND p.slot=f.slot";
fn rows(entity: Target, include_unchanged: bool) -> String {
    let live = match entity {
        Target::Board(_) => "SELECT id,body FROM history_geometry WHERE workspace=?1 AND board=?4",
        Target::Page(_) => "SELECT id,mark FROM annotation_marks WHERE layer=?4",
        Target::Item(_) => unreachable!(),
    };
    if include_unchanged {
        format!("{DELTAS} UNION ALL {live} AND id NOT IN (SELECT slot FROM first)")
    } else {
        DELTAS.into()
    }
}

fn preview(db: &Connection, w: &str, target: &str, entity: Target, id: i64) -> Result<Value> {
    let (heading, key) = match entity {
        Target::Board(board) => (
            "Board layout · shared item content follows its own history",
            rusqlite::types::Value::Text(board.into()),
        ),
        Target::Page(layer) => ("Page annotations", rusqlite::types::Value::Integer(layer)),
        Target::Item(_) => return item::preview(db, id),
    };
    let sql = format!(
        "SELECT slot,body FROM ({}) WHERE body IS NOT NULL LIMIT 101",
        rows(entity, true)
    );
    let mut stmt = db.prepare(&sql)?;
    let mut results = stmt.query(params![w, target, id, key])?;
    let mut text = heading.to_string();
    let mut count = 0;
    while let Some(row) = results.next()? {
        if count == 100 {
            text.push_str("\n… Showing the first 100 elements.");
            break;
        }
        let bytes: String = row.get(1)?;
        let b: Value = serde_json::from_str(&bytes).map_err(|_| Error::Damaged)?;
        let (kind, x, y, label) = match entity {
            Target::Board(_) => {
                let art: Value = serde_json::from_str(b[11].as_str().unwrap_or("{}"))
                    .map_err(|_| Error::Damaged)?;
                let kind = art["vector"]["kind"]
                    .as_str()
                    .or_else(|| art["org"]["kind"].as_str())
                    .unwrap_or("card");
                let title = db
                    .prepare_cached("SELECT title FROM items WHERE workspace=? AND id=?")?
                    .query_row(params![w, b[0].as_str()], |r| r.get::<_, String>(0))
                    .optional()?
                    .unwrap_or_else(|| "Unavailable".into());
                (kind.to_owned(), &b[1], &b[2], title)
            }
            _ => (
                b["vector"]["kind"].as_str().unwrap_or("mark").into(),
                &b["rect"]["x"],
                &b["rect"]["y"],
                b["text"].as_str().unwrap_or("").to_owned(),
            ),
        };
        let _ = write!(
            text,
            "\n{kind} ({x}, {y})  {}",
            label.chars().take(116).collect::<String>()
        );
        count += 1;
    }
    if count == 0 {
        text.push_str("\nNo elements.")
    }
    Ok(json!({"text":text}))
}

fn recover(
    db: &Connection,
    w: &str,
    target: &str,
    entity: Target,
    id: i64,
    copy: bool,
) -> Result<Value> {
    // Materialize before adding the recovery checkpoint, which may age out
    // the oldest retained group. Temporary tables are private to the writer.
    let staged = match entity {
        Target::Item(_) => Some(item::read(db, id)?),
        _ => {
            db.execute_batch(
                "CREATE TEMP TABLE history_stage(slot TEXT PRIMARY KEY,body TEXT) WITHOUT ROWID",
            )?;
            let sql = format!("INSERT INTO history_stage {}", rows(entity, copy));
            let mut stmt = db.prepare(&sql)?;
            let count = match (entity, copy) {
                (Target::Board(board), true) => stmt.execute(params![w, target, id, board])?,
                (Target::Page(layer), true) => stmt.execute(params![w, target, id, layer])?,
                _ => stmt.execute(params![w, target, id])?,
            };
            ensure(count <= 100_000)?;
            None
        }
    };
    if !copy {
        checkpoint(db, w, target, entity, "Before restore")?;
    }
    let skip = copy || staged.is_some();
    db.execute(
        "INSERT INTO history_pause VALUES(?)",
        [if skip { 1 } else { 2 }],
    )?;
    let new = if copy {
        let board = key(db)?;
        db.execute(
            "INSERT INTO boards(id,workspace,title,created_at,updated_at,revision)
            VALUES(?1,?2,'Recovered copy',unixepoch()*1000,unixepoch()*1000,1)",
            params![board, w],
        )?;
        Some(board)
    } else {
        None
    };
    match entity {
        Target::Item(item) => {
            item::apply(db, w, item, staged.ok_or(Error::Damaged)?, new.as_deref())?
        }
        Target::Board(board) => canvas::board(db, w, board, new.as_deref())?,
        Target::Page(layer) => canvas::annotations(db, w, layer, new.as_deref())?,
    }
    if !matches!(entity, Target::Item(_)) {
        db.execute_batch("DROP TABLE temp.history_stage")?;
    }
    db.execute("DELETE FROM history_pause", [])?;
    Ok(if let Some(board) = new {
        json!({"board":board})
    } else {
        json!({})
    })
}

pub(super) fn run(db: &Connection, w: &str, request: Request) -> Result<Value> {
    let previewing = matches!(request, Request::Preview { .. });
    let copy = matches!(request, Request::Copy { .. });
    match request {
        Request::Targets { filter, offset } => targets(db, w, &filter, offset),
        Request::List { target, offset } => list(db, w, &target, offset),
        Request::Save { target, name } => {
            checkpoint(db, w, &target, resolve(db, w, &target)?, &name)?;
            Ok(Value::Null)
        }
        Request::Preview { id } | Request::Restore { id } | Request::Copy { id } => {
            ensure(valid_revision(id) && id > 0)?;
            let target: String = db.query_row(
                "SELECT target FROM history_versions WHERE workspace=? AND id=?",
                params![w, id],
                |r| r.get(0),
            )?;
            let entity = resolve(db, w, &target)?;
            if previewing {
                preview(db, w, &target, entity, id)
            } else {
                recover(db, w, &target, entity, id, copy)
            }
        }
    }
}
