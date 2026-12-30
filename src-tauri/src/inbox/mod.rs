//! Capture is one idempotent transaction on the existing writer. This isolated
//! extension can move unchanged into the next shared migration after Phase 11.
use crate::{
    bookmarks::parse,
    domain::{ensure, title_ok, valid_id, MAX_RESPONSE},
    error::{Error, Result},
    storage::{bookmarks, notes, Store},
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Capture {
    pub id: String,
    pub workspace: String,
    pub board: Option<String>,
    pub tags: Vec<String>,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub asset: Option<String>,
}

fn installed(db: &Connection) -> Result<bool> {
    Ok(db
        .prepare_cached(
            "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='capture_entries'",
        )?
        .exists([])?)
}
fn bounded(value: Value) -> Result<Value> {
    ensure(value.to_string().len() <= MAX_RESPONSE)?;
    Ok(value)
}

// Only names and opaque IDs cross the capture window boundary. Never expose
// search results, item bodies, source paths or arbitrary table identifiers.
pub fn targets(store: &mut Store, workspace: Option<String>, offset: u32) -> Result<Value> {
    let db = store.search_connection();
    ensure(workspace.as_deref().is_none_or(valid_id))?;
    let last: Option<(String, Option<String>)> = if installed(db)? {
        db.query_row("SELECT workspace,board FROM capture_destination", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()?
    } else {
        None
    };
    let selected = workspace
        .or_else(|| last.as_ref().map(|r| r.0.clone()))
        .or(db
            .query_row(
                "SELECT id FROM workspaces ORDER BY title COLLATE NOCASE,id LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?);
    let previous = last.as_ref().and_then(|v| v.1.clone());
    let list = |sql: &str| -> Result<Vec<Value>> {
        let mut stmt = db.prepare_cached(sql)?;
        let values = params![selected, offset, previous];
        let count = stmt.parameter_count();
        let rows = stmt.query_map(&values[..count], |r| {
            Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?}))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    };
    bounded(json!({
    "selected":selected,
    "last":last.map(|(workspace,board)|json!({"workspace":workspace,"board":board})),
    "workspaces":list("SELECT id,title FROM workspaces ORDER BY id=?1 DESC,title COLLATE NOCASE,id LIMIT 40 OFFSET ?2")?,
    "boards":list("SELECT id,title FROM boards WHERE workspace=?1 ORDER BY id=?3 DESC,title COLLATE NOCASE,id LIMIT 40 OFFSET ?2")?,
    "tags":list("SELECT id,name FROM search_tags WHERE w=?1 ORDER BY name,id LIMIT 40 OFFSET ?2")?
    }))
}

fn validate_text(text: &str) -> Result<()> {
    ensure(
        text.len() <= 65536
            && !text
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\t' | '\n')),
    )
}

fn body(tx: &Connection, w: &str, id: &str, kind: &str, text: &str) -> Result<()> {
    validate_text(text)?;
    ensure(kind != "text" || !text.trim().is_empty())?;
    let structured = kind == "note" || text.len() > 1500;
    let preview = if structured {
        text.chars().take(320).collect::<String>()
    } else {
        text.to_owned()
    };
    if structured {
        let blocks: Vec<_> = text
            .split('\n')
            .map(|line| {
                let mut p = json!({"type":"paragraph","attrs":{"align":"left"}});
                if !line.is_empty() {
                    p["content"] = json!([{"type":"text","text":line}]);
                }
                p
            })
            .collect();
        let (doc, plain) = notes::encode(tx, w, &json!({"type":"doc","content":blocks}), &preview)?;
        tx.execute(
            "INSERT INTO note_documents(item,format_version,document,plain_text) VALUES(?,3,?,?)
 ON CONFLICT(item) DO UPDATE SET document=excluded.document,plain_text=excluded.plain_text",
            params![id, doc, plain],
        )?;
    } else {
        tx.execute("DELETE FROM note_documents WHERE item=?", [id])?;
    }
    tx.execute(
        "UPDATE items SET content=? WHERE workspace=? AND id=?",
        params![preview, w, id],
    )?;
    Ok(())
}

fn place(tx: &Connection, w: &str, board: &str, id: &str, position: usize) -> Result<()> {
    ensure(valid_id(board))?;
    let (x, y, z): (f64, f64, i64) = tx.query_row(
        "SELECT x,y,(SELECT coalesce(max(z),0) FROM placements WHERE board=?2)
 FROM board_views WHERE workspace=?1 AND board=?2",
        params![w, board],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let x = x - 140. + (position % 4) as f64 * 300.;
    let y = y - 90. + (position / 4) as f64 * 200.;
    ensure(x.abs() <= 1e12 && y.abs() <= 1e12 && z < i32::MAX as i64)?;
    tx.execute("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,style,created_at,updated_at,revision)
 VALUES(lower(hex(randomblob(16))),?1,?2,?3,?4,?5,280,180,?6,
 CASE WHEN EXISTS(SELECT 1 FROM note_documents WHERE item=?3) THEN 2 ELSE 1 END,
 CAST(unixepoch('subsec')*1000 AS INTEGER),CAST(unixepoch('subsec')*1000 AS INTEGER),1)",
 params![w,board,id,x,y,z+1])?;
    Ok(())
}

// File card annotations live on the searchable asset, shared across placements.
fn tag(tx: &Connection, w: &str, item: &str, tag: &str, remove: bool) -> Result<()> {
    ensure(valid_id(tag))?;
    let seq: i64 = tx.query_row(
        "SELECT seq FROM search_docs WHERE w=?1 AND (scope,id)=
 (SELECT iif(r.asset IS NULL,'item','asset'),coalesce(r.asset,?2)
 FROM items i LEFT JOIN file_cards c ON c.item=i.id LEFT JOIN asset_refs r ON r.id=c.ref
 WHERE i.id=?2 AND i.workspace=?1)",
        params![w, item],
        |r| r.get(0),
    )?;
    if remove {
        tx.execute(
            "DELETE FROM search_links WHERE w=? AND seq=? AND tag=?",
            params![w, seq, tag],
        )?;
    } else {
        let n: i64 = tx.query_row(
            "SELECT count(*) FROM search_links WHERE w=? AND seq=? AND tag<>?",
            params![w, seq, tag],
            |r| r.get(0),
        )?;
        ensure(n < 32)?;
        tx.execute(
            "INSERT INTO search_links VALUES(?,?,?) ON CONFLICT DO NOTHING",
            params![w, seq, tag],
        )?;
    }
    Ok(())
}

// Before copying a user-selected file, reject stale destinations and tags.
// save() rechecks all invariants in the commit transaction.
pub fn validate_file(store: &mut Store, c: &Capture) -> Result<()> {
    ensure(
        valid_id(&c.workspace)
            && valid_id(&c.id)
            && c.kind == "file"
            && c.asset.is_none()
            && c.body.is_empty()
            && (c.title.is_empty() || title_ok(&c.title))
            && c.tags.len() <= 32,
    )?;
    let db = store.search_connection();
    ensure(
        db.prepare_cached("SELECT 1 FROM workspaces WHERE id=?")?
            .exists([&c.workspace])?,
    )?;
    if let Some(b) = &c.board {
        ensure(
            valid_id(b)
                && db
                    .prepare_cached("SELECT 1 FROM boards WHERE workspace=? AND id=?")?
                    .exists([&c.workspace, b])?,
        )?;
    }
    for t in &c.tags {
        ensure(
            valid_id(t)
                && db
                    .prepare_cached("SELECT 1 FROM search_tags WHERE w=? AND id=?")?
                    .exists([&c.workspace, t])?,
        )?;
    }
    Ok(())
}

pub fn save(store: &mut Store, c: Capture) -> Result<()> {
    let w = &c.workspace;
    let id = &c.id;
    ensure(
        valid_id(w)
            && valid_id(id)
            && c.board.as_deref().is_none_or(valid_id)
            && c.tags.len() <= 32,
    )?;
    ensure(c.asset.is_some() == (c.kind == "file") && c.asset.as_deref().is_none_or(valid_id))?;
    validate_text(&c.body)?;
    ensure(c.title.is_empty() || title_ok(&c.title))?;
    let receipt = Sha256::digest(serde_json::to_vec(&c).map_err(|_| Error::Invalid)?);
    let tx = store
        .search_connection()
        .transaction_with_behavior(TransactionBehavior::Immediate)?;
    if !installed(&tx)? {
        tx.execute_batch(include_str!("inbox.sql"))?;
    }
    if let Some(hash) = tx
        .query_row(
            "SELECT receipt FROM capture_entries WHERE item=?",
            [id],
            |r| r.get::<_, Vec<u8>>(0),
        )
        .optional()?
    {
        return if hash == receipt.as_slice() {
            Ok(())
        } else {
            Err(Error::Conflict)
        };
    }
    let now: i64 = tx.query_row(
        "SELECT CAST(unixepoch('subsec')*1000 AS INTEGER)",
        [],
        |r| r.get(0),
    )?;
    let title = match c.kind.as_str() {
        "file" => {
            ensure(c.body.is_empty())?;
            tx.query_row(
                "SELECT name FROM file_assets WHERE workspace=? AND id=?",
                params![w, c.asset],
                |r| r.get::<_, String>(0),
            )?
        }
        "bookmark" => parse(&c.body)?.host_str().ok_or(Error::Invalid)?.to_owned(),
        "note" | "text" => c.title.clone(),
        _ => return Err(Error::Invalid),
    };
    let title = if c.title.is_empty() {
        title
    } else {
        c.title.clone()
    };
    ensure(title_ok(&title))?;
    tx.execute("INSERT INTO items(id,workspace,title,content,format_version,created_at,updated_at,revision) VALUES(?1,?2,?3,'',1,?4,?4,1)",params![id,w,title,now])?;
    match c.kind.as_str() {
        "bookmark" => {
            let url = parse(&c.body)?;
            tx.execute("INSERT INTO bookmarks(item,workspace,original,normalized,domain,title,custom_title,created)
 VALUES(?,?,?,?,?,'',nullif(?,''),?)",params![id,w,c.body,url.as_str(),url.host_str(),c.title,now])?;
            bookmarks::project(&tx, w, id)?;
        }
        "file" => {
            tx.execute(
                "INSERT INTO asset_refs VALUES(lower(hex(randomblob(16))),?1,?2,?3,?4,?4,1)",
                params![w, id, c.asset, now],
            )?;
            tx.execute(
                "INSERT INTO file_cards SELECT item,id FROM asset_refs WHERE item=? AND asset=?",
                params![id, c.asset],
            )?;
        }
        _ => body(&tx, w, id, &c.kind, &c.body)?,
    }
    for t in c.tags {
        tag(&tx, w, id, &t, false)?;
    }
    if let Some(b) = &c.board {
        place(&tx, w, b, id, 0)?;
    }
    tx.execute(
        "INSERT INTO capture_entries(workspace,item,kind,state,receipt) VALUES(?,?,?,?,?)",
        params![
            w,
            id,
            c.kind,
            if c.board.is_some() { "filed" } else { "inbox" },
            receipt.as_slice()
        ],
    )?;
    tx.execute("INSERT INTO capture_destination VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET workspace=excluded.workspace,board=excluded.board",params![w,c.board])?;
    tx.commit()?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Count,
    List {
        state: String,
        kind: Option<String>,
        term: String,
        offset: u32,
        tag: Option<String>,
    },
    Detail {
        id: String,
    },
    Edit {
        id: String,
        revision: i64,
        title: String,
        body: String,
    },
    File {
        items: Vec<String>,
        board: String,
    },
    Archive {
        items: Vec<String>,
        restore: bool,
    },
    Tag {
        items: Vec<String>,
        tag: String,
        remove: bool,
    },
}
impl Request {
    pub fn writes(&self) -> bool {
        !matches!(self, Self::Count | Self::List { .. } | Self::Detail { .. })
    }
}

fn count(db: &Connection, w: &str) -> Result<i64> {
    if !installed(db)? {
        return Ok(0);
    }
    Ok(db.query_row(
        "SELECT count(*) FROM capture_entries WHERE workspace=? AND state='inbox'",
        [w],
        |r| r.get(0),
    )?)
}
fn edit(db: &Connection, w: &str, id: &str, rev: i64, title: &str, text: &str) -> Result<()> {
    ensure(valid_id(id) && title_ok(title))?;
    let kind:String=db.query_row("SELECT kind FROM capture_entries WHERE workspace=? AND item=? AND state='inbox' AND NOT EXISTS(SELECT 1 FROM placements WHERE item=?)",params![w,id,id],|r|r.get(0))?;
    if kind == "bookmark" {
        let url = parse(text)?;
        if db.execute("UPDATE bookmarks SET custom_title=?1,original=?2,normalized=?3,domain=?4,revision=revision+1,
 metadata=CASE WHEN normalized=?3 THEN metadata END,image=CASE WHEN normalized=?3 THEN image END,
 icon=CASE WHEN normalized=?3 THEN icon END,status=CASE WHEN normalized=?3 THEN status ELSE 'offline' END,
 attempted=CASE WHEN normalized=?3 THEN attempted END,fetched=CASE WHEN normalized=?3 THEN fetched END
 WHERE item=?5 AND workspace=?6 AND revision=?7",params![title,text,url.as_str(),url.host_str(),id,w,rev])?!=1{return Err(Error::Conflict)}
        bookmarks::project(db, w, id)?;
    } else {
        if db.execute("UPDATE items SET title=?,updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER),revision=revision+1 WHERE workspace=? AND id=? AND revision=?",params![title,w,id,rev])?!=1{return Err(Error::Conflict)}
        if kind == "file" {
            ensure(text.is_empty())?;
        } else {
            body(db, w, id, &kind, text)?;
        }
    }
    Ok(())
}
fn batch(
    tx: &Connection,
    w: &str,
    items: Vec<String>,
    apply: impl Fn(&str, usize) -> Result<()>,
) -> Result<()> {
    ensure((1..=100).contains(&items.len()))?;
    for (i, id) in items.iter().enumerate() {
        ensure(
            valid_id(id)
                && tx
                    .prepare_cached("SELECT 1 FROM capture_entries WHERE workspace=? AND item=?")?
                    .exists([w, id])?,
        )?;
        apply(id, i)?;
    }
    Ok(())
}

pub fn request(store: &mut Store, w: &str, request: Request) -> Result<Value> {
    ensure(valid_id(w))?;
    let db = store.search_connection();
    if matches!(request, Request::Count) {
        return Ok(json!(count(db, w)?));
    }
    let mode = if request.writes() {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    };
    let tx = db.transaction_with_behavior(mode)?;
    let result = match request {
        Request::List {
            state,
            kind,
            term,
            offset,
            tag,
        } => {
            ensure(
                matches!(state.as_str(), "inbox" | "filed" | "archived")
                    && term.len() <= 256
                    && tag.as_deref().is_none_or(valid_id),
            )?;
            ensure(
                kind.as_deref()
                    .is_none_or(|k| matches!(k, "note" | "file" | "text" | "bookmark")),
            )?;
            let mut rows = vec![];
            if installed(&tx)? {
                let mut query=tx.prepare_cached(
 "SELECT c.item,c.kind,i.title,substr(coalesce(b.original,n.plain_text,i.content),1,160),
 i.created_at,r.asset,EXISTS(SELECT 1 FROM placements WHERE item=c.item),
 (SELECT json_group_array(tag) FROM search_links WHERE w=c.workspace AND seq=d.seq)
 FROM capture_entries c JOIN items i ON i.id=c.item
 LEFT JOIN bookmarks b ON b.item=c.item LEFT JOIN note_documents n ON n.item=c.item
 LEFT JOIN file_cards f ON f.item=c.item LEFT JOIN asset_refs r ON r.id=f.ref
 JOIN search_docs d ON d.id=coalesce(r.asset,c.item) AND d.scope=iif(r.asset IS NULL,'item','asset')
 WHERE c.workspace=?1 AND c.state=?2 AND (?3 IS NULL OR c.kind=?3)
 AND (?4='' OR instr(lower(i.title),lower(?4)) OR instr(lower(d.body),lower(?4)))
 AND (?5 IS NULL OR EXISTS(SELECT 1 FROM search_links WHERE w=?1 AND seq=d.seq AND tag=?5))
 ORDER BY c.seq DESC LIMIT 21 OFFSET ?6")?;
                let mut records = query.query(params![w, state, kind, term, tag, offset])?;
                while let Some(r) = records.next()? {
                    let text = |i| r.get::<_, String>(i);
                    let tags: Vec<String> =
                        serde_json::from_str(&text(7)?).map_err(|_| Error::Damaged)?;
                    rows.push(json!({"id":text(0)?,"kind":text(1)?,"title":text(2)?,"snippet":text(3)?,"created":r.get::<_,i64>(4)?,"asset":r.get::<_,Option<String>>(5)?,"placed":r.get::<_,bool>(6)?,"tags":tags}));
                }
            }
            let more = rows.len() > 20;
            rows.truncate(20);
            json!({"rows":rows,"more":more,"count":count(&tx,w)?})
        }
        Request::Detail { id } => {
            ensure(valid_id(&id))?;
            tx.query_row("SELECT i.title,coalesce(b.original,n.plain_text,i.content),coalesce(b.revision,i.revision),
 c.state!='inbox' OR EXISTS(SELECT 1 FROM placements WHERE item=c.item)
 FROM capture_entries c JOIN items i ON i.id=c.item LEFT JOIN bookmarks b ON b.item=i.id
 LEFT JOIN note_documents n ON n.item=i.id WHERE c.workspace=? AND c.item=?",params![w,id],
 |r|Ok(json!({"title":r.get::<_,String>(0)?,"body":r.get::<_,String>(1)?,"revision":r.get::<_,i64>(2)?,"readonly":r.get::<_,bool>(3)?})))?
        }
        Request::Edit {
            id,
            revision,
            title,
            body,
        } => {
            edit(&tx, w, &id, revision, &title, &body)?;
            Value::Null
        }
        Request::Archive { items, restore } => {
            let (to, from) = if restore {
                ("inbox", "archived")
            } else {
                ("archived", "inbox")
            };
            batch(&tx, w, items, |id, _| {
                ensure(tx.execute("UPDATE capture_entries SET state=? WHERE workspace=? AND item=? AND state=?",params![to,w,id,from])?==1)
            })?;
            Value::Null
        }
        Request::File { items, board } => {
            batch(&tx, w, items, |id, i| {
                ensure(tx.execute("UPDATE capture_entries SET state='filed' WHERE workspace=? AND item=? AND state='inbox'",params![w,id])?==1)?;
                place(&tx, w, &board, id, i)
            })?;
            Value::Null
        }
        Request::Tag {
            items,
            tag: t,
            remove,
        } => {
            batch(&tx, w, items, |id, _| tag(&tx, w, id, &t, remove))?;
            Value::Null
        }
        Request::Count => unreachable!(),
    };
    tx.commit()?;
    bounded(result)
}
