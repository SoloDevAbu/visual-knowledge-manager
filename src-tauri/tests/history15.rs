mod common;
use common::*;
use rusqlite::params;
use serde_json::{json, Value};
use std::time::Instant;
use visual_knowledge_manager::{
    error::Error,
    storage::{bookmarks::Form, history, Store, FILE},
};

fn setup() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[
        workspace(1),
        workspace(9),
        board(2),
        item(3),
        item(4),
        placement(5, 2, 3),
        placement(6, 2, 4),
        edge(7, 3, 4),
    ])
    .unwrap();
    (dir, db)
}
fn run(db: &mut Store, q: Value) -> Value {
    history::request(db, &id(1), serde_json::from_value(q.clone()).unwrap())
        .unwrap_or_else(|e| panic!("{q}: {e:?}"))
}
fn save(db: &mut Store, target: &str) -> i64 {
    run(db, json!({"op":"save","target":target,"name":"Milestone"}));
    latest(db, target)
}
fn latest(db: &mut Store, target: &str) -> i64 {
    run(db, json!({"op":"list","target":target,"offset":0}))["rows"][0]["id"]
        .as_i64()
        .unwrap()
}
fn number(db: &mut Store, q: &str) -> i64 {
    db.search_connection()
        .query_row(q, [], |r| r.get(0))
        .unwrap()
}
fn text(db: &mut Store, q: &str) -> String {
    db.search_connection()
        .query_row(q, [], |r| r.get(0))
        .unwrap()
}
fn note(db: &mut Store) {
    let doc = json!({"type":"doc","content":[{"type":"paragraph","attrs":{"align":"left"},
        "content":[{"type":"text","text":"Estuary "},{"type":"reference","attrs":{"item":id(4),"label":"Ocean"}}]}]});
    db.search_connection()
        .execute(
            "UPDATE items SET title='Field notes',content='Estuary [[Ocean]]' WHERE id=?",
            [id(3)],
        )
        .unwrap();
    db.search_connection()
        .execute(
            "INSERT INTO note_documents VALUES(?,3,?,'Estuary [[Ocean]]')",
            params![id(3), doc.to_string()],
        )
        .unwrap();
}
#[test]
fn rich_note_groups_restart_restore_copy_and_rollback() {
    let (dir, mut db) = setup();
    note(&mut db);
    let target = format!("item:{}", id(3));
    let doc = text(&mut db, "SELECT document FROM note_documents");
    let first = save(&mut db, &target);
    let rows = run(&mut db, json!({"op":"targets","filter":"Field","offset":0}));
    assert_eq!(rows["rows"][0]["target"], target);
    // The gesture writer updates the item and document in the same transaction.
    db.search_connection()
        .execute_batch(
            "BEGIN IMMEDIATE;
        UPDATE items SET revision=revision+1,title='Discarded'; ROLLBACK;",
        )
        .unwrap();
    assert_eq!(latest(&mut db, &target), first);
    for i in 0..15 {
        let value = format!("Tide {i}");
        let d = json!({"type":"doc","content":[{"type":"paragraph","attrs":{"align":"left"},"content":[{"type":"text","text":value}]}]});
        let tx = db.search_connection().transaction().unwrap();
        tx.execute(
            "UPDATE items SET content=?,revision=revision+1 WHERE id=?",
            params![value, id(3)],
        )
        .unwrap();
        tx.execute(
            "UPDATE note_documents SET document=?,plain_text=?",
            params![d.to_string(), value],
        )
        .unwrap();
        tx.commit().unwrap();
    }
    drop(db);
    let mut reader = Store::reader(dir.path()).unwrap();
    let rows = run(&mut reader, json!({"op":"list","target":target,"offset":0}));
    assert_eq!(rows["rows"].as_array().unwrap().len(), 2);
    assert!(run(&mut reader, json!({"op":"preview","id":first}))["text"]
        .as_str()
        .unwrap()
        .contains("[[Ocean]]"));
    let mut db = Store::open(dir.path()).unwrap();
    for op in ["restore", "preview", "copy"] {
        let request = serde_json::from_value(json!({"op":op,"id":first})).unwrap();
        assert_eq!(
            history::request(&mut db, &id(9), request),
            Err(Error::Missing)
        );
    }
    run(&mut db, json!({"op":"restore","id":first}));
    assert_eq!(text(&mut db, "SELECT document FROM note_documents"), doc);
    assert_eq!(number(&mut db, "SELECT count(*) FROM mentions"), 1);
    assert_eq!(
        number(
            &mut db,
            "SELECT count(*) FROM search_fts WHERE search_fts MATCH 'Estuary'"
        ),
        1
    );
    let newer = latest(&mut db, &target);
    assert!(newer > first);
    run(&mut db, json!({"op":"restore","id":newer}));
    assert_eq!(
        text(&mut db, "SELECT plain_text FROM note_documents"),
        "Tide 14"
    );
    run(&mut db, json!({"op":"copy","id":first}));
    assert_eq!(number(&mut db, "SELECT count(*) FROM note_documents"), 2);
    assert_eq!(number(&mut db, "SELECT count(*) FROM mentions"), 1);
    assert_eq!(number(&mut db, "SELECT count(*) FROM history_pause"), 0);
}

