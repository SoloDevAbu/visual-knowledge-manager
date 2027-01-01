mod common;
use common::*;
use serde_json::{json, Value};
use std::{fs, sync::atomic::AtomicBool};
use visual_knowledge_manager::{
    domain::{Change, Kind as Record},
    error::{Error, Result},
    files::ingest,
    search::maintain,
    storage::{
        organization::{Action, Kind, Mutation},
        trash, Store,
    },
};

fn run(db: &mut Store, w: usize, q: Value) -> Result<Value> {
    let workspace = if w == 0 { String::new() } else { id(w) };
    trash::request(db, &workspace, serde_json::from_value(q).unwrap())
}
fn remove(db: &mut Store, kind: &str, n: usize) -> Result<Value> {
    run(
        db,
        1,
        json!({"op":"delete","kind":kind,"id":id(n),"revision":1}),
    )
}
fn rows(db: &mut Store, w: usize) -> Vec<Value> {
    run(db, w, json!({"op":"list","offset":0})).unwrap()["rows"]
        .as_array()
        .unwrap()
        .clone()
}
fn count(db: &mut Store, sql: &str) -> i64 {
    db.search_connection()
        .query_row(sql, [], |r| r.get(0))
        .unwrap()
}
fn restore_all(db: &mut Store, w: usize) {
    let ids: Vec<_> = rows(db, w).into_iter().map(|e| e["id"].clone()).collect();
    run(db, w, json!({"op":"restore","ids":ids})).unwrap();
    assert!(rows(db, w).is_empty());
}
fn check(db: &mut Store) {
    assert_eq!(
        count(db, "SELECT count(*) FROM pragma_foreign_key_check"),
        0
    );
    assert_eq!(count(db, "SELECT count(*) FROM history_pause"), 0);
    maintain(db.search_connection(), false).unwrap();
}

#[test]
fn archive_populated_workspace_preserves_relationships_captures_documents_and_metadata() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[
        workspace(1),
        workspace(10),
        board(2),
        item(3),
        item(4),
        placement(5, 2, 3),
        placement(6, 2, 4),
        edge(7, 3, 4),
    ])
    .unwrap();
    db.search_connection().execute_batch(r#"
        INSERT INTO connectors VALUES(1,printf('%032x',8),printf('%032x',2),printf('%032x',7),printf('%032x',5),
            printf('%032x',6),'{"route":1,"both":true}',1);
        UPDATE placements SET art='{"org":{"kind":"frame","rank":7}}' WHERE id=printf('%032x',5);
        INSERT INTO note_documents VALUES(printf('%032x',3),3,'{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"tidal"}]}]}','tidal');
        INSERT INTO search_tags VALUES(printf('%032x',1),printf('%032x',12),'Ocean',NULL);
        INSERT INTO search_links SELECT w,seq,printf('%032x',12) FROM search_docs WHERE id=printf('%032x',3);
        INSERT INTO search_fields SELECT w,seq,'Habitat','text','Harbor' FROM search_docs WHERE id=printf('%032x',3);
        INSERT INTO search_saved VALUES(printf('%032x',1),printf('%032x',11),'Tides',1,'{}');
        INSERT INTO capture_entries VALUES(NULL,printf('%032x',1),printf('%032x',3),'note','filed',zeroblob(32));
        INSERT INTO board_templates VALUES(printf('%032x',14),printf('%032x',1),'Map','[]','{}',2);
        UPDATE board_views SET x=125,y=150,zoom=2;
    "#).unwrap();
    let prior = count(&mut db, "SELECT count(*) FROM history_versions");
    remove(&mut db, "workspace", 1).unwrap();
    assert!(db.get(Record::Workspace, &id(10)).is_ok());
    assert!(db.get(Record::Workspace, &id(1)).is_err());
    assert!(rows(&mut db, 10).is_empty());
    assert_eq!(
        count(
            &mut db,
            "SELECT count(*) FROM search_fts WHERE search_fts MATCH 'tidal'"
        ),
        0
    );
    assert_eq!(
        count(&mut db, "SELECT count(*) FROM history_versions"),
        prior
    );
    drop(db);
    let mut db = Store::open(dir.path()).unwrap();
    restore_all(&mut db, 0);
    for sql in [
        "SELECT count(*) FROM connectors JOIN wire_bounds USING(seq)",
        "SELECT count(*) FROM placements WHERE json_extract(art,'$.org.rank')=7",
        "SELECT count(*) FROM board_views WHERE x=125 AND y=150 AND zoom=2",
        "SELECT count(*) FROM capture_entries WHERE receipt=zeroblob(32)",
        "SELECT count(*) FROM board_templates WHERE name='Map'",
        "SELECT count(*) FROM search_saved WHERE smart=1",
        "SELECT count(*) FROM note_documents WHERE json_extract(document,'$.content[0].content[0].text')='tidal'",
        "SELECT count(*) FROM search_fts WHERE search_fts MATCH 'tidal AND ocean AND harbor'",
    ] { assert_eq!(count(&mut db,sql),1,"{sql}"); }
    assert_eq!(
        count(&mut db, "SELECT count(*) FROM history_versions"),
        prior
    );
    assert!(db.get(Record::Workspace, &id(1)).unwrap().revision > 1);
    check(&mut db);
}

