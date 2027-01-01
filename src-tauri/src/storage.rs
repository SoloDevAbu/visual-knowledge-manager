pub mod advanced;
pub mod annotations;
pub mod assets;
pub mod backup;
pub mod bookmarks;
pub mod canvas;
pub mod destination;
pub mod documents;
pub mod edits;
pub mod graph;
pub mod history;
pub(crate) mod notes;
pub mod organization;
pub mod portable;
mod preferences;
mod records;
pub mod trash;

use crate::error::{Error, Result};
use rusqlite::{
    backup::{Backup, StepResult},
    Connection, OpenFlags, TransactionBehavior,
};
use std::{
    fs,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tempfile::NamedTempFile;

pub const VERSION: i64 = 14;
pub const FILE: &str = "workspace.sqlite3";
const MIGRATIONS: [&str; 10] = [
    "CREATE TABLE preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    include_str!("storage/002.sql"),
    include_str!("storage/003.sql"),
    include_str!("storage/004.sql"),
    include_str!("storage/005.sql"),
    include_str!("storage/006.sql"),
    include_str!("storage/007.sql"),
    include_str!("storage/008.sql"),
    include_str!("storage/009.sql"),
    include_str!("storage/010.sql"),
];

pub struct Store(Connection, Option<edits::Pending>);

fn connect(path: &Path, write: bool) -> Result<Connection> {
    // macOS temporary directories can be reached via a /var symlink.
    // Resolve the trusted parent, retaining NOFOLLOW on the database itself.
    #[cfg(unix)]
    let path = path
        .parent()
        .ok_or(Error::Invalid)?
        .canonicalize()?
        .join(path.file_name().ok_or(Error::Invalid)?);
    let mode = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let db = Connection::open_with_flags(path, mode | OpenFlags::SQLITE_OPEN_NOFOLLOW)?;
    // SQLite may silently fall back to a read-only handle on an existing file.
    if write && db.is_readonly("main")? {
        return Err(Error::Permission);
    }
    db.busy_timeout(Duration::from_millis(750))?;
    db.execute_batch(
        "PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;
        PRAGMA cache_size=-1024; PRAGMA synchronous=FULL;",
    )?;
    db.set_prepared_statement_cache_capacity(32);
    Ok(db)
}

fn version(db: &Connection) -> Result<i64> {
    let v = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if v > VERSION {
        Err(Error::Newer)
    } else {
        Ok(v)
    }
}

fn check(db: &Connection) -> Result<()> {
    let status: String = db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
    if status != "ok" || db.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err(Error::Damaged);
    }
    Ok(())
}

// The writer holds BEGIN IMMEDIATE for the entire snapshot and upgrade. A separate
// source connection reads committed pages (including WAL) without self-locking.
fn backup(root: &Path, old: i64) -> Result<()> {
    let source = connect(&root.join(FILE), false)?;
    let file = tempfile::Builder::new()
        .prefix("workspace-")
        .tempfile_in(root)?;
    let mut destination = connect(file.path(), true)?;
    {
        let copy = Backup::new(&source, &mut destination)?;
        loop {
            match copy.step(256)? {
                StepResult::Done => break,
                StepResult::More => continue,
                _ => return Err(Error::Busy),
            }
        }
    }
    check(&destination)?;
    if version(&destination)? != old {
        return Err(Error::Backup);
    }
    destination.execute_batch("PRAGMA journal_mode=DELETE;")?;
    drop(destination);
    file.as_file().sync_all()?;
    let path = file.path().with_extension(format!("v{old}.backup.sqlite3"));
    file.persist_noclobber(path).map_err(|_| Error::Backup)?;
    #[cfg(unix)]
    fs::File::open(root)?.sync_all()?;
    Ok(())
}

fn migrate(db: &mut Connection, existing: Option<&Path>) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let old = version(&tx)?;
    if old < 0 || (old == 0 && existing.is_some()) {
        return Err(Error::Damaged);
    }
    if let Some(root) = existing.filter(|_| old < VERSION) {
        backup(root, old).map_err(|_| Error::Backup)?;
    }
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(old as usize) {
        tx.execute_batch(sql).map_err(|_| Error::Migration)?;
        tx.pragma_update(None, "user_version", i + 1)?;
    }
    // v11 includes generated triggers as well as DDL. Keep the backfill
    // under the same snapshot, rollback and verification boundary.
    if old < 11 {
        crate::search::install(&tx).map_err(|_| Error::Migration)?;
        tx.pragma_update(None, "user_version", 11)?;
    }
    if old < 12 {
        tx.execute_batch(concat!(
            include_str!("storage/advanced.sql"),
            "\n",
            include_str!("storage/annotations.sql")
        ))
        .map_err(|_| Error::Migration)?;
        tx.pragma_update(None, "user_version", 12)?;
    }
    if old < 13 {
        // Development builds installed these extensions independently on first
        // use. Preserve existing rows and fail the upgrade on incompatible DDL.
        tx.execute_batch(concat!(
            include_str!("inbox/inbox.sql"),
            "\n",
            include_str!("templates/catalog.sql"),
            "\n",
            include_str!("native/productivity.sql")
        ))
        .map_err(|_| Error::Migration)?;
        tx.prepare(
            "SELECT c.seq,c.workspace,c.item,c.kind,c.state,c.receipt,d.singleton,d.workspace,d.board,
                    t.id,t.workspace,t.name,t.preview,t.body,t.version,s.id,s.data
             FROM capture_entries c INDEXED BY capture_recent, capture_destination d,
                  board_templates t INDEXED BY template_names, productivity_session s LIMIT 0",
        )
        .map_err(|_| Error::Migration)?;
        tx.pragma_update(None, "user_version", 13)?;
    }
    if old < 14 {
        tx.execute_batch(concat!(
            include_str!("storage/history/schema.sql"),
            "\n",
            include_str!("storage/trash/schema.sql")
        ))
        .map_err(|_| Error::Migration)?;
        tx.pragma_update(None, "user_version", 14)?;
    }
    preferences::read(&tx)?;
    check(&tx)?;
    tx.commit()?;
    Ok(())
}

