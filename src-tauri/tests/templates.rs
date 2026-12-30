use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::time::Instant;
use visual_knowledge_manager::{
    error::{Error, Result},
    storage::Store,
    templates::Command,
};
const HOME: &str = "11111111111111111111111111111111";
const AWAY: &str = "22222222222222222222222222222222";
fn run(db: &mut Connection, w: &str, q: Value) -> Result<Value> {
    Command::parse(w, &q.to_string())?.run(db, w)
}
fn fixture() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let db = store.search_connection();
    for w in [HOME, AWAY] {
        db.execute("INSERT INTO workspaces(id,title,created_at,updated_at,revision) VALUES(?,'Studio',1,1,1)",[w]).unwrap();
    }
    (dir, store)
}
fn apply(db: &mut Connection, builtin: usize) -> String {
    run(
        db,
        HOME,
        json!({"op":"apply","builtin":builtin,"name":"Studio"}),
    )
    .unwrap()["board"]
        .as_str()
        .unwrap()
        .into()
}
fn count(db: &Connection, query: &str) -> i64 {
    db.query_row(query, [], |r| r.get(0)).unwrap()
}
#[test]
fn gallery_and_atomic_append() {
    let (_dir, mut store) = fixture();
    let db = store.search_connection();
    let board = apply(db, 0);
    for i in 1..10 {
        apply(db, i);
    }
    assert!(!db.table_exists(None, "board_templates").unwrap());
    assert_eq!(count(db, "SELECT count(*) FROM boards"), 10);
    assert_eq!(
        count(db, "SELECT count(*) FROM placements"),
        count(db, "SELECT count(*) FROM note_documents")
    );
    assert_eq!(
        count(db, "SELECT count(*) FROM connectors"),
        count(db, "SELECT count(*) FROM wire_bounds")
    );
    let append = json!({"op":"apply","builtin":0,"board":board,"name":"Studio"});
    assert_eq!(run(db, AWAY, append.clone()), Err(Error::Missing));
    run(db, HOME, append.clone()).unwrap();
    let gap:f64=db.query_row("SELECT min(x) FILTER(WHERE z>5)-max(x+width) FILTER(WHERE z<=5) FROM placements WHERE board=?",[&board],|r|r.get(0)).unwrap();
    assert_eq!(gap, 80.);
    db.execute("UPDATE placements SET z=2147483647 WHERE board=?", [&board])
        .unwrap();
    let n = count(db, "SELECT count(*) FROM items");
    assert_eq!(run(db, HOME, append), Err(Error::Invalid));
    assert_eq!(n, count(db, "SELECT count(*) FROM items"));
    assert_eq!(
        run(db, HOME, json!({"op":"apply","name":"Studio","builtin":10})),
        Err(Error::Invalid)
    );
    assert_eq!(
        run(
            db,
            HOME,
            json!({"op":"apply","name":"Studio","builtin":1,"cards":[]})
        ),
        Err(Error::Invalid)
    );
}
#[test]
fn custom_snapshot_remaps_mentions_groups_and_wires_after_restart() {
    let (dir, mut store) = fixture();
    let db = store.search_connection();
    let board = apply(db, 0);
    let (source, target): (String, String) = db
        .query_row("SELECT source,target FROM relationships LIMIT 1", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    let doc = json!({"type":"doc","content":[{"type":"paragraph","attrs":{"align":"left"},"content":[{"type":"reference","attrs":{"item":target,"label":"Next"}}]}]});
    db.execute("UPDATE items SET content='[[Next]]' WHERE id=?", [&source])
        .unwrap();
    db.execute(
        "UPDATE note_documents SET document=?,plain_text='[[Next]]' WHERE item=?",
        params![doc.to_string(), source],
    )
    .unwrap();
    db.execute("UPDATE placements SET cluster=?", [HOME])
        .unwrap();
    db.execute("INSERT INTO placements SELECT ?1,workspace,board,item,x+10,y,width,height,6,created_at,updated_at,revision,style,color,cluster FROM placements WHERE item=?2",params![AWAY,source]).unwrap();
    let save = json!({"op":"save","name":"Group","board":board});
    assert_eq!(run(db, AWAY, save.clone()), Err(Error::Missing));
    let id = run(db, HOME, save).unwrap()["id"].clone();
    let copy =
        run(db, HOME, json!({"op":"duplicate","name":"Group 2","id":id})).unwrap()["id"].clone();
    run(db, HOME, json!({"op":"delete","id":id})).unwrap();
    run(db, HOME, json!({"op":"rename","id":copy,"name":"Renamed"})).unwrap();
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    let db = store.search_connection();
    let list = json!({"op":"list","offset":0,"filter":"name"});
    let page = run(db, HOME, list.clone()).unwrap();
    assert_eq!(page["rows"][0]["name"], "Renamed");
    assert!(!page.to_string().contains("Next"));
    assert_eq!(run(db, AWAY, list).unwrap()["rows"], json!([]));
    let clone = json!({"op":"apply","id":copy,"name":"Studio 2"});
    assert_eq!(run(db, AWAY, clone.clone()), Err(Error::Missing));
    run(db, HOME, clone).unwrap();
    assert_eq!(count(db, "SELECT count(*) FROM placements"), 12);
    assert_eq!(
        count(db, "SELECT count(DISTINCT cluster) FROM placements"),
        2
    );
    assert_eq!(count(db, "SELECT count(*) FROM items"), 10);
    assert_eq!(count(db, "SELECT count(*) FROM wire_bounds"), 8);
    assert_eq!(count(db, "SELECT count(*) FROM visual_origins"), 8);
    assert_eq!(count(db,"SELECT count(DISTINCT m.target) FROM mentions m JOIN relationships r USING(source,target)"),2);
    assert_eq!(
        count(db, "SELECT count(*) FROM pragma_foreign_key_check"),
        0
    );
}
#[test]
#[ignore = "manual productivity audit"]
fn template_benchmark() {
    let (_dir, mut store) = fixture();
    let db = store.search_connection();
    let board = apply(db, 3);
    let id = run(db, HOME, json!({"op":"save","name":"0","board":board})).unwrap()["id"].clone();
    let start = Instant::now();
    for n in 1..1000 {
        run(
            db,
            HOME,
            json!({"op":"duplicate","id":id,"name":format!("Mind map {n}")}),
        )
        .unwrap();
    }
    eprintln!("999 duplicates: {:?}", start.elapsed());
    for q in [
        json!({"op":"list","offset":984,"filter":"map"}),
        json!({"op":"apply","id":id,"name":"Map"}),
        json!({"op":"apply","builtin":3,"name":"Mind map"}),
    ] {
        let mut samples = Vec::new();
        for _ in 0..100 {
            let start = Instant::now();
            run(db, HOME, q.clone()).unwrap();
            samples.push(start.elapsed());
        }
        samples.sort();
        eprintln!("{q} p50 {:?} p95 {:?}", samples[49], samples[94]);
    }
}
