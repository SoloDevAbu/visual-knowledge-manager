mod common;
use common::*;
use rusqlite::Connection;
use std::time::Instant;
use visual_knowledge_manager::{
    domain::{Change, Fields, Kind},
    error::Error,
    storage::{
        canvas::*,
        organization::{Action, Kind as NodeKind, Mutation},
        Store, FILE,
    },
};
fn target(n: usize) -> BoardRef {
    BoardRef {
        workspace: id(1),
        board: id(n),
    }
}
fn window(x: f64, y: f64, size: f64) -> Viewport {
    Viewport {
        bounds: Rect {
            left: x,
            top: y,
            right: x + size,
            bottom: y + size,
        },
        limit: 100,
        after: None,
        exclude: None,
    }
}
fn shape(n: usize, x: f64, y: f64) -> Change {
    put(
        n,
        Fields::Placement {
            workspace: id(1),
            board: id(2),
            item: id(3),
            x,
            y,
            width: 40.,
            height: 30.,
            z: (n % 7) as i32,
        },
    )
}
fn setup() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[workspace(1), board(2), item(3), item(4), edge(5, 3, 4)])
        .unwrap();
    (dir, db)
}
#[test]
fn exact_bounds_index_lifecycle_and_independent_cameras() {
    let (dir, mut db) = setup();
    let t = target(2);
    let big = 1e12;
    assert!(db.apply(&[placement(9, 2, 3), placement(9, 2, 4)]).is_err());
    assert_eq!(db.extent(&t).unwrap(), None);
    db.apply(&[shape(6, big, big), shape(7, -40., -30.)])
        .unwrap();
    assert_eq!(db.viewport(&t, &window(0., 0., 1.)).unwrap()[0].id, id(7));
    assert!(db
        .viewport(&t, &window(big - 2., big - 2., 1.))
        .unwrap()
        .is_empty());
    assert_eq!(db.viewport(&t, &window(big, big, 1.)).unwrap().len(), 1);
    let mut edit = shape(6, 1., 1.);
    if let Change::Put { expected, .. } = &mut edit {
        *expected = 1
    }
    db.apply(&[edit]).unwrap();
    assert!(db.viewport(&t, &window(big, big, 1.)).unwrap().is_empty());
    let mut q = window(0., 0., 50.);
    q.exclude = Some(window(-50., -50., 50.).bounds);
    assert_eq!(db.viewport(&t, &q).unwrap()[0].id, id(6));
    db.apply(&[Change::Delete {
        kind: Kind::Placement,
        id: id(7),
        expected: 1,
    }])
    .unwrap();
    let mut cam = db.camera(&t).unwrap();
    cam.x = -big;
    cam.zoom = 0.125;
    cam.grid = false;
    let prefs = db.preferences().unwrap();
    assert_eq!(db.save_camera(&t, &cam), Ok(1));
    assert_eq!(db.save_camera(&t, &cam), Err(Error::Conflict));
    cam.revision = 1;
    assert_eq!(db.preferences().unwrap(), prefs);
    let mut op = Mutation {
        workspace: id(1),
        kind: NodeKind::Board,
        id: id(2),
        expected: 1,
        action: Action::Duplicate {
            copy: id(8),
            title: "copy".into(),
        },
    };
    db.organize(&op).unwrap();
    let other = target(8);
    assert_eq!(db.viewport(&other, &window(0., 0., 50.)).unwrap().len(), 1);
    assert_eq!(db.camera(&other).unwrap().revision, 0);
    drop(db);
    let mut db = Store::open(dir.path()).unwrap();
    assert_eq!(db.camera(&t).unwrap(), cam);
    assert_eq!(db.extent(&t).unwrap().unwrap().right, 41.);
    let wrong = BoardRef {
        workspace: id(99),
        board: id(2),
    };
    assert!(matches!(db.viewport(&wrong, &q), Err(Error::Missing)));
    assert_eq!(db.save_camera(&wrong, &cam), Err(Error::Missing));
    cam.zoom = 0.;
    assert_eq!(db.save_camera(&t, &cam), Err(Error::Invalid));
    q.limit = 101;
    assert!(db.viewport(&t, &q).is_err());
    op.action = Action::Delete {};
    db.organize(&op).unwrap();
    assert_eq!(db.camera(&t), Err(Error::Missing));
    let conn = Connection::open(dir.path().join(FILE)).unwrap();
    assert_eq!(
        conn.query_row("SELECT count(*) FROM placement_bounds", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        conn.query_row("SELECT rtreecheck('placement_bounds')", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert!(db.get(Kind::Item, &id(3)).is_ok());
}
#[test]
fn schema_three_backfill_and_rollback() {
    for fail in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let conn = Connection::open(dir.path().join(FILE)).unwrap();
        conn.execute_batch("CREATE TABLE preferences(key TEXT PRIMARY KEY,value TEXT NOT NULL);")
            .unwrap();
        conn.execute_batch(include_str!("../src/storage/002.sql"))
            .unwrap();
        conn.execute_batch(include_str!("../src/storage/003.sql"))
            .unwrap();
        conn.execute_batch("PRAGMA user_version=3;
 INSERT INTO workspaces(id,title,created_at,updated_at,revision) VALUES(printf('%032x',1),'w',1,1,1);
 INSERT INTO boards(id,workspace,title,created_at,updated_at,revision) VALUES(printf('%032x',2),printf('%032x',1),'b',1,1,1);
 INSERT INTO items VALUES(printf('%032x',3),printf('%032x',1),'secret',1,'private',1,1,1);
 INSERT INTO placements VALUES(printf('%032x',4),printf('%032x',1),printf('%032x',2),printf('%032x',3),10,20,30,40,2,1,1,1);").unwrap();
        if fail {
            conn.execute_batch("CREATE TABLE placement_bounds(dummy TEXT)")
                .unwrap()
        }
        let result = Store::open(dir.path());
        assert!(dir.path().read_dir().unwrap().flatten().any(|f| f
            .file_name()
            .to_string_lossy()
            .ends_with(".v3.backup.sqlite3")));
        if fail {
            assert!(matches!(result, Err(Error::Migration)));
            assert!(!conn.table_exists(None, "board_views").unwrap());
            continue;
        }
        let db = result.unwrap();
        conn.execute_batch("VACUUM").unwrap();
        assert_eq!(db.camera(&target(2)).unwrap().zoom, 1.);
        assert_eq!(
            db.viewport(&target(2), &window(0., 0., 20.)).unwrap()[0].item,
            id(3)
        );
    }
}
fn run(n: usize) {
    let (_dir, mut db) = setup();
    for start in (0..n).step_by(100) {
        db.apply(
            &(start..start + 100)
                .map(|i| shape(i + 10, (i % 400) as f64 * 64., (i / 400) as f64 * 64.))
                .collect::<Vec<_>>(),
        )
        .unwrap();
    }
    let reader = Store::reader(_dir.path()).unwrap();
    for size in [128., 1280., 50000.] {
        let mut q = window(0., 0., size);
        let mut seen = 0;
        let mut times = vec![];
        let t = target(2);
        loop {
            let begin = Instant::now();
            let page = reader.viewport(&t, &q).unwrap();
            times.push(begin.elapsed().as_nanos());
            for p in &page {
                let key = (p.z, p.id.clone());
                assert!(q.after.as_ref().is_none_or(|k| k > &key));
                q.after = Some(key);
            }
            seen += page.len();
            if page.len() < 100 || seen >= 12000 {
                break;
            }
        }
        let visible = (0..n)
            .filter(|i| (i % 400) as f64 * 64. <= size && (i / 400) as f64 * 64. <= size)
            .count();
        assert_eq!(seen, visible.min(12000));
        for i in 0..100 {
            let begin = Instant::now();
            reader
                .viewport(&t, &window((i % 10) as f64 * 64., 0., size))
                .unwrap();
            times.push(begin.elapsed().as_nanos());
        }
        times.sort_unstable();
        println!(
            "stored={n} visible={visible} fetched={seen} page p50/p95 us {:.1}/{:.1}",
            times[times.len() / 2] as f64 / 1000.,
            times[times.len() * 95 / 100] as f64 / 1000.
        );
    }
}
#[test]
fn paging() {
    run(1000)
}
#[test]
#[ignore = "manual canvas stress"]
fn spatial() {
    for n in [1000, 10000, 100000] {
        run(n)
    }
}
