//! Item links and board-local geometry share identities only through validated endpoints.
use super::{
    canvas::{self, Rect},
    Store,
};
use crate::{
    domain::{ensure, valid_id, valid_revision, MAX_RESPONSE},
    error::{Error, Result},
};
use rusqlite::{params, Connection, Params};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Style {
    route: u8,
    color: u8,
    width: u8,
    dash: u8,
    both: bool,
    label: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Wire {
    a: String,
    b: String,
    style: Style,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Nodes {
        after: String,
    },
    Locations {
        item: String,
        after: String,
    },
    Neighbors {
        items: Vec<String>,
        incoming: bool,
        offset: u32,
        kind: Option<String>,
    },
    Wires {
        board: String,
        bounds: Rect,
        after: i64,
    },
    Wire {
        board: String,
        id: String,
        revision: i64,
        value: Option<Wire>,
    },
    Link {
        id: String,
        source: String,
        target: String,
        remove: bool,
    },
}
impl Request {
    pub fn writes(&self) -> bool {
        matches!(self, Self::Wire { .. } | Self::Link { .. })
    }
}
fn rows(db: &Connection, sql: &str, args: impl Params) -> Result<Value> {
    let mut stmt = db.prepare_cached(sql)?;
    let page = stmt.query_map(args, |r| r.get::<_, String>(0))?;
    let mut out = vec![];
    for row in page {
        out.push(serde_json::from_str::<Value>(&row?).map_err(|_| Error::Damaged)?);
    }
    Ok(Value::Array(out))
}
fn add(db: &Connection, w: &str, id: &str, a: &str, b: &str) -> Result<()> {
    ensure(a != b && [a, b, id].into_iter().all(valid_id))?;
    if db
        .prepare_cached(
            "SELECT 1 FROM graph_links
         WHERE workspace=?1 AND source=?2 AND target=?3 AND kind='link'",
        )?
        .exists(params![w, a, b])?
    {
        return Err(Error::Conflict);
    }
    db.execute(
        "INSERT INTO relationships VALUES(?1,?2,?3,?4,unixepoch()*1000,unixepoch()*1000,1)",
        params![id, w, a, b],
    )?;
    Ok(())
}
impl Store {
    pub fn graph(&mut self, w: &str, q: Request) -> Result<Value> {
        use Request::*;
        ensure(valid_id(w))?;
        let db = &mut self.0;
        let result = match q {
            Nodes { after } => {
                ensure(after.is_empty() || valid_id(&after))?;
                rows(
                    db,
                    "SELECT json_object('id',id,'title',title,'kind',kind)
                     FROM graph_nodes WHERE workspace=?1 AND id>?2 ORDER BY id LIMIT 100",
                    params![w, after],
                )?
            }
            Locations { item, after } => {
                ensure(valid_id(&item) && (after.is_empty() || valid_id(&after)))?;
                let mut stmt = db.prepare_cached(&format!(
                    "SELECT {},p.board,b.title
                    FROM placements p JOIN boards b ON b.id=p.board JOIN items i ON i.id=p.item
                    WHERE p.workspace=?1 AND p.item=?2 AND p.id>?3 ORDER BY p.id LIMIT 25",
                    canvas::PROJECTION
                ))?;
                let list = stmt
                    .query_map(params![w, item, after], |r| {
                        Ok(json!({
                         "shape":canvas::decode(r)?,
                         "board":r.get::<_,String>(18)?,
                         "name":r.get::<_,String>(19)?
                        }))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Value::Array(list)
            }
            Neighbors {
                items,
                incoming,
                offset,
                kind,
            } => {
                ensure(matches!(kind.as_deref(), None | Some("mention" | "link")))?;
                ensure(
                    !items.is_empty()
                        && items.len() <= 500
                        && items.iter().all(|s| valid_id(s))
                        && offset <= 1_000_000,
                )?;
                let (here, there) = if incoming {
                    ("target", "source")
                } else {
                    ("source", "target")
                };
                let keys = serde_json::to_string(&items).map_err(|_| Error::Invalid)?;
                let sql=format!("SELECT json_object('id',e.id,'source',e.source,'target',e.target,'kind',e.kind,'both',e.both,'visual',e.visual,
 'node',json_object('id',e.{there},'title',coalesce(n.title,'Unavailable item'),'kind',coalesce(n.kind,'missing')))
 FROM graph_links e LEFT JOIN graph_nodes n ON n.workspace=e.workspace AND n.id=e.{there}
 WHERE e.workspace=?1 AND (?4 IS NULL OR e.kind=?4) AND e.{here} IN (SELECT value FROM json_each(?2))
 ORDER BY e.kind,e.id LIMIT 100 OFFSET ?3");
                let edges = rows(db, &sql, params![w, keys, offset, kind])?;
                let count:i64=db.query_row(&format!("SELECT count(*) FROM graph_links
                     WHERE workspace=?1 AND (?3 IS NULL OR kind=?3) AND {here} IN (SELECT value FROM json_each(?2))"),params![w,keys,kind],|r|r.get(0))?;
                json!({"edges":edges,"count":count})
            }
            Wires {
                board,
                bounds: r,
                after,
            } => {
                ensure(valid_id(&board) && r.valid() && after >= 0)?;
                let visible = if self.2 {
                    "AND json_extract(p.art,'$.org.hidden') IS NOT 1 AND json_extract(q.art,'$.org.hidden') IS NOT 1"
                } else {
                    ""
                };
                rows(db,&format!("SELECT json_object('seq' ,c.seq,'id',c.id,'revision',c.revision,'style',json(c.style),
 'a',json_object('id',p.id,'item',p.item,'x',p.x,'y',p.y,'width',p.width,'height',p.height),
 'b',json_object('id',q.id,'item',q.item,'x',q.x,'y',q.y,'width',q.width,'height',q.height))
 FROM board_views v CROSS JOIN wire_bounds k CROSS JOIN connectors c JOIN placements p ON p.id=c.a JOIN placements q ON q.id=c.b
 WHERE v.workspace=?1 AND v.board=?2 AND k.b0<=v.number AND k.b1>=v.number AND k.x0<=?5 AND k.y0<=?6 AND k.x1>=?3 AND k.y1>=?4
 AND k.seq>?7 AND c.seq=k.seq AND c.board=v.board {visible} ORDER BY k.seq LIMIT 100"),params![w,board,r.left,r.top,r.right,r.bottom,after])?
            }
            Link {
                id,
                source,
                target,
                remove,
            } => {
                let tx = db.transaction()?;
                if remove {
                    ensure([&id, &source, &target].iter().all(|s| valid_id(s)))?;
                    if tx.execute(
                        "DELETE FROM relationships WHERE id=? AND workspace=?
                         AND source=? AND target=? AND revision=1
                         AND NOT EXISTS(SELECT 1 FROM connectors WHERE edge=relationships.id)",
                        params![id, w, source, target],
                    )? != 1
                    {
                        return Err(Error::Conflict);
                    }
                } else {
                    add(&tx, w, &id, &source, &target)?;
                }
                tx.commit()?;
                Value::Null
            }
            Wire {
                board,
                id,
                revision,
                value,
            } => {
                ensure(
                    valid_id(&board)
                        && valid_id(&id)
                        && (revision == 0 || valid_revision(revision)),
                )?;
                let tx = db.transaction()?;
                if value.is_none()
                    && revision > 0
                    && tx.execute(
                        "DELETE FROM connectors WHERE board=?1 AND id=?2 AND revision=?3
                     AND EXISTS(SELECT 1 FROM boards WHERE id=?1 AND workspace=?4)",
                        params![board, id, revision, w],
                    )? != 1
                {
                    return Err(Error::Conflict);
                }
                let mut next = 0i64;
                if let Some(wire) = value {
                    let self::Wire { a, b, style: s } = wire;
                    ensure(
                        valid_id(&a)
                            && valid_id(&b)
                            && s.route < 3
                            && s.color < 6
                            && (1..=6).contains(&s.width)
                            && s.dash < 3
                            && s.label.len() <= 128
                            && !s.label.contains(char::is_control),
                    )?;
                    let endpoint = |p: &str| {
                        tx.query_row(
                            "SELECT item FROM placements WHERE id=? AND board=? AND workspace=?",
                            params![p, board, w],
                            |r| r.get::<_, String>(0),
                        )
                    };
                    let (source, target) = (endpoint(&a)?, endpoint(&b)?);
                    ensure(source != target)?;
                    if s.both
                        && tx
                            .prepare_cached(
                                "SELECT 1 FROM relationships WHERE source=? AND target=?",
                            )?
                            .exists(params![target, source])?
                    {
                        return Err(Error::Conflict);
                    }
                    let edge = match tx.query_row(
                        "SELECT id FROM relationships WHERE workspace=? AND source=? AND target=?",
                        params![w, source, target],
                        |r| r.get::<_, String>(0),
                    ) {
                        Ok(edge) => edge,
                        Err(rusqlite::Error::QueryReturnedNoRows) => {
                            let key =
                                tx.query_row("SELECT lower(hex(randomblob(16)))", [], |r| {
                                    r.get::<_, String>(0)
                                })?;
                            add(&tx, w, &key, &source, &target)?;
                            tx.execute("INSERT INTO visual_origins VALUES(?)", [&key])?;
                            key
                        }
                        Err(e) => return Err(e.into()),
                    };
                    next =
                        tx.query_row("SELECT 1+(random() & 4503599627370495)", [], |r| r.get(0))?;
                    let style = serde_json::to_string(&s).map_err(|_| Error::Invalid)?;
                    if revision == 0 {
                        tx.execute(
                            "INSERT INTO connectors(id,board,edge,a,b,style,revision)
                         VALUES(?,?,?,?,?,?,?)",
                            params![id, board, edge, a, b, style, next],
                        )?;
                    } else if tx.execute(
                        "UPDATE connectors SET edge=?1,a=?2,b=?3,style=?4,revision=?5
                         WHERE board=?6 AND id=?7 AND revision=?8",
                        params![edge, a, b, style, next, board, id, revision],
                    )? != 1
                    {
                        return Err(Error::Conflict);
                    }
                } else {
                    ensure(revision > 0)?;
                }
                tx.commit()?;
                json!(next)
            }
        };
        ensure(
            serde_json::to_vec(&result)
                .map_err(|_| Error::Invalid)?
                .len()
                <= MAX_RESPONSE,
        )?;
        Ok(result)
    }
}
