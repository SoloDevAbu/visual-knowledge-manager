use super::{api::key, *};
use crate::storage::{
    advanced::{self, Art},
    annotations::Mark,
    edits::Edit,
};
use std::collections::HashSet;

fn mapped(db: &Connection, id: &str) -> Result<String> {
    ensure(valid_id(id))?;
    db.prepare_cached(
        "INSERT INTO history_slots VALUES(?,lower(hex(randomblob(16))))
        ON CONFLICT(old) DO NOTHING",
    )?
    .execute([id])?;
    Ok(db
        .prepare_cached("SELECT fresh FROM history_slots WHERE old=?")?
        .query_row([id], |r| r.get(0))?)
}

// Keep large recovery maps in the writer's temporary database. Unplaced,
// unrelated items are never traversed.
fn map_items(db: &Connection, w: &str) -> Result<()> {
    db.execute_batch(
        "CREATE TEMP TABLE history_items(old TEXT PRIMARY KEY,fresh TEXT NOT NULL) WITHOUT ROWID;
       CREATE TEMP TABLE history_slots(old TEXT PRIMARY KEY,fresh TEXT NOT NULL) WITHOUT ROWID;
       INSERT INTO history_items SELECT json_extract(body,'$[0]'),lower(hex(randomblob(16)))
         FROM history_stage WHERE body IS NOT NULL GROUP BY 1;",
    )?;
    let mut stmt = db.prepare("SELECT old,fresh FROM history_items")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        item::duplicate(db, w, &r.get::<_, String>(0)?, &r.get::<_, String>(1)?)?;
    }
    Ok(())
}
fn copy_edges(db: &Connection, w: &str, source: &str, board: &str) -> Result<()> {
    // Logical relationships have workspace scope and follow the current items.
    // Reconnect only endpoints that are present in the recovered layout.
    db.execute(
        "INSERT INTO relationships
        SELECT lower(hex(randomblob(16))),?1,a.fresh,b.fresh,unixepoch()*1000,unixepoch()*1000,1
        FROM history_items a CROSS JOIN relationships r ON r.source=a.old
        JOIN history_items b ON b.old=r.target WHERE r.workspace=?1",
        [w],
    )?;
    db.execute("INSERT INTO connectors(id,board,edge,a,b,style,revision)
        SELECT lower(hex(randomblob(16))),?1,r.id,a.id,b.id,c.style,1
        FROM history_slots s CROSS JOIN connectors c ON c.a=s.old
        JOIN history_slots t ON c.b=t.old
        JOIN placements a ON a.id=s.fresh AND a.board=?1 JOIN placements b ON b.id=t.fresh AND b.board=?1
        JOIN relationships r ON r.source=a.item AND r.target=b.item
        WHERE c.board=?2",params![board,source])?;
    db.execute_batch("DROP TABLE temp.history_items; DROP TABLE temp.history_slots;")?;
    Ok(())
}

#[derive(Deserialize)]
struct Geometry(
    String,
    f64,
    f64,
    f64,
    f64,
    i32,
    i64,
    i64,
    u8,
    u8,
    Option<String>,
    Option<String>,
);
pub(super) fn board(db: &Connection, w: &str, source: &str, new: Option<&str>) -> Result<()> {
    let board = new.unwrap_or(source);
    let mut roots = HashSet::new();
    if new.is_some() {
        map_items(db, w)?;
    } else {
        let mut stmt = db.prepare(
            "SELECT DISTINCT p.cluster FROM history_stage s CROSS JOIN placements p ON p.id=s.slot
              WHERE p.board=? AND p.cluster IS NOT NULL",
        )?;
        for value in stmt.query_map([board], |r| r.get::<_, String>(0))? {
            roots.insert(value?);
        }
        db.execute_batch("ALTER TABLE temp.history_stage ADD COLUMN live INTEGER;")?;
        db.execute("UPDATE history_stage SET live=(SELECT revision FROM placements WHERE id=slot AND board=?)",[board])?;
        db.execute(
            "DELETE FROM placements WHERE board=? AND id IN (SELECT slot FROM history_stage)",
            [board],
        )?;
    }
    let mut stmt = db.prepare(if new.is_some() {
        "SELECT slot,body,0 FROM history_stage WHERE body IS NOT NULL"
    } else {
        "SELECT slot,body,coalesce(live,0) FROM history_stage WHERE body IS NOT NULL"
    })?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let mut id: String = row.get(0)?;
        let raw: String = row.get(1)?;
        let live: i64 = row.get(2)?;
        let Geometry(
            mut item,
            x,
            y,
            width,
            height,
            z,
            created,
            revision,
            style,
            color,
            mut cluster,
            art,
        ) = serde_json::from_str(&raw).map_err(|_| Error::Damaged)?;
        let mut art: Art =
            serde_json::from_str(art.as_deref().unwrap_or("{}")).map_err(|_| Error::Damaged)?;
        if new.is_some() {
            id = mapped(db, &id)?;
            item = db
                .prepare_cached("SELECT fresh FROM history_items WHERE old=?")?
                .query_row([item], |r| r.get(0))?;
            if let Some(token) = &mut cluster {
                *token = mapped(db, token)?;
            }
            if let Some(org) = &mut art.org {
                for token in org.path.iter_mut().chain(org.inner.iter_mut()) {
                    *token = mapped(db, token)?;
                }
            }
        }
        // Independently recheck geometry, vector data and hierarchy before commit.
        let edit = Edit {
            id,
            item,
            x,
            y,
            width,
            height,
            z,
            style,
            color,
            cluster,
            vector: art.vector,
            org: art.org,
            revision: 0,
            stationary: false,
            copy_of: None,
            whole_group: None,
            remove: false,
            card: None,
            restore: None,
            item_revision: None,
        };
        edit.validate()?;
        advanced::validate(&edit)?;
        if let Some(cluster) = &edit.cluster {
            roots.insert(cluster.clone());
        }
        let body = if edit.vector.is_some() || edit.org.is_some() {
            Some(
                serde_json::to_string(&Art {
                    vector: edit.vector,
                    org: edit.org,
                })
                .map_err(|_| Error::Damaged)?,
            )
        } else {
            None
        };
        ensure(valid_revision(revision) && valid_revision(live))?;
        let next = if new.is_some() {
            1
        } else {
            live.max(revision) + 1
        };
        db.prepare_cached(
            "INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,
             created_at,updated_at,revision,style,color,cluster,art)
             VALUES(?,?,?,?,?,?,?,?,?,?,unixepoch()*1000,?,?,?,?,?)",
        )?
        .execute(params![
            edit.id,
            w,
            board,
            edit.item,
            x,
            y,
            width,
            height,
            z,
            created,
            next,
            style,
            color,
            edit.cluster,
            body
        ])?;
    }
    advanced::check(db, board, roots)?;
    if new.is_some() {
        copy_edges(db, w, source, board)?;
    } else {
        db.execute("UPDATE boards SET revision=revision+1,updated_at=unixepoch()*1000 WHERE workspace=? AND id=?",[w,board])?;
    }
    Ok(())
}

