//! Page-local compare-and-swap. No filesystem access or document mutation.
use super::{advanced::Vector, Store};
use crate::{
    domain::{ensure, valid_id, valid_revision},
    error::{Error, Result},
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Mark {
    rect: Rect,
    text: String,
    vector: Vector,
    stamp: i64,
}

impl Mark {
    pub(super) fn check(&self) -> Result<()> {
        let Rect {
            x,
            y,
            width,
            height,
        } = self.rect;
        // One thousand logical units on the longest side. Leave a margin
        // for stroke caps that extend past the edge of a page.
        ensure(
            (-1000.0..=1000.).contains(&x)
                && (-1000.0..=1000.).contains(&y)
                && width > 0.
                && height > 0.
                && width <= 1200.
                && height <= 1200.
                && x + width >= 0.
                && y + height >= 0.
                && self.text.len() <= 2048
                && !self.text.contains('\0')
                && valid_revision(self.stamp),
        )?;
        self.vector.validate()
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Operation {
    Read {
        after: String,
    },
    Write {
        id: String,
        expected: i64,
        mark: Option<Mark>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    asset: String,
    hash: String,
    revision: i64,
    page: u16,
    action: Operation,
}
impl Request {
    pub fn writes(&self) -> bool {
        matches!(self.action, Operation::Write { .. })
    }
}

impl Store {
    pub fn annotations(&mut self, w: &str, q: Request) -> Result<Value> {
        let Request {
            asset,
            hash,
            revision,
            page,
            action,
        } = q;
        ensure(
            valid_id(w)
                && valid_id(&asset)
                && valid_revision(revision)
                && hash.len() == 64
                && hash.bytes().all(|c| c.is_ascii_hexdigit())
                && page <= 5000,
        )?;
        let tx = self.0.transaction()?;
        if !tx
            .prepare_cached(
                "SELECT 1 FROM assets a JOIN file_assets f ON f.workspace=a.workspace AND f.id=a.id
             WHERE a.workspace=?1 AND a.id=?2 AND a.revision=?3 AND f.hash=?4
             AND f.status='available' AND ((a.media_type='application/pdf' AND ?5>0)
             OR (?5=0 AND (a.media_type LIKE 'image/%' OR a.media_type='application/octet-stream')))",
            )?
            .exists(params![w, asset, revision, hash, page])?
        {
            return Err(Error::Conflict);
        }
        let layer = tx
            .query_row(
                "SELECT number,revision FROM annotation_pages
             WHERE workspace=?1 AND asset=?2 AND digest=?3 AND page=?4",
                params![w, asset, hash, page],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?;
        let result = match action {
            Operation::Read { after } => {
                ensure(after.is_empty() || valid_id(&after))?;
                let (number, version) = layer.unwrap_or((0, 0));
                let mut stmt=tx.prepare_cached(
                    "SELECT id,mark FROM annotation_marks WHERE layer=? AND id>? ORDER BY id LIMIT 101"
                )?;
                let mut query = stmt.query(params![number, after])?;
                let mut bytes = 0;
                let mut rows = Vec::new();
                let mut more = false;
                while let Some(r) = query.next()? {
                    let body = r.get_ref(1)?.as_str().map_err(|_| Error::Damaged)?;
                    bytes += body.len();
                    if bytes > 384 * 1024 || rows.len() == 100 {
                        more = true;
                        break;
                    }
                    let mark: Mark = serde_json::from_str(body).map_err(|_| Error::Damaged)?;
                    mark.check()?;
                    rows.push(json!({"id":r.get::<_,String>(0)?,"mark":mark}));
                }
                json!({"revision":version,"rows":rows,"more":more})
            }
            Operation::Write { id, expected, mark } => {
                ensure(valid_id(&id) && valid_revision(expected))?;
                if layer.map_or(0, |(_, v)| v) != expected {
                    return Err(Error::Conflict);
                }
                let number = if let Some((number, _)) = layer {
                    number
                } else {
                    tx.execute(
                        "INSERT INTO annotation_pages(workspace,asset,digest,page) VALUES(?,?,?,?)",
                        params![w, asset, hash, page],
                    )?;
                    tx.last_insert_rowid()
                };
                if let Some(value) = mark {
                    value.check()?;
                    let body = serde_json::to_string(&value).map_err(|_| Error::Invalid)?;
                    ensure(body.len() <= 65536)?;
                    tx.execute(
                        "INSERT INTO annotation_marks(layer,id,mark) VALUES(?,?,?)
                         ON CONFLICT(layer,id) DO UPDATE SET mark=excluded.mark",
                        params![number, id, body],
                    )?;
                    // Indexed byte counts, independent of original asset size.
                    let (count,total):(i64,i64)=tx.query_row(
                        "SELECT count(*),sum(length(CAST(mark AS BLOB))) FROM annotation_marks WHERE layer=?",
                        [number],|r|Ok((r.get(0)?,r.get(1)?)))?;
                    ensure(count <= 2500 && total <= 4 * 1024 * 1024)?;
                } else if tx.execute(
                    "DELETE FROM annotation_marks WHERE layer=? AND id=?",
                    params![number, id],
                )? != 1
                {
                    return Err(Error::Conflict);
                }
                tx.execute(
                    "UPDATE annotation_pages SET revision=revision+1 WHERE number=?",
                    [number],
                )?;
                json!(expected + 1)
            }
        };
        tx.commit()?;
        Ok(result)
    }
}
