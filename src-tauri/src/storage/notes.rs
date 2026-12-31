use super::{canvas::BoardRef, Store};
use crate::{
    domain::{ensure, valid_id, valid_revision},
    error::{Error, Result},
};
use rusqlite::params;
use serde_json::Value;

fn fields(v: &Value, allowed: &[&str]) -> Result<()> {
    ensure(
        v.as_object()
            .is_some_and(|o| o.keys().all(|k| allowed.contains(&k.as_str()))),
    )
}
fn kind(v: &Value) -> Result<&str> {
    v["type"].as_str().ok_or(Error::Invalid)
}

fn marks(v: &Value) -> Result<()> {
    let Some(raw) = v.get("marks") else {
        return Ok(());
    };
    let mut seen = std::collections::HashSet::new();
    for m in raw.as_array().ok_or(Error::Invalid)? {
        let name = kind(m)?;
        ensure(seen.insert(name))?;
        match name {
            "strong" | "em" | "underline" | "strike" | "code" | "highlight" => {
                fields(m, &["type"])?
            }
            "color" => {
                fields(m, &["type", "attrs"])?;
                fields(&m["attrs"], &["tone"])?;
                ensure(matches!(
                    m["attrs"]["tone"].as_str(),
                    Some("jade" | "blue" | "violet" | "rose" | "amber")
                ))?;
            }
            "link" => {
                fields(m, &["type", "attrs"])?;
                fields(&m["attrs"], &["href"])?;
                let url = m["attrs"]["href"].as_str().ok_or(Error::Invalid)?;
                let host = url
                    .strip_prefix("https://")
                    .or_else(|| url.strip_prefix("http://"))
                    .ok_or(Error::Invalid)?;
                ensure(
                    url.len() <= 2048
                        && !url.contains(['\\', '<', '>', '"'])
                        && !url.chars().any(|c| c.is_whitespace() || c.is_control())
                        && host
                            .split(['/', '?', '#'])
                            .next()
                            .is_some_and(|s| !s.is_empty() && !s.contains('@')),
                )?;
            }
            _ => return Err(Error::Invalid),
        }
    }
    Ok(())
}

fn alignment(a: &Value) -> Result<()> {
    ensure(matches!(
        a.as_str(),
        Some("left" | "center" | "right" | "justify")
    ))
}

// Account for rowspans before accepting another cell. Bound all dimensions
// before allocating or multiplying anything from a caller.
fn table(rows: &[Value]) -> Result<()> {
    ensure((1..=40).contains(&rows.len()))?;
    let mut occupied = [0; 16];
    let mut width = 0;
    for (i, row) in rows.iter().enumerate() {
        let cells = if row.get("content").is_none() {
            &[][..]
        } else {
            row["content"].as_array().ok_or(Error::Invalid)?.as_slice()
        };
        let mut col = 0;
        for cell in cells {
            let attrs = &cell["attrs"];
            fields(attrs, &["colspan", "rowspan", "colwidth", "align"])?;
            alignment(&attrs["align"])?;
            let span = attrs["colspan"].as_u64().ok_or(Error::Invalid)?;
            let height = attrs["rowspan"].as_u64().ok_or(Error::Invalid)?;
            ensure((1..=16).contains(&span) && (1..=40).contains(&height))?;
            while col < 16 && occupied[col] > i {
                col += 1;
            }
            let end = col + span as usize;
            ensure(end <= 16 && i + height as usize <= rows.len())?;
            for slot in &mut occupied[col..end] {
                ensure(*slot <= i)?;
                *slot = i + height as usize;
            }
            if !attrs["colwidth"].is_null() {
                let widths = attrs["colwidth"].as_array().ok_or(Error::Invalid)?;
                ensure(
                    widths.len() == span as usize
                        && widths
                            .iter()
                            .all(|w| matches!(w.as_u64(), Some(0 | 32..=1200))),
                )?;
            }
            col = end;
        }
        if i == 0 {
            width = col;
            ensure(width > 0 && width * rows.len() <= 400)?;
        }
        ensure(col <= width && occupied[..width].iter().all(|n| *n > i))?;
    }
    Ok(())
}

