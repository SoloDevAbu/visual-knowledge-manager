use rusqlite::Connection;
use std::fs;
use visual_knowledge_manager::{
    domain::{Preferences, Theme},
    error::Error,
    storage::{Store, FILE, VERSION},
};

fn legacy(dir: &tempfile::TempDir) -> Connection {
    let db = Connection::open(dir.path().join(FILE)).unwrap();
    db.execute_batch(
        "PRAGMA journal_mode=WAL;
       CREATE TABLE preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
       PRAGMA user_version=1;
       INSERT INTO preferences VALUES('theme','dark'),('legacy','retained');",
    )
    .unwrap();
    db
}
fn version(db: &Connection) -> i64 {
    db.query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn migrates_uncheckpointed_legacy_data_and_keeps_consistent_backup() {
    let dir = tempfile::tempdir().unwrap();
    let old = legacy(&dir);
    let db = Store::open(dir.path()).unwrap();
    assert_eq!(version(&old), VERSION);
    assert_eq!(db.preferences().unwrap().theme, Theme::Dark);
    assert_eq!(
        old.query_row(
            "SELECT value FROM preferences WHERE key='legacy'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "retained"
    );
    drop(db);
    drop(old);
    Store::open(dir.path()).unwrap();
    let backups: Vec<_> = fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .filter(|f| {
            f.file_name()
                .to_string_lossy()
                .ends_with(".v1.backup.sqlite3")
        })
        .collect();
    assert_eq!(backups.len(), 1);
    let backup = Connection::open(backups[0].path()).unwrap();
    assert_eq!(version(&backup), 1);
    assert_eq!(
        backup
            .query_row("SELECT count(*) FROM preferences", [], |r| r
                .get::<_, usize>(0))
            .unwrap(),
        2
    );
}
#[test]
fn failed_migration_rolls_back_all_ddl() {
    let dir = tempfile::tempdir().unwrap();
    let old = legacy(&dir);
    old.execute_batch("CREATE TABLE assets(dummy TEXT)")
        .unwrap();
    assert!(matches!(Store::open(dir.path()), Err(Error::Migration)));
    assert_eq!(version(&old), 1);
    assert!(!old.table_exists(None, "items").unwrap());
    assert_eq!(
        old.query_row("SELECT value FROM preferences WHERE key='theme'", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "dark"
    );
}
#[test]
fn rejects_newer_empty_and_corrupt_databases_without_replacement() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(FILE);
    Connection::open(&path)
        .unwrap()
        .execute_batch("PRAGMA user_version=99; CREATE TABLE future(v TEXT)")
        .unwrap();
    let before = fs::read(&path).unwrap();
    assert!(matches!(Store::open(dir.path()), Err(Error::Newer)));
    assert_eq!(fs::read(&path).unwrap(), before);
    for bytes in [b"".as_slice(), b"this is not sqlite"] {
        fs::write(&path, bytes).unwrap();
        assert!(matches!(Store::open(dir.path()), Err(Error::Damaged)));
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
}
#[test]
fn lock_is_bounded_and_interrupted_work_is_invisible() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    let blocker = Connection::open(dir.path().join(FILE)).unwrap();
    blocker
        .execute_batch(
            "BEGIN IMMEDIATE; INSERT INTO preferences(key,value) VALUES('theme','dark');",
        )
        .unwrap();
    assert_eq!(db.preferences().unwrap(), Preferences::default());
    assert_eq!(db.save(&Preferences::default()), Err(Error::Busy));
    drop(blocker);
    assert_eq!(db.preferences().unwrap(), Preferences::default());
    db.save(&Preferences::default()).unwrap();
}
