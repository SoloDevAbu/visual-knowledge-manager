//! Board-scoped projections. R-tree coordinates round out to float32, so
//! membership is always decided against the original double-precision bounds.
use super::Store;
use crate::{
    domain::{ensure, valid_id, valid_revision, MAX_PAGE},
    error::{Error, Result},
};
use rusqlite::params;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardRef {
    pub workspace: String,
    pub board: String,
}
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Camera {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
    pub grid: bool,
    pub revision: i64,
}
#[derive(Debug, Serialize, Deserialize, Copy, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Rect {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}
impl Rect {
    pub(super) fn valid(self) -> bool {
        self.left < self.right
            && self.top < self.bottom
            && [self.left, self.top, self.right, self.bottom]
                .iter()
                .all(|v| v.abs() <= 1e16)
    }
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Viewport {
    pub bounds: Rect,
    pub exclude: Option<Rect>,
    pub after: Option<(i32, String)>,
    pub limit: u16,
}
#[derive(Debug, Serialize)]
pub struct Shape {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vector: Option<super::advanced::Vector>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub org: Option<super::advanced::Org>,

    pub id: String,
    pub item: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z: i32,
    pub revision: i64,
    pub style: u8,
    pub color: u8,
    pub cluster: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub card: Option<super::edits::Card>,
}
pub(super) const PROJECTION:&str="p.id,p.item,p.x,p.y,p.width,p.height,p.z,p.revision,p.style,p.color,p.cluster,
 CASE WHEN p.style>0 THEN i.title END,CASE WHEN p.style>0 THEN substr(i.content,1,1500) END,i.revision,
 CASE WHEN p.style>0 THEN length(CAST(i.content AS BLOB)) END,
 CASE WHEN p.style=2 THEN EXISTS(SELECT 1 FROM note_documents d WHERE d.item=p.item) ELSE 0 END,
 CASE WHEN p.style=1 THEN (SELECT json_array(a.id,a.bytes,a.media_type,f.source IS NOT NULL,f.status,a.revision)
 FROM file_cards c JOIN asset_refs r ON c.ref=r.id JOIN file_assets f ON f.id=r.asset JOIN assets a ON a.id=r.asset WHERE c.item=p.item) END,
 CASE WHEN p.style=1 THEN (SELECT json_object('domain',domain,'status',status,'image',image,'icon',icon,'revision',revision) FROM bookmarks WHERE item=p.item) END";
pub(super) fn decode(r: &rusqlite::Row) -> rusqlite::Result<Shape> {
    let art = if r.as_ref().column_count() == 19 {
        r.get::<_, Option<String>>(18)?
            .map(|s| {
                serde_json::from_str::<super::advanced::Art>(&s)
                    .map_err(|_| rusqlite::Error::InvalidQuery)
            })
            .transpose()?
            .unwrap_or_default()
    } else {
        Default::default()
    };
    Ok(Shape {
        vector: art.vector,
        org: art.org,
        id: r.get(0)?,
        item: r.get(1)?,
        x: r.get(2)?,
        y: r.get(3)?,
        width: r.get(4)?,
        height: r.get(5)?,
        z: r.get(6)?,
        revision: r.get(7)?,
        style: r.get(8)?,
        color: r.get(9)?,
        cluster: r.get(10)?,
        card: if r.get::<_, Option<i64>>(14)?.is_some_and(|n| n <= 1500) {
            Some(super::edits::Card {
                bookmark: r
                    .get::<_, Option<String>>(17)?
                    .map(|v| serde_json::from_str(&v).map_err(|_| rusqlite::Error::InvalidQuery))
                    .transpose()?,
                file: r
                    .get::<_, Option<String>>(16)?
                    .map(|json| -> rusqlite::Result<_> {
                        let (id, bytes, media, linked, status, revision): (
                            String,
                            i64,
                            String,
                            i64,
                            String,
                            i64,
                        ) = serde_json::from_str(&json)
                            .map_err(|_| rusqlite::Error::InvalidQuery)?;
                        Ok(super::assets::Badge {
                            id,
                            bytes,
                            media,
                            linked: linked != 0,
                            status,
                            revision,
                        })
                    })
                    .transpose()?,
                title: r.get(11)?,
                text: r.get(12)?,
                rich: r.get(15)?,
                document: None,
                revision: r.get(13)?,
            })
        } else {
            None
        },
    })
}
impl BoardRef {
    pub(super) fn validate(&self) -> Result<()> {
        ensure(valid_id(&self.board) && valid_id(&self.workspace))
    }
}
const CANDIDATES: &str = "r.b0<=?1 AND r.b1>=?1
 AND r.x0<=?4 AND r.x1>=?2 AND r.y0<=?5 AND r.y1>=?3";
impl Store {
    pub fn camera(&self, target: &BoardRef) -> Result<Camera> {
        target.validate()?;
        Ok(self
            .0
            .prepare_cached(
                "SELECT x,y,zoom,grid,revision FROM board_views WHERE workspace=?1 AND board=?2",
            )?
            .query_row(params![target.workspace, target.board], |r| {
                Ok(Camera {
                    x: r.get(0)?,
                    y: r.get(1)?,
                    zoom: r.get(2)?,
                    grid: r.get(3)?,
                    revision: r.get(4)?,
                })
            })?)
    }
    pub fn save_camera(&mut self, target: &BoardRef, c: &Camera) -> Result<i64> {
        target.validate()?;
        ensure(
            valid_revision(c.revision)
                && c.x.abs() <= 3e12
                && c.y.abs() <= 3e12
                && (1e-10..=64.).contains(&c.zoom),
        )?;
        let changed = self
            .0
            .prepare_cached(
                "UPDATE board_views SET x=?3,y=?4,zoom=?5,grid=?6,revision=revision+1
             WHERE workspace=?1 AND board=?2 AND revision=?7",
            )?
            .execute(params![
                target.workspace,
                target.board,
                c.x,
                c.y,
                c.zoom,
                c.grid,
                c.revision
            ])?;
        if changed == 0 {
            // A deleted board has no view left to save. Distinguish that
            // from a conflicting write to a board which is still open.
            self.camera(target)?;
            return Err(Error::Conflict);
        }
        Ok(c.revision + 1)
    }
    pub fn extent(&self, target: &BoardRef) -> Result<Option<Rect>> {
        target.validate()?;
        let mut stmt = self.0.prepare_cached(
            "SELECT min(x),min(y),max(x+width),max(y+height) FROM placements
             WHERE workspace=?1 AND board=?2",
        )?;
        Ok(
            stmt.query_row(params![target.workspace, target.board], |r| {
                let Some(left) = r.get(0)? else {
                    return Ok(None);
                };
                Ok(Some(Rect {
                    left,
                    top: r.get(1)?,
                    right: r.get(2)?,
                    bottom: r.get(3)?,
                }))
            })?,
        )
    }
    pub fn viewport(&self, target: &BoardRef, q: &Viewport) -> Result<Vec<Shape>> {
        target.validate()?;
        ensure(
            q.bounds.valid()
                && q.exclude.is_none_or(Rect::valid)
                && (1..=MAX_PAGE).contains(&q.limit)
                && q.after.as_ref().is_none_or(|(_, id)| valid_id(id)),
        )?;
        let tx = self.0.unchecked_transaction()?;
        let number: i64 = tx
            .prepare_cached("SELECT number FROM board_views WHERE workspace=?1 AND board=?2")?
            .query_row(params![target.workspace, target.board], |r| r.get(0))?;
        let b = q.bounds;
        // Sparse pages seek by R-tree. For a dense view, walk the ordered board
        // index instead of re-sorting thousands of hits for each 100-row page.
        let dense = tx
            .prepare_cached(&format!(
                "SELECT 1 FROM placement_bounds r WHERE {CANDIDATES} LIMIT 1 OFFSET 512"
            ))?
            .exists(params![number, b.left, b.top, b.right, b.bottom])?;
        let from = if dense {
            "FROM placements p INDEXED BY placement_stack LEFT JOIN items i ON p.style>0 AND i.id=p.item WHERE 1"
                .to_string()
        } else {
            format!(
                "FROM placement_bounds r CROSS JOIN placement_keys k CROSS JOIN placements p LEFT JOIN items i ON p.style>0 AND i.id=p.item
                WHERE {CANDIDATES} AND k.number=r.number AND p.id=k.id"
            )
        };
        let e = q.exclude.unwrap_or(b);
        let cursor = if q.after.is_some() {
            "AND (p.z,p.id)<(?12,?13)"
        } else {
            ""
        };
        let (art, visible) = if self.2 {
            (",p.art", "AND json_extract(p.art,'$.org.hidden') IS NOT 1")
        } else {
            ("", "")
        };
        let sql = format!(
            "SELECT {PROJECTION}{art} {from} {visible}
 AND p.board=?6 AND p.x<=?4 AND p.x+p.width>=?2 AND p.y<=?5 AND p.y+p.height>=?3
 AND (?7 OR p.x>?10 OR p.x+p.width<?8 OR p.y>?11 OR p.y+p.height<?9)
 {cursor} ORDER BY p.z DESC,p.id DESC LIMIT ?14"
        );
        let mut stmt = tx.prepare_cached(&sql)?;
        let rows = stmt.query_map(
            params![
                number,
                b.left,
                b.top,
                b.right,
                b.bottom,
                target.board,
                q.exclude.is_none(),
                e.left,
                e.top,
                e.right,
                e.bottom,
                q.after.as_ref().map(|c| c.0),
                q.after.as_ref().map(|c| &c.1),
                q.limit
            ],
            decode,
        )?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