#[test]
fn board_delta_restore_remaps_independent_copies_and_preserves_wire_bounds() {
    let (_dir, mut db) = setup();
    note(&mut db);
    let board = format!("board:{}", id(2));
    let frame = json!({"org":{"kind":"frame"}});
    let ink = json!({"org":{"path":[id(5)]},"vector":{"kind":"pen","color":"#112233","fill":"none","width":2,
       "opacity":100,"angle":0,"dash":0,"points":[0,0,0,4095,4095,4095]}});
    db.search_connection()
        .execute(
            "UPDATE placements SET width=260,height=190,cluster=?1,style=1,
        art=CASE id WHEN ?1 THEN ?2 ELSE ?3 END,revision=revision+1",
            params![id(5), frame.to_string(), ink.to_string()],
        )
        .unwrap();
    db.search_connection()
        .execute(
            "INSERT INTO connectors(id,board,edge,a,b,style,revision) VALUES(?,?,?,?,?,'{}',1)",
            params![id(8), id(2), id(7), id(5), id(6)],
        )
        .unwrap();
    let named = save(&mut db, &board);
    db.search_connection()
        .execute("UPDATE placements SET x=x+45,revision=revision+1", [])
        .unwrap();
    db.search_connection()
        .execute("DELETE FROM placements", [])
        .unwrap();
    assert_eq!(number(&mut db, "SELECT count(*) FROM wire_bounds"), 0);
    let preview = run(&mut db, json!({"op":"preview","id":named}));
    assert!(preview["text"].as_str().unwrap().contains("pen"));
    run(&mut db, json!({"op":"restore","id":named}));
    assert_eq!(number(&mut db, "SELECT count(*) FROM wire_bounds"), 1);
    assert_eq!(number(&mut db, "SELECT count(*) FROM placement_bounds"), 2);
    assert_eq!(
        number(&mut db, "SELECT CAST(sum(x) AS INTEGER) FROM placements"),
        11
    );
    let restored = latest(&mut db, &board);
    let copy = run(&mut db, json!({"op":"copy","id":named}));
    assert_ne!(copy["board"], id(2));
    assert_eq!(number(&mut db, "SELECT count(*) FROM wire_bounds"), 2);
    assert_eq!(number(&mut db, "SELECT count(*) FROM mentions"), 2);
    assert_eq!(
        number(&mut db, "SELECT count(DISTINCT target) FROM mentions"),
        2
    );
    assert_eq!(
        number(&mut db, "SELECT count(DISTINCT cluster) FROM placements"),
        2
    );
    assert_eq!(
        number(
            &mut db,
            "SELECT count(*) FROM placements WHERE json_extract(art,'$.org.path[0]')=cluster"
        ),
        2
    );
    run(&mut db, json!({"op":"restore","id":restored}));
    assert_eq!(number(&mut db, "SELECT count(*) FROM wire_bounds"), 1);
    assert_eq!(number(&mut db, "SELECT count(*) FROM placement_bounds"), 2);
    db.diagnostics(Default::default()).unwrap();
}

