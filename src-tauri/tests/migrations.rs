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

#[test]
fn upgrades_v2_with_live_selection_and_shared_content() {
    let dir = tempfile::tempdir().unwrap();
    let old = legacy(&dir);
    old.execute_batch(include_str!("../src/storage/002.sql"))
        .unwrap();
    old.execute_batch("PRAGMA user_version=2;
 INSERT INTO workspaces VALUES(printf('%032x',1),'Studio',1,2,3);
 INSERT INTO boards VALUES(printf('%032x',2),printf('%032x',1),'Plan',2,3,4);
 INSERT INTO items VALUES(printf('%032x',3),printf('%032x',1),'Item',1,'kept',1,2,3),(printf('%032x',4),printf('%032x',1),'Other',1,'kept',1,2,3);
 INSERT INTO relationships VALUES(printf('%032x',5),printf('%032x',1),printf('%032x',3),printf('%032x',4),1,2,3);
 INSERT INTO placements VALUES(printf('%032x',6),printf('%032x',1),printf('%032x',2),printf('%032x',3),10,20,30,40,1,1,2,3);
 UPDATE preferences SET workspace=printf('%032x',1),board=printf('%032x',2),revision=8 WHERE key='theme';").unwrap();
    let db = Store::open(dir.path()).unwrap();
    assert_eq!(version(&old), VERSION);
    let p = db.preferences().unwrap();
    assert_eq!(p.revision, 8);
    assert_eq!(p.theme, Theme::Dark);
    assert_eq!(p.board, Some(format!("{:032x}", 2)));
    assert_eq!(old.query_row("SELECT count(*) FROM placements p JOIN relationships r ON p.item=r.source JOIN items i ON i.id=p.item JOIN boards b ON b.id=p.board WHERE b.revision=4 AND p.width=30 AND i.content='kept' AND r.revision=3 AND b.parent IS NULL",[],|r|r.get::<_,usize>(0)).unwrap(),1);
    let file = fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .find(|e| {
            e.file_name()
                .to_string_lossy()
                .ends_with("v2.backup.sqlite3")
        })
        .unwrap();
    let backup = Connection::open(file.path()).unwrap();
    assert_eq!(version(&backup), 2);
    assert!(!backup.table_exists(None, "containers").unwrap());
}

fn populated_v12(dir: &tempfile::TempDir) -> Connection {
    drop(Store::open(dir.path()).unwrap());
    let db = Connection::open(dir.path().join(FILE)).unwrap();
    assert_eq!(version(&db), VERSION);
    db.execute_batch(concat!(
        concat!(include_str!("common/pre14history.sql"),include_str!("common/pre14trash.sql"),include_str!("common/pre13.sql")),
        r#"
        INSERT INTO workspaces(id,title,created_at,updated_at,revision)
            VALUES(printf('%032x',1),'Studio',1,2,1);
        INSERT INTO boards(id,workspace,title,created_at,updated_at,revision)
            VALUES(printf('%032x',2),printf('%032x',1),'Plan',1,2,1);
        INSERT INTO items VALUES(printf('%032x',3),printf('%032x',1),'Coral',1,'Reef',1,2,1);
        INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision,style,art)
            VALUES(printf('%032x',4),printf('%032x',1),printf('%032x',2),printf('%032x',3),
                   10,20,200,100,0,1,2,1,1,'{"org":{"kind":"frame","rank":7}}');
        INSERT INTO assets VALUES(printf('%032x',5),printf('%032x',1),'digest',12,'image/png',1,2,1);
        INSERT INTO annotation_pages VALUES(1,printf('%032x',1),printf('%032x',5),'digest',0,1);
        INSERT INTO annotation_marks VALUES(1,printf('%032x',6),'{"text":"review"}');
        "#,
    )).unwrap();
    db
}

