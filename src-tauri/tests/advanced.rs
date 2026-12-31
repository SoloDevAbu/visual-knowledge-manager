mod common;
use common::{board, id, workspace};
use serde_json::{json, Value};
use visual_knowledge_manager::{
    error::Result,
    storage::{
        canvas::{BoardRef, Viewport},
        edits::Gesture,
        organization::{Action, Kind, Mutation},
        Store,
    },
};

fn target(board: usize) -> BoardRef {
    BoardRef {
        workspace: id(1),
        board: id(board),
    }
}
fn setup() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[workspace(1), workspace(9), board(2)]).unwrap();
    (dir, db)
}
fn row(n: usize, revision: u32) -> Value {
    let mut p = json!({
    "id":id(n),"item":id(n+1000),"style":1,"color":0,
    "x":n*10,"y":12,"width":200,"height":100,"z":n,
    "revision":revision,"remove":false
    });
    if revision == 0 {
        p["card"] = json!({"title":format!("Drawing {n}"),"text":"","revision":0});
    } else {
        p["item_revision"] = json!(1);
    }
    p
}
fn drawing(n: usize, revision: u32) -> Value {
    let mut p = row(n, revision);
    p["vector"] = json!({"kind":"pen","width":3,"opacity":80,"dash":0,"angle":0,
 "color":"#164bd2","fill":"none","points":[0,54,123,4095,2100,3960]});
    p["height"] = json!(8);
    p
}
fn hierarchy(revision: u32, closed: bool) -> Vec<Value> {
    let mut frame = row(10, revision);
    frame["org"] = json!({"kind":"frame","rank":8,"collapsed":closed});
    let mut section = row(11, revision);
    section["org"] = json!({"kind":"section","path":[id(10)],"hidden":closed});
    let mut ink = drawing(12, revision);
    ink["org"] = json!({"path":[id(10),id(11)],"hidden":closed});
    let mut rows = vec![frame, section, ink];
    for p in &mut rows {
        p["cluster"] = json!(id(10))
    }
    rows
}
fn batch(rows: Vec<Value>, offset: usize, total: usize) -> Gesture {
    serde_json::from_value(json!({"token":id(88),"offset":offset,"total":total,"edits":rows}))
        .unwrap()
}
fn submit(db: &mut Store, rows: Vec<Value>) -> Result<()> {
    let total = rows.len();
    db.edit(target(2), batch(rows, 0, total))
}
fn visible(db: &Store, board: usize) -> Vec<Value> {
    let query: Viewport = serde_json::from_value(
        json!({"bounds":{"left":0,"top":0,"right":4096,"bottom":1024},"limit":100}),
    )
    .unwrap();
    db.viewport(&target(board), &query)
        .unwrap()
        .into_iter()
        .map(|s| json!(s))
        .collect()
}
fn graph(db: &mut Store, op: Value) -> Value {
    db.graph(&id(1), serde_json::from_value(op).unwrap())
        .unwrap()
}
fn wires(db: &mut Store, board: usize) -> Value {
    graph(
        db,
        json!({"op":"wires","board":id(board),"bounds":{"left":0,"top":0,"right":4096,"bottom":1024},"after":0}),
    )
}
#[test]
fn pressure_coordinates_and_shape_styling_survive_restart() {
    let (dir, mut db) = setup();
    let pen = drawing(10, 0);
    let mut sticky = row(11, 0);
    sticky["card"]["text"] = json!("Ocean 🌊");
    sticky["vector"] = json!({"kind":"sticky","width":1,"opacity":95,"dash":1,"angle":30,"color":"#125bc3","fill":"#ffea97"});
    submit(&mut db, vec![pen.clone(), sticky.clone()]).unwrap();
    drop(db);
    let db = Store::open(dir.path()).unwrap();
    let rows = visible(&db, 2);
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["vector"], sticky["vector"]);
    assert_eq!(rows[0]["card"]["text"], sticky["card"]["text"]);
    assert_eq!(rows[1]["vector"], pen["vector"]);
    let first = db.overview(&target(2), false, "").unwrap();
    assert_eq!(first[0]["id"], id(10));
    assert_eq!(first[0].as_object().unwrap().len(), 5);
    assert_eq!(
        db.overview(&target(2), false, &id(10)).unwrap()[0]["id"],
        id(11)
    );
    assert_eq!(
        db.overview(
            &BoardRef {
                workspace: id(9),
                board: id(2)
            },
            false,
            ""
        )
        .unwrap(),
        json!([])
    );
}
#[test]
fn invalid_samples_and_nested_owners_rollback_entire_gesture() {
    let (_dir, mut db) = setup();
    for points in [vec![0, 1], vec![0, 0, 4096], vec![1; 6147]] {
        let mut p = drawing(10, 0);
        p["vector"]["points"] = json!(points);
        assert!(submit(&mut db, vec![p]).is_err());
    }
    for path in [vec![id(10), id(77)], vec![id(10), id(11), id(11)]] {
        let mut rows = hierarchy(0, false);
        let mut child = rows.pop().unwrap();
        child["org"]["path"] = json!(path);
        db.edit(target(2), batch(rows, 0, 3)).unwrap();
        assert!(db.edit(target(2), batch(vec![child], 2, 3)).is_err());
        assert!(visible(&db, 2).is_empty());
    }
    // IDs from a failed final chunk can be reused, including item keys.
    submit(&mut db, hierarchy(0, false)).unwrap();
    let mut orphan = row(11, 1);
    orphan["remove"] = json!(true);
    assert!(submit(&mut db, vec![orphan]).is_err());
    assert_eq!(visible(&db, 2).len(), 3);
    let mut partial = hierarchy(1, true);
    partial.pop();
    assert!(submit(&mut db, partial).is_err());
    assert_eq!(visible(&db, 2).len(), 3);
}
#[test]
fn locked_placement_rejects_changes_until_unlocked() {
    let (_dir, mut db) = setup();
    let mut p = drawing(10, 0);
    p["org"] = json!({"locked":true});
    submit(&mut db, vec![p]).unwrap();
    let mut recolored = drawing(10, 1);
    recolored["vector"]["color"] = json!("#303030");
    assert!(submit(&mut db, vec![recolored]).is_err());
    let mut moved = drawing(10, 1);
    moved["x"] = json!(1);
    assert!(submit(&mut db, vec![moved]).is_err());
    let mut deleted = drawing(10, 1);
    deleted["remove"] = json!(true);
    assert!(submit(&mut db, vec![deleted]).is_err());
    assert_eq!(visible(&db, 2)[0]["org"]["locked"], true);
    submit(&mut db, vec![drawing(10, 1)]).unwrap();
    let mut updated = drawing(10, 2);
    updated["width"] = json!(90);
    submit(&mut db, vec![updated]).unwrap();
    assert_eq!(visible(&db, 2)[0]["width"], 90.);
}
#[test]
fn collapse_duplicate_and_expand_keep_correct_wire_identities() {
    let (_dir, mut db) = setup();
    let mut rows = hierarchy(0, false);
    rows.push(row(20, 0));
    submit(&mut db, rows).unwrap();
    graph(
        &mut db,
        json!({"op":"wire","id":id(65),"board":id(2),"revision":0,
 "value":{"a":id(12),"b":id(20),"style":{"label":"Flow","width":2,"color":1,"route":0,"both":false,"dash":0}}}),
    );
    assert_eq!(wires(&mut db, 2)[0]["a"]["id"], id(12));
    submit(&mut db, hierarchy(1, true)).unwrap();
    assert_eq!(visible(&db, 2).len(), 2);
    assert_eq!(
        db.overview(&target(2), false, "")
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(wires(&mut db, 2), json!([]));
    submit(&mut db, hierarchy(2, false)).unwrap();
    assert_eq!(wires(&mut db, 2)[0]["id"], id(65));
    db.organize(&Mutation {
        workspace: id(1),
        kind: Kind::Board,
        id: id(2),
        expected: 1,
        action: Action::Duplicate {
            copy: id(3),
            title: "Second board".into(),
        },
    })
    .unwrap();
    let copied = visible(&db, 3);
    assert_eq!(copied.len(), 4);
    assert_ne!(copied[3]["id"], id(10));
    assert_eq!(
        copied[1]["org"]["path"],
        json!([copied[3]["id"], copied[2]["id"]])
    );
    assert_eq!(copied[1]["cluster"], copied[3]["id"]);
    assert_eq!(copied[1]["vector"], drawing(12, 0)["vector"]);
    let wire = wires(&mut db, 3);
    assert_ne!(wire[0]["id"], id(65));
    assert_eq!(wire[0]["a"]["id"], copied[1]["id"]);
    assert_eq!(wire[0]["a"]["item"], id(1012));
    let frames = db.overview(&target(3), true, "").unwrap();
    assert_eq!(frames.as_array().unwrap().len(), 2);
    assert_eq!(frames[0]["card"]["text"], "");
    // Clipboard clones get independent items, sharing no placement identity.
    let mut a = drawing(30, 0);
    a["copy_of"] = json!(id(12));
    let mut b = row(31, 0);
    b["copy_of"] = json!(id(20));
    submit(&mut db, vec![a, b]).unwrap();
    let cloned = wires(&mut db, 2);
    assert_eq!(cloned.as_array().unwrap().len(), 2);
    assert_eq!(cloned[1]["a"]["item"], id(1030));
    assert_eq!(cloned[1]["b"]["item"], id(1031));
    assert_eq!(cloned[1]["style"]["label"], "Flow");
    db.diagnostics(Default::default()).unwrap();
}
#[test]
fn legacy_geometry_coexists_with_new_vectors() {
    let (_dir, mut db) = setup();
    db.apply(&[
        common::item(3),
        common::item(4),
        common::placement(5, 2, 3),
        common::edge(6, 3, 4),
    ])
    .unwrap();
    submit(&mut db, vec![drawing(10, 0)]).unwrap();
    assert_eq!(
        db.overview(&target(2), false, "")
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let neighbors = graph(
        &mut db,
        json!({"op":"neighbors","items":[id(3)],"incoming":false,"offset":0}),
    );
    assert_eq!(neighbors["edges"][0]["target"], id(4));
    assert_eq!(visible(&db, 2).len(), 2);
}

#[test]
fn upgrade_from_search_preserves_rows_and_pre_upgrade_backup() {
    use visual_knowledge_manager::storage::FILE;
    let (dir, mut db) = setup();
    db.apply(&[common::item(3), common::placement(5, 2, 3)])
        .unwrap();
    db.search_connection().execute_batch(concat!(
        concat!(include_str!("common/pre14history.sql"),include_str!("common/pre14trash.sql"),include_str!("common/pre13.sql")),
        "DROP TABLE annotation_marks; DROP TABLE annotation_pages; DROP INDEX board_containers; ALTER TABLE placements DROP COLUMN art; PRAGMA user_version=11;"
    )).unwrap();
    drop(db);
    let mut db = Store::open(dir.path()).unwrap();
    assert_eq!(visible(&db, 2)[0]["id"], id(5));
    let backup = std::fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .find(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .ends_with(".v11.backup.sqlite3")
        })
        .unwrap();
    let conn = rusqlite::Connection::open(backup.path()).unwrap();
    assert_eq!(
        conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        11
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM placements", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    submit(&mut db, vec![drawing(10, 0)]).unwrap();
    db.diagnostics(Default::default()).unwrap();
    assert!(dir.path().join(FILE).exists());
}

#[test]
#[ignore = "manual storage throughput and viewport workload"]
fn stroke_scale() {
    use std::time::Instant;
    let (_dir, mut db) = setup();
    let mut batches = Vec::new();
    for i in 0..100 {
        let rows = (0..50)
            .map(|j| {
                let mut r = drawing(10 + i * 50 + j, 0);
                r["vector"]["points"] =
                    json!((0..144).map(|k| (k * 137 + j) % 4096).collect::<Vec<_>>());
                r
            })
            .collect();
        let batch = batch(rows, 0, 50);
        let now = Instant::now();
        db.edit(target(2), batch).unwrap();
        batches.push(now.elapsed());
    }
    let mut samples = Vec::new();
    for _ in 0..100 {
        let now = Instant::now();
        assert_eq!(visible(&db, 2).len(), 100);
        samples.push(now.elapsed());
    }
    for (name, mut times) in [
        ("50 stroke commit", batches),
        ("100 stroke page incl JSON", samples),
    ] {
        times.sort_unstable();
        println!(
            "5000 strokes {name} median {:?} p95 {:?}",
            times[49], times[94]
        );
    }
}
