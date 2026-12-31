//! Library queries return metadata only. Paths never leave the native process.
use super::Store;
use crate::{
    domain::{ensure, title_ok, valid_id},
    error::{Error, Result},
};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Badge {
    pub id: String,
    pub bytes: i64,
    pub media: String,
    pub linked: bool,
    pub status: String,
    pub revision: i64,
}
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Asset {
    #[serde(flatten)]
    pub badge: Badge,
    pub name: String,
    pub created: i64,
    pub placed: bool,
    pub hash: String,
}
#[derive(Debug, Clone)]
pub struct Source {
    pub asset: Asset,
    pub path: Option<String>,
}
#[derive(Deserialize, Debug, Default, Clone)]
#[serde(default, deny_unknown_fields)]
pub struct Filter {
    pub prefix: String,
    pub kind: String,
    pub sort: String,
    pub after: Option<(String, String)>,
    pub state: String,
}
#[derive(Serialize)]
pub struct Library {
    pub rows: Vec<Asset>,
    pub usage: Option<i64>,
}
const SELECT:&str="SELECT a.id,a.bytes,a.media_type,f.source IS NOT NULL,f.status,a.revision,f.name,a.created_at,
 EXISTS(SELECT 1 FROM asset_refs r JOIN placements p ON p.item=r.item WHERE r.asset=a.id),f.hash,f.source
 FROM file_assets f JOIN assets a ON a.id=f.id AND a.workspace=f.workspace";
