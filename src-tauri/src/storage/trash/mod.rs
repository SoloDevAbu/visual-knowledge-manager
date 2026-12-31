//! Recovery uses the original identities. No arbitrary SQL or paths cross IPC.
//! All captures, live changes and index updates commit in one writer transaction.
mod archive;
mod delete;
mod restore;

use super::Store;
use crate::{
    domain::{ensure, valid_id, Kind, MAX_RESPONSE},
    error::{Error, Result},
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    List {
        offset: u32,
    },
    Candidates {
        kind: String,
        offset: u32,
    },
    Restore {
        ids: Vec<String>,
    },
    Purge {
        ids: Vec<String>,
        confirm: bool,
    },
    Retention {
        days: u16,
    },
    Delete {
        kind: String,
        id: String,
        revision: i64,
    },
    Expire,
}
impl Request {
    pub fn writes(&self) -> bool {
        !matches!(self, Self::List { .. } | Self::Candidates { .. })
    }
}

pub(super) fn capture(tx: &Connection, w: &str, id: &str, kind: &str) -> Result<()> {
    if kind == "workspace"
        && tx
            .prepare_cached(
                "SELECT 1 WHERE
        EXISTS(SELECT 1 FROM containers WHERE workspace=?1)
        OR EXISTS(SELECT 1 FROM boards WHERE workspace=?1)
        OR EXISTS(SELECT 1 FROM items WHERE workspace=?1)
        OR EXISTS(SELECT 1 FROM assets WHERE workspace=?1)",
            )?
            .exists([w])?
    {
        return Err(Error::Referenced);
    }
    delete::unreferenced(tx, w, id, kind)?;
    archive::take(tx, w, id, kind)
}

pub(super) fn record(tx: &Connection, kind: Kind, id: &str, revision: i64) -> Result<()> {
    let (label, owner) = match kind {
        Kind::Workspace => ("workspace", "id"),
        Kind::Item => ("item", "workspace"),
        Kind::Asset => ("asset", "workspace"),
        Kind::Board => ("board", "workspace"),
        _ => return Ok(()),
    };
    let w: String = tx
        .query_row(
            &format!(
                "SELECT {owner} FROM {} WHERE id=? AND revision=?",
                kind.table()
            ),
            params![id, revision],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::Conflict)?;
    capture(tx, &w, id, label)
}

fn usage(tx: &Connection, w: &str) -> Result<()> {
    tx.execute(
        "INSERT INTO file_totals SELECT ?1,coalesce(sum(bytes),0) FROM (
        SELECT a.bytes FROM file_assets f JOIN assets a ON a.id=f.id
        WHERE f.workspace=?1 AND f.source IS NULL GROUP BY f.hash)
        WHERE true ON CONFLICT(workspace) DO UPDATE SET bytes=excluded.bytes",
        [w],
    )?;
    Ok(())
}

