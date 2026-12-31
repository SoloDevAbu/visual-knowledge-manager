use super::{
    key, owns,
    snapshot::{Item, Layout},
};
use crate::{
    domain::ensure,
    error::{Error, Result},
    storage::{advanced, canvas::BoardRef, edits::Edit, notes},
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

type Ids = BTreeMap<String, String>;
fn lookup<'a>(map: &'a Ids, id: &str) -> Result<&'a str> {
    map.get(id).map(String::as_str).ok_or(Error::Damaged)
}
// External references keep their existing workspace-local target. Never
// substitute text in titles, code blocks, URLs, or other document content.
fn remap(node: &mut Value, ids: &Ids) {
    if node["type"] == "reference" {
        if let Some(new) = node["attrs"]["item"].as_str().and_then(|id| ids.get(id)) {
            node["attrs"]["item"] = json!(new);
        }
    }
    if let Some(children) = node.get_mut("content").and_then(Value::as_array_mut) {
        for child in children {
            remap(child, ids);
        }
    }
}

impl Item {
    fn write(self, db: &Connection, w: &str, id: &str, now: i64, ids: &Ids) -> Result<()> {
        db.prepare_cached("INSERT INTO items(id,workspace,title,format_version,content,created_at,updated_at,revision) VALUES(?1,?2,?3,1,?4,?5,?5,1)")?.execute(params![id,w,self.title,self.text,now])?;
        if let Some((version, doc, plain)) = self.note {
            let (body, text) = if version == 3 {
                let mut doc: Value = serde_json::from_str(&doc).map_err(|_| Error::Damaged)?;
                remap(&mut doc, ids);
                notes::encode(db, w, &doc, &self.text)?
            } else {
                (doc, plain)
            };
            db.prepare_cached("INSERT INTO note_documents(item,format_version,document,plain_text) VALUES(?,?,?,?)")?.execute(params![id,version,body,text])?;
        }
        if let Some(asset) = self.asset {
            let reference = key(db)?;
            db.execute("INSERT INTO asset_refs(id,workspace,item,asset,created_at,updated_at,revision) VALUES(?1,?2,?3,?4,?5,?5,1)",params![reference,w,id,asset,now])?;
            db.execute(
                "INSERT INTO file_cards(item,ref) VALUES(?,?)",
                [id, &reference],
            )?;
        }
        if let Some(b) = self.bookmark {
            // Copy user edits without cached previews, history, or network access.
            db.execute("INSERT INTO bookmarks(item,workspace,original,normalized,domain,title,custom_title,custom_description,created) VALUES(?,?,?,?,?,?,?,?,?)",params![id,w,b.original,b.normalized,b.domain,self.title,b.custom_title,b.description,now])?;
            db.execute(
                "INSERT INTO bookmark_search(rowid,value) VALUES(?,?)",
                params![
                    db.last_insert_rowid(),
                    format!("{}\n{}\n{}", self.title, b.domain, b.original)
                ],
            )?;
        }
        Ok(())
    }
}

