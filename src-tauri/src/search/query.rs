use crate::{
    domain::{ensure, title_ok, valid_id},
    error::{Error, Result},
};
use rusqlite::{params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

#[derive(Deserialize, Serialize, Default)]
#[serde(deny_unknown_fields)]
pub struct Query {
    pub text: String,
    pub board: Option<String>,
    pub any: bool,
    pub rules: Vec<Rule>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub field: String,
    pub value: String,
    pub name: Option<String>,
}

pub(crate) fn expression(text: &str) -> Result<String> {
    ensure(text.len() <= 256 && !text.contains(char::is_control))?;
    let mut terms = Vec::new();
    for (i, part) in text.split('"').enumerate() {
        if i % 2 == 1 {
            if !part.trim().is_empty() {
                terms.push(format!("\"{part}\""))
            }
        } else {
            for word in part.split_whitespace() {
                terms.push(format!("\"{word}\"*"))
            }
        }
    }
    ensure(terms.len() <= 16)?;
    Ok(terms.join(" AND "))
}
const LOCATIONS:&str="SELECT p.board,p.id FROM placements p WHERE p.item=d.id AND d.scope='item'
 UNION ALL SELECT p.board,p.id FROM asset_refs a JOIN file_cards c ON c.ref=a.id JOIN placements p ON p.item=c.item WHERE a.asset=d.id AND d.scope='asset'";

impl Query {
    pub(crate) fn compile(&self, w: Option<&str>) -> Result<(String, Vec<String>)> {
        ensure(self.rules.len() <= 12)?;
        let mut sql = "d.kind!='card'".to_string();
        let mut args = vec![];
        if let Some(w) = w {
            ensure(valid_id(w))?;
            sql.push_str(" AND d.w=?");
            args.push(w.into())
        }
        if let Some(b) = &self.board {
            ensure(valid_id(b))?;
            sql.push_str(&format!(" AND ((d.scope='board' AND d.id=?) OR EXISTS(SELECT 1 FROM ({LOCATIONS}) WHERE board=?))"));
            args.extend([b.clone(), b.clone()]);
        }
        let mut tests = vec![];
        for rule in &self.rules {
            let v = &rule.value;
            ensure(title_ok(v))?;
            // Saved rules are replayed in catalog pages. Never persist
            // unbounded, unused payloads via an unrelated field.
            ensure(rule.name.is_none() || rule.field == "metadata")?;
            let condition = match rule.field.as_str() {
                "kind" => {
                    ensure(matches!(
                        v.as_str(),
                        "workspace"
                            | "board"
                            | "folder"
                            | "project"
                            | "collection"
                            | "bookmark"
                            | "file"
                            | "note"
                    ))?;
                    "d.kind=?"
                }
                "tag" => {
                    ensure(valid_id(v))?;
                    "EXISTS(SELECT 1 FROM search_links WHERE w=d.w AND seq=d.seq AND tag=?)"
                }
                "title" | "text" => {
                    let prefix = if rule.field == "title" { "title: " } else { "" };
                    let term = expression(v)?;
                    ensure(!term.is_empty())?;
                    tests.push("d.seq IN (SELECT rowid FROM search_fts WHERE search_fts MATCH ?)");
                    args.push(format!("{prefix}({term})"));
                    continue;
                }
                "domain" => "d.domain=? COLLATE NOCASE",
                "media" => "d.media=? COLLATE NOCASE",
                "metadata" => {
                    let name = rule.name.as_ref().ok_or(Error::Invalid)?;
                    ensure(title_ok(name) && name.len() <= 64)?;
                    args.push(name.clone());
                    "EXISTS(SELECT 1 FROM search_fields WHERE w=d.w AND seq=d.seq AND name=? AND value=?)"
                }
                numeric => {
                    ensure(v.parse::<u64>().is_ok_and(|n| n <= 9_007_199_254_740_991))?;
                    match numeric {
                        "minBytes" => "d.bytes>=?",
                        "maxBytes" => "d.bytes<=?",
                        "createdAfter" => "d.created>=?",
                        "createdBefore" => "d.created<=?",
                        "modifiedAfter" => "d.modified>=?",
                        "modifiedBefore" => "d.modified<=?",
                        _ => return Err(Error::Invalid),
                    }
                }
            };
            tests.push(condition);
            args.push(v.clone());
        }
        if !tests.is_empty() {
            sql.push_str(&format!(
                " AND ({})",
                tests.join(if self.any { " OR " } else { " AND " })
            ))
        }
        let term = expression(&self.text)?;
        if !term.is_empty() {
            sql.push_str(" AND search_fts MATCH ?");
            args.push(term)
        }
        Ok((sql, args))
    }
}

// Resolve only the visible page. Do not multiply hits for shared placements.
fn location(db: &Connection, scope: &str, id: &str, board: Option<&str>) -> Result<Value> {
    let mut trail = Vec::new();
    let mut placement = None;
    let mut target = None;
    let mut parent: Option<String> = None;
    if scope == "container" {
        parent = db.query_row("SELECT parent FROM containers WHERE id=?", [id], |r| {
            r.get(0)
        })?;
    } else {
        if scope == "board" {
            target = Some(id.to_string())
        } else if scope != "workspace" {
            let locations = LOCATIONS.replace("d.id", "?2").replace("d.scope", "?1");
            if let Some((b, p)) = db
                .prepare_cached(&format!(
                    "SELECT board,id FROM ({locations}) WHERE ?3 IS NULL OR board=?3 LIMIT 1"
                ))?
                .query_row(rusqlite::params![scope, id, board], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .optional()?
            {
                target = Some(b);
                placement = Some(p)
            }
        }
        if let Some(b) = &target {
            let (name, folder) = db
                .prepare_cached("SELECT title,parent FROM boards WHERE id=?")?
                .query_row([b], |r| Ok((r.get::<_, String>(0)?, r.get(1)?)))?;
            if scope != "board" {
                trail.push(name)
            }
            parent = folder;
        }
    }
    while let Some(p) = parent {
        if trail.len() >= 12 {
            break;
        }
        let (name, next) = db
            .prepare_cached("SELECT title,parent FROM containers WHERE id=?")?
            .query_row([p], |r| Ok((r.get::<_, String>(0)?, r.get(1)?)))?;
        trail.push(name);
        parent = next;
    }
    trail.reverse();
    Ok(json!({"board":target,"placement":placement,"trail":trail}))
}

pub fn search(
    db: &mut Connection,
    w: Option<&str>,
    q: &Query,
    offset: u32,
    cancel: Arc<AtomicBool>,
) -> Result<Value> {
    ensure(offset < 1000)?;
    if cancel.load(Ordering::Relaxed) {
        return Err(Error::Cancelled);
    }
    let flag = cancel.clone();
    db.progress_handler(500, Some(move || flag.load(Ordering::Relaxed)))?;
    let result = page(db, w, q, offset);
    db.progress_handler(0, None::<fn() -> bool>)?;
    if cancel.load(Ordering::Relaxed) {
        return Err(Error::Cancelled);
    }
    result
}
fn page(db: &Connection, w: Option<&str>, q: &Query, offset: u32) -> Result<Value> {
    let (predicate, args) = q.compile(w)?;
    let (join, order, preview, extra) = if expression(&q.text)?.is_empty() {
        (
            "",
            "d.modified DESC,d.seq",
            "d.title,substr(d.body,1,220)",
            "d.extra",
        )
    } else {
        // A lone ORDER BY rank makes FTS5 sort every match before the
        // workspace and rule filters. Let SQLite maintain a bounded top-K
        // heap instead. seq breaks score ties deterministically across pages.
        (
            "JOIN search_fts ON search_fts.rowid=d.seq",
            "bm25(search_fts,100,1,3),d.seq",
            "highlight(search_fts,0,char(1),char(2)),
             CASE WHEN length(CAST(d.body AS BLOB))>8192 THEN d.body
             ELSE snippet(search_fts,1,char(1),char(2),'…',22) END",
            "highlight(search_fts,2,char(1),char(2))",
        )
    };
    let tx = db.unchecked_transaction()?;
    let from = format!("FROM search_docs d {join} WHERE {predicate}");
    let count: i64 = tx.query_row(
        &format!("SELECT count(*) FROM (SELECT 1 {from} LIMIT 1001)"),
        params_from_iter(&args),
        |r| r.get(0),
    )?;
    let sql=format!("SELECT d.scope,d.id,d.w,d.kind,{preview},(SELECT title FROM workspaces WHERE id=d.w),d.seq,{extra} {from} ORDER BY {order} LIMIT {} OFFSET {offset}",20.min(1000-offset));
    let mut hits = vec![];
    {
        let mut stmt = tx.prepare_cached(&sql)?;
        let mut rows = stmt.query(params_from_iter(args))?;
        let mut tags_for =
            tx.prepare_cached("SELECT json_group_array(tag) FROM search_links WHERE seq=?")?;
        let mut fields_for = tx.prepare_cached(
            "SELECT json_group_array(json_object('name',name,'kind',kind,'value',value))
             FROM search_fields WHERE seq=?",
        )?;
        while let Some(r) = rows.next()? {
            let get = |i| r.get::<_, String>(i);
            let scope = get(0)?;
            let id = get(1)?;
            let seq = r.get::<_, i64>(7)?;
            let tags: String = tags_for.query_row([seq], |r| r.get(0))?;
            let fields: String = fields_for.query_row([seq], |r| r.get(0))?;
            let parse = |s: &str| serde_json::from_str::<Value>(s).map_err(|_| Error::Damaged);
            let extra = get(8)?;
            let snippet = if extra.contains('\x01') {
                excerpt(&extra, "")
            } else {
                excerpt(&get(5)?, &q.text)
            };
            hits.push(json!({
                "scope":scope,"id":id,"workspace":get(2)?,"kind":get(3)?,
                "title":get(4)?,"snippet":snippet,"library":get(6)?,
                "location":location(&tx,&scope,&id,q.board.as_deref())?,
                "tags":parse(&tags)?,"fields":parse(&fields)?
            }));
        }
    }
    tx.commit()?;
    let response = json!({"hits":hits,"count":count});
    ensure(response.to_string().len() <= crate::domain::MAX_RESPONSE)?;
    Ok(response)
}

// FTS5 snippet scores every candidate window. A frequent word in a
// long document can be quadratic. Take the first highlighted window instead.
fn excerpt(text: &str, query: &str) -> String {
    if text.len() > 8192 {
        let lower = text.to_ascii_lowercase();
        for term in query
            .split('"')
            .filter_map(|s| s.split_whitespace().next().map(|_| s.trim()))
        {
            for word in std::iter::once(term).chain(term.split_whitespace()) {
                if let Some(i) = lower.find(&word.to_ascii_lowercase()) {
                    let start = text[..i].char_indices().rev().nth(69).map_or(0, |(i, _)| i);
                    let end = i + word.len();
                    return format!(
                        "{}{}\x01{}\x02{}",
                        if start > 0 { "…" } else { "" },
                        &text[start..i],
                        &text[i..end],
                        text[end..].chars().take(180).collect::<String>()
                    );
                }
            }
        }
    }
    let at = text.find('\x01').unwrap_or_default();
    let start = text[..at]
        .char_indices()
        .rev()
        .nth(69)
        .map_or(0, |(i, _)| i);
    let mut s = String::new();
    if start > 0 {
        s.push('…')
    }
    s.extend(text[start..].chars().take(320));
    s
}
