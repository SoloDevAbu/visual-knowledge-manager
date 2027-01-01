use super::{api::key, *};
use crate::storage::{bookmarks, notes};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Content {
    title: String,
    content: String,
    format: Option<u8>,
    document: Option<String>,
    plain: Option<String>,
    asset: Option<String>,
    url: Option<String>,
    label: Option<String>,
    description: Option<String>,
    favorite: Option<u8>,
}
fn decode(raw: &str) -> Result<Content> {
    ensure(raw.len() <= 3 * 1024 * 1024)?;
    let c: Content = serde_json::from_str(raw).map_err(|_| Error::Damaged)?;
    ensure(
        title_ok(&c.title)
            && c.content.len() <= 65536
            && [c.document.is_some(), c.asset.is_some(), c.url.is_some()]
                .iter()
                .filter(|b| **b)
                .count()
                <= 1,
    )?;
    Ok(c)
}
pub(super) fn read(db: &Connection, id: i64) -> Result<Content> {
    let raw: String = db.query_row(
        "SELECT body FROM history_parts WHERE version=? AND slot=''",
        [id],
        |r| r.get(0),
    )?;
    decode(&raw)
}
pub(super) fn preview(db: &Connection, id: i64) -> Result<Value> {
    let c = read(db, id)?;
    let text = match c.url {
        Some(url) => format!(
            "{}\n{}\n{}",
            c.title,
            url,
            c.description.unwrap_or(c.content)
        ),
        None => format!("{}\n{}", c.title, c.plain.unwrap_or(c.content)),
    };
    // Up to six bytes of JSON encoding per control character.
    let text = if text.len() > 78_000 {
        format!("{}\n…", text.chars().take(19_000).collect::<String>())
    } else {
        text
    };
    Ok(json!({"text":text}))
}

fn remap(db: &Connection, doc: &mut Value) -> Result<()> {
    if doc["type"] == "reference" {
        let old = doc["attrs"]["item"].as_str().ok_or(Error::Invalid)?;
        if let Some(fresh) = db
            .prepare_cached("SELECT fresh FROM history_items WHERE old=?")?
            .query_row([old], |r| r.get::<_, String>(0))
            .optional()?
        {
            doc["attrs"]["item"] = Value::String(fresh);
        }
    }
    if let Some(children) = doc.get_mut("content").and_then(|a| a.as_array_mut()) {
        for child in children {
            remap(db, child)?;
        }
    }
    Ok(())
}
impl Content {
    fn write(&self, db: &Connection, w: &str, id: &str, new: bool, mapped: bool) -> Result<()> {
        if new {
            db.prepare_cached("INSERT INTO items(id,workspace,title,content,format_version,created_at,updated_at,revision)
                VALUES(?1,?2,?3,?4,1,unixepoch()*1000,unixepoch()*1000,1)")?
                .execute(params![id,w,self.title,self.content])?;
            if let Some(asset) = &self.asset {
                let reference = key(db)?;
                db.prepare_cached("INSERT INTO asset_refs VALUES(?1,?2,?3,?4,unixepoch()*1000,unixepoch()*1000,1)")?
                    .execute(params![reference,w,id,asset])?;
                db.prepare_cached("INSERT INTO file_cards VALUES(?,?)")?
                    .execute(params![id, reference])?;
            }
        } else {
            let (asset,bookmark):(Option<String>,bool)=db.query_row(
                "SELECT (SELECT r.asset FROM asset_refs r JOIN file_cards f ON f.ref=r.id WHERE f.item=?1),
                  EXISTS(SELECT 1 FROM bookmarks WHERE item=?1)",[id],|r|Ok((r.get(0)?,r.get(1)?)))?;
            ensure(self.asset == asset && self.url.is_some() == bookmark)?;
            if !bookmark {
                ensure(db.execute("UPDATE items SET title=?1,content=?2,revision=revision+1,updated_at=unixepoch()*1000
                      WHERE id=?3 AND workspace=?4",params![self.title,self.content,id,w])?==1)?;
                if self.document.is_none() {
                    db.execute("DELETE FROM note_documents WHERE item=?", [id])?;
                }
            }
        }
        if let Some(raw) = &self.document {
            let mut doc: Value = serde_json::from_str(raw).map_err(|_| Error::Damaged)?;
            if mapped {
                remap(db, &mut doc)?;
            }
            let (body, text) = notes::encode(db, w, &doc, &self.content)?;
            ensure(self.plain.as_ref() == Some(&text))?;
            db.prepare_cached(
                "INSERT INTO note_documents VALUES(?,?,?,?)
                 ON CONFLICT(item) DO UPDATE SET format_version=excluded.format_version,
                    document=excluded.document,plain_text=excluded.plain_text",
            )?
            .execute(params![id, self.format, body, text])?;
        }
        if let Some(url) = &self.url {
            let parsed = crate::bookmarks::parse(url)?;
            ensure(
                self.label.as_ref().is_none_or(|s| s.len() <= 256)
                    && self.description.as_ref().is_none_or(|s| s.len() <= 1024)
                    && self.favorite.is_some_and(|f| f <= 1),
            )?;
            db.prepare_cached("INSERT INTO bookmarks(item,workspace,original,normalized,domain,title,custom_title,custom_description,favorite,created)
                VALUES(?1,?2,?3,?4,?5,'',?6,?7,?8,unixepoch()*1000)
                ON CONFLICT(item) DO UPDATE SET original=?3,normalized=?4,domain=?5,
                  custom_title=?6,custom_description=?7,favorite=?8,revision=revision+1,
                  metadata=CASE WHEN normalized=?4 THEN metadata END,image=CASE WHEN normalized=?4 THEN image END,
                  icon=CASE WHEN normalized=?4 THEN icon END,status=CASE WHEN normalized=?4 THEN status ELSE 'offline' END,
                  attempted=CASE WHEN normalized=?4 THEN attempted END,fetched=CASE WHEN normalized=?4 THEN fetched END")?
                .execute(params![id,w,url,parsed.as_str(),parsed.host_str(),self.label,self.description,self.favorite])?;
            bookmarks::project(db, w, id)?;
        }
        Ok(())
    }
}

pub(super) fn apply(
    db: &Connection,
    w: &str,
    old: &str,
    c: Content,
    new: Option<&str>,
) -> Result<()> {
    if let Some(board) = new {
        let id = key(db)?;
        c.write(db, w, &id, true, false)?;
        let style = if c.document.is_some() { 2 } else { 1 };
        db.execute("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,style,created_at,updated_at,revision)
            VALUES(lower(hex(randomblob(16))),?1,?2,?3,-160,-110,320,220,1,?4,unixepoch()*1000,unixepoch()*1000,1)",
             params![w,board,id,style])?;
        Ok(())
    } else {
        c.write(db, w, old, false, false)
    }
}

pub(super) fn duplicate(db: &Connection, w: &str, old: &str, fresh: &str) -> Result<()> {
    let raw: String = db
        .prepare_cached("SELECT body FROM history_content WHERE id=? AND workspace=?")?
        .query_row([old, w], |r| r.get(0))?;
    decode(&raw)?.write(db, w, fresh, true, true)
}