fn read(r: &rusqlite::Row) -> rusqlite::Result<Asset> {
    Ok(Asset {
        badge: Badge {
            id: r.get(0)?,
            bytes: r.get(1)?,
            media: r.get(2)?,
            linked: r.get(3)?,
            status: r.get(4)?,
            revision: r.get(5)?,
        },
        name: r.get(6)?,
        created: r.get(7)?,
        placed: r.get(8)?,
        hash: r.get(9)?,
    })
}
pub(super) fn source(db: &rusqlite::Connection, w: &str, id: &str) -> Result<Source> {
    ensure(valid_id(w) && valid_id(id))?;
    Ok(db
        .prepare_cached(&format!("{SELECT} WHERE f.workspace=?1 AND f.id=?2"))?
        .query_row([w, id], |r| {
            Ok(Source {
                asset: read(r)?,
                path: r.get(10)?,
            })
        })?)
}
impl Store {
    pub fn file(&self, w: &str, id: &str) -> Result<Source> {
        source(&self.0, w, id)
    }
    pub fn library(&self, w: &str, q: Filter) -> Result<Library> {
        ensure(valid_id(w) && q.prefix.len() <= 256)?;
        let (key, cmp, dir) = match q.sort.as_str() {
            "" | "date" => ("a.created_at", "<", "DESC"),
            "size" => ("a.bytes", "<", "DESC"),
            "name" => ("f.name COLLATE NOCASE", ">", "ASC"),
            _ => return Err(Error::Invalid),
        };
        let kind = match q.kind.as_str() {
            "" => "1",
            "image" => "a.media_type LIKE 'image/%'",
            "audio" => "a.media_type LIKE 'audio/%'",
            "video" => "a.media_type LIKE 'video/%'",
            "pdf" => "a.media_type='application/pdf'",
            "archive" => "a.media_type IN ('application/zip','application/gzip','application/x-7z-compressed')",
            "text" => "a.media_type='text/plain'",
            "other" => {
                "a.media_type NOT LIKE 'image/%' AND a.media_type NOT LIKE 'audio/%'
                        AND a.media_type NOT LIKE 'video/%' AND a.media_type NOT IN ('application/pdf','application/zip','application/gzip','application/x-7z-compressed','text/plain')"
            }
            _ => return Err(Error::Invalid),
        };
        let state = match q.state.as_str() {
            "" => "1",
            "missing" => "f.status!='available'",
            "linked" => "f.source IS NOT NULL",
            "unplaced" => {
                "NOT EXISTS(SELECT 1 FROM asset_refs r JOIN placements p ON p.item=r.item
                          WHERE r.asset=a.id)"
            }
            _ => return Err(Error::Invalid),
        };
        let prefix = format!(
            "{}%",
            q.prefix
                .replace('!', "!!")
                .replace('%', "!%")
                .replace('_', "!_")
        );
        let usage = if q.after.is_none() {
            Some(self.0.query_row(
                "SELECT coalesce((SELECT bytes FROM file_totals WHERE workspace=?1),0)",
                [w],
                |r| r.get(0),
            )?)
        } else {
            None
        };
        let mut args = vec![rusqlite::types::Value::Text(w.into()), prefix.into()];
        let id = if dir == "ASC" { "f.id" } else { "a.id" };
        let mut sql=format!("{SELECT} WHERE f.workspace=?1 AND a.workspace=?1 AND f.name LIKE ?2 ESCAPE '!' AND {kind} AND {state}");
        if let Some((value, last)) = q.after {
            ensure(valid_id(&last) && value.len() <= 256)?;
            sql += &format!(" AND ({key},{id}) {cmp} (?3,?4)");
            args.push(if dir == "ASC" {
                value.into()
            } else {
                value.parse::<i64>().map_err(|_| Error::Invalid)?.into()
            });
            args.push(last.into());
        }
        sql += &format!(" ORDER BY {key} {dir},{id} {dir} LIMIT 48");
        let rows = self
            .0
            .prepare_cached(&sql)?
            .query_map(rusqlite::params_from_iter(args), read)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Library { rows, usage })
    }
    pub fn register(
        &mut self,
        w: &str,
        info: &crate::files::Info,
        previous: Option<(&str, i64)>,
    ) -> Result<Asset> {
        ensure(
            valid_id(w)
                && title_ok(&info.name)
                && info.hash.len() == 64
                && info.hash.bytes().all(|b| b.is_ascii_hexdigit()),
        )?;
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now: i64 = tx.query_row(
            "SELECT CAST(unixepoch('subsec')*1000 AS INTEGER)",
            [],
            |r| r.get(0),
        )?;
        let duplicate = if info.path.is_none() {
            tx.query_row(
                "SELECT id FROM file_assets WHERE workspace=?1 AND hash=?2
                          AND source IS NULL ORDER BY id LIMIT 1",
                params![w, info.hash],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        } else {
            None
        };
        if info.path.is_none() && duplicate.is_none() {
            tx.execute(
                "INSERT INTO file_totals VALUES(?1,?2)
                        ON CONFLICT(workspace) DO UPDATE SET bytes=bytes+excluded.bytes",
                params![w, info.bytes],
            )?;
        }
        let id = if let Some((old, expected)) = previous {
            ensure(valid_id(old))?;
            let n = tx.execute(
                "UPDATE assets SET bytes=?1,media_type=?2,revision=revision+1,updated_at=?3
                              WHERE id=?4 AND workspace=?5 AND revision=?6",
                params![info.bytes, info.media, now, old, w, expected],
            )?;
            if n != 1
                || tx.execute(
                    "UPDATE file_assets SET source=?1,name=?2,hash=?3,status='available'
                                   WHERE id=?4 AND source IS NOT NULL",
                    params![info.path, info.name, info.hash, old],
                )? != 1
            {
                return Err(Error::Conflict);
            }
            old.to_owned()
        } else if let Some(found) = duplicate {
            tx.execute(
                "UPDATE file_assets SET status='available' WHERE id=?1 AND status!='available'",
                [&found],
            )?;
            found
        } else {
            let id: String = tx.query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))?;
            // Linked identities can survive a replacement or conversion.
            let key = if info.path.is_some() {
                format!("link:{id}")
            } else {
                format!("sha256:{}", info.hash)
            };
            tx.execute("INSERT INTO assets(id,workspace,digest,bytes,media_type,created_at,updated_at,revision)
                        VALUES(?1,?2,?3,?4,?5,?6,?6,1)",params![id,w,key,info.bytes,info.media,now])?;
            tx.execute(
                "INSERT INTO file_assets VALUES(?1,?2,?3,?4,?5,'available')",
                params![id, w, info.name, info.hash, info.path],
            )?;
            id
        };
        let result = source(&tx, w, &id)?.asset;
        tx.commit()?;
        Ok(result)
    }
    pub fn availability(
        &mut self,
        w: &str,
        id: &str,
        revision: i64,
        status: &str,
    ) -> Result<Asset> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if tx.execute("UPDATE file_assets SET status=?1 WHERE workspace=?2 AND id=?3 AND EXISTS(SELECT 1 FROM assets WHERE id=?3 AND revision=?4)",params![status,w,id,revision])?!=1{return Err(Error::Conflict)}
        let result = source(&tx, w, id)?.asset;
        tx.commit()?;
        Ok(result)
    }
}

impl Store {
    /// Nearest imported assets, including across library page boundaries.
    pub fn adjacent(&self, w: &str, a: &Asset) -> Result<[Option<Asset>; 2]> {
        let find = |cmp: &str, dir: &str| -> Result<Option<Asset>> {
            Ok(self.0.prepare_cached(&format!("{SELECT} WHERE a.workspace=?1 AND (a.created_at,a.id) {cmp} (?2,?3) ORDER BY a.created_at {dir},a.id {dir} LIMIT 1"))?
                .query_row(params![w,a.created,a.badge.id],read).optional()?)
        };
        Ok([find(">", "ASC")?, find("<", "DESC")?])
    }
    pub fn current_file(&self, w: &str, id: &str, revision: i64) -> Result<()> {
        if self
            .0
            .prepare_cached("SELECT 1 FROM assets WHERE workspace=? AND id=? AND revision=?")?
            .exists(params![w, id, revision])?
        {
            Ok(())
        } else {
            Err(Error::Conflict)
        }
    }
}
