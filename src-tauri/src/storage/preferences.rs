use super::Store;
use crate::{
    domain::{Preferences, Theme},
    error::{Error, Result},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};

pub(super) fn read(db: &Connection) -> Result<Preferences> {
    let row = db
        .prepare_cached(
            "SELECT value,workspace,board,revision,layout FROM preferences WHERE key='theme'",
        )?
        .query_row([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })
        .optional()?;
    let Some((value, workspace, board, revision, layout)) = row else {
        return Ok(Preferences::default());
    };
    let theme = match value.as_str() {
        "dark" => Theme::Dark,
        "light" => Theme::Light,
        _ => return Err(Error::Damaged),
    };
    let result = Preferences {
        theme,
        layout: layout
            .map(|s| serde_json::from_str(&s))
            .transpose()
            .map_err(|_| Error::Damaged)?
            .unwrap_or_default(),
        workspace,
        board,
        revision,
    };
    result.validate().map_err(|_| Error::Damaged)?;
    Ok(result)
}

impl Store {
    pub fn preferences(&self) -> Result<Preferences> {
        read(&self.0)
    }
    // Logical deletion keeps the revision so an earlier editor cannot recreate
    // a discarded selection by presenting an old version.
    pub fn reset_preferences(&mut self, expected: i64) -> Result<Preferences> {
        if expected <= 0 {
            return Err(Error::Invalid);
        }
        self.save(&Preferences {
            revision: expected,
            ..Preferences::default()
        })
    }
    pub fn save(&mut self, p: &Preferences) -> Result<Preferences> {
        p.validate()?;
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let theme = match p.theme {
            Theme::Dark => "dark",
            Theme::Light => "light",
        };
        let previous = read(&tx)?;
        let layout = serde_json::to_string(&p.layout).map_err(|_| Error::Invalid)?;
        if p.revision == 0 {
            tx.execute(
                "INSERT INTO preferences(key,value,workspace,board,layout) VALUES ('theme',?1,?2,?3,?4)",
                rusqlite::params![theme, p.workspace, p.board,layout],
            )?;
        } else if tx.execute(
            "UPDATE preferences SET value=?1,workspace=?2,board=?3,layout=?5,
            revision=revision+1, updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
            WHERE key='theme' AND revision=?4",
            rusqlite::params![theme, p.workspace, p.board, p.revision, layout],
        )? == 0
        {
            return Err(Error::Conflict);
        }
        if p.board.is_some() && previous.board != p.board {
            tx.execute("UPDATE boards SET opened=max(CAST(unixepoch('subsec')*1000 AS INTEGER),coalesce((SELECT max(opened)+1 FROM boards WHERE workspace=?1 AND opened IS NOT NULL),0)) WHERE workspace=?1 AND id=?2",rusqlite::params![p.workspace,p.board])?;
        }
        let saved = read(&tx)?;
        tx.commit()?;
        Ok(saved)
    }
}