fn list(tx: &Connection, w: &str, offset: u32) -> Result<Value> {
    let condition = if w.is_empty() {
        "kind='workspace' AND ?1=''"
    } else {
        "workspace=?1 AND kind!='workspace'"
    };
    let mut stmt = tx.prepare_cached(&format!(
        "SELECT id,workspace,kind,title,location,deleted
        FROM trash_entries WHERE {condition} ORDER BY deleted DESC,id DESC LIMIT 26 OFFSET ?2"
    ))?;
    let mut rows = stmt
        .query_map(params![w, offset], |r| {
            let text = |n| r.get::<_, String>(n);
            Ok(json!({"id":text(0)?,"workspace":text(1)?,"kind":text(2)?,
            "title":text(3)?,"location":text(4)?,"deleted":r.get::<_,i64>(5)?}))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let more = rows.len() > 25;
    rows.truncate(25);
    let days: u16 = tx.query_row("SELECT days FROM trash_settings", [], |r| r.get(0))?;
    Ok(json!({"rows":rows,"more":more,"days":days}))
}

fn candidates(tx: &Connection, w: &str, kind: &str, offset: u32) -> Result<Value> {
    ensure(valid_id(w))?;
    let (source,free) = match kind {
        "item"=>("SELECT i.id,i.title,i.revision FROM items i",delete::ITEM_FREE),
        "asset"=>("SELECT i.id,coalesce(f.name,i.digest),i.revision FROM assets i LEFT JOIN file_assets f ON f.id=i.id",delete::ASSET_FREE),
        _=>return Err(Error::Invalid),
    };
    let mut stmt = tx.prepare_cached(&format!(
        "{source} WHERE i.workspace=? AND {free} ORDER BY i.id LIMIT 26 OFFSET ?"
    ))?;
    let mut rows=stmt.query_map(params![w,offset], |r|{
        Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"revision":r.get::<_,i64>(2)?}))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    let more = rows.len() > 25;
    rows.truncate(25);
    Ok(json!({"rows":rows,"more":more}))
}

fn batch(tx: &Connection, w: &str, ids: Vec<String>, purge: bool) -> Result<()> {
    ensure((1..=50).contains(&ids.len()) && ids.iter().all(|id| valid_id(id)))?;
    // Newest first reconstructs parents before children whose deletion had
    // to precede theirs. Abort rather than partially applying a stale list.
    let mut stmt = tx.prepare_cached(
        "SELECT id,workspace,kind,target FROM trash_entries
        WHERE id IN (SELECT value FROM json_each(?1))
        AND ((?2='' AND kind='workspace') OR (workspace=?2 AND kind!='workspace'))
        ORDER BY rowid DESC",
    )?;
    let entries = stmt
        .query_map(params![json!(ids).to_string(), w], |r| {
            let text = |n| r.get::<_, String>(n);
            Ok((text(0)?, text(1)?, text(2)?, text(3)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if entries.len() != ids.len() {
        return Err(Error::Missing);
    }
    for (key, owner, kind, id) in entries {
        if purge {
            delete::purge(tx, &key, &owner, &kind, &id)?;
        } else {
            restore::restore(tx, &key, &owner, &kind)?;
        }
    }
    Ok(())
}

fn expire(tx: &Connection) -> Result<()> {
    let mut stmt=tx.prepare_cached("SELECT id,workspace,kind,target FROM trash_entries
        WHERE deleted < CAST(unixepoch('subsec')*1000 AS INTEGER) - (SELECT days FROM trash_settings)*86400000
        ORDER BY deleted,id LIMIT 25")?;
    let entries = stmt
        .query_map([], |r| {
            let text = |n| r.get::<_, String>(n);
            Ok((text(0)?, text(1)?, text(2)?, text(3)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (key, w, kind, id) in entries {
        delete::purge(tx, &key, &w, &kind, &id)?;
    }
    Ok(())
}

pub fn request(store: &mut Store, workspace: &str, request: Request) -> Result<Value> {
    ensure(workspace.is_empty() || valid_id(workspace))?;
    let write = request.writes();
    let tx = store.0.transaction_with_behavior(if write {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    })?;
    if write {
        tx.execute("INSERT INTO history_pause VALUES(1)", [])?;
    }
    let mut result = Value::Null;
    match request {
        Request::List { offset } => result = list(&tx, workspace, offset)?,
        Request::Candidates { kind, offset } => result = candidates(&tx, workspace, &kind, offset)?,
        Request::Delete { kind, id, revision } => {
            delete::remove(&tx, workspace, &id, &kind, revision)?
        }
        Request::Restore { ids } => batch(&tx, workspace, ids, false)?,
        Request::Purge { ids, confirm } => {
            ensure(confirm)?;
            batch(&tx, workspace, ids, true)?;
        }
        Request::Retention { days } => {
            ensure((1..=3650).contains(&days))?;
            tx.execute("UPDATE trash_settings SET days=?", [days])?;
        }
        Request::Expire => expire(&tx)?,
    }
    if write {
        tx.execute("DELETE FROM history_pause WHERE mode=1", [])?;
    }
    ensure(result.to_string().len() <= MAX_RESPONSE)?;
    tx.commit()?;
    Ok(result)
}