impl Store {
    pub fn search_connection(&mut self) -> &mut Connection {
        &mut self.0
    }

    pub fn open(root: &Path) -> Result<Self> {
        fs::create_dir_all(root)?;
        let path = root.join(FILE);
        if !path.try_exists()? {
            // Publish only a complete fresh database. Never reuse orphaned journals.
            for suffix in ["-wal", "-shm", "-journal"] {
                if root.join(format!("{FILE}{suffix}")).try_exists()? {
                    return Err(Error::Damaged);
                }
            }
            let file = NamedTempFile::new_in(root)?;
            let mut fresh = connect(file.path(), true)?;
            migrate(&mut fresh, None)?;
            drop(fresh);
            file.persist_noclobber(&path)
                .map_err(|e| Error::from(e.error))?;
        }
        let mut db = connect(&path, true)?;
        match version(&db)? {
            VERSION => (),
            1..VERSION => migrate(&mut db, Some(root))?,
            _ => return Err(Error::Damaged),
        }
        // Cheap startup check. Full consistency checks are explicit background jobs.
        for kind in records::KINDS {
            db.prepare(&format!(
                "SELECT {} FROM {} LIMIT 0",
                kind.columns(),
                kind.table()
            ))?;
        }
        db.prepare("SELECT v.zoom,k.number,b.x0 FROM board_views v,placement_keys k,placement_bounds b LIMIT 0")?;
        preferences::read(&db)?;
        let mode: String = db.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
        if mode != "wal" {
            return Err(Error::Disk);
        }
        Ok(Self(db, None))
    }

    pub fn reader(root: &Path) -> Result<Self> {
        let db = connect(&root.join(FILE), false)?;
        if version(&db)? != VERSION {
            return Err(Error::Damaged);
        }
        Ok(Self(db, None))
    }

    pub fn diagnostics(&mut self, cancel: Arc<AtomicBool>) -> Result<()> {
        if cancel.load(Ordering::Acquire) {
            return Err(Error::Cancelled);
        }
        self.0
            .progress_handler(1000, Some(move || cancel.load(Ordering::Acquire)))?;
        let result = check(&self.0);
        self.0.progress_handler(0, None::<fn() -> bool>)?;
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_connection_enforces_integrity() {
        let dir = tempfile::tempdir().unwrap();
        let writer = Store::open(dir.path()).unwrap();
        let mut reader = Store::reader(dir.path()).unwrap();
        for store in [&writer, &reader] {
            let pragma = |name| {
                store
                    .0
                    .pragma_query_value(None, name, |r| r.get::<_, i64>(0))
                    .unwrap()
            };
            assert_eq!(pragma("foreign_keys"), 1);
            assert_eq!(pragma("trusted_schema"), 0);
            assert_eq!(pragma("synchronous"), 2);
            assert_eq!(
                store
                    .0
                    .query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
                    .unwrap(),
                "wal"
            );
        }
        assert!(reader.0.execute("DELETE FROM preferences", []).is_err());
        let external = Connection::open(dir.path().join(FILE)).unwrap();
        external.execute_batch("PRAGMA foreign_keys=OFF; INSERT INTO boards(id,workspace,title,created_at,updated_at,revision) VALUES ('bad','absent','broken',0,0,1);").unwrap();
        assert_eq!(reader.diagnostics(Arc::default()), Err(Error::Damaged));
    }
    #[test]
    fn bundled_search_works() -> rusqlite::Result<()> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(
            "CREATE VIRTUAL TABLE docs USING fts5(body);
                            INSERT INTO docs VALUES ('local library'), ('other');",
        )?;
        assert_eq!(
            conn.query_row(
                "SELECT body FROM docs WHERE docs MATCH ?1",
                ["library"],
                |r| r.get::<_, String>(0)
            )?,
            "local library"
        );
        Ok(())
    }
}
