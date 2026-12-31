mod common;
use common::{board, id, workspace};
use serde_json::{json, Value};
use std::{sync::atomic::AtomicBool, time::Instant};
use visual_knowledge_manager::{
    error::{Error, Result},
    files::ingest,
    search::{search, Query},
    storage::Store,
};

fn setup() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(&dir.path().join("data")).unwrap();
    db.apply(&[workspace(1), board(2), workspace(3)]).unwrap();
    (dir, db)
}
fn run(db: &mut Store, w: usize, val: Value) -> Result<Value> {
    db.documents(&id(w), serde_json::from_value(val).unwrap())
}
fn tree() -> Value {
    json!({"kind":"tree","folders":[{"id":id(5),"title":"Science"},{"id":id(6),"title":"Shore"}],"board":{"id":id(7),"title":"Shore"}})
}
fn insert(i: usize, content: Value) -> Value {
    json!({"op":"add","index":i,"destination":tree(),"entry":{"id":id(100+i),"title":format!("Entry {i}")},"content":content})
}
fn note(body: &str) -> Value {
    json!({"kind":"note","text":body,"document":{"type":"doc","content":[{"type":"paragraph","attrs":{"align":"left"},"content":[{"type":"text","text":body}]}]}})
}
fn count(db: &mut Store, text: &str) -> Value {
    let q = Query {
        text: text.to_owned(),
        ..Default::default()
    };
    search(
        db.search_connection(),
        Some(&id(1)),
        &q,
        0,
        Default::default(),
    )
    .unwrap()["count"]
        .clone()
}
#[test]
fn import_on_disk_reopens_in_folder_and_indexes_unicode() {
    let (dir, mut db) = setup();
    let text = "सागर 🌎 Seaweed";
    let doc = insert(1, note(text));
    run(&mut db, 1, doc.clone()).unwrap();
    run(
        &mut db,
        1,
        insert(
            2,
            json!({"kind":"bookmark","url":"https://example.org/sea?source=notes#tide"}),
        ),
    )
    .unwrap();
    drop(db);
    let mut db = Store::open(&dir.path().join("data")).unwrap();
    assert_eq!(count(&mut db, "seaweed"), json!(1));
    let read = json!({"op":"read","id":id(101),"revision":1});
    assert_eq!(
        run(&mut db, 1, read.clone()).unwrap()["document"],
        doc["content"]["document"]
    );
    assert_eq!(run(&mut db, 3, read).unwrap_err(), Error::Missing);
    let rows = json!([{"id":id(101),"revision":1,"title":"Entry 1"}]);
    for key in [
        json!({"board":id(7)}),
        json!({"parent":id(5)}),
        json!({"parent":id(6)}),
        json!({}),
    ] {
        let mut q = key;
        q["op"] = json!("list");
        q["after"] = json!("");
        assert_eq!(run(&mut db, 1, q.clone()).unwrap(), rows);
        assert_eq!(run(&mut db, 3, q).unwrap(), json!([]));
    }
    assert_eq!(
        run(&mut db, 1, json!({"op":"read","id":id(101),"revision":2})).unwrap_err(),
        Error::Conflict
    );
    let matches=run(&mut db,1,json!({"op":"probe","entries":[{"title":"entry 1"},{"title":"Tide","url":"HTTPS://Example.Org:443/sea?source=notes#tide"},{"title":"Lake"}]})).unwrap();
    assert_eq!(matches, json!([id(101), id(102), null]));
    let (state, requested): (String, Option<i64>) = db
        .search_connection()
        .query_row("SELECT status,attempted FROM bookmarks", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!((state, requested), ("offline".into(), None));
    db.diagnostics(Default::default()).unwrap()
}
#[test]
fn invalid_document_and_unsafe_urls_leave_no_folders_or_item() {
    let (_dir, mut db) = setup();
    let mut invalid = note("Seaweed");
    invalid["document"]["content"][0]["type"] = json!("embed");
    for bad in [
        invalid,
        json!({"kind":"bookmark","url":"file:///etc/shadow"}),
        json!({"kind":"file","asset":id(22)}),
    ] {
        assert!(run(&mut db, 1, insert(1, bad)).is_err());
        assert_eq!(db.search_connection().query_row("SELECT (SELECT count(*) FROM containers)+(SELECT count(*) FROM items)+(SELECT count(*) FROM boards)",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    }
    let mut other = insert(1, note("Seaweed"));
    other["destination"] = json!({"kind":"existing","board":id(2)});
    assert!(run(&mut db, 3, other.clone()).is_err());
    run(&mut db, 1, other.clone()).unwrap();
    assert!(run(&mut db, 1, other).is_err());
    assert_eq!(count(&mut db, "Seaweed"), json!(1));
}
#[test]
fn file_import_reuses_existing_asset_and_prevents_workspace_leak() {
    let (dir, mut db) = setup();
    let p = dir.path().join("field.wav");
    std::fs::write(&p, b"generated field recording").unwrap();
    let info = ingest(
        &dir.path().join("data"),
        &id(1),
        &p,
        false,
        &AtomicBool::new(false),
        |_, _| {},
    )
    .unwrap();
    let asset = db.register(&id(1), &info, None).unwrap();
    let content = json!({"kind":"file","asset":asset.badge.id});
    assert!(run(&mut db, 3, insert(1, content.clone())).is_err());
    run(&mut db, 1, insert(1, content.clone())).unwrap();
    run(&mut db, 1, insert(2, content)).unwrap();
    let target = visual_knowledge_manager::storage::canvas::BoardRef {
        workspace: id(1),
        board: id(2),
    };
    assert!(db.references(&target, "Entry", None).unwrap().is_empty());
    let refs = db.references(&target, "", Some(&id(101))).unwrap();
    assert_eq!(refs.len(), 1);
    assert!(refs[0].locate);
    assert_eq!(
        refs[0]
            .shape
            .card
            .as_ref()
            .unwrap()
            .file
            .as_ref()
            .unwrap()
            .id,
        asset.badge.id
    );
    let foreign = visual_knowledge_manager::storage::canvas::BoardRef {
        workspace: id(3),
        board: id(2),
    };
    assert!(db
        .references(&foreign, "", Some(&id(101)))
        .unwrap()
        .is_empty());

    assert_eq!(
        db.search_connection()
            .query_row(
                "SELECT count(*) FROM asset_refs WHERE asset=?1",
                [asset.badge.id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        2
    );
}
#[test]
fn paging_never_repeats_items_or_omits_last_page() {
    let (_dir, mut db) = setup();
    for i in 0..101 {
        run(&mut db, 1, insert(i, note("Plankton"))).unwrap();
    }
    let page = run(&mut db, 1, json!({"op":"list","after":""})).unwrap();
    assert_eq!(page.as_array().unwrap().len(), 100);
    let tail = run(&mut db, 1, json!({"op":"list","after":page[99]["id"]})).unwrap();
    assert_eq!(tail.as_array().unwrap().len(), 1);
    assert_eq!(tail[0]["id"], id(200));
}
#[test]
#[ignore = "manual bulk document workload"]
fn scale() {
    let (_dir, mut db) = setup();
    let mut writes = vec![];
    let mut reads = vec![];
    for i in 0..1000 {
        let request = insert(i, note("Café 🌊 coastline"));
        let start = Instant::now();
        run(&mut db, 1, request).unwrap();
        writes.push(start.elapsed());
    }
    let mut after = String::new();
    let mut size = 0;
    loop {
        let page = run(&mut db, 1, json!({"op":"list","after":after})).unwrap();
        if page.as_array().unwrap().is_empty() {
            break;
        }
        for item in page.as_array().unwrap() {
            after = item["id"].as_str().unwrap().to_owned();
            let start = Instant::now();
            let value = run(&mut db, 1, json!({"op":"read","id":after,"revision":1})).unwrap();
            size += value.to_string().len();
            reads.push(start.elapsed());
        }
    }
    assert_eq!(reads.len(), 1000);
    for (label, mut samples) in [("import", writes), ("read", reads)] {
        samples.sort_unstable();
        println!(
            "1,000 notes {label}: total {:?}, median {:?}, p95 {:?}, {size} JSON bytes",
            samples.iter().sum::<std::time::Duration>(),
            samples[499],
            samples[949]
        );
    }
}
#[test]
fn external_records_do_not_reassign_existing_placements_or_edges() {
    let (_dir, mut db) = setup();
    db.apply(&[
        common::item(111),
        common::item(112),
        common::placement(50, 2, 111),
        common::edge(51, 111, 112),
    ])
    .unwrap();
    assert!(run(&mut db, 1, insert(11, note("Collision"))).is_err());
    assert_eq!(count(&mut db, "Collision"), json!(0));
    assert_eq!(db.search_connection().query_row("SELECT r.target FROM relationships r JOIN placements p ON p.item=r.source WHERE p.id=?1",[id(50)],|r|r.get::<_,String>(0)).unwrap(),id(112));
    db.diagnostics(Default::default()).unwrap();
}
