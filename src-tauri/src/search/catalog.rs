use super::Query;
use crate::{
    domain::{ensure, title_ok, valid_id},
    error::{Error, Result},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Key {
    scope: String,
    id: String,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    Tag {
        id: String,
        name: String,
        color: Option<String>,
    },
    DeleteTag {
        id: String,
    },
    Assign {
        items: Vec<Key>,
        tag: String,
        remove: bool,
    },
    Field {
        item: Key,
        name: String,
        kind: String,
        value: Option<String>,
    },
    Save {
        id: String,
        name: String,
        smart: bool,
        query: Query,
    },
    DeleteSaved {
        id: String,
    },
    Recent {
        term: Option<String>,
    },
}
fn valid_date(db: &Connection, v: &str) -> Result<bool> {
    Ok(v.len() == 10 && db.query_row("SELECT date(?, '+0 days') IS ?", [v, v], |r| r.get(0))?)
}
pub fn change(db: &mut Connection, w: &str, change: Change) -> Result<()> {
    ensure(valid_id(w))?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    apply_change(&tx, w, change)?;
    tx.commit()?;
    Ok(())
}

/// Reuse the same validation inside an atomic workspace import.
pub(crate) fn apply_change(tx: &Connection, w: &str, change: Change) -> Result<()> {
    let resolve = |key: Key| -> Result<i64> {
        ensure(valid_id(&key.id))?;
        Ok(tx.query_row(
            "SELECT seq FROM search_docs WHERE w=? AND scope=? AND id=? AND kind!='card'",
            params![w, key.scope, key.id],
            |r| r.get(0),
        )?)
    };
    match change {
        Change::Tag { id, name, color } => {
            ensure(
                valid_id(&id)
                    && title_ok(&name)
                    && name.len() <= 64
                    && color.as_ref().is_none_or(|c| {
                        c.len() == 7
                            && c.starts_with('#')
                            && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
                    }),
            )?;
            tx.execute("INSERT INTO search_tags VALUES(?,?,?,?) ON CONFLICT(w,id) DO UPDATE SET name=excluded.name,color=excluded.color",params![w,id,name.trim(),color])?;
        }
        Change::DeleteTag { id } => {
            ensure(valid_id(&id))?;
            tx.execute("DELETE FROM search_tags WHERE w=? AND id=?", [w, &id])?;
        }
        Change::Assign { items, tag, remove } => {
            ensure(valid_id(&tag) && (1..=100).contains(&items.len()))?;
            for key in items {
                let seq = resolve(key)?;
                if !remove {
                    let count: i64 = tx.query_row(
                        "SELECT count(*) FROM search_links WHERE seq=? AND tag<>?",
                        params![seq, tag],
                        |r| r.get(0),
                    )?;
                    ensure(count < 32)?;
                }
                tx.execute(
                    if remove {
                        "DELETE FROM search_links WHERE w=? AND seq=? AND tag=?"
                    } else {
                        "INSERT INTO search_links VALUES(?,?,?) ON CONFLICT DO NOTHING"
                    },
                    params![w, seq, tag],
                )?;
            }
        }
        Change::Field {
            item,
            name,
            kind,
            value,
        } => {
            let seq = resolve(item)?;
            ensure(title_ok(&name) && name.len() <= 64)?;
            if let Some(v) = value {
                ensure(
                    title_ok(&v)
                        && match kind.as_str() {
                            "text" => true,
                            "number" => v.parse::<f64>().is_ok_and(f64::is_finite),
                            "boolean" => matches!(v.as_str(), "true" | "false"),
                            "date" => valid_date(tx, &v)?,
                            _ => false,
                        },
                )?;
                let count: i64 = tx.query_row(
                    "SELECT count(*) FROM search_fields WHERE seq=? AND name<>?",
                    params![seq, name],
                    |r| r.get(0),
                )?;
                ensure(count < 16)?;
                tx.execute("INSERT INTO search_fields VALUES(?,?,?,?,?) ON CONFLICT(w,seq,name) DO UPDATE SET kind=excluded.kind,value=excluded.value",params![w,seq,name,kind,v])?;
            } else {
                tx.execute(
                    "DELETE FROM search_fields WHERE w=? AND seq=? AND name=?",
                    params![w, seq, name],
                )?;
            }
        }
        Change::Save {
            id,
            name,
            smart,
            query,
        } => {
            ensure(valid_id(&id) && title_ok(&name))?;
            query.compile(Some(w))?;
            tx.execute("INSERT INTO search_saved VALUES(?,?,?,?,?) ON CONFLICT(w,id) DO UPDATE SET name=excluded.name,smart=excluded.smart,query=excluded.query",params![w,id,name,smart,json!(query).to_string()])?;
        }
        Change::DeleteSaved { id } => {
            ensure(valid_id(&id))?;
            tx.execute("DELETE FROM search_saved WHERE w=? AND id=?", [w, &id])?;
        }
        Change::Recent { term } => {
            if let Some(term) = term {
                ensure(title_ok(&term))?;
                tx.execute(
                    "INSERT OR REPLACE INTO search_history VALUES(?,?)",
                    [w, &term],
                )?;
                tx.execute("DELETE FROM search_history WHERE w=?1 AND rowid NOT IN (SELECT rowid FROM search_history WHERE w=?1 ORDER BY rowid DESC LIMIT 8)",[w])?;
            } else {
                tx.execute("DELETE FROM search_history WHERE w=?", [w])?;
            }
        }
    }
    Ok(())
}

pub fn catalog(db: &Connection, w: &str, offset: u32) -> Result<Value> {
    ensure(valid_id(w))?;
    let list = |sql: &str| -> Result<Value> {
        let raw: String = db.query_row(sql, params![w, offset], |r| r.get(0))?;
        serde_json::from_str(&raw).map_err(|_| Error::Damaged)
    };
    let tags=list("SELECT json_group_array(json_object('id',id,'name',name,'color',color,'uses',uses)) FROM (SELECT *, (SELECT count(*) FROM search_links l WHERE l.w=t.w AND tag=t.id) uses FROM search_tags t WHERE w=? ORDER BY name LIMIT 40 OFFSET ?)")?;
    let saved=list("SELECT json_group_array(json_object('id',id,'name',name,'smart',json(iif(smart,'true','false')),'query',json(query))) FROM (SELECT * FROM search_saved WHERE w=? ORDER BY name,id LIMIT 40 OFFSET ?)")?;
    let recent=list("SELECT json_group_array(term) FROM (SELECT term FROM search_history WHERE w=?1 ORDER BY rowid DESC LIMIT 8 OFFSET 0*?2)")?;
    let boards=list("SELECT json_group_array(json_object('id',id,'name',title)) FROM (SELECT id,title FROM boards WHERE workspace=? ORDER BY title,id LIMIT 40 OFFSET ?)")?;
    let workspaces=list("SELECT json_group_array(json_object('id',id,'name',title)) FROM (SELECT id,title FROM workspaces ORDER BY title,id LIMIT 40 OFFSET ?2)")?;
    let pending: i64 = db.query_row(
        "SELECT count(*) FROM search_text t JOIN file_assets f ON f.id=t.asset JOIN assets a ON a.id=f.id WHERE t.body IS NULL AND t.failed=0 AND f.status='available' AND t.hash=f.hash AND t.revision=a.revision",
        [],
        |r| r.get(0),
    )?;
    let data = json!({"tags":tags,"saved":saved,"recent":recent,"boards":boards,"workspaces":workspaces,"pending":pending});
    ensure(data.to_string().len() <= crate::domain::MAX_RESPONSE)?;
    Ok(data)
}

pub fn next_document(db: &Connection) -> Result<Option<Value>> {
    Ok(db.query_row("SELECT f.workspace,t.asset,t.revision,t.hash,a.media_type,a.bytes,f.name FROM search_text t JOIN file_assets f ON f.id=t.asset JOIN assets a ON a.id=f.id WHERE t.body IS NULL AND t.failed=0 AND f.status='available' AND t.hash=f.hash AND a.revision=t.revision ORDER BY t.asset LIMIT 1",[],|r|{
 let s=|i|r.get::<_,String>(i);
 Ok(json!({"workspace":s(0)?,"id":s(1)?,"revision":r.get::<_,i64>(2)?,"hash":s(3)?,"media":s(4)?,"bytes":r.get::<_,i64>(5)?,"name":s(6)?}))
 }).optional()?)
}
pub fn finish_document(
    db: &Connection,
    w: &str,
    id: &str,
    revision: i64,
    hash: &str,
    body: Option<&str>,
) -> Result<()> {
    ensure(
        valid_id(w) && valid_id(id) && body.is_none_or(|s| s.len() <= 163840 && !s.contains('\0')),
    )?;
    if db.execute("UPDATE search_text SET body=?1,failed=?1 IS NULL WHERE asset=?2 AND revision=?3 AND hash=?4 AND body IS NULL AND failed=0 AND EXISTS(SELECT 1 FROM file_assets WHERE id=?2 AND workspace=?5 AND status='available' AND hash=?4) AND EXISTS(SELECT 1 FROM assets WHERE id=?2 AND revision=?3)",params![body,id,revision,hash,w])?!=1{return Err(Error::Conflict)}
    Ok(())
}