#[derive(Default)]
struct Body {
    blocks: Vec<String>,
    targets: std::collections::BTreeSet<String>,
}
impl Body {
    fn visit(&mut self, v: &Value, parent: &str, depth: u8, prefix: &str) -> Result<()> {
        ensure(depth <= 16)?;
        let name = kind(v)?;
        let a = &v["attrs"];
        match parent {
            "" => ensure(name == "doc")?,
            "bullet_list" | "ordered_list" => ensure(name == "list_item")?,
            "table" => ensure(name == "table_row")?,
            "table_row" => ensure(matches!(name, "table_cell" | "table_header"))?,
            "table_header" | "table_cell" => ensure(name == "paragraph")?,
            "paragraph" | "heading" | "code_block" => {
                let line = self.blocks.last_mut().ok_or(Error::Invalid)?;
                if name == "reference" && parent != "code_block" {
                    fields(v, &["type", "attrs", "marks"])?;
                    fields(a, &["item", "label"])?;
                    marks(v)?;
                    let id = a["item"].as_str().ok_or(Error::Invalid)?;
                    let label = a["label"].as_str().ok_or(Error::Invalid)?;
                    ensure(valid_id(id) && crate::domain::title_ok(label))?;
                    self.targets.insert(id.to_owned());
                    ensure(self.targets.len() <= 256)?;
                    line.push_str(&format!("[[{label}]]"));
                    return Ok(());
                }
                ensure(name == "text")?;
                fields(v, &["type", "text", "marks"])?;
                marks(v)?;
                if parent == "code_block" {
                    ensure(v.get("marks").is_none())?;
                }
                let text = v["text"].as_str().ok_or(Error::Invalid)?;
                ensure(
                    !text.is_empty()
                        && !text
                            .chars()
                            .any(|c| c.is_control() && !matches!(c, '\t' | '\n')),
                )?;
                line.push_str(text);
                return Ok(());
            }
            _ => ensure(matches!(
                name,
                "paragraph"
                    | "heading"
                    | "bullet_list"
                    | "ordered_list"
                    | "blockquote"
                    | "horizontal_rule"
                    | "code_block"
                    | "table"
            ))?,
        }
        let inline = matches!(name, "paragraph" | "heading" | "code_block");
        let mut task = "";
        match name {
            "horizontal_rule" => {
                fields(v, &["type"])?;
                self.blocks.push("---".into());
                return Ok(());
            }
            "paragraph" | "heading" => {
                fields(v, &["type", "content", "attrs"])?;
                fields(
                    a,
                    if name == "heading" {
                        &["align", "level"]
                    } else {
                        &["align"]
                    },
                )?;
                alignment(&a["align"])?;
                if name == "heading" {
                    ensure(matches!(a["level"].as_u64(), Some(1..=3)))?;
                }
            }
            "code_block" => {
                fields(v, &["type", "content", "attrs"])?;
                fields(a, &["language", "wrap", "numbers"])?;
                let lang = a["language"].as_str().ok_or(Error::Invalid)?;
                ensure(
                    !lang.is_empty()
                        && lang.len() <= 32
                        && lang
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"+#-._".contains(&b))
                        && a["wrap"].is_boolean()
                        && a["numbers"].is_boolean(),
                )?;
            }
            "list_item" => {
                fields(v, &["type", "content", "attrs"])?;
                if v.get("attrs").is_some() {
                    fields(a, &["checked"])?;
                    if !a["checked"].is_null() {
                        task = if a["checked"].as_bool().ok_or(Error::Invalid)? {
                            "[x] "
                        } else {
                            "[ ] "
                        };
                    }
                }
            }
            "table_cell" | "table_header" => fields(v, &["type", "content", "attrs"])?,
            _ => fields(v, &["type", "content"])?,
        }
        if inline {
            self.blocks.push(prefix.to_owned());
        }
        let optional = inline || name == "table_row";
        if optional && v.get("content").is_none() {
            return Ok(());
        }
        let children = v["content"].as_array().ok_or(Error::Invalid)?;
        ensure(optional || !children.is_empty())?;
        if name == "list_item" {
            ensure(kind(&children[0])? == "paragraph")?;
        }
        if name == "table" {
            table(children)?;
        }
        for (i, child) in children.iter().enumerate() {
            self.visit(child, name, depth + 1, if i == 0 { task } else { "" })?;
        }
        Ok(())
    }
}

