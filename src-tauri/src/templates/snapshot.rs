use crate::{
    domain::ensure,
    error::{Error, Result},
    storage::advanced::Art,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct Layout {
    pub items: BTreeMap<String, Item>,
    pub cards: Vec<Card>,
    pub links: Vec<(String, String, String, bool)>,
    pub wires: Vec<(String, String, String, String)>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Card {
    pub id: String,
    pub item: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub style: u8,
    pub color: u8,
    pub cluster: Option<String>,
    // Absent in version 1 and omitted for regular cards.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub art: Option<Art>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Bookmark {
    pub original: String,
    pub normalized: String,
    pub domain: String,
    pub custom_title: Option<String>,
    pub description: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Item {
    pub title: String,
    pub text: String,
    pub note: Option<(i64, String, String)>,
    pub asset: Option<String>,
    pub bookmark: Option<Bookmark>,
}
#[derive(Deserialize)]
struct Builtin {
    cards: Vec<(f64, f64, f64, f64, u8, String, String)>,
    links: Vec<(usize, usize)>,
}
impl Layout {
    pub fn builtin(index: usize) -> Result<Self> {
        let builtins: Vec<Builtin> =
            serde_json::from_str(include_str!("../../../src/templates/layouts.json"))
                .map_err(|_| Error::Damaged)?;
        let blueprint = builtins.into_iter().nth(index).ok_or(Error::Invalid)?;
        let mut out = Self::default();
        for (i, (x, y, width, height, color, title, text)) in
            blueprint.cards.into_iter().enumerate()
        {
            let id = i.to_string();
            let doc = json!({"type":"doc","content":[{"type":"paragraph","attrs":{"align":"left"},"content":[{"type":"text","text":text}]}]});
            out.items.insert(
                id.clone(),
                Item {
                    title,
                    text: text.clone(),
                    note: Some((3, doc.to_string(), text)),
                    asset: None,
                    bookmark: None,
                },
            );
            out.cards.push(Card {
                id: id.clone(),
                item: id,
                x,
                y,
                width,
                height,
                color,
                style: 2,
                cluster: None,
                art: None,
            });
        }
        for (i, (a, b)) in blueprint.links.into_iter().enumerate() {
            out.links
                .push((i.to_string(), a.to_string(), b.to_string(), true));
            out.wires.push((
                i.to_string(),
                a.to_string(),
                b.to_string(),
                json!({"route":0,"color":1,"width":2,"dash":0,"both":false,"label":""}).to_string(),
            ));
        }
        Ok(out)
    }

    pub fn preview(&self) -> String {
        // The gallery needs silhouettes, never paths, stroke samples or text.
        let mut cards = Vec::new();
        for p in &self.cards {
            let org = p.art.as_ref().and_then(|a| a.org.as_ref());
            if org.is_some_and(|o| o.hidden) {
                continue;
            }
            let kind = p
                .art
                .as_ref()
                .and_then(|a| a.vector.as_ref())
                .map(|v| &v.kind)
                .or_else(|| org.and_then(|o| o.kind.as_ref()));
            cards.push(match kind {
                Some(kind) => json!([p.x, p.y, p.width, p.height, p.color, kind]),
                None => json!([p.x, p.y, p.width, p.height, p.color]),
            });
        }
        serde_json::Value::Array(cards).to_string()
    }

    pub fn snapshot(db: &Connection, board: &str) -> Result<Self> {
        let mut out = Self::default();
        let mut size = 0;
        let mut stmt=db.prepare("SELECT id,item,x,y,width,height,style,color,cluster,art FROM placements WHERE board=? ORDER BY z,id LIMIT 129")?;
        let mut rows = stmt.query([board])?;
        while let Some(r) = rows.next()? {
            let art = r.get::<_, Option<String>>(9)?;
            size += art.as_ref().map_or(0, String::len);
            ensure(size <= 2097152)?;
            out.cards.push(Card {
                id: r.get(0)?,
                item: r.get(1)?,
                x: r.get(2)?,
                y: r.get(3)?,
                width: r.get(4)?,
                height: r.get(5)?,
                style: r.get(6)?,
                color: r.get(7)?,
                cluster: r.get(8)?,
                art: art
                    .as_deref()
                    .map(serde_json::from_str)
                    .transpose()
                    .map_err(|_| Error::Damaged)?,
            });
        }
        ensure((1..=128).contains(&out.cards.len()))?;
        let mut stmt=db.prepare(
            "SELECT i.id,i.title,i.content,d.format_version,d.document,d.plain_text,r.asset,
             b.original,b.normalized,b.domain,b.custom_title,b.custom_description
             FROM items i LEFT JOIN note_documents d ON d.item=i.id
             LEFT JOIN file_cards f ON f.item=i.id LEFT JOIN asset_refs r ON r.id=f.ref AND r.item=i.id
             LEFT JOIN bookmarks b ON b.item=i.id
             WHERE i.id IN (SELECT item FROM placements WHERE board=?)")?;
        let mut rows = stmt.query([board])?;
        while let Some(row) = rows.next()? {
            let item = Item {
                title: row.get(1)?,
                text: row.get(2)?,
                note: match row.get(3)? {
                    Some(version) => Some((version, row.get(4)?, row.get(5)?)),
                    None => None,
                },
                asset: row.get(6)?,
                bookmark: match row.get(7)? {
                    Some(original) => Some(Bookmark {
                        original,
                        normalized: row.get(8)?,
                        domain: row.get(9)?,
                        custom_title: row.get(10)?,
                        description: row.get(11)?,
                    }),
                    None => None,
                },
            };
            size += serde_json::to_vec(&item).map_err(|_| Error::Invalid)?.len();
            ensure(size <= 2097152)?;
            out.items.insert(row.get(0)?, item);
        }
        let mut stmt = db.prepare(
            "WITH nodes AS (SELECT item FROM placements WHERE board=?1)
             SELECT id,source,target,EXISTS(SELECT 1 FROM visual_origins WHERE edge=id)
             FROM relationships WHERE source IN nodes AND target IN nodes LIMIT 257",
        )?;
        out.links = stmt
            .query_map([board], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut stmt = db.prepare(
            "SELECT c.edge,c.a,c.b,c.style FROM connectors c JOIN wire_bounds USING(seq)
             WHERE c.board=?1 AND c.a IN (SELECT id FROM placements WHERE board=?1) LIMIT 257",
        )?;
        out.wires = stmt
            .query_map([board], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        ensure(out.links.len() <= 256 && out.wires.len() <= 256)?;
        Ok(out)
    }
}
