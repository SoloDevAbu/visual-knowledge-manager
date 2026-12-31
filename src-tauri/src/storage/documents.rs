//! One import record and its missing ancestors commit together. There is
//! never an open transaction while files are read or the user is deciding.
use super::{
    assets, bookmarks,
    canvas::BoardRef,
    edits::{Card, Edit},
    Store,
};
use crate::{
    domain::{ensure, title_ok, valid_id, valid_revision},
    error::{Error, Result},
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Name {
    id: String,
    title: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Probe {
    title: String,
    url: Option<String>,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Destination {
    Existing { board: String },
    Tree { folders: Vec<Name>, board: Name },
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Content {
    Note { document: Value, text: String },
    Bookmark { url: String },
    File { asset: String },
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    List {
        board: Option<String>,
        parent: Option<String>,
        after: String,
    },
    Read {
        id: String,
        revision: i64,
    },
    Probe {
        entries: Vec<Probe>,
    },
    Add {
        destination: Destination,
        entry: Name,
        index: usize,
        content: Content,
    },
}
impl Request {
    pub fn writes(&self) -> bool {
        matches!(self, Self::Add { .. })
    }
}

fn destination(db: &Connection, w: &str, target: Destination, now: i64) -> Result<String> {
    let (folders, board) = match target {
        Destination::Existing { board } => {
            ensure(
                valid_id(&board)
                    && db
                        .prepare_cached("SELECT 1 FROM boards WHERE workspace=? AND id=?")?
                        .exists([w, &board])?,
            )?;
            return Ok(board);
        }
        Destination::Tree { folders, board } => (folders, board),
    };
    ensure(folders.len() <= 32 && title_ok(&board.title) && valid_id(&board.id))?;
    let mut parent: Option<String> = None;
    for folder in folders {
        ensure(title_ok(&folder.title) && valid_id(&folder.id))?;
        db.prepare_cached("INSERT INTO containers(id,workspace,kind,parent,title,icon,color,position,created_at,updated_at,revision)
      SELECT ?1,?2,'folder',?3,?4,0,0,coalesce(max(position),0)+1,?5,?5,1 FROM containers WHERE workspace=?2 AND parent IS ?3
      ON CONFLICT(id) DO NOTHING")?.execute(params![folder.id,w,parent,folder.title,now])?;
        ensure(db.prepare_cached("SELECT 1 FROM containers WHERE id=? AND workspace=? AND kind='folder' AND parent IS ? AND title=?")?.exists(params![folder.id,w,parent,folder.title])?)?;
        parent = Some(folder.id);
    }
    db.prepare_cached("INSERT INTO boards(id,workspace,parent,title,created_at,updated_at,revision) VALUES(?1,?2,?3,?4,?5,?5,1) ON CONFLICT(id) DO NOTHING")?.execute(params![board.id,w,parent,board.title,now])?;
    ensure(
        db.prepare_cached(
            "SELECT 1 FROM boards WHERE id=? AND workspace=? AND parent IS ? AND title=?",
        )?
        .exists(params![board.id, w, parent, board.title])?,
    )?;
    Ok(board.id)
}

fn add(
    db: &Connection,
    w: &str,
    board: String,
    entry: Name,
    index: usize,
    content: Content,
    now: i64,
) -> Result<Value> {
    let Name { id, title } = entry;
    ensure(valid_id(&id) && title_ok(&title) && index < 50000)?;
    let (x,y,z):(f64,f64,i32)=db.prepare_cached("SELECT x,y,coalesce((SELECT max(z) FROM placements WHERE board=?1),0)+1 FROM board_views WHERE board=?1 AND workspace=?2")?.query_row(params![board,w],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    let mut card = Card {
        title,
        text: String::new(),
        file: None,
        document: None,
        bookmark: None,
        revision: 0,
        rich: false,
    };
    let card = match content {
        Content::Note { document, text } => {
            card.text = text;
            card.document = Some(document);
            card.rich = true;
            Some(card)
        }
        Content::File { asset } => {
            card.file = Some(assets::source(db, w, &asset)?.asset.badge);
            Some(card)
        }
        Content::Bookmark { url } => {
            bookmarks::save(
                db,
                w,
                &id,
                0,
                bookmarks::Form {
                    url,
                    title: card.title,
                    description: String::new(),
                    favorite: false,
                    independent: true,
                },
            )?;
            None
        }
    };
    let edit = Edit {
        id: db.query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))?,
        item: id,
        x: x - 128. + (index % 6) as f64 * 280.,
        y: y - 84. + (index / 6) as f64 * 192.,
        z,
        width: 256.,
        height: 168.,
        style: if card.as_ref().is_some_and(|c| c.rich) {
            2
        } else {
            1
        },
        card,
        color: 0,
        revision: 0,
        cluster: None,
        stationary: false,
        copy_of: None,
        whole_group: None,
        remove: false,
        restore: None,
        item_revision: None,
        vector: None,
        org: None,
    };
    edit.validate()?;
    edit.write(
        db,
        &BoardRef {
            workspace: w.to_owned(),
            board: board.clone(),
        },
        now,
    )?;
    Ok(json!({"board":board,"id":edit.item}))
}

impl Store {
    pub fn documents(&mut self, w: &str, request: Request) -> Result<Value> {
        ensure(valid_id(w))?;
        match request {
            Request::Add {
                destination: target,
                entry,
                index,
                content,
            } => {
                let tx = self
                    .0
                    .transaction_with_behavior(TransactionBehavior::Immediate)?;
                let now = tx.query_row(
                    "SELECT CAST(unixepoch('subsec')*1000 AS INTEGER)",
                    [],
                    |r| r.get(0),
                )?;
                let board = destination(&tx, w, target, now)?;
                let result = add(&tx, w, board, entry, index, content, now)?;
                tx.commit()?;
                Ok(result)
            }
            Request::Probe { entries } => {
                ensure((1..=100).contains(&entries.len()))?;
                let mut output = Vec::new();
                for e in entries {
                    ensure(title_ok(&e.title))?;
                    let existing: Option<String> = if let Some(url) = e.url {
                        let normalized = crate::bookmarks::parse(&url)?;
                        self.0.prepare_cached("SELECT item FROM bookmarks WHERE workspace=? AND normalized=? ORDER BY item LIMIT 1")?.query_row([w,normalized.as_str()],|r|r.get(0)).optional()?
                    } else {
                        self.0.prepare_cached("SELECT id FROM items WHERE workspace=? AND title=? COLLATE NOCASE AND (EXISTS(SELECT 1 FROM note_documents d WHERE d.item=items.id) OR EXISTS(SELECT 1 FROM placements p WHERE p.item=items.id AND p.style=2)) ORDER BY id LIMIT 1")?.query_row([w,&e.title],|r|r.get(0)).optional()?
                    };
                    output.push(existing);
                }
                Ok(json!(output))
            }
            Request::Read { id, revision } => {
                ensure(valid_id(&id) && valid_revision(revision))?;
                let (title, text, version, doc):(String,String,i64,Option<String>)=self.0.prepare_cached(
      "SELECT i.title,i.content,i.revision,d.document FROM items i LEFT JOIN note_documents d ON d.item=i.id
      WHERE i.workspace=? AND i.id=? AND (d.item IS NOT NULL OR EXISTS(SELECT 1 FROM placements p WHERE p.item=i.id AND p.style=2))"
    )?.query_row([w,&id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
                if revision != version {
                    return Err(Error::Conflict);
                }
                let mut result = json!({"title":title,"text":text,"revision":version});
                if let Some(raw) = doc {
                    let doc = serde_json::from_str(&raw).map_err(|_| Error::Damaged)?;
                    super::notes::encode(&self.0, w, &doc, &text).map_err(|_| Error::Damaged)?;
                    result["document"] = doc;
                    result["rich"] = json!(true);
                }
                Ok(result)
            }
            Request::List {
                board,
                parent,
                after,
            } => {
                ensure(
                    (after.is_empty() || valid_id(&after))
                        && board.as_deref().is_none_or(valid_id)
                        && parent.as_deref().is_none_or(valid_id)
                        && !(board.is_some() && parent.is_some()),
                )?;
                let mut stmt=self.0.prepare_cached("WITH RECURSIVE tree(id) AS (
       SELECT id FROM containers WHERE workspace=?1 AND id=?3 AND kind!='collection'
       UNION SELECT c.id FROM containers c JOIN tree t ON c.parent=t.id WHERE c.workspace=?1)
     SELECT i.id,i.title,i.revision FROM items i WHERE i.workspace=?1 AND i.id>?4 AND
       ((?2 IS NULL AND ?3 IS NULL AND EXISTS(SELECT 1 FROM note_documents n WHERE n.item=i.id))
       OR EXISTS(SELECT 1 FROM placements p JOIN boards b ON p.board=b.id WHERE p.item=i.id AND p.style=2 AND (?2 IS NULL OR p.board=?2) AND (?3 IS NULL OR b.parent IN tree)))
     ORDER BY i.id LIMIT 100")?;
                let rows=stmt.query_map(params![w,board,parent,after],|r|Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"revision":r.get::<_,i64>(2)?})))?;
                Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
            }
        }
    }
}