// Drafts are inert until an explicit save. The save additionally checks
// references against the live workspace and derives the canonical projection.
pub(crate) fn validate_draft(doc: &Value) -> Result<()> {
    ensure(serde_json::to_vec(doc).map_err(|_| Error::Invalid)?.len() <= 160 * 1024)?;
    Body::default().visit(doc, "", 0, "")
}

pub(crate) fn encode(
    db: &rusqlite::Connection,
    workspace: &str,
    doc: &Value,
    preview: &str,
) -> Result<(String, String)> {
    let json = serde_json::to_string(doc).map_err(|_| Error::Invalid)?;
    ensure(json.len() <= 160 * 1024)?;
    let mut body = Body::default();
    body.visit(doc, "", 0, "")?;
    if !body.targets.is_empty() {
        let ids = serde_json::to_string(&body.targets).map_err(|_| Error::Invalid)?;
        // Missing targets stay readable and can be repaired. Never allow
        // references to resolve across workspace boundaries.
        ensure(!db.prepare_cached("SELECT 1 FROM json_each(?1) j JOIN items i ON i.id=j.value WHERE i.workspace<>?2 LIMIT 1")?.exists(params![ids,workspace])?)?;
    }
    let text = body.blocks.join("\n");
    ensure(text.chars().take(320).eq(preview.chars()))?;
    Ok((json, text))
}

impl Store {
    pub fn note(&self, target: &BoardRef, item: &str, revision: i64) -> Result<Value> {
        target.validate()?;
        ensure(valid_id(item) && valid_revision(revision))?;
        let row = self
            .0
            .prepare_cached(
                "SELECT d.document,i.revision,i.content FROM items i JOIN note_documents d ON d.item=i.id
          WHERE i.id=?1 AND i.workspace=?2 AND d.format_version IN (2,3) AND EXISTS
          (SELECT 1 FROM placements p WHERE p.item=i.id AND p.board=?3 AND p.style=2)",
            )?
            .query_row(params![item, target.workspace, target.board], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?,r.get::<_, String>(2)?))
            })?;
        if revision != row.1 {
            return Err(Error::Conflict);
        }
        let doc = serde_json::from_str(&row.0).map_err(|_| Error::Damaged)?;
        encode(&self.0, &target.workspace, &doc, &row.2).map_err(|_| Error::Damaged)?;
        Ok(doc)
    }
}

#[derive(serde::Serialize)]
pub struct Destination {
    pub locate: bool,
    pub board: String,
    pub shape: super::canvas::Shape,
}

impl Store {
    pub fn references(
        &self,
        target: &BoardRef,
        query: &str,
        item: Option<&str>,
    ) -> Result<Vec<Destination>> {
        target.validate()?;
        ensure(
            query.len() <= 256 && !query.contains(char::is_control) && item.is_none_or(valid_id),
        )?;
        let filter = if item.is_some() {
            "i.id=?2"
        } else {
            "i.title LIKE ?2 ESCAPE '!'"
        };
        // Imported Markdown can point to a separately registered file card.
        // Keep name completion scoped to notes, but allow an explicit stable
        // file reference to locate the card without opening the note editor.
        let style = if item.is_some() {
            "(q.style=2 OR (q.style=1 AND EXISTS(SELECT 1 FROM file_cards f WHERE f.item=q.item)))"
        } else {
            "q.style=2"
        };
        let sql = format!(
            "SELECT {},p.board FROM items i JOIN placements p ON p.id=(
          SELECT q.id FROM placements q WHERE q.item=i.id AND {style} AND q.workspace=?1
          ORDER BY (q.board=?3) DESC,q.board,q.id LIMIT 1)
          WHERE i.workspace=?1 AND {filter} AND length(CAST(i.content AS BLOB))<=1500
          ORDER BY i.title COLLATE NOCASE,i.id LIMIT 8",
            super::canvas::PROJECTION
        );
        let prefix = format!(
            "{}%",
            query
                .replace('!', "!!")
                .replace('%', "!%")
                .replace('_', "!_")
        );
        let mut stmt = self.0.prepare_cached(&sql)?;
        let results = stmt.query_map(
            params![target.workspace, item.unwrap_or(&prefix), target.board],
            |r| {
                let shape = super::canvas::decode(r)?;
                Ok(Destination {
                    locate: shape.style == 1,
                    board: r.get("board")?,
                    shape,
                })
            },
        )?;
        Ok(results.collect::<rusqlite::Result<Vec<_>>>()?)
    }
}
