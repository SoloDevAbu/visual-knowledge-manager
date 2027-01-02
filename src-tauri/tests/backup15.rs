mod common;
use common::*;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Instant,
};
use tempfile::TempDir;
use visual_knowledge_manager::{
    error::Error,
    files,
    storage::{
        backup::{self, Task, Vault},
        Store, FILE, VERSION,
    },
};
static STOP: AtomicBool = AtomicBool::new(false);
const JOB: Task<'static> = Task {
    stop: &STOP,
    report: &|_, _, _| {},
};
fn fixture() -> (TempDir, TempDir, Store, Vault) {
    let root = tempfile::tempdir().unwrap();
    let parent = tempfile::tempdir().unwrap();
    let mut db = Store::open(root.path()).unwrap();
    db.apply(&[
        workspace(1),
        board(2),
        item(4),
        item(5),
        placement(6, 2, 4),
        placement(7, 2, 5),
        edge(9, 4, 5),
    ])
    .unwrap();
    let vault = Vault::open(parent.path(), root.path()).unwrap();
    (root, parent, db, vault)
}
fn number(c: &Connection, sql: &str) -> i64 {
    c.query_row(sql, [], |r| r.get(0)).unwrap()
}
fn name(v: &Value) -> &str {
    v["id"].as_str().unwrap()
}
fn file(db: &mut Store, root: &Path, path: &Path, linked: bool) -> String {
    let info = files::ingest(root, &id(1), path, linked, &STOP, |_, _| {}).unwrap();
    db.register(&id(1), &info, None).unwrap().badge.id
}
#[test]
fn wal_graph_identity_objects_and_recovery_snapshot() {
    let (dir, parent, mut db, v) = fixture();
    let root = dir.path();
    let pdf = parent.path().join("map.pdf");
    fs::write(&pdf, b"%PDF-1.4 local only").unwrap();
    let asset = file(&mut db, root, &pdf, false);
    let doc=json!({"type":"doc","content":[{"type":"paragraph","attrs":{"align":"left"},"content":[{"type":"reference","attrs":{"item":id(5),"label":"Rain"}}]}]}).to_string();
    let c = db.search_connection();
    c.execute("UPDATE items SET content='[[Rain]]' WHERE id=?", [id(4)])
        .unwrap();
    c.execute(
        "INSERT INTO note_documents VALUES(?,3,?,'[[Rain]]')",
        params![id(4), doc],
    )
    .unwrap();
    c.execute(
        "INSERT INTO connectors(id,board,edge,a,b,style,revision) VALUES(?,?,?,?,?,?,1)",
        params![
            id(10),
            id(2),
            id(9),
            id(6),
            id(7),
            json!({"label":"A","both":false,"dash":0,"color":0,"width":2,"route":1}).to_string()
        ],
    )
    .unwrap();
    c.execute(
        "INSERT INTO annotation_pages VALUES(1,?,?,(SELECT hash FROM file_assets WHERE id=?2),2,1)",
        params![id(1), asset],
    )
    .unwrap();
    c.execute(
        "INSERT INTO annotation_marks VALUES(1,?,'{\"text\":\"coast\"}')",
        [id(99)],
    )
    .unwrap();
    c.execute(
        "INSERT INTO asset_refs VALUES(?,?,?,?,1,1,1)",
        params![id(92), id(1), id(5), asset],
    )
    .unwrap();
    c.execute("INSERT INTO file_cards VALUES(?,?)", [id(5), id(92)])
        .unwrap();
    let snapshot = v.create(root, false, false, &JOB).unwrap();
    v.inspect(name(&snapshot), 0, &JOB).unwrap();
    v.stage(name(&snapshot), root, &JOB).unwrap();
    c.execute("UPDATE boards SET title='late write'", [])
        .unwrap();
    drop(db);
    let lock = backup::startup(root).unwrap();
    assert_eq!(lock.outcome, "restored");
    assert!(backup::startup(root).is_err());
    let mut restored = Store::open(root).unwrap();
    let c = restored.search_connection();
    assert_eq!(
        number(c, "SELECT count(*) FROM boards WHERE title='Board 2'"),
        1
    );
    assert_eq!(number(c, "SELECT count(*) FROM mentions"), 1);
    assert_eq!(number(c, "SELECT count(*) FROM connectors"), 1);
    assert_eq!(number(c,"SELECT count(*) FROM annotation_marks JOIN annotation_pages ON layer=number WHERE page=2 AND json_extract(mark,'$.text')='coast'"),1);
    assert_eq!(
        c.query_row(
            "SELECT document FROM note_documents WHERE item=?",
            [id(4)],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        doc
    );
    assert_eq!(
        c.query_row("SELECT asset FROM asset_refs WHERE id=?", [id(92)], |r| {
            r.get::<_, String>(0)
        })
        .unwrap(),
        asset
    );
    assert_eq!(
        number(
            c,
            "SELECT count(*) FROM search_fts WHERE search_fts MATCH 'rain'"
        ),
        1
    );
    assert_eq!(backup::diagnostics(root, &JOB).unwrap()["changed"], 0);
    let safe = Vault::safety(root).unwrap();
    let previous = safe.list(0).unwrap()["rows"][0].clone();
    safe.stage(name(&previous), root, &JOB).unwrap();
    drop(safe);
    drop(restored);
    drop(lock);
    assert_eq!(backup::startup(root).unwrap().outcome, "restored");
    assert_eq!(
        number(
            Store::open(root).unwrap().search_connection(),
            "SELECT count(*) FROM boards WHERE title='late write'"
        ),
        1
    );
}
#[test]
fn incremental_retention_and_workspace_copy() {
    let (dir, parent, mut db, v) = fixture();
    let root = dir.path();
    let file_path = parent.path().join("note.txt");
    fs::write(&file_path, vec![1; 1048576]).unwrap();
    file(&mut db, root, &file_path, false);
    assert!(matches!(Vault::open(parent.path(), root), Err(Error::Busy)));
    let first = v.create(root, false, false, &JOB).unwrap();
    let used = v.list(0).unwrap()["used"].as_u64().unwrap();
    v.create(root, true, false, &JOB).unwrap();
    assert!(v.list(0).unwrap()["used"].as_u64().unwrap() - used < 8192);
    db.search_connection()
        .execute("UPDATE boards SET title='Newer'", [])
        .unwrap();
    let last = v.create(root, true, false, &JOB).unwrap();
    v.prune(1, &JOB).unwrap();
    assert_eq!(v.list(0).unwrap()["count"], 2);
    v.inspect(name(&last), 0, &JOB).unwrap();
    let staged = v.separate(name(&first), &id(1), root, &JOB).unwrap();
    let out = staged.apply(&mut db, &STOP).unwrap();
    assert_ne!(out["workspace"], id(1));
    assert_eq!(
        number(db.search_connection(), "SELECT count(*) FROM workspaces"),
        2
    );
    assert!(v.separate(name(&last), &id(100), root, &JOB).is_err());
}
#[test]
fn link_policy_does_not_restore_path_authority() {
    for embed in [false, true] {
        let (d, parent, mut db, v) = fixture();
        let path = parent.path().join("link.txt");
        fs::write(&path, b"external").unwrap();
        file(&mut db, d.path(), &path, true);
        let m = v.create(d.path(), false, embed, &JOB).unwrap();
        assert_eq!(m["linked"], 1);
        v.stage(name(&m), d.path(), &JOB).unwrap();
        drop(db);
        assert_eq!(backup::startup(d.path()).unwrap().outcome, "restored");
        let mut db = Store::open(d.path()).unwrap();
        assert_eq!(
            number(
                db.search_connection(),
                "SELECT count(*) FROM file_assets WHERE source IS NULL"
            ),
            embed as i64
        );
        assert_eq!(
            number(
                db.search_connection(),
                "SELECT count(*) FROM file_assets WHERE source='' AND status='missing'"
            ),
            (!embed) as i64
        );
        assert_eq!(fs::read(&path).unwrap(), b"external");
    }
}
#[test]
fn corruption_cancel_and_interrupted_activation() {
    let (root, parent, db, v) = fixture();
    let dir = root.path();
    let cancelled = AtomicBool::new(false);
    let job = Task {
        stop: &cancelled,
        report: &|_, _, _| cancelled.store(true, Ordering::Release),
    };
    assert_eq!(v.create(dir, false, false, &job), Err(Error::Cancelled));
    assert_eq!(v.list(0).unwrap()["count"], 0);
    let m = v.create(dir, false, false, &JOB).unwrap();
    assert!(v.stage("../../objects", dir, &JOB).is_err());
    assert!(v.stage(name(&m), dir, &job).is_err());
    v.stage(name(&m), dir, &JOB).unwrap();
    drop(db);
    let pending = dir.join("restore-pending");
    let old = pending.join("old");
    fs::create_dir(&old).unwrap();
    fs::rename(dir.join(FILE), old.join(FILE)).unwrap();
    fs::rename(pending.join(FILE), dir.join(FILE)).unwrap();
    assert_eq!(backup::startup(dir).unwrap().outcome, "rolledBack");
    assert!(Store::open(dir).is_ok());
    v.stage(name(&m), dir, &JOB).unwrap();
    fs::write(pending.join(FILE), b"broken").unwrap();
    assert_eq!(backup::startup(dir).unwrap().outcome, "rejected");
    assert!(Store::open(dir).is_ok());
    let repo = parent.path().join("VKM Backups");
    let object = repo
        .join("objects")
        .read_dir()
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    fs::write(&object, b"corrupt").unwrap();
    assert!(v.inspect(name(&m), 0, &JOB).is_err());
    fs::remove_file(&object).unwrap();
    assert!(v.stage(name(&m), dir, &JOB).is_err());
    fs::write(repo.join("snapshots").join(name(&m)), b"{}").unwrap();
    assert!(v.prune(1, &JOB).is_err());
    assert!(Store::open(dir).is_ok());
}
#[test]
fn migration_13_and_failed_14() {
    for fail in [false, true] {
        let d = tempfile::tempdir().unwrap();
        let mut db = Store::open(d.path()).unwrap();
        db.apply(&[workspace(1), board(2)]).unwrap();
        let c = db.search_connection();
        c.execute_batch(concat!(
            include_str!("common/pre14history.sql"),
            include_str!("common/pre14trash.sql"),
            "PRAGMA user_version=13;"
        ))
        .unwrap();
        if fail {
            c.execute_batch("CREATE TABLE trash_entries(x)").unwrap();
        }
        drop(db);
        let result = Store::open(d.path());
        assert_eq!(result.is_err(), fail);
        let c = Connection::open(d.path().join(FILE)).unwrap();
        assert_eq!(
            number(&c, "PRAGMA user_version"),
            if fail { 13 } else { VERSION }
        );
        assert_eq!(number(&c, "SELECT count(*) FROM boards"), 1);
        assert_eq!(c.table_exists(None, "history_versions").unwrap(), !fail);
        assert!(d.path().read_dir().unwrap().any(|p| p
            .unwrap()
            .file_name()
            .to_string_lossy()
            .ends_with(".v13.backup.sqlite3")));
    }
}

#[test]
#[ignore = "manual local backup workload"]
fn backup_scale() {
    let (d, parent, mut db, v) = fixture();
    let root = d.path();
    let start = Instant::now();
    v.create(root, true, false, &JOB).unwrap();
    println!("Small backup {:?}", start.elapsed());
    for i in 0..32 {
        let path = parent.path().join(format!("asset-{i}.txt"));
        fs::write(&path, vec![65 + i; 1 << 20]).unwrap();
        file(&mut db, root, &path, false);
    }
    let c = db.search_connection();
    c.execute_batch("BEGIN; INSERT INTO history_pause VALUES(1);
 WITH RECURSIVE s(x) AS (VALUES(100) UNION ALL SELECT x+1 FROM s WHERE x<100097)
 INSERT INTO items SELECT printf('%032x',x),printf('%032x',1),'Entry '||x,1,'Coastal habitat',1,1,1 FROM s;
 WITH RECURSIVE s(x) AS (VALUES(100) UNION ALL SELECT x+1 FROM s WHERE x<10097)
 INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision)
 SELECT printf('%032x',x+200000),printf('%032x',1),printf('%032x',2),printf('%032x',x),x%100,x/100,180,90,x,1,1,1 FROM s;
 DELETE FROM history_pause;COMMIT;PRAGMA wal_checkpoint(PASSIVE)").unwrap();
    let used = || v.list(0).unwrap()["used"].as_u64().unwrap();
    let start = Instant::now();
    std::thread::scope(|scope| {
        let handle = scope.spawn(|| v.create(root, true, false, &JOB));
        let mut latencies = vec![];
        for i in 0..1000 {
            let tick = Instant::now();
            c.execute(
                "UPDATE items SET content=?,revision=revision+1 WHERE id=?",
                params![format!("new note {i}"), id(4)],
            )
            .unwrap();
            assert_eq!(
                number(
                    c,
                    "SELECT count(*) FROM search_fts WHERE search_fts MATCH 'note'"
                ),
                1
            );
            latencies.push(tick.elapsed());
            if handle.is_finished() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        handle.join().unwrap().unwrap();
        latencies.sort_unstable();
        let n = latencies.len();
        println!("100k, 10k placements, 32 MiB backup {:?}, {n} edit+FTS p50/p95 {:?}/{:?}, database {}, vault {}",start.elapsed(),latencies[n/2],latencies[n*95/100],fs::metadata(root.join(FILE)).unwrap().len(),used());
    });
    let mut last = Value::Null;
    for i in 0..2 {
        let start = Instant::now();
        last = v.create(root, true, false, &JOB).unwrap();
        println!("incremental {i} {:?}, bytes {}", start.elapsed(), used());
    }
    let start = Instant::now();
    v.prune(1, &JOB).unwrap();
    println!("prune {:?}, bytes {}", start.elapsed(), used());
    let start = Instant::now();
    v.inspect(name(&last), 0, &JOB).unwrap();
    println!("inspect {:?}", start.elapsed());
    let start = Instant::now();
    v.stage(name(&last), root, &JOB).unwrap();
    println!("stage {:?}", start.elapsed());
    drop(db);
    let start = Instant::now();
    assert_eq!(backup::startup(root).unwrap().outcome, "restored");
    println!("activation with safety backup {:?}", start.elapsed());
    assert_eq!(
        number(
            Store::open(root).unwrap().search_connection(),
            "SELECT count(*) FROM items"
        ),
        100000
    );
}

#[test]
fn reject_unknown_trigger_and_repair_incomplete_projections() {
    let (dir, _parent, mut db, v) = fixture();
    let c = db.search_connection();
    c.execute_batch("UPDATE search_docs SET title='wrong' WHERE scope='board';DELETE FROM search_docs WHERE scope='item'").unwrap();
    assert_eq!(
        backup::diagnostics(dir.path(), &JOB).unwrap()["search"],
        false
    );
    visual_knowledge_manager::search::maintain(c, true).unwrap();
    assert_eq!(
        number(c, "SELECT count(*) FROM search_docs WHERE title='Board 2'"),
        1
    );
    assert_eq!(
        number(c, "SELECT count(*) FROM search_docs WHERE scope='item'"),
        2
    );
    assert_eq!(
        backup::diagnostics(dir.path(), &JOB).unwrap()["search"],
        true
    );
    c.execute_batch("CREATE TRIGGER bad AFTER INSERT ON boards BEGIN DELETE FROM items; END;")
        .unwrap();
    assert_eq!(
        v.create(dir.path(), false, false, &JOB),
        Err(Error::Damaged)
    );
    assert_eq!(v.list(0).unwrap()["count"], 0);
}
#[test]
fn retained_damage_blocks_pruning_and_staging_is_discardable() {
    let (dir, parent, mut db, v) = fixture();
    let root = dir.path();
    let first = v.create(root, true, false, &JOB).unwrap();
    db.search_connection()
        .execute("UPDATE boards SET title='Second'", [])
        .unwrap();
    let next = v.create(root, true, false, &JOB).unwrap();
    v.stage(name(&next), root, &JOB).unwrap();
    backup::cancel_pending(root).unwrap();
    assert!(!root.join("restore-pending").exists());
    let repo = parent.path().join("VKM Backups");
    let path = repo.join("snapshots").join(name(&next));
    let manifest: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    let object = repo
        .join("objects")
        .join(manifest["chunks"][0].as_str().unwrap());
    fs::write(&object, b"damaged").unwrap();
    assert!(v.prune(1, &JOB).is_err());
    assert!(repo.join("snapshots").join(name(&first)).exists());
    drop(db);
    let scratch = root.join("recovery-scratch/stage-abandoned");
    fs::create_dir(&scratch).unwrap();
    fs::write(scratch.join(FILE), b"partial").unwrap();
    assert_eq!(backup::startup(root).unwrap().outcome, "idle");
    assert!(!scratch.exists());
}
#[cfg(unix)]
#[test]
fn rejects_symlink_objects_and_profile_recursion() {
    let (d, parent, _db, v) = fixture();
    assert!(Vault::open(d.path(), d.path()).is_err());
    let summary = v.create(d.path(), false, false, &JOB).unwrap();
    let object = parent
        .path()
        .join("VKM Backups/objects")
        .read_dir()
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let outside = parent.path().join("outside");
    fs::rename(&object, &outside).unwrap();
    std::os::unix::fs::symlink(&outside, &object).unwrap();
    assert!(v.inspect(name(&summary), 0, &JOB).is_err());
    assert!(outside.is_file());
}

#[test]
fn update_safety_vault_checks_locked_marker_before_cleanup() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().join("recovery-safety");
    let v = Vault::safety(dir.path()).unwrap();
    assert!(matches!(Vault::safety(dir.path()), Err(Error::Busy)));
    drop(v);
    let mark = base.join("format");
    let original = fs::read(&mark).unwrap();
    let pending = base.join(".pending-test");
    fs::write(&pending, b"pending").unwrap();
    let mut invalid = original.clone();
    invalid.push(0);
    fs::write(&mark, invalid).unwrap();
    assert!(Vault::safety(dir.path()).is_err());
    assert!(pending.exists());
    fs::write(mark, original).unwrap();
    let _reopened = Vault::safety(dir.path()).unwrap();
    assert!(!pending.exists());
}

#[cfg(unix)]
#[test]
fn staged_empty_store_must_still_be_a_real_directory() {
    let (root, parent, db, v) = fixture();
    let m = v.create(root.path(), false, false, &JOB).unwrap();
    v.stage(name(&m), root.path(), &JOB).unwrap();
    drop(db);
    let stage = root.path().join("restore-pending/objects");
    fs::remove_dir(&stage).unwrap();
    std::os::unix::fs::symlink(parent.path(), &stage).unwrap();
    assert_eq!(backup::startup(root.path()).unwrap().outcome, "rejected");
    assert!(!root.path().join("objects").is_symlink());
    assert!(Store::open(root.path()).is_ok());
}

#[test]
fn restore_rejects_unlisted_bytes_in_a_known_workspace() {
    let (root, parent, mut db, v) = fixture();
    let src = parent.path().join("photo");
    fs::write(&src, b"original").unwrap();
    file(&mut db, root.path(), &src, false);
    let m = v.create(root.path(), false, false, &JOB).unwrap();
    v.stage(name(&m), root.path(), &JOB).unwrap();
    drop(db);
    let owner = root.path().join("restore-pending/objects").join(id(1));
    fs::write(owner.join("unlisted"), b"extra").unwrap();
    assert_eq!(backup::startup(root.path()).unwrap().outcome, "rejected");
    assert_eq!(fs::read(src).unwrap(), b"original");
    assert!(Store::open(root.path()).is_ok());
}