#[test]
fn delete_board_keeps_shared_cards_recovers_visual_edge_and_handles_missing_folder() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[
        workspace(1),
        workspace(10),
        board(2),
        item(3),
        item(4),
        placement(5, 2, 3),
        placement(6, 2, 4),
        edge(7, 3, 4),
        board(11),
        placement(13, 11, 3),
    ])
    .unwrap();
    db.search_connection().execute_batch(r#"
        INSERT INTO containers VALUES(printf('%032x',9),printf('%032x',1),'folder',NULL,'Field',0,0,1,1,1,1);
        UPDATE boards SET parent=printf('%032x',9) WHERE id=printf('%032x',2);
        INSERT INTO visual_origins VALUES(printf('%032x',7));
        INSERT INTO connectors VALUES(1,printf('%032x',8),printf('%032x',2),printf('%032x',7),printf('%032x',5),
            printf('%032x',6),'{"route":1,"both":true}',1);
    "#).unwrap();
    let del = |kind, n| Mutation {
        workspace: id(1),
        kind,
        id: id(n),
        expected: 1,
        action: Action::Delete {},
    };
    db.organize(&del(Kind::Board, 2)).unwrap();
    db.organize(&del(Kind::Folder, 9)).unwrap();
    assert_eq!(count(&mut db, "SELECT count(*) FROM relationships"), 0);
    assert_eq!(count(&mut db, "SELECT count(*) FROM placements"), 1);
    assert_eq!(remove(&mut db, "item", 3), Err(Error::Referenced));
    assert_eq!(remove(&mut db, "item", 4), Err(Error::Referenced));
    let entry = rows(&mut db, 1)
        .into_iter()
        .find(|e| e["kind"] == "board")
        .unwrap();
    assert!(entry["location"].as_str().unwrap().contains("Field"));
    let request = json!({"op":"restore","ids":[entry["id"]]});
    assert_eq!(run(&mut db, 10, request.clone()), Err(Error::Missing));
    run(&mut db, 1, request).unwrap();
    assert_eq!(
        count(&mut db, "SELECT count(*) FROM boards WHERE parent IS NULL"),
        2
    );
    assert_eq!(
        count(
            &mut db,
            "SELECT count(*) FROM connectors JOIN wire_bounds USING(seq)"
        ),
        1
    );
    assert_eq!(count(&mut db, "SELECT count(*) FROM visual_origins"), 1);
    assert_eq!(count(&mut db, "SELECT count(*) FROM placements"), 3);
    check(&mut db);
}

