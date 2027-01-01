//! Phase 12 migration and worker entry points.
mod catalog;
mod document;
pub use document::Document;
mod query;
use crate::error::Result;
pub use catalog::*;
pub use query::*;
use rusqlite::{Connection, Transaction};

const PROJECT: &str =
    "INSERT INTO search_docs(scope,id,w,kind,title,body,created,modified,media,bytes,domain)
 SELECT * FROM search_source";
const MERGE:&str="ON CONFLICT(scope,id) DO UPDATE SET kind=excluded.kind,title=excluded.title,body=excluded.body,
 modified=excluded.modified,media=excluded.media,bytes=excluded.bytes,domain=excluded.domain";
const QUEUE:&str="INSERT INTO search_text(asset,hash,revision)
 SELECT f.id,f.hash,a.revision FROM file_assets f JOIN assets a ON a.id=f.id
 WHERE f.status='available' AND a.bytes BETWEEN 1 AND 16777216 AND
 (a.media_type LIKE 'text/%' OR a.media_type IN ('application/pdf','application/json') OR lower(f.name) GLOB '*.md' OR lower(f.name) GLOB '*.csv')";
const REQUEUE:&str="ON CONFLICT(asset) DO UPDATE SET hash=excluded.hash,revision=excluded.revision,
 body=CASE WHEN hash=excluded.hash THEN body END,failed=CASE WHEN hash=excluded.hash THEN failed ELSE 0 END";

pub fn install(tx: &Transaction) -> Result<()> {
    tx.execute_batch(include_str!("phase12.sql"))?;
    tx.execute_batch(&format!("{QUEUE}; {PROJECT};"))?;
    // Identifiers below are compile-time constants only. Extension changes
    // refresh their owner even when its independent revision did not change.
    for (table, key, scope, owner) in [
        ("workspaces", "id", "workspace", true),
        ("containers", "id", "container", true),
        ("boards", "id", "board", true),
        ("items", "id", "item", true),
        ("note_documents", "item", "item", false),
        ("bookmarks", "item", "item", false),
        ("file_cards", "item", "item", false),
        ("assets", "id", "asset", true),
        ("file_assets", "id", "asset", true),
        ("search_text", "asset", "asset", false),
    ] {
        for event in ["INSERT", "UPDATE", "DELETE"] {
            let row = if event == "DELETE" { "old" } else { "new" };
            let filter = format!("scope='{scope}' AND id={row}.{key}");
            let action = if owner && event == "DELETE" {
                format!("DELETE FROM search_docs WHERE {filter};")
            } else {
                let queue = if scope == "asset" && table != "search_text" {
                    format!("{QUEUE} AND f.id=new.id {REQUEUE};")
                } else {
                    String::new()
                };
                format!("{queue} {PROJECT} WHERE {filter} {MERGE};")
            };
            tx.execute_batch(&format!("CREATE TRIGGER refresh_{table}_{event} AFTER {event} ON {table} BEGIN {action} END;"))?;
        }
    }
    for table in ["search_links", "search_fields", "search_tags"] {
        for event in ["INSERT", "UPDATE", "DELETE"] {
            let condition = match (table, event) {
                ("search_tags", "UPDATE") => {
                    "seq IN (SELECT seq FROM search_links WHERE w=new.w AND tag=new.id)"
                }
                ("search_tags", _) => continue,
                (_, "DELETE") => "seq=old.seq",
                _ => "seq=new.seq",
            };
            tx.execute_batch(&format!("CREATE TRIGGER extra_{table}_{event} AFTER {event} ON {table} BEGIN
 UPDATE search_docs SET extra=coalesce((SELECT group_concat(term,' ') FROM search_extra WHERE seq=search_docs.seq),'') WHERE {condition}; END;"))?;
        }
    }
    Ok(())
}
pub fn maintain(db: &Connection, rebuild: bool) -> Result<()> {
    let tx = db
        .is_autocommit()
        .then(|| db.unchecked_transaction())
        .transpose()?;
    // Preserve seq, which owns user tags and custom fields. Never transfer
    // mappings between workspaces to "fix" an inconsistent foreign identity.
    let different = "(d.kind,d.title,d.body,d.created,d.modified,d.media,d.bytes,d.domain) IS NOT
        (s.kind,s.title,s.body,s.created,s.modified,s.media,s.bytes,s.domain)";
    let extra = "coalesce((SELECT group_concat(term,' ') FROM search_extra WHERE seq=d.seq),'')";
    if rebuild {
        db.execute("INSERT INTO search_fts(search_fts) VALUES('rebuild')", [])?;
        db.execute_batch(&format!("
          {QUEUE} {REQUEUE};
          {PROJECT} s WHERE NOT EXISTS(SELECT 1 FROM search_docs d WHERE d.scope=s.scope AND d.id=s.id);
          UPDATE search_docs AS d SET (kind,title,body,created,modified,media,bytes,domain)=
           (s.kind,s.title,s.body,s.created,s.modified,s.media,s.bytes,s.domain)
           FROM search_source s WHERE d.scope=s.scope AND d.id=s.id AND d.w=s.w AND {different};
          UPDATE search_docs AS d SET extra={extra} WHERE d.extra IS NOT {extra};"))?;
    }
    // Older triggers aggregate tags and typed fields without ORDER BY.
    // A different SQLite query plan can concatenate the same terms in a
    // different order. Check coverage and length without rejecting that case.
    let invalid = format!("SELECT 1 FROM search_source s LEFT JOIN search_docs d USING(scope,id,w)
        WHERE d.seq IS NULL OR {different}
        OR length(d.extra) <> length({extra})
        OR EXISTS(SELECT 1 FROM search_extra WHERE seq=d.seq AND instr(' '||d.extra||' ',' '||term||' ')=0)
        UNION ALL SELECT 1 WHERE (SELECT count(*) FROM search_source)<>(SELECT count(*) FROM search_docs) LIMIT 1");
    if db.prepare(&invalid)?.exists([])? {
        return Err(crate::error::Error::Damaged);
    }
    db.execute(
        "INSERT INTO search_fts(search_fts,rank) VALUES('integrity-check',1)",
        [],
    )?;
    if let Some(tx) = tx {
        tx.commit()?
    }
    Ok(())
}
