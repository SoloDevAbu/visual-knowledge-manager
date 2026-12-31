use super::Store;
use crate::{
    bookmarks::{
        html::{clean, Metadata},
        parse, Report,
    },
    domain::{ensure, valid_id, valid_revision},
    error::{Error, Result},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Form {
    pub url: String,
    pub title: String,
    pub description: String,
    pub favorite: bool,
    pub independent: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Query {
    pub sort: String,
    pub filter: String,
    pub search: String,
    pub after: Option<(String, String)>,
}
const FIELDS:&str="b.item,b.original,b.title,i.content,b.domain,b.custom_title,b.custom_description,b.favorite,b.status,b.revision,b.created,b.accessed,b.attempted,b.fetched,b.image,b.icon,
 EXISTS(SELECT 1 FROM placements p WHERE p.item=b.item),json_extract(b.metadata,'$.site'),json_extract(b.metadata,'$.canonical')";
fn row(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    let text = |i| r.get::<_, Option<String>>(i);
    let num = |i| r.get::<_, Option<i64>>(i);
    Ok(
        json!({"id":text(0)?,"url":text(1)?,"title":text(2)?,"description":text(3)?,"domain":text(4)?,"customTitle":text(5)?,"customDescription":text(6)?,"favorite":r.get::<_,bool>(7)?,"status":text(8)?,"revision":num(9)?,"created":num(10)?,"accessed":num(11)?,"attempted":num(12)?,"fetched":num(13)?,"image":text(14)?,"icon":text(15)?,"placed":r.get::<_,bool>(16)?,"site":text(17)?,"canonical":text(18)?}),
    )
}
fn detail(db: &Connection, w: &str, id: &str) -> Result<Value> {
    ensure(valid_id(w) && valid_id(id))?;
    Ok(db.prepare_cached(&format!("SELECT {FIELDS} FROM bookmarks b JOIN items i ON i.id=b.item WHERE b.workspace=? AND b.item=?"))?.query_row([w,id],row)?)
}
pub(crate) fn project(db: &Connection, w: &str, id: &str) -> Result<Value> {
    let (seq,url,domain,title,description,meta):(i64,String,String,Option<String>,Option<String>,Option<String>)=
        db.prepare_cached("SELECT seq,original,domain,custom_title,custom_description,metadata FROM bookmarks WHERE workspace=? AND item=?")?
        .query_row([w,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)))?;
    let fetched = meta
        .as_deref()
        .map(serde_json::from_str::<Metadata>)
        .transpose()
        .map_err(|_| Error::Damaged)?
        .unwrap_or_default();
    let title = title
        .or_else(|| {
            [fetched.title, fetched.site]
                .into_iter()
                .find(|v| !v.is_empty())
        })
        .unwrap_or_else(|| clean(&domain, 256));
    let body = description.unwrap_or(fetched.description);
    db.prepare_cached("UPDATE bookmarks SET title=? WHERE item=?")?
        .execute(params![title, id])?;
    db.prepare_cached("UPDATE items SET title=?,content=?,updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE id=?")?.execute(params![title,body,id])?;
    db.prepare_cached("INSERT OR REPLACE INTO bookmark_search(rowid,value) VALUES(?,?)")?
        .execute(params![seq, format!("{title}\n{domain}\n{url}")])?;
    detail(db, w, id)
}
impl Store {
    pub fn privacy(&self) -> Result<Option<bool>> {
        Ok(self
            .0
            .query_row(
                "SELECT automatic FROM bookmark_privacy WHERE id=1",
                [],
                |r| r.get(0),
            )
            .optional()?)
    }
    pub fn set_privacy(&mut self, automatic: bool) -> Result<()> {
        self.0.execute(
            "INSERT OR REPLACE INTO bookmark_privacy VALUES(1,?)",
            [automatic],
        )?;
        Ok(())
    }
    pub fn bookmark(&self, w: &str, id: &str) -> Result<Value> {
        detail(&self.0, w, id)
    }
    pub fn list_bookmarks(&self, w: &str, q: Query) -> Result<Vec<Value>> {
        ensure(
            valid_id(w)
                && q.search.len() <= 256
                && !q.search.contains(char::is_control)
                && q.after
                    .as_ref()
                    .is_none_or(|(k, id)| valid_id(id) && k.len() <= 256),
        )?;
        let (column, dir, cmp) = match q.sort.as_str() {
            "title" => ("b.title COLLATE NOCASE", "ASC", ">"),
            "recent" => ("b.accessed", "DESC", "<"),
            "created" => ("b.created", "DESC", "<"),
            _ => return Err(Error::Invalid),
        };
        let filter = match q.filter.as_str() {
            "all" => "",
            "favorite" => "AND b.favorite=1",
            "unplaced" => "AND NOT EXISTS(SELECT 1 FROM placements p WHERE p.item=b.item)",
            "unavailable" => "AND b.status NOT IN ('cached','offline')",
            _ => return Err(Error::Invalid),
        };
        let search = if q.search.is_empty() {
            ""
        } else if q.search.chars().count() >= 3 {
            "AND b.seq IN (SELECT rowid FROM bookmark_search WHERE bookmark_search MATCH ?2)"
        } else {
            "AND (instr(lower(b.title),lower(?2)) OR instr(lower(b.domain),lower(?2)) OR instr(lower(b.original),lower(?2)))"
        };
        // Seek trigram matches by integer primary key instead of walking every title in sort order.
        let index = if q.search.chars().count() >= 3 {
            "NOT INDEXED"
        } else {
            ""
        };
        let term = if q.search.chars().count() >= 3 {
            format!("\"{}\"", q.search.replace('"', "\"\""))
        } else {
            q.search
        };
        let cursor = if q.after.is_some() {
            format!("AND ({column},b.item){cmp}(?3,?4)")
        } else {
            String::new()
        };
        let (key, id) = q.after.unwrap_or_default();
        let key = if q.sort == "title" {
            rusqlite::types::Value::Text(key)
        } else {
            rusqlite::types::Value::Integer(key.parse().unwrap_or_default())
        };
        let mut stmt=self.0.prepare_cached(&format!("SELECT {FIELDS} FROM bookmarks b {index} JOIN items i ON i.id=b.item WHERE b.workspace=?1 {filter} {search} {cursor} ORDER BY {column} {dir},b.item {dir} LIMIT ?5"))?;
        let rows = stmt.query_map(params![w, term, key, id, 20], row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
    pub fn save_bookmark(&mut self, w: &str, id: &str, revision: i64, f: Form) -> Result<Value> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let mut result = save(&tx, w, id, revision, f)?;
        tx.commit()?;
        if result.get("entry").is_some() {
            result["automatic"] = json!(self.privacy()?);
        }
        Ok(result)
    }
    pub fn bookmark_url(
        &self,
        w: &str,
        id: &str,
        revision: i64,
        automatic: bool,
    ) -> Result<String> {
        ensure(valid_id(w) && valid_id(id) && valid_revision(revision))?;
        if automatic && self.privacy()? != Some(true) {
            return Err(Error::Denied);
        }
        self.0
            .query_row(
                "SELECT normalized FROM bookmarks WHERE workspace=? AND item=? AND revision=?",
                params![w, id, revision],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::Conflict)
    }
    pub fn accessed(&mut self, w: &str, id: &str, revision: i64) -> Result<Value> {
        self.0.execute("UPDATE bookmarks SET accessed=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE workspace=? AND item=? AND revision=?",params![w,id,revision])?;
        self.bookmark(w, id)
    }
    pub fn record_fetch(
        &mut self,
        w: &str,
        id: &str,
        revision: i64,
        report: Report,
    ) -> Result<Value> {
        let tx = self.0.transaction()?;
        let metadata = report
            .metadata
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|_| Error::Invalid)?;
        let count=tx.execute("UPDATE bookmarks SET status=?1, attempted=CAST(unixepoch('subsec')*1000 AS INTEGER),
        fetched=CASE WHEN ?2 IS NULL THEN fetched ELSE CAST(unixepoch('subsec')*1000 AS INTEGER) END,
        metadata=coalesce(?2,metadata),image=coalesce(?3,image),icon=coalesce(?4,icon),revision=revision+1 WHERE workspace=?5 AND item=?6 AND revision=?7",
        params![report.status,metadata,report.image,report.icon,w,id,revision])?;
        if count != 1 {
            return Err(Error::Conflict);
        }
        let entry = project(&tx, w, id)?;
        tx.commit()?;
        Ok(entry)
    }
    pub fn remove_bookmark(&mut self, w: &str, id: &str, revision: i64) -> Result<()> {
        ensure(valid_id(w) && valid_id(id) && valid_revision(revision))?;
        let tx = self.0.transaction()?;
        super::trash::capture(&tx, w, id, "bookmark")?;
        tx.execute("DELETE FROM bookmark_search WHERE rowid=(SELECT seq FROM bookmarks WHERE workspace=? AND item=?)",[w,id])?;
        if tx.execute(
            "DELETE FROM bookmarks WHERE workspace=? AND item=? AND revision=?",
            params![w, id, revision],
        )? != 1
        {
            return Err(Error::Conflict);
        }
        tx.execute("DELETE FROM items WHERE workspace=? AND id=?", [w, id])?;
        tx.commit()?;
        Ok(())
    }
}

// Importers use the same offline projection within their placement transaction.
pub(super) fn save(tx: &Connection, w: &str, id: &str, revision: i64, f: Form) -> Result<Value> {
    ensure(
        valid_id(w)
            && valid_id(id)
            && valid_revision(revision)
            && f.title.len() <= 256
            && f.description.len() <= 1024,
    )?;
    let normalized = parse(&f.url)?;
    let domain = normalized.host_str().ok_or(Error::Invalid)?;
    ensure(domain.len() <= 256)?;
    let title = clean(&f.title, 256);
    let desc = clean(&f.description, 1024);
    let changed = if revision == 0 {
        true
    } else {
        tx.query_row(
            "SELECT normalized<>? FROM bookmarks WHERE workspace=? AND item=? AND revision=?",
            params![normalized.as_str(), w, id, revision],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::Conflict)?
    };
    if changed && !f.independent {
        if let Some(existing)=tx.query_row("SELECT item FROM bookmarks WHERE workspace=? AND normalized=? ORDER BY item LIMIT 1",params![w,normalized.as_str()],|r|r.get::<_,String>(0)).optional()?{
                return Ok(json!({"duplicate":detail(tx,w,&existing)?}))
            }
    }
    if revision == 0 {
        tx.execute("INSERT INTO items(id,workspace,title,content,format_version,created_at,updated_at,revision) VALUES(?1,?2,?3,'',1,CAST(unixepoch('subsec')*1000 AS INTEGER),CAST(unixepoch('subsec')*1000 AS INTEGER),1)",params![id,w,domain])?;
        tx.execute("INSERT INTO bookmarks(item,workspace,original,normalized,domain,title,created) VALUES(?,?,?,?,?,'',CAST(unixepoch('subsec')*1000 AS INTEGER))",params![id,w,f.url,normalized.as_str(),domain])?;
    }
    if changed {
        tx.execute("UPDATE bookmarks SET original=?,normalized=?,domain=?,metadata=NULL,image=NULL,icon=NULL,status='offline',attempted=NULL,fetched=NULL WHERE item=?",params![f.url,normalized.as_str(),domain,id])?;
    }
    tx.execute("UPDATE bookmarks SET original=?,custom_title=nullif(?,''),custom_description=nullif(?,''),favorite=?,revision=? WHERE item=?",params![f.url,title,desc,f.favorite,revision+1,id])?;
    let entry = project(tx, w, id)?;
    Ok(json!({"entry":entry,"changed":changed}))
}
