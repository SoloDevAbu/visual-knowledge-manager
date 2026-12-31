//! Bounded placement metadata. Geometry and content still use the canvas transaction.
use super::{canvas::BoardRef, edits::Edit, Store};
use crate::{
    domain::{ensure, valid_id},
    error::{Error, Result},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Vector {
    pub kind: String,
    color: String,
    fill: String,
    width: u8,
    opacity: u8,
    dash: u8,
    angle: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    points: Option<Vec<u16>>,
}
impl Vector {
    pub fn validate(&self) -> Result<()> {
        fn color(s: &str) -> bool {
            s.len() == 7
                && s.starts_with('#')
                && s.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
        }
        ensure(
            color(&self.color)
                && (self.fill == "none" || color(&self.fill))
                && (1..=48).contains(&self.width)
                && (1..=100).contains(&self.opacity)
                && self.angle < 360
                && self.dash < 3,
        )?;
        ensure(match self.kind.as_str() {
            "pen" | "pencil" | "highlighter" => self.points.as_ref().is_some_and(|p| {
                (3..=6144).contains(&p.len()) && p.len() % 3 == 0 && p.iter().all(|&n| n <= 4095)
            }),
            "rect" | "round" | "ellipse" | "circle" | "triangle" | "diamond" | "line" | "arrow"
            | "sticky" => self.points.is_none(),
            _ => false,
        })
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(deny_unknown_fields, default)]
pub struct Org {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) inner: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) path: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rank: Option<i32>,
    locked: bool,
    collapsed: bool,
    pub(crate) hidden: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct Art {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vector: Option<Vector>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub org: Option<Org>,
}
pub(crate) fn validate(e: &Edit) -> Result<usize> {
    if let Some(v) = &e.vector {
        ensure(
            e.style == 1
                && e.width >= 1.
                && e.height >= 1.
                && e.card.as_ref().is_none_or(|c| c.file.is_none()),
        )?;
        v.validate()?;
    }
    if let Some(g) = &e.org {
        ensure(
            g.path.len() <= 16
                && g.path.iter().all(|id| valid_id(id) && id != &e.id)
                && g.inner.as_deref().is_none_or(valid_id),
        )?;
        if let Some(kind) = &g.kind {
            ensure(
                matches!(kind.as_str(), "frame" | "section" | "group")
                    && e.vector.is_none()
                    && e.style == 1,
            )?
        } else {
            ensure(!g.collapsed && g.rank.is_none())?
        }
        if let Some(owner) = g.path.first().or(g.kind.as_ref().map(|_| &e.id)) {
            ensure(e.cluster.as_ref() == Some(owner))?
        } else {
            ensure(!g.hidden)?
        }
    }
    Ok(e.vector
        .as_ref()
        .and_then(|v| v.points.as_ref())
        .map_or(0, |p| p.len() * 2))
}
pub(crate) fn write(
    db: &Connection,
    e: &Edit,
    t: &BoardRef,
    roots: &mut HashSet<String>,
    now: i64,
) -> Result<()> {
    if e.revision > 0 {
        let old = db
            .prepare_cached(
                "SELECT cluster,art,x,y,width,height,z,color,style FROM placements
             WHERE board=? AND id=? AND art IS NOT NULL",
            )?
            .query_row(params![t.board, e.id], |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, String>(1)?,
                    [
                        r.get::<_, f64>(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ],
                    r.get::<_, u8>(7)?,
                    r.get::<_, u8>(8)?,
                ))
            })
            .optional()?;
        if let Some((cluster, body, geometry, color, style)) = old {
            let previous: Art = serde_json::from_str(&body).map_err(|_| Error::Damaged)?;
            ensure(e.remove || previous.vector.is_none() || e.vector.is_some())?;
            let mut org = previous.org.unwrap_or_default();
            if org.locked {
                org.locked = false;
                ensure(
                    !e.remove
                        && e.card.is_none()
                        && cluster == e.cluster
                        && geometry == [e.x, e.y, e.width, e.height, e.z as f64]
                        && color == e.color
                        && style == e.style
                        && previous.vector == e.vector
                        && e.org.clone().unwrap_or_default() == org,
                )?
            }
            roots.extend(cluster);
        }
    }
    e.write(db, t, now)?;
    if !e.remove {
        let art = if e.vector.is_none() && e.org.is_none() {
            None
        } else {
            Some(
                serde_json::to_string(&Art {
                    vector: e.vector.clone(),
                    org: e.org.clone(),
                })
                .map_err(|_| Error::Invalid)?,
            )
        };
        if art.is_some() || e.revision > 0 {
            db.prepare_cached("UPDATE placements SET art=? WHERE id=? AND art IS NOT ?")?
                .execute(params![art, e.id, art])?;
        }
        roots.extend(e.cluster.clone());
    }
    Ok(())
}
// Verify the resulting hierarchy once per touched root, after all chunks and
// before commit. Prefix equality rules out cycles and missing intermediate parents.
pub(crate) fn check(db: &Connection, board: &str, roots: HashSet<String>) -> Result<()> {
    let mut stmt=db.prepare_cached("SELECT id,json_extract(art,'$.org') FROM placements WHERE board=? AND cluster=? LIMIT 12001")?;
    for root in roots {
        let mut members = HashMap::new();
        for row in stmt.query_map(params![board, root], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })? {
            let (id, body) = row?;
            let org: Org = serde_json::from_str(body.as_deref().unwrap_or("{}"))
                .map_err(|_| Error::Damaged)?;
            members.insert(id, org);
        }
        ensure(members.len() <= 12000)?;
        let container = members.get(&root).is_some_and(|o| o.kind.is_some());
        for (id, org) in &members {
            if container && *id != root {
                ensure(org.path.first() == Some(&root))?
            }
            let mut hidden = false;
            for (i, p) in org.path.iter().enumerate() {
                let parent = members.get(p).ok_or(Error::Invalid)?;
                ensure(parent.kind.is_some() && parent.path == org.path[..i])?;
                hidden |= parent.collapsed;
            }
            ensure(hidden == org.hidden)?;
        }
    }
    Ok(())
}

