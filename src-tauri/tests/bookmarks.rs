mod common;
use common::*;
use rusqlite::Connection;
use std::time::Instant;
use visual_knowledge_manager::{
    bookmarks::{html::Metadata, Report},
    error::Error,
    storage::{
        bookmarks::{Form, Query},
        canvas::{BoardRef, Rect, Viewport},
        Store, FILE,
    },
};
fn form(url: &str) -> Form {
    Form {
        url: url.into(),
        title: "".into(),
        description: "".into(),
        favorite: false,
        independent: false,
    }
}
fn report() -> Report {
    Report {
        metadata: Some(Metadata {
            title: "Fetched".into(),
            description: "First".into(),
            ..Default::default()
        }),
        icon: Some("a".repeat(64)),
        ..Report::failure("cached")
    }
}
fn page(term: &str) -> Query {
    Query {
        search: term.into(),
        sort: "title".into(),
        filter: "all".into(),
        after: None,
    }
}
fn setup() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[
        workspace(1),
        board(2),
        workspace(3),
        item(4),
        placement(5, 2, 4),
        edge(7, 4, 4),
    ])
    .unwrap_err();
    db.apply(&[
        workspace(1),
        board(2),
        workspace(3),
        item(4),
        placement(5, 2, 4),
    ])
    .unwrap();
    (dir, db)
}
#[test]
fn schema_eight_backup_and_restart() {
    let (dir, db) = setup();
    drop(db);
    let conn = Connection::open(dir.path().join(FILE)).unwrap();
    conn.execute_batch(concat!(concat!(include_str!("common/pre14history.sql"),include_str!("common/pre14trash.sql"),include_str!("common/pre11.sql")),include_str!("common/pre10.sql"),"DROP TRIGGER protect_bookmark; DROP TABLE bookmark_search; DROP TABLE bookmarks; DROP TABLE bookmark_privacy; PRAGMA user_version=8;")).unwrap();
    drop(conn);
    let mut db = Store::open(dir.path()).unwrap();
    assert!(dir
        .path()
        .read_dir()
        .unwrap()
        .flatten()
        .any(|f| f.file_name().to_string_lossy().contains(".v8.backup")));
    assert!(db
        .get(visual_knowledge_manager::domain::Kind::Placement, &id(5))
        .is_ok());
    assert_eq!(db.privacy().unwrap(), None);
    let w = id(1);
    let b = id(8);
    db.save_bookmark(&w, &b, 0, form("https://example.org/path?one=1#h"))
        .unwrap();
    assert_eq!(db.bookmark_url(&w, &b, 1, true).unwrap_err(), Error::Denied);
    db.set_privacy(true).unwrap();
    db.record_fetch(&w, &b, 1, report()).unwrap();
    drop(db);
    let db = Store::open(dir.path()).unwrap();
    assert_eq!(
        db.bookmark_url(&w, &b, 2, true).unwrap(),
        "https://example.org/path?one=1#h"
    );
    assert_eq!(db.bookmark(&w, &b).unwrap()["title"], "Fetched")
}
#[test]
fn duplicates_conflicts_and_failed_refresh() {
    let (_dir, mut db) = setup();
    let w = id(1);
    let b = id(8);
    let url = "https://example.org/";
    db.save_bookmark(
        &w,
        &b,
        0,
        Form {
            title: "User".into(),
            description: "Mine".into(),
            ..form(url)
        },
    )
    .unwrap();
    let dup = db
        .save_bookmark(&w, &id(9), 0, form("HTTPS://EXAMPLE.ORG:443"))
        .unwrap();
    assert_eq!(dup["duplicate"]["id"], b);
    db.save_bookmark(
        &w,
        &id(9),
        0,
        Form {
            independent: true,
            ..form(url)
        },
    )
    .unwrap();
    db.save_bookmark(&id(3), &id(10), 0, form(url)).unwrap();
    assert!(db.bookmark(&id(3), &b).is_err());
    assert_eq!(db.list_bookmarks(&w, page("amp")).unwrap().len(), 2);
    let updated = db.record_fetch(&w, &b, 1, report()).unwrap();
    assert_eq!(updated["title"], "User");
    assert_eq!(updated["description"], "Mine");
    let offline = db
        .record_fetch(&w, &b, 2, Report::failure("failed"))
        .unwrap();
    assert_eq!(offline["icon"], "a".repeat(64));
    assert_eq!(offline["fetched"], updated["fetched"]);
    let changed = db
        .save_bookmark(&w, &b, 3, form("https://example.org/#new"))
        .unwrap();
    assert!(changed["entry"]["icon"].is_null());
    assert_eq!(
        db.record_fetch(&w, &b, 3, report()).unwrap_err(),
        Error::Conflict
    );
    db.remove_bookmark(&w, &b, 4).unwrap();
    assert_eq!(
        db.record_fetch(&w, &b, 4, report()).unwrap_err(),
        Error::Conflict
    );
    assert!(db.list_bookmarks(&w, page("#new")).unwrap().is_empty());
}
#[test]
fn shared_placements_block_removal_and_pages_are_stable() {
    let (dir, mut db) = setup();
    let w = id(1);
    for n in 10..34 {
        db.save_bookmark(&w, &id(n), 0, form(&format!("https://example.org/{n}")))
            .unwrap();
    }
    let mut q = page("example");
    q.after = Some(("example.org".into(), id(29)));
    assert_eq!(db.list_bookmarks(&w, q).unwrap().len(), 4);
    db.apply(&[placement(90, 2, 10), placement(91, 2, 10)])
        .unwrap();
    let conn = Connection::open(dir.path().join(FILE)).unwrap();
    conn.execute("UPDATE placements SET style=1 WHERE item=?", [id(10)])
        .unwrap();
    assert_eq!(db.remove_bookmark(&w, &id(10), 1), Err(Error::Referenced));
    assert_eq!(db.list_bookmarks(&w, page(".org/10")).unwrap().len(), 1);
    let card = db
        .viewport(
            &BoardRef {
                workspace: w,
                board: id(2),
            },
            &viewport(),
        )
        .unwrap();
    assert_eq!(
        card.iter()
            .filter(|r| r.card.as_ref().is_some_and(|c| c.bookmark.is_some()))
            .count(),
        2
    );
}
fn viewport() -> Viewport {
    Viewport {
        bounds: Rect {
            left: 0.,
            top: 0.,
            right: 4000.,
            bottom: 2200.,
        },
        after: None,
        limit: 100,
        exclude: None,
    }
}
#[test]
#[ignore = "manual bookmark workload"]
fn bookmark_scale() {
    for n in [1000, 10000, 100000] {
        let (dir, db) = setup();
        drop(db);
        let conn = Connection::open(dir.path().join(FILE)).unwrap();
        conn.execute_batch(&format!("BEGIN;
 WITH RECURSIVE s(x) AS(SELECT 1 UNION ALL SELECT x+1 FROM s WHERE x<{n})
 INSERT INTO items SELECT printf('%032x',x+10),printf('%032x',1),printf('Page %06d',x),1,'Summary',x,x,1 FROM s;
 INSERT INTO bookmarks(item,workspace,original,normalized,domain,title,created)
 SELECT id,workspace,'https://example.org/'||created_at,'https://example.org/'||created_at,'example.org',title,created_at FROM items WHERE id>printf('%032x',10);
 INSERT INTO bookmark_search(rowid,value) SELECT seq,title||' '||original FROM bookmarks;
 INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,style,color,created_at,updated_at,revision)
 SELECT printf('%032x',seq+1000000),workspace,printf('%032x',2),item,(seq%100)*350,(seq/100)*185,332,166,seq,1,0,1,1,1 FROM bookmarks ORDER BY seq LIMIT 10000;
 COMMIT;")).unwrap();
        drop(conn);
        let t = Instant::now();
        let db = Store::open(dir.path()).unwrap();
        let start = t.elapsed();
        let measure = |mut f: Box<dyn FnMut() + '_>| {
            let now = Instant::now();
            for _ in 0..50 {
                f()
            }
            now.elapsed() / 50
        };
        let w = id(1);
        let list = measure(Box::new(|| {
            assert_eq!(db.list_bookmarks(&w, page("")).unwrap().len(), 20)
        }));
        let search = measure(Box::new(|| {
            assert_eq!(db.list_bookmarks(&w, page("Page 000042")).unwrap().len(), 1)
        }));
        let viewport = measure(Box::new(|| {
            assert_eq!(
                db.viewport(
                    &BoardRef {
                        workspace: w.clone(),
                        board: id(2)
                    },
                    &viewport()
                )
                .unwrap()
                .len(),
                100
            )
        }));
        println!("{n} open={start:?} title={list:?} filter={search:?} viewport={viewport:?}");
    }
}