fn assert_v12_content(db: &Connection) {
    assert!(db
        .prepare(
            "SELECT 1 FROM placements p JOIN placement_keys k USING(id)
         JOIN placement_bounds b USING(number) JOIN search_docs d ON d.id=p.item
         JOIN search_fts f ON f.rowid=d.seq
         WHERE json_extract(p.art,'$.org.rank')=7 AND b.x0=10 AND search_fts MATCH 'reef'",
        )
        .unwrap()
        .exists([])
        .unwrap());
    assert!(db
        .prepare("SELECT 1 FROM annotation_marks WHERE json_extract(mark,'$.text')='review'",)
        .unwrap()
        .exists([])
        .unwrap());
}

#[test]
fn productivity_upgrade_preserves_drawings_search_and_restorable_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let old = populated_v12(&dir);
    for _ in 0..2 {
        let mut store = Store::open(dir.path()).unwrap();
        store.diagnostics(Default::default()).unwrap();
        assert_eq!(version(&old), VERSION);
        assert_v12_content(&old);
        for table in [
            "capture_entries",
            "capture_destination",
            "board_templates",
            "productivity_session",
        ] {
            assert!(old.table_exists(None, table).unwrap());
        }
    }
    let backups: Vec<_> = fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .filter(|f| {
            f.file_name()
                .to_string_lossy()
                .ends_with(".v12.backup.sqlite3")
        })
        .collect();
    assert_eq!(backups.len(), 1);
    let restored = tempfile::tempdir().unwrap();
    let path = restored.path().join(FILE);
    fs::copy(backups[0].path(), &path).unwrap();
    let copy = Connection::open(path).unwrap();
    assert_eq!(version(&copy), 12);
    assert!(!copy.table_exists(None, "capture_entries").unwrap());
    assert_v12_content(&copy);
    Store::open(restored.path()).unwrap();
    assert_eq!(version(&copy), VERSION);
    assert_v12_content(&copy);
}

#[test]
fn productivity_upgrade_rejects_incompatible_session_and_rolls_back() {
    let dir = tempfile::tempdir().unwrap();
    let old = populated_v12(&dir);
    old.execute_batch("CREATE TABLE productivity_session(unexpected TEXT);")
        .unwrap();
    assert!(matches!(Store::open(dir.path()), Err(Error::Migration)));
    assert_eq!(version(&old), 12);
    assert!(!old.table_exists(None, "capture_entries").unwrap());
    assert!(!old.table_exists(None, "board_templates").unwrap());
    assert_v12_content(&old);
}

#[test]
fn productivity_upgrade_preserves_existing_extensions() {
    let dir = tempfile::tempdir().unwrap();
    let old = populated_v12(&dir);
    old.execute_batch(concat!(
        include_str!("../src/inbox/inbox.sql"),
        include_str!("../src/templates/catalog.sql"),
        include_str!("../src/native/productivity.sql"),
        r#"
        INSERT INTO capture_entries VALUES(1,printf('%032x',1),printf('%032x',3),'text','filed',zeroblob(32));
        INSERT INTO capture_destination VALUES(1,printf('%032x',1),printf('%032x',2));
        INSERT INTO board_templates VALUES(printf('%032x',7),printf('%032x',1),'Legacy','[]',
            '{"items":{},"cards":[],"links":[],"wires":[]}',1);
        INSERT INTO productivity_session VALUES(1,'{"tabs":[],"pinned":["board"],"recent":[],"keys":{}}');
        "#,
    )).unwrap();
    Store::open(dir.path()).unwrap();
    assert_eq!(version(&old), VERSION);
    assert!(old
        .prepare(
            "SELECT 1 FROM capture_entries JOIN capture_destination USING(workspace)
         JOIN board_templates USING(workspace), productivity_session s
         WHERE state='filed' AND receipt=zeroblob(32) AND board=printf('%032x',2)
         AND name='Legacy' AND version=1 AND json_extract(s.data,'$.pinned[0]')='board'",
        )
        .unwrap()
        .exists([])
        .unwrap());
}
