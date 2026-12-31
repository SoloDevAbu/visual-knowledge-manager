use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::time::Instant;
use visual_knowledge_manager::{
    error::Error,
    inbox::{request, save, targets, Capture, Request},
    search::{finish_document, search, Query},
    storage::{Store, FILE, VERSION},
};

const W: &str = "00000000000000000000000000000001";
const OTHER: &str = "00000000000000000000000000000002";
const A: &str = "00000000000000000000000000000003";
const B: &str = "00000000000000000000000000000004";
const TAG: &str = "00000000000000000000000000000005";

fn fixture() -> (tempfile::TempDir, Store) {
    let root = tempfile::tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let db = store.search_connection();
    for w in [W, OTHER] {
        db.execute("INSERT INTO workspaces(id,title,created_at,updated_at,revision) VALUES(?,'Studio',1,2,1)",[w]).unwrap();
        db.execute("INSERT INTO boards(id,workspace,title,created_at,updated_at,revision) VALUES(?1,?1,'Fieldwork',1,2,1)",[w]).unwrap();
    }
    db.execute(
        "INSERT INTO search_tags VALUES(?,?,'Research',NULL)",
        [W, TAG],
    )
    .unwrap();
    (root, store)
}
fn capture(id: &str, kind: &str, body: &str) -> Capture {
    Capture {
        id: id.into(),
        workspace: W.into(),
        board: None,
        tags: vec![TAG.into()],
        kind: kind.into(),
        title: "Field".into(),
        body: body.into(),
        asset: None,
    }
}
fn list(db: &mut Store, state: &str) -> Value {
    request(
        db,
        W,
        Request::List {
            term: String::new(),
            tag: Some(TAG.into()),
            kind: None,
            offset: 0,
            state: state.into(),
        },
    )
    .unwrap()
}
fn number(store: &mut Store, sql: &str) -> i64 {
    store
        .search_connection()
        .query_row(sql, [], |r| r.get(0))
        .unwrap()
}
fn find(db: &mut Connection, term: &str) -> Value {
    search(
        db,
        Some(W),
        &Query {
            text: term.to_owned(),
            ..Default::default()
        },
        0,
        Default::default(),
    )
    .unwrap()
}
#[test]
fn atomic_capture_restart_edit_and_retry() {
    let (dir, mut store) = fixture();
    assert_eq!(list(&mut store, "inbox")["count"], 0);
    assert_eq!(
        number(
            &mut store,
            "SELECT count(*) FROM sqlite_schema WHERE name IN ('capture_entries','capture_recent','capture_destination')"
        ),
        3
    );
    let note = || capture(A, "note", "Marine\n\nplankton");
    save(&mut store, note()).unwrap();
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    save(&mut store, note()).unwrap();
    assert_eq!(
        save(&mut store, capture(A, "text", "conflict")),
        Err(Error::Conflict)
    );
    assert_eq!(number(&mut store, "PRAGMA user_version"), VERSION);
    let page = list(&mut store, "inbox");
    assert_eq!(page["count"], 1);
    assert_eq!(page["rows"][0]["tags"], json!([TAG]));
    assert_eq!(find(store.search_connection(), "plankton")["count"], 1);
    assert_eq!(request(&mut store, OTHER, Request::Count).unwrap(), 0);
    let detail = || Request::Detail { id: A.into() };
    assert!(request(&mut store, OTHER, detail()).is_err());
    let draft = request(&mut store, W, detail()).unwrap();
    assert_eq!(draft["body"], note().body);
    let edit = || Request::Edit {
        id: A.into(),
        title: "Changed".into(),
        body: "x".repeat(4096) + " seaweed",
        revision: 1,
    };
    request(&mut store, W, edit()).unwrap();
    assert_eq!(request(&mut store, W, edit()), Err(Error::Conflict));
    assert_eq!(find(store.search_connection(), "plankton")["count"], 0);
    assert_eq!(find(store.search_connection(), "seaweed")["count"], 1);
    store
        .search_connection()
        .execute("DELETE FROM items WHERE id=?", [A])
        .unwrap();
    assert_eq!(
        number(&mut store, "SELECT count(*) FROM capture_entries"),
        0
    );
}
#[test]
fn bulk_actions_preserve_originals_and_isolate_workspaces() {
    let (_dir, mut store) = fixture();
    for bad in [
        capture(A, "text", "\0"),
        capture(A, "note", &"x".repeat(65537)),
        capture(A, "bookmark", "file:///bad"),
        Capture {
            board: Some(OTHER.into()),
            ..capture(A, "text", "ok")
        },
        Capture {
            tags: vec![OTHER.into()],
            ..capture(A, "text", "ok")
        },
    ] {
        assert!(save(&mut store, bad).is_err());
    }
    assert_eq!(number(&mut store, "SELECT count(*) FROM items"), 0);
    save(
        &mut store,
        capture(A, "bookmark", "https://example.com/source"),
    )
    .unwrap();
    request(
        &mut store,
        W,
        Request::Edit {
            id: A.into(),
            title: "Page".into(),
            body: "https://example.org/chapter".into(),
            revision: 1,
        },
    )
    .unwrap();
    assert_eq!(
        number(
            &mut store,
            "SELECT count(*) FROM bookmarks WHERE status='offline' AND domain='example.org'"
        ),
        1
    );
    save(&mut store, capture(B, "text", "memo")).unwrap();
    let items = || vec![A.into(), B.into()];
    for remove in [true, false] {
        request(
            &mut store,
            W,
            Request::Tag {
                items: items(),
                tag: TAG.into(),
                remove,
            },
        )
        .unwrap();
        assert_eq!(
            list(&mut store, "inbox")["rows"].as_array().unwrap().len(),
            if remove { 0 } else { 2 }
        );
    }
    for restore in [false, true] {
        request(
            &mut store,
            W,
            Request::Archive {
                items: items(),
                restore,
            },
        )
        .unwrap();
        assert_eq!(
            list(&mut store, "inbox")["count"],
            if restore { 2 } else { 0 }
        );
        assert_eq!(number(&mut store, "SELECT count(*) FROM items"), 2);
    }
    let file = |ids| Request::File {
        items: ids,
        board: W.into(),
    };
    assert!(request(&mut store, W, file(vec![A.into(), OTHER.into()])).is_err());
    assert_eq!(number(&mut store, "SELECT count(*) FROM placements"), 0);
    request(&mut store, W, file(items())).unwrap();
    assert_eq!(list(&mut store, "inbox")["count"], 0);
    assert_eq!(
        number(&mut store, "SELECT count(DISTINCT x) FROM placements"),
        2
    );
    assert_eq!(list(&mut store, "filed")["rows"][0]["placed"], true);
}
fn document(db: &Connection, id: &str) {
    db.execute(
        "INSERT INTO assets VALUES(?,?,?,500,'application/pdf',1,2,1)",
        [id, W, id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO file_assets VALUES(?,?,'Atlas.pdf',?,NULL,'available')",
        params![id, W, "a".repeat(64)],
    )
    .unwrap();
}
#[test]
fn file_ownership_and_targets() {
    let (_dir, mut store) = fixture();
    document(store.search_connection(), B);
    let file = || Capture {
        asset: Some(B.into()),
        board: Some(W.into()),
        ..capture(A, "file", "")
    };
    assert!(save(
        &mut store,
        Capture {
            workspace: OTHER.into(),
            board: None,
            tags: vec![],
            ..file()
        }
    )
    .is_err());
    save(&mut store, file()).unwrap();
    save(&mut store, file()).unwrap();
    assert_eq!(number(&mut store, "SELECT count(*) FROM asset_refs"), 1);
    assert_eq!(list(&mut store, "filed")["rows"][0]["asset"], B);
    let options = targets(&mut store, None, 0).unwrap();
    assert_eq!(options["selected"], W);
    assert_eq!(options["last"]["board"], W);
    assert_eq!(options["tags"][0]["id"], TAG);
    assert_eq!(
        targets(&mut store, Some(OTHER.into()), 0).unwrap()["tags"],
        json!([])
    );
}

#[test]
#[ignore = "release capture/indexing benchmark"]
fn capture_during_indexing() {
    let (dir, mut store) = fixture();
    let tx = store.search_connection().transaction().unwrap();
    for i in 0..10000 {
        tx.execute(
            "INSERT INTO items VALUES(?,?,'Research',1,'journal',1,8,1)",
            params![format!("{:032x}", i + 100), W],
        )
        .unwrap();
    }
    for i in 0..250 {
        document(&tx, &format!("{:032x}", 20000 + i));
    }
    tx.commit().unwrap();
    let mut reader = Connection::open(dir.path().join(FILE)).unwrap();
    let mut reads = vec![];
    let mut writes = vec![];
    std::thread::scope(|s| {
        let r = s.spawn(|| {
            for _ in 0..250 {
                let begin = Instant::now();
                assert!(find(&mut reader, "field")["count"].is_number());
                reads.push(begin.elapsed());
            }
        });
        for i in 0..250 {
            finish_document(
                store.search_connection(),
                W,
                &format!("{:032x}", 20000 + i),
                1,
                &"a".repeat(64),
                Some(&"document ".repeat(1024)),
            )
            .unwrap();
            let start = Instant::now();
            save(
                &mut store,
                capture(&format!("{:032x}", 30000 + i), "note", "Marine\nplankton"),
            )
            .unwrap();
            writes.push(start.elapsed());
        }
        r.join().unwrap();
    });
    reads.sort();
    writes.sort();
    println!("10k items, 250 indexed documents + tagged captures, p50/p95 capture {:?}/{:?}, search {:?}/{:?}",writes[125],writes[237],reads[125],reads[237]);
    // "field" also matches the fixture board "Fieldwork".
    assert_eq!(find(&mut reader, "field")["count"], 251);
}