impl Store {
    pub fn overview(&self, target: &BoardRef, frames: bool, after: &str) -> Result<Value> {
        target.validate()?;
        ensure(after.is_empty() || valid_id(after))?;
        let sql = if frames {
            "SELECT json_object('id',p.id,'item',p.item,'x',p.x,'y',p.y,'width',p.width,'height',p.height,'style',p.style,'color',p.color,'revision',p.revision,'z',p.z,'cluster',p.cluster,'card',json_object('title',i.title,'text','','revision',i.revision),'org',json_extract(p.art,'$.org'))
 FROM placements p JOIN items i ON p.item=i.id WHERE p.board=? AND p.workspace=? AND p.id>? AND json_extract(p.art,'$.org.kind') IS NOT NULL ORDER BY p.id LIMIT 100"
        } else {
            "SELECT json_object('id',id,'x',x,'y',y,'width',width,'height',height) FROM placements WHERE board=? AND workspace=? AND id>? AND json_extract(art,'$.org.hidden') IS NOT 1 ORDER BY id LIMIT 100"
        };
        let mut stmt = self.0.prepare_cached(sql)?;
        let mut out = Vec::new();
        for r in stmt.query_map(params![target.board, target.workspace, after], |r| {
            r.get::<_, String>(0)
        })? {
            out.push(serde_json::from_str::<Value>(&r?).map_err(|_| Error::Damaged)?);
        }
        ensure(
            serde_json::to_vec(&out).map_err(|_| Error::Worker)?.len()
                <= crate::domain::MAX_RESPONSE,
        )?;
        Ok(json!(out))
    }
}
pub(super) fn duplicate(tx: &Connection, board: &str) -> Result<()> {
    // IDs of container placements are also the root cluster keys.
    tx.execute_batch("CREATE UNIQUE INDEX temp.fresh_lookup ON copied(fresh)")?;
    tx.execute("UPDATE placements AS n SET cluster=coalesce((SELECT fresh FROM copied WHERE old=n.cluster),n.cluster),
 art=(SELECT CASE WHEN json_array_length(o.art,'$.org.path')>0 THEN
 json_set(o.art,'$.org.path',json((SELECT json_group_array(m.fresh ORDER BY j.key) FROM json_each(o.art,'$.org.path') j JOIN copied m ON m.old=j.value)))
 ELSE o.art END FROM copied c JOIN placements o ON c.old=o.id WHERE c.fresh=n.id)
 WHERE board=?",[board])?;
    Ok(())
}

// Clone only internal connectors, never outbound paths to unrelated placements.
// The remapping table is transaction-local. Reading the old board is workspace scoped.
pub(super) fn copy_wires(tx: &Connection, t: &BoardRef, edits: &[Edit]) -> Result<()> {
    if !edits.iter().any(|e| e.copy_of.is_some()) {
        return Ok(());
    }
    tx.execute_batch(
        "CREATE TEMP TABLE clones(old TEXT PRIMARY KEY,fresh TEXT UNIQUE) WITHOUT ROWID",
    )?;
    {
        let mut stmt = tx.prepare("INSERT INTO clones VALUES(?,?)")?;
        for e in edits {
            if let Some(old) = &e.copy_of {
                stmt.execute(params![old, e.id])?;
            }
        }
    }
    tx.execute("CREATE TEMP TABLE pairs AS SELECT a.id AS a,b.id AS b,a.item AS source,b.item AS target,c.style
 FROM clones x CROSS JOIN connectors c ON c.a=x.old JOIN clones y ON y.old=c.b
 JOIN boards d ON d.id=c.board AND d.workspace=?1
 JOIN placements a ON a.id=x.fresh AND a.board=?2 JOIN placements b ON b.id=y.fresh AND b.board=?2
 LIMIT 12001",params![t.workspace,t.board])?;
    ensure(tx.query_row("SELECT count(*) FROM pairs", [], |r| r.get::<_, i64>(0))? <= 12000)?;
    tx.execute_batch("CREATE TEMP TABLE new_links AS SELECT lower(hex(randomblob(16))) id,source,target
 FROM pairs p WHERE NOT EXISTS(SELECT 1 FROM relationships r WHERE r.source=p.source AND r.target=p.target) GROUP BY source,target")?;
    tx.execute("INSERT INTO relationships SELECT id,?1,source,target,unixepoch()*1000,unixepoch()*1000,1 FROM new_links",[&t.workspace])?;
    tx.execute_batch("INSERT INTO visual_origins SELECT id FROM new_links")?;
    tx.execute("INSERT INTO connectors(id,board,edge,a,b,style,revision)
 SELECT lower(hex(randomblob(16))),?1,r.id,p.a,p.b,p.style,1 FROM pairs p JOIN relationships r ON r.source=p.source AND r.target=p.target",[&t.board])?;
    tx.execute_batch("DROP TABLE temp.new_links; DROP TABLE temp.pairs; DROP TABLE temp.clones")?;
    Ok(())
}
