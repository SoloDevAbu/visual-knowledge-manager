//! A template is a local workspace snapshot. The renderer can request a copy,
//! never submit a body, file reference, edge or SQL fragment.
mod apply;
mod snapshot;

use crate::{
    domain::{ensure, title_ok, valid_id, MAX_REQUEST, MAX_RESPONSE},
    error::{Error, Result},
};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use snapshot::Layout;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    List {
        filter: String,
        offset: u32,
    },
    Save {
        board: String,
        name: String,
    },
    Rename {
        id: String,
        name: String,
    },
    Duplicate {
        id: String,
        name: String,
    },
    Delete {
        id: String,
    },
    Apply {
        builtin: Option<usize>,
        id: Option<String>,
        board: Option<String>,
        name: String,
    },
}
fn key(db: &Connection) -> Result<String> {
    Ok(db
        .prepare_cached("SELECT lower(hex(randomblob(16)))")?
        .query_row([], |r| r.get(0))?)
}
fn owns(db: &Connection, w: &str, b: &str) -> Result<()> {
    ensure(valid_id(b))?;
    db.query_row(
        "SELECT 1 FROM boards WHERE workspace=? AND id=?",
        [w, b],
        |_| Ok(()),
    )?;
    Ok(())
}

impl Command {
    pub fn parse(w: &str, raw: &str) -> Result<Self> {
        ensure(valid_id(w) && raw.len() <= MAX_REQUEST)?;
        serde_json::from_str(raw).map_err(|_| Error::Invalid)
    }
    pub fn writes(&self) -> bool {
        !matches!(self, Self::List { .. })
    }

    pub fn run(self, conn: &mut Connection, w: &str) -> Result<Value> {
        let db = conn.transaction_with_behavior(if self.writes() {
            TransactionBehavior::Immediate
        } else {
            TransactionBehavior::Deferred
        })?;
        db.query_row("SELECT 1 FROM workspaces WHERE id=?", [w], |_| Ok(()))?;
        if matches!(self, Self::Save { .. }) {
            db.execute_batch(include_str!("catalog.sql"))?;
        } else if !matches!(
            self,
            Self::Apply {
                builtin: Some(_),
                ..
            }
        ) && !db.table_exists(None, "board_templates")?
        {
            return if self.writes() {
                Err(Error::Missing)
            } else {
                Ok(json!({"rows":[],"more":false}))
            };
        }
        let result = match self {
            Self::List { filter, offset } => {
                ensure(filter.len() <= 256)?;
                let mut stmt=db.prepare("SELECT id,name,preview FROM board_templates WHERE workspace=? AND instr(lower(name),lower(?))>0 ORDER BY name COLLATE NOCASE,id LIMIT 13 OFFSET ?")?;
                let mut rows = stmt.query(params![w, filter, offset])?;
                let mut page = Vec::new();
                while let Some(row) = rows.next()? {
                    let cards: Value = serde_json::from_str(&row.get::<_, String>(2)?)
                        .map_err(|_| Error::Damaged)?;
                    page.push(json!({"id":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?,"cards":cards}));
                }
                let more = page.len() > 12;
                page.truncate(12);
                json!({"rows":page,"more":more})
            }
            Self::Save { board, name } => {
                ensure(title_ok(&name))?;
                owns(&db, w, &board)?;
                let layout = Layout::snapshot(&db, &board)?;
                let body = serde_json::to_string(&layout).map_err(|_| Error::Invalid)?;
                ensure(body.len() <= 2097152)?;
                let id = key(&db)?;
                db.execute(
                    "INSERT INTO board_templates VALUES(?,?,?,?,?,1)",
                    params![id, w, name, layout.preview(), body],
                )?;
                json!({"id":id})
            }
            Self::Duplicate { id, name } => {
                ensure(valid_id(&id) && title_ok(&name))?;
                let new = key(&db)?;
                if db.execute("INSERT INTO board_templates SELECT ?1,workspace,?2,preview,body,version FROM board_templates WHERE workspace=?3 AND id=?4",params![new,name,w,id])?==0{return Err(Error::Missing);}
                json!({"id":new})
            }
            Self::Rename { id, name } => {
                ensure(valid_id(&id) && title_ok(&name))?;
                if db.execute(
                    "UPDATE board_templates SET name=? WHERE workspace=? AND id=?",
                    [&name, w, &id],
                )? == 0
                {
                    return Err(Error::Missing);
                }
                json!({"id":id})
            }
            Self::Delete { id } => {
                ensure(valid_id(&id))?;
                if db.execute(
                    "DELETE FROM board_templates WHERE workspace=? AND id=?",
                    [w, &id],
                )? == 0
                {
                    return Err(Error::Missing);
                }
                Value::Null
            }
            Self::Apply {
                builtin,
                id,
                board,
                name,
            } => {
                ensure(title_ok(&name))?;
                let layout = match (builtin, id) {
                    (Some(index), None) => Layout::builtin(index)?,
                    (None, Some(id)) if valid_id(&id) => {
                        let data:String=db.query_row("SELECT body FROM board_templates WHERE workspace=? AND id=? AND version=1",[w,&id],|row|row.get(0))?;
                        serde_json::from_str(&data).map_err(|_| Error::Damaged)?
                    }
                    _ => return Err(Error::Invalid),
                };
                json!({"board":layout.apply(&db,w,board,&name)?})
            }
        };
        ensure(result.to_string().len() <= MAX_RESPONSE)?;
        db.commit()?;
        Ok(result)
    }
}