pub(super) fn annotations(db: &Connection, w: &str, layer: i64, new: Option<&str>) -> Result<()> {
    if new.is_none() {
        db.execute(
            "DELETE FROM annotation_marks WHERE layer=? AND id IN (SELECT slot FROM history_stage)",
            [layer],
        )?;
    }
    let mut stmt = db.prepare("SELECT slot,body FROM history_stage WHERE body IS NOT NULL")?;
    let mut rows = stmt.query([])?;
    let mut z = 0;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let raw: String = row.get(1)?;
        ensure(valid_id(&id) && raw.len() <= 65536)?;
        let mark: Mark = serde_json::from_str(&raw).map_err(|_| Error::Damaged)?;
        mark.check()?;
        if let Some(board) = new {
            // The original file and its active annotation layer are untouched.
            // Keep the same logical page coordinates on a new drawing board.
            let value: Value = serde_json::from_str(&raw).map_err(|_| Error::Damaged)?;
            let text = value["text"].as_str().ok_or(Error::Damaged)?;
            let item = key(db)?;
            let title = value["vector"]["kind"].as_str().ok_or(Error::Damaged)?;
            db.prepare_cached(
                "INSERT INTO items VALUES(?,?,?,1,?,unixepoch()*1000,unixepoch()*1000,1)",
            )?
            .execute(params![item, w, title, text])?;
            let rect = &value["rect"];
            let n = |name: &str| rect[name].as_f64().ok_or(Error::Damaged);
            z += 1;
            db.prepare_cached("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,
                    created_at,updated_at,revision,style,art)
                VALUES(lower(hex(randomblob(16))),?,?,?,?,?,?,?,?,unixepoch()*1000,unixepoch()*1000,1,1,?)")?
                .execute(params![w,board,item,n("x")?,n("y")?,n("width")?.max(1.),n("height")?.max(1.),z,json!({"vector":value["vector"]}).to_string()])?;
        } else {
            db.prepare_cached("INSERT INTO annotation_marks VALUES(?,?,?)")?
                .execute(params![layer, id, raw])?;
        }
    }
    if let Some(board) = new {
        db.execute(
            "UPDATE board_views SET x=500,y=500,zoom=0.45 WHERE board=?",
            [board],
        )?;
    } else {
        ensure(db.query_row(
            "SELECT count(*)<=2500 AND coalesce(sum(length(CAST(mark AS BLOB))),0)<=4194304
              FROM annotation_marks WHERE layer=?",
            [layer],
            |r| r.get::<_, bool>(0),
        )?)?;
        db.execute(
            "UPDATE annotation_pages SET revision=revision+1 WHERE number=? AND workspace=?",
            params![layer, w],
        )?;
    }
    Ok(())
}
