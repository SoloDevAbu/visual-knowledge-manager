//! Stage one bounded gesture on the existing writer. No transaction or database
//! lock survives an IPC call. A missing or superseded chunk cannot commit.
use super::{
    canvas::{decode, BoardRef, Shape, PROJECTION},
    Store,
};
use crate::{
    domain::{ensure, title_ok, valid_id, valid_revision, MAX_BATCH},
    error::{Error, Result},
};
use rusqlite::{params, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
const CHUNK_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Card {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bookmark: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<super::assets::Badge>,
    pub title: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub rich: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document: Option<serde_json::Value>,
    pub revision: i64,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vector: Option<super::advanced::Vector>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub org: Option<super::advanced::Org>,

    pub id: String,
    pub item: String,
    pub revision: i64,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z: i32,
    pub style: u8,
    pub color: u8,
    pub cluster: Option<String>,
    #[serde(default)]
    pub stationary: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copy_of: Option<String>,
    pub whole_group: Option<String>,
    pub remove: bool,
    pub card: Option<Card>,
    pub restore: Option<i64>,
    pub item_revision: Option<i64>,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Gesture {
    pub token: String,
    pub offset: usize,
    pub total: usize,
    pub edits: Vec<Edit>,
}
pub(super) struct Pending {
    received: Instant,
    body_bytes: usize,
    stroke_bytes: usize,
    target: BoardRef,
    gesture: Gesture,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Stack {
    pub limit: Option<u16>,
    pub ascending: bool,
    pub after: Option<(i32, String)>,
    pub cluster: Option<String>,
}
impl Edit {
    fn validate(&self) -> Result<()> {
        ensure(
            valid_id(&self.id)
                && valid_id(&self.item)
                && valid_revision(self.revision)
                && self.item_revision.is_none_or(valid_revision)
                && self.whole_group.as_deref().is_none_or(valid_id)
                && self.cluster.as_deref().is_none_or(valid_id)
                && self.style <= 2
                && self.color <= 5
                && [self.x, self.y, self.width, self.height]
                    .iter()
                    .all(|v| v.abs() <= 1e12)
                && self.width > 0.
                && self.height > 0.
                && (self.vector.is_some()
                    || self.style == 0
                    || (self.width >= 96. && self.height >= 56.))
                && self
                    .restore
                    .is_none_or(|v| valid_revision(v) && self.revision == 0 && v > 0),
        )?;
        if self.remove {
            ensure(self.revision > 0 && self.card.is_none())?;
        }
        if let Some(c) = &self.card {
            ensure(
                self.style > 0
                    && c.bookmark.is_none()
                    && c.file.as_ref().is_none_or(|f| {
                        self.style == 1
                            && c.text.is_empty()
                            && valid_id(&f.id)
                            && f.media.len() <= 80
                            && f.status.len() <= 16
                    })
                    && c.rich == c.document.is_some()
                    && (!c.rich || self.style == 2)
                    && valid_revision(c.revision)
                    && (self.revision == 0) == (c.revision == 0)
                    && title_ok(&c.title)
                    && c.text.len() <= 1500
                    && !c
                        .text
                        .chars()
                        .any(|ch| ch.is_control() && !matches!(ch, '\t' | '\n')),
            )?;
        }
        Ok(())
    }
    pub(super) fn write(&self, db: &rusqlite::Connection, t: &BoardRef, now: i64) -> Result<()> {
        let Self {
            id,
            item,
            revision,
            x,
            y,
            width,
            height,
            z,
            style,
            color,
            cluster,
            ..
        } = self;
        let BoardRef { workspace, board } = t;
        if let Some(c) = &self.card {
            if c.revision == 0 {
                let sql = "INSERT INTO items(id,workspace,title,content,format_version,created_at,updated_at,revision)
                           VALUES(?1,?2,?3,?4,1,?5,?5,1)";
                db.prepare_cached(sql)?
                    .execute(params![item, workspace, c.title, c.text, now])?;
            } else {
                let sql = "UPDATE items SET title=?3,content=?4,updated_at=?5,revision=revision+1
                           WHERE id=?1 AND workspace=?2 AND revision=?6";
                if db
                    .prepare_cached(sql)?
                    .execute(params![item, workspace, c.title, c.text, now, c.revision])?
                    != 1
                {
                    return Err(Error::Conflict);
                }
            }
            if let Some(file) = &c.file {
                if c.revision == 0 {
                    let inserted=db.prepare_cached("INSERT INTO asset_refs(id,workspace,item,asset,created_at,updated_at,revision)
                   SELECT lower(hex(randomblob(16))),workspace,?1,id,?4,?4,1 FROM file_assets WHERE workspace=?2 AND id=?3")?.execute(params![item,workspace,file.id,now])?;
                    ensure(inserted == 1)?;
                    db.execute("INSERT INTO file_cards SELECT item,id FROM asset_refs WHERE item=?1 AND asset=?2",params![item,file.id])?;
                }
            }
            if c.revision > 0 {
                let matching=db.prepare_cached("SELECT (SELECT r.asset FROM file_cards c JOIN asset_refs r ON c.ref=r.id WHERE c.item=?1) IS ?2")?.query_row(params![item,c.file.as_ref().map(|f|&f.id)],|r|r.get::<_,bool>(0))?;
                ensure(matching)?;
            }
            if let Some(doc) = &c.document {
                let (json, text) = super::notes::encode(db, workspace, doc, &c.text)?;
                db.prepare_cached("INSERT INTO note_documents(item,format_version,document,plain_text)
                VALUES(?1,3,?2,?3) ON CONFLICT(item) DO UPDATE SET format_version=3,document=excluded.document,plain_text=excluded.plain_text")?.execute(params![item,json,text])?;
            } else if c.revision > 0
                && db
                    .prepare_cached("SELECT 1 FROM note_documents WHERE item=?1")?
                    .exists([item])?
            {
                return Err(Error::Conflict);
            }
        } else if let Some(expected) = self.item_revision {
            if !db
                .prepare_cached("SELECT 1 FROM items WHERE id=?1 AND workspace=?2 AND revision=?3")?
                .exists(params![item, workspace, expected])?
            {
                return Err(Error::Conflict);
            }
        }
        let n = if self.remove {
            let sql = "DELETE FROM placements WHERE id=?1 AND workspace=?2 AND board=?3 AND item=?4 AND revision=?5";
            db.prepare_cached(sql)?
                .execute(params![id, workspace, board, item, revision])?
        } else if *revision == 0 {
            let sql = "INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,style,color,cluster,created_at,updated_at,revision)
                       VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?13,?14)";
            db.prepare_cached(sql)?.execute(params![
                id,
                workspace,
                board,
                item,
                x,
                y,
                width,
                height,
                z,
                style,
                color,
                cluster,
                now,
                self.restore.unwrap_or(0) + 1
            ])?
        } else {
            // UPDATE OF triggers fire even when a value stays identical.
            // Verify the hint against the database before skipping the R-tree.
            let sql = if self.stationary {
                "UPDATE placements SET z=?9,style=?10,color=?11,cluster=?12,
                updated_at=?13,revision=revision+1 WHERE id=?1 AND workspace=?2 AND board=?3 AND item=?4 AND revision=?14
                AND x=?5 AND y=?6 AND width=?7 AND height=?8"
            } else {
                "UPDATE placements SET x=?5,y=?6,width=?7,height=?8,z=?9,style=?10,color=?11,cluster=?12,
                       updated_at=?13,revision=revision+1 WHERE id=?1 AND workspace=?2 AND board=?3 AND item=?4 AND revision=?14"
            };
            db.prepare_cached(sql)?.execute(params![
                id, workspace, board, item, x, y, width, height, z, style, color, cluster, now,
                revision
            ])?
        };
        if n != 1 {
            return Err(Error::Conflict);
        }
        Ok(())
    }
}
impl Store {
    pub(crate) fn pending_timeout(&mut self) -> Option<Duration> {
        let remaining = CHUNK_TIMEOUT.checked_sub(self.1.as_ref()?.received.elapsed());
        if remaining.is_none() {
            self.1 = None;
        }
        remaining
    }
    pub fn edit(&mut self, target: BoardRef, chunk: Gesture) -> Result<()> {
        // Consume staging before validation. A failed continuation must
        // never leave a partially rejected gesture eligible for commit.
        let staged = self.1.take();
        target.validate()?;
        ensure(
            valid_id(&chunk.token)
                && (1..=12000).contains(&chunk.total)
                && (1..=MAX_BATCH).contains(&chunk.edits.len())
                && chunk.offset <= chunk.total
                && chunk.offset + chunk.edits.len() <= chunk.total,
        )?;
        let mut body_bytes = 0;
        let mut stroke_bytes = 0;
        for e in &chunk.edits {
            e.validate()?;
            ensure(self.2 || e.vector.is_none() && e.org.is_none())?;
            ensure(
                e.copy_of
                    .as_deref()
                    .is_none_or(|id| valid_id(id) && e.revision == 0 && e.restore.is_none()),
            )?;
            stroke_bytes += super::advanced::validate(e)?;
            if let Some(doc) = e.card.as_ref().and_then(|c| c.document.as_ref()) {
                body_bytes += doc.to_string().len();
                ensure(body_bytes <= 200 * 1024)?;
            }
        }
        let mut gesture = chunk;
        if gesture.offset > 0 {
            let pending = staged
                .filter(|p| p.received.elapsed() < CHUNK_TIMEOUT)
                .ok_or(Error::Conflict)?;
            if pending.target.board != target.board
                || pending.target.workspace != target.workspace
                || pending.gesture.token != gesture.token
                || pending.gesture.total != gesture.total
                || pending.gesture.edits.len() != gesture.offset
            {
                return Err(Error::Conflict);
            }
            stroke_bytes += pending.stroke_bytes;
            body_bytes += pending.body_bytes;
            ensure(body_bytes <= 200 * 1024)?;
            let mut previous = pending.gesture;
            previous.edits.append(&mut gesture.edits);
            gesture = previous;
        }
        ensure(stroke_bytes <= 8 * 1024 * 1024)?;
        if gesture.edits.len() != gesture.total {
            self.1 = Some(Pending {
                target,
                gesture,
                received: Instant::now(),
                body_bytes,
                stroke_bytes,
            });
            return Ok(());
        }
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now: i64 = tx.query_row(
            "SELECT CAST(unixepoch('subsec')*1000 AS INTEGER)",
            [],
            |r| r.get(0),
        )?;
        let mut ids = std::collections::HashSet::new();
        let mut groups = std::collections::HashSet::new();
        for edit in &gesture.edits {
            ensure(ids.insert(&edit.id))?;
            if let Some(group) = &edit.whole_group {
                groups.insert(group);
            }
        }
        // A member can be added between paged selection and commit without
        // changing the revisions of the original members.
        for group in groups {
            let mut stmt = tx.prepare_cached(
                "SELECT id FROM placements WHERE board=?1 AND cluster=?2 LIMIT 12001",
            )?;
            for row in stmt.query_map(params![target.board, group], |r| r.get::<_, String>(0))? {
                if !ids.contains(&row?) {
                    return Err(Error::Conflict);
                }
            }
        }
        let mut roots = std::collections::HashSet::new();
        for edit in &gesture.edits {
            if self.2 {
                super::advanced::write(&tx, edit, &target, &mut roots, now)?;
            } else {
                edit.write(&tx, &target, now)?;
            }
        }
        super::advanced::copy_wires(&tx, &target, &gesture.edits)?;
        super::advanced::check(&tx, &target.board, roots)?;
        tx.commit()?;
        Ok(())
    }
    pub fn stack(&self, target: &BoardRef, q: &Stack) -> Result<Vec<Shape>> {
        target.validate()?;
        let limit = q.limit.unwrap_or(crate::domain::MAX_PAGE);
        ensure(
            (1..=crate::domain::MAX_PAGE).contains(&limit)
                && q.cluster.as_deref().is_none_or(valid_id)
                && q.after.as_ref().is_none_or(|(_, id)| valid_id(id)),
        )?;
        let (dir, cmp) = if q.ascending {
            ("ASC", ">")
        } else {
            ("DESC", "<")
        };
        let cluster = if q.cluster.is_some() {
            "AND p.cluster=?3"
        } else {
            ""
        };
        let cursor = if q.after.is_some() {
            format!("AND (p.z,p.id){cmp}(?4,?5)")
        } else {
            String::new()
        };
        let art = if self.2 { ",p.art" } else { "" };
        let sql = format!(
            "SELECT {PROJECTION}{art} FROM placements p JOIN items i ON i.id=p.item
     WHERE p.board=?1 AND p.workspace=?2 {cluster} {cursor} ORDER BY p.z {dir},p.id {dir} LIMIT ?6"
        );
        let mut stmt = self.0.prepare_cached(&sql)?;
        let rows = stmt.query_map(
            params![
                target.board,
                target.workspace,
                q.cluster,
                q.after.as_ref().map(|a| a.0),
                q.after.as_ref().map(|a| &a.1),
                limit
            ],
            decode,
        )?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

#[test]
fn expired_staging_drops_without_another_edit() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    assert_eq!(db.pending_timeout(), None);
    db.1 = Some(Pending {
        body_bytes: 0,
        stroke_bytes: 0,
        received: Instant::now(),
        target: BoardRef {
            workspace: "a".repeat(32),
            board: "b".repeat(32),
        },
        gesture: Gesture {
            token: "c".repeat(32),
            offset: 0,
            total: 2,
            edits: Vec::new(),
        },
    });
    assert!(db.pending_timeout().is_some());
    db.1.as_mut().unwrap().received -= CHUNK_TIMEOUT;
    assert_eq!(db.pending_timeout(), None);
    assert!(db.1.is_none());
}
