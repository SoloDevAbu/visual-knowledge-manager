mod common;
use common::{board, edge, id, item, placement, workspace};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{fs, sync::atomic::AtomicBool};
use visual_knowledge_manager::{
    error::{Error, Result},
    files::ingest,
    storage::{assets::Asset, Store, FILE, VERSION},
};
fn query(db: &mut Store, ws: usize, asset: &Asset, page: u32, action: Value) -> Result<Value> {
    db.annotations(&id(ws),serde_json::from_value(json!({"asset":asset.badge.id,"hash":asset.hash,"revision":asset.badge.revision,"page":page,"action":action})).unwrap())
}
fn pen() -> Value {
    json!({"stamp":11,"rect":{"x":50.0,"y":50.0,"width":120.0,"height":80.0},"vector":{"kind":"pen","width":4,"color":"#112233","fill":"none","opacity":90,"angle":0,"dash":0,"points":[25,66,2048,4095,70,3000]},"text":""})
}
fn read() -> Value {
    json!({"op":"read","after":""})
}
fn write(expected: u32, mark: Value) -> Value {
    json!({"op":"write","id":id(11),"expected":expected,"mark":mark})
}
#[test]
fn annotations_isolate_pages_replacements_and_revisions() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("data");
    let mut db = Store::open(&root).unwrap();
    db.apply(&[
        workspace(1),
        workspace(2),
        board(3),
        item(4),
        item(5),
        placement(6, 3, 4),
        edge(7, 4, 5),
    ])
    .unwrap();
    let conn = Connection::open(root.join(FILE)).unwrap();
    assert_eq!(
        conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        VERSION
    );
    assert!(conn.table_exists(None, "annotation_pages").unwrap());
    assert!(conn.table_exists(None, "annotation_marks").unwrap());
    let original = dir.path().join("source.pdf");
    let import = |bytes: &[u8]| {
        fs::write(&original, bytes).unwrap();
        ingest(
            &root,
            &id(1),
            &original,
            true,
            &AtomicBool::new(false),
            |_, _| {},
        )
        .unwrap()
    };
    let asset = db.register(&id(1), &import(b"%PDF-one"), None).unwrap();
    assert!(query(&mut db, 2, &asset, 1, read()).is_err());
    assert!(query(&mut db, 1, &asset, 0, read()).is_err());
    assert!(query(&mut db, 1, &asset, 5001, read()).is_err());
    assert_eq!(query(&mut db, 1, &asset, 1, write(0, pen())).unwrap(), 1);
    let mut invalid = pen();
    invalid["vector"]["points"][0] = json!(5000);
    assert_eq!(
        query(&mut db, 1, &asset, 1, write(1, invalid)),
        Err(Error::Invalid)
    );
    assert_eq!(
        query(&mut db, 1, &asset, 1, write(0, Value::Null)),
        Err(Error::Conflict)
    );
    assert_eq!(
        query(&mut db, 1, &asset, 2, read()).unwrap()["rows"],
        json!([])
    );
    drop(db);
    let mut db = Store::open(&root).unwrap();
    assert_eq!(
        query(&mut db, 1, &asset, 1, read()).unwrap()["rows"][0]["mark"],
        pen()
    );
    let mut wrong_hash = asset.clone();
    wrong_hash.hash = "f".repeat(64);
    assert_eq!(
        query(&mut db, 1, &wrong_hash, 1, read()),
        Err(Error::Conflict)
    );
    // Writes to a second page have their own revision and a capped cursor.
    for i in 0..101 {
        let mut action = write(i, pen());
        action["id"] = json!(id(i as usize + 100));
        query(&mut db, 1, &asset, 2, action).unwrap();
    }
    let page = query(&mut db, 1, &asset, 2, read()).unwrap();
    assert_eq!(page["rows"].as_array().unwrap().len(), 100);
    assert_eq!(page["more"], true);
    let next = query(
        &mut db,
        1,
        &asset,
        2,
        json!({"op":"read","after":page["rows"][99]["id"]}),
    )
    .unwrap();
    assert_eq!(next["rows"].as_array().unwrap().len(), 1);
    assert_eq!(next["rows"][0]["id"], id(200));
    assert_eq!(next["more"], false);
    assert_eq!(fs::read(&original).unwrap(), b"%PDF-one");
    let replaced = db
        .register(&id(1), &import(b"%PDF-two"), Some((&asset.badge.id, 1)))
        .unwrap();
    assert_eq!(
        query(&mut db, 1, &asset, 1, write(1, pen())),
        Err(Error::Conflict)
    );
    assert_eq!(
        query(&mut db, 1, &replaced, 1, read()).unwrap()["rows"],
        json!([])
    );
    let restored = db
        .register(&id(1), &import(b"%PDF-one"), Some((&asset.badge.id, 2)))
        .unwrap();
    assert_eq!(
        query(&mut db, 1, &restored, 1, read()).unwrap()["revision"],
        1
    );
    assert_eq!(
        query(&mut db, 1, &restored, 1, write(1, Value::Null)).unwrap(),
        2
    );
    assert_eq!(
        query(&mut db, 1, &restored, 1, read()).unwrap()["rows"],
        json!([])
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM relationships", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    db.diagnostics(Default::default()).unwrap();
}
