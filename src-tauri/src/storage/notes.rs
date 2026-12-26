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

fn visit(v: &Value, parent: &str, depth: u8, blocks: &mut Vec<String>) -> Result<()> {
    ensure(depth <= 16)?;
    let name = kind(v)?;
    match parent {
        "" => ensure(name == "doc")?,
        "bullet_list" | "ordered_list" => ensure(name == "list_item")?,
        "paragraph" | "heading" => {
            ensure(name == "text")?;
            fields(v, &["type", "text", "marks"])?;
            marks(v)?;
            let s = v["text"].as_str().ok_or(Error::Invalid)?;
            ensure(
                !s.is_empty()
                    && !s
                        .chars()
                        .any(|c| c.is_control() && !matches!(c, '\t' | '\n')),
            )?;
            blocks.last_mut().ok_or(Error::Invalid)?.push_str(s);
            return Ok(());
        }
        _ => ensure(matches!(
            name,
            "paragraph" | "heading" | "bullet_list" | "ordered_list" | "blockquote"
        ))?,
    }
    let inline = matches!(name, "paragraph" | "heading");
    if inline {
        fields(v, &["type", "content", "attrs"])?;
        fields(
            &v["attrs"],
            if name == "heading" {
                &["align", "level"]
            } else {
                &["align"]
            },
        )?;
        ensure(matches!(
            v["attrs"]["align"].as_str(),
            Some("left" | "center" | "right" | "justify")
        ))?;
        if name == "heading" {
            ensure(matches!(v["attrs"]["level"].as_u64(), Some(1..=3)))?;
        }
        blocks.push(String::new());
        if v.get("content").is_none() {
            return Ok(());
        }
    } else {
        fields(v, &["type", "content"])?;
    }
    let children = v["content"].as_array().ok_or(Error::Invalid)?;
    ensure(inline || !children.is_empty())?;
    if name == "list_item" {
        ensure(kind(&children[0])? == "paragraph")?;
    }
    for child in children {
        visit(child, name, depth + 1, blocks)?;
    }
    Ok(())
}

pub(super) fn encode(doc: &Value, preview: &str) -> Result<(String, String)> {
    let json = serde_json::to_string(doc).map_err(|_| Error::Invalid)?;
    ensure(json.len() <= 160 * 1024)?;
    let mut blocks = vec![];
    visit(doc, "", 0, &mut blocks)?;
    let text = blocks.join("\n");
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
          WHERE i.id=?1 AND i.workspace=?2 AND d.format_version=2 AND EXISTS
          (SELECT 1 FROM placements p WHERE p.item=i.id AND p.board=?3 AND p.style=2)",
            )?
            .query_row(params![item, target.workspace, target.board], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?,r.get::<_, String>(2)?))
            })?;
        if revision != row.1 {
            return Err(Error::Conflict);
        }
        let doc = serde_json::from_str(&row.0).map_err(|_| Error::Damaged)?;
        encode(&doc, &row.2).map_err(|_| Error::Damaged)?;
        Ok(doc)
    }
}