impl Layout {
    pub fn apply(
        self,
        db: &Connection,
        w: &str,
        existing: Option<String>,
        name: &str,
    ) -> Result<String> {
        let now: i64 = db.query_row(
            "SELECT CAST(unixepoch('subsec')*1000 AS INTEGER)",
            [],
            |r| r.get(0),
        )?;
        let first = self.cards.first().ok_or(Error::Damaged)?;
        let (mut left, mut top, mut right, mut bottom) = (first.x, first.y, first.x, first.y);
        for card in &self.cards {
            left = left.min(card.x);
            top = top.min(card.y);
            right = right.max(card.x + card.width);
            bottom = bottom.max(card.y + card.height);
        }
        let mut dx = -(left + right) / 2.;
        let mut dy = -(top + bottom) / 2.;
        let mut z = 0i32;
        let board = if let Some(board) = existing {
            owns(db, w, &board)?;
            let bounds: Option<(f64, f64, i32)> = db.query_row(
                "SELECT max(x+width),min(y),max(z) FROM placements WHERE board=?",
                [&board],
                |r| {
                    Ok(match r.get::<_, Option<f64>>(0)? {
                        Some(x) => Some((x, r.get(1)?, r.get(2)?)),
                        None => None,
                    })
                },
            )?;
            if let Some((x, y, max_z)) = bounds {
                dx = x + 80. - left;
                dy = y - top;
                z = max_z;
            }
            db.execute(
                "UPDATE boards SET updated_at=?,revision=revision+1 WHERE id=?",
                params![now, board],
            )?;
            board
        } else {
            let board = key(db)?;
            db.execute("INSERT INTO boards(id,workspace,title,created_at,updated_at,revision) VALUES(?1,?2,?3,?4,?4,1)",params![board,w,name,now])?;
            let zoom = (720. / (right - left))
                .min(410. / (bottom - top))
                .clamp(1e-10, 1.);
            db.execute(
                "UPDATE board_views SET zoom=? WHERE board=?",
                params![zoom, board],
            )?;
            board
        };
        let mut ids = Ids::new();
        let mut placements = Ids::new();
        // A root's cluster is its placement ID. Allocate all placement keys
        // first because descendants may precede their containers in z order.
        for p in &self.cards {
            ensure(placements.insert(p.id.clone(), key(db)?).is_none())?;
        }
        let mut edges = Ids::new();
        for id in self.items.keys() {
            ids.insert(id.clone(), key(db)?);
        }
        for (id, item) in self.items {
            item.write(db, w, lookup(&ids, &id)?, now, &ids)?;
        }
        let target = BoardRef {
            workspace: w.to_owned(),
            board: board.clone(),
        };
        let mut roots = HashSet::new();
        for mut p in self.cards {
            let mut art = p.art.unwrap_or_default();
            let inner = art.org.as_mut().and_then(|o| o.inner.as_mut());
            // Legacy group tokens are not placements. A dissolved frame
            // restores these groups from inner, so both use the same map.
            for token in p.cluster.iter_mut().chain(inner) {
                if !placements.contains_key(token) {
                    placements.insert(token.clone(), key(db)?);
                }
                *token = lookup(&placements, token)?.to_owned();
            }
            if let Some(org) = &mut art.org {
                for parent in &mut org.path {
                    *parent = lookup(&placements, parent)?.to_owned();
                }
            }
            let (x, y) = (p.x + dx, p.y + dy);
            ensure(x.abs() <= 1e12 && y.abs() <= 1e12)?;
            z = z.checked_add(1).ok_or(Error::Invalid)?;
            let edit = Edit {
                id: lookup(&placements, &p.id)?.to_owned(),
                item: lookup(&ids, &p.item)?.to_owned(),
                x,
                y,
                width: p.width,
                height: p.height,
                z,
                style: p.style,
                color: p.color,
                cluster: p.cluster,
                vector: art.vector,
                org: art.org,
                revision: 0,
                stationary: false,
                copy_of: None,
                whole_group: None,
                remove: false,
                card: None,
                restore: None,
                item_revision: None,
            };
            edit.validate()?;
            advanced::validate(&edit)?;
            advanced::write(db, &edit, &target, &mut roots, now)?;
        }
        advanced::check(db, &board, roots)?;
        for (old, a, b, visual) in self.links {
            let id = key(db)?;
            db.prepare_cached("INSERT INTO relationships(id,workspace,source,target,created_at,updated_at,revision) VALUES(?1,?2,?3,?4,?5,?5,1)")?
                .execute(params![id,w,lookup(&ids,&a)?,lookup(&ids,&b)?,now])?;
            if visual && self.wires.iter().any(|wire| wire.0 == old) {
                db.prepare_cached("INSERT INTO visual_origins(edge) VALUES(?)")?
                    .execute([&id])?;
            }
            edges.insert(old, id);
        }
        for (edge, a, b, style) in self.wires {
            db.prepare_cached(
                "INSERT INTO connectors(id,board,edge,a,b,style,revision) VALUES(?,?,?,?,?,?,1)",
            )?
            .execute(params![
                key(db)?,
                board,
                lookup(&edges, &edge)?,
                lookup(&placements, &a)?,
                lookup(&placements, &b)?,
                style
            ])?;
        }
        Ok(board)
    }
}