#[test]
fn item_restore_is_atomic_scoped_and_distinct_from_placement_undo() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[
        workspace(1),
        workspace(10),
        board(2),
        item(3),
        item(4),
        placement(5, 2, 3),
        edge(7, 3, 4),
    ])
    .unwrap();
    db.apply(&[Change::Delete {
        kind: Record::Placement,
        id: id(5),
        expected: 1,
    }])
    .unwrap();
    assert!(rows(&mut db, 1).is_empty());
    assert_eq!(
        run(
            &mut db,
            1,
            json!({"op":"candidates","kind":"item","offset":0})
        )
        .unwrap()["rows"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    remove(&mut db, "item", 3).unwrap();
    remove(&mut db, "item", 4).unwrap();
    let key = rows(&mut db, 1)[0]["id"].clone();
    assert_eq!(
        run(&mut db, 1, json!({"op":"restore","ids":[key,id(11)]})),
        Err(Error::Missing)
    );
    assert_eq!(rows(&mut db, 1).len(), 2);
    restore_all(&mut db, 1);
    assert!(db.get(Record::Relationship, &id(7)).is_ok());
    assert_eq!(remove(&mut db, "item", 3), Err(Error::Conflict));
    check(&mut db);
}

#[test]
fn trashed_files_keep_annotations_and_never_remove_external_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("profile");
    let mut db = Store::open(&root).unwrap();
    db.apply(&[workspace(1)]).unwrap();
    let file = dir.path().join("original.txt");
    fs::write(&file, "original").unwrap();
    for linked in [true, false] {
        let info = ingest(
            &root,
            &id(1),
            &file,
            linked,
            &AtomicBool::new(false),
            |_, _| {},
        )
        .unwrap();
        let asset = db.register(&id(1), &info, None).unwrap();
        db.search_connection()
            .execute(
                "INSERT INTO annotation_pages VALUES(NULL,?,?,?,0,1)",
                [&id(1), &asset.badge.id, &info.hash],
            )
            .unwrap();
        db.search_connection().execute("INSERT INTO annotation_marks SELECT number,?1,'{}' FROM annotation_pages WHERE asset=?2",
            [id(30),asset.badge.id.clone()]).unwrap();
        let request = json!({"op":"delete","kind":"asset","id":asset.badge.id,"revision":1});
        run(&mut db, 1, request.clone()).unwrap();
        let object = root.join("objects").join(id(1)).join(&info.hash);
        if !linked {
            assert_eq!(fs::read(&object).unwrap(), b"original");
        }
        assert_eq!(count(&mut db,"SELECT count(*) FROM trash_assets JOIN trash_file_assets USING(trash,id,workspace)"),1);
        restore_all(&mut db, 1);
        assert_eq!(
            count(
                &mut db,
                "SELECT count(*) FROM annotation_marks JOIN annotation_pages ON number=layer"
            ),
            1
        );
        assert_eq!(db.file(&id(1), &asset.badge.id).unwrap().path, info.path);
        run(
            &mut db,
            1,
            json!({"revision":2,"op":"delete","kind":"asset","id":asset.badge.id}),
        )
        .unwrap();
        let key = rows(&mut db, 1)[0]["id"].clone();
        assert_eq!(
            run(
                &mut db,
                1,
                json!({"op":"purge","ids":[key],"confirm":false})
            ),
            Err(Error::Invalid)
        );
        run(&mut db, 1, json!({"op":"purge","ids":[key],"confirm":true})).unwrap();
        assert!(rows(&mut db, 1).is_empty());
        assert_eq!(fs::read(&file).unwrap(), b"original");
        check(&mut db);
    }
}

#[test]
fn expiry_and_bookmark_reindex_preserve_unrelated_trash() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[workspace(1), workspace(10), item(3), item(4)])
        .unwrap();
    db.search_connection().execute_batch("INSERT INTO bookmarks(item,workspace,original,normalized,domain,title,created)
        VALUES(printf('%032x',3),printf('%032x',1),'https://example.org','https://example.org/','example.org','Tidal',1);
        INSERT INTO bookmark_search VALUES('Tidal');").unwrap();
    db.remove_bookmark(&id(1), &id(3), 1).unwrap();
    restore_all(&mut db, 1);
    assert_eq!(
        count(
            &mut db,
            "SELECT count(*) FROM bookmark_search WHERE bookmark_search MATCH 'tidal'"
        ),
        1
    );
    db.remove_bookmark(&id(1), &id(3), 2).unwrap();
    db.search_connection()
        .execute("UPDATE trash_entries SET deleted=1", [])
        .unwrap();
    remove(&mut db, "item", 4).unwrap();
    assert_eq!(
        run(&mut db, 0, json!({"op":"retention","days":0})),
        Err(Error::Invalid)
    );
    run(&mut db, 0, json!({"op":"retention","days":7})).unwrap();
    run(&mut db, 0, json!({"op":"expire"})).unwrap();
    assert_eq!(rows(&mut db, 1).len(), 1);
    assert_eq!(rows(&mut db, 1)[0]["title"], "Item 4");
    check(&mut db);
}