#[test]
fn annotations_recover_with_digest_ownership_and_preserve_subsequent_versions() {
    let (_dir, mut db) = setup();
    let hash = "a".repeat(64);
    let asset = id(15);
    let target = format!("page:{asset}:{hash}:1");
    let w = id(1);
    db.search_connection()
        .execute(
            "INSERT INTO assets VALUES(?1,?2,?3,4096,'application/pdf',1,1,1)",
            params![asset, w, hash],
        )
        .unwrap();
    db.search_connection()
        .execute(
            "INSERT INTO file_assets VALUES(?,?,'Data.pdf',?,NULL,'available')",
            params![asset, w, hash],
        )
        .unwrap();
    let mark = json!({"stamp":11,"rect":{"x":50.,"y":50.,"width":120.,"height":80.},"vector":{"kind":"pen","width":4,
    "color":"#112233","fill":"none","opacity":90,"angle":0,"dash":0,"points":[25,66,2048,4095,70,3000]},"text":"shore"});
    let op = |expected: u32, m: Value| {
        serde_json::from_value(json!({"asset":asset,"hash":hash,"revision":1,"page":1,
        "action":{"op":"write","id":id(18),"expected":expected,"mark":m}}))
        .unwrap()
    };
    db.annotations(&w, op(0, mark)).unwrap();
    let named = save(&mut db, &target);
    db.annotations(&w, op(1, Value::Null)).unwrap();
    let preview = run(&mut db, json!({"op":"preview","id":named}));
    assert!(preview["text"].as_str().unwrap().contains("shore"));
    run(&mut db, json!({"op":"copy","id":named}));
    assert_eq!(number(&mut db, "SELECT count(*) FROM annotation_marks"), 0);
    assert_eq!(
        number(
            &mut db,
            "SELECT count(*) FROM placements WHERE art IS NOT NULL"
        ),
        1
    );
    run(&mut db, json!({"op":"restore","id":named}));
    assert_eq!(number(&mut db, "SELECT revision FROM annotation_pages"), 3);
    assert_eq!(number(&mut db, "SELECT count(*) FROM annotation_marks"), 1);
    let empty = latest(&mut db, &target);
    run(&mut db, json!({"op":"restore","id":empty}));
    assert_eq!(number(&mut db, "SELECT count(*) FROM annotation_marks"), 0);
    db.search_connection()
        .execute("UPDATE file_assets SET hash=?", ["b".repeat(64)])
        .unwrap();
    assert!(history::request(&mut db, &w, history::Request::Restore { id: named }).is_err());
}

#[test]
fn bookmark_edits_and_bounded_history() {
    let (_dir, mut db) = setup();
    let target = format!("item:{}", id(12));
    for (index, label) in ["Old", "Now"].into_iter().enumerate() {
        db.save_bookmark(
            &id(1),
            &id(12),
            index as i64,
            Form {
                url: format!("https://example.org/{label}"),
                title: label.into(),
                description: "Field links".into(),
                favorite: false,
                independent: false,
            },
        )
        .unwrap();
    }
    let old = latest(&mut db, &target);
    run(&mut db, json!({"op":"restore","id":old}));
    assert_eq!(
        text(&mut db, "SELECT original FROM bookmarks"),
        "https://example.org/Old"
    );
    run(&mut db, json!({"op":"copy","id":old}));
    assert_eq!(number(&mut db, "SELECT count(*) FROM bookmarks"), 2);
    for _ in 0..41 {
        save(&mut db, &target);
    }
    assert_eq!(
        number(
            &mut db,
            "SELECT count(*) FROM history_versions WHERE target LIKE 'item:%'"
        ),
        32
    );
    assert_eq!(number(&mut db,"SELECT count(*) FROM history_parts WHERE version NOT IN(SELECT id FROM history_versions)"),0);
    assert_eq!(
        history::request(&mut db, &id(1), history::Request::Restore { id: old }),
        Err(Error::Missing)
    );
}

#[test]
#[ignore = "manual version history workload"]
fn history_scale() {
    let (dir, mut db) = setup();
    let start = Instant::now();
    let sql = db.search_connection();
    sql.execute("WITH RECURSIVE seq(n) AS (VALUES(100) UNION ALL SELECT n+1 FROM seq WHERE n<10097)
            INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision)
            SELECT printf('%032x',n),?1,?2,?3,n%100,n/100,180,90,n,1,1,1 FROM seq",
            params![id(1),id(2),id(3)]).unwrap();
    let seeded = start.elapsed();
    let version = save(&mut db, &format!("board:{}", id(2)));
    let bytes = |db: &mut Store| {
        db.search_connection()
            .execute_batch("PRAGMA wal_checkpoint(PASSIVE)")
            .unwrap();
        std::fs::metadata(dir.path().join(FILE)).unwrap().len()
    };
    let before = bytes(&mut db);
    let mut samples = Vec::new();
    for i in 0..2000 {
        let start = Instant::now();
        db.search_connection()
            .execute(
                "UPDATE placements SET x=?,revision=revision+1 WHERE id=?",
                params![i, id(100 + i % 100)],
            )
            .unwrap();
        samples.push(start.elapsed());
    }
    samples.sort_unstable();
    let after = bytes(&mut db);
    let parts = number(
        &mut db,
        "SELECT count(*) FROM history_parts WHERE body IS NOT NULL",
    );
    let start = Instant::now();
    run(&mut db, json!({"op":"restore","id":version}));
    println!("10k placements seeded {seeded:?}, 2k changes p50/p95 {:?}/{:?}, {parts} before images, bytes {before} -> {after}, restore {:?}",samples[1000],samples[1900],start.elapsed());
    assert_eq!(number(&mut db, "SELECT count(*) FROM placements"), 10_000);
}
