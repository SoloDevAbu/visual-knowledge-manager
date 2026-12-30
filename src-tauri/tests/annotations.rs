mod common;
use common::{board, edge, id, item, placement, workspace};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{fs, sync::atomic::AtomicBool};
use visual_knowledge_manager::{
    error::{Error, Result},
    files::ingest,
    storage::{assets::Asset, Store, FILE},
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
    // Disposable fixture until the next ordered migration is registered.
    if !conn.table_exists(None, "annotation_pages").unwrap() {
        conn.execute_batch(include_str!("../src/storage/annotations.sql"))
            .unwrap();
    }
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
