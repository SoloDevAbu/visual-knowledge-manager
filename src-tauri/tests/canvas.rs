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
    let mut commits = Vec::new();
    for i in 1..=100 {
        let mut e = card_edit(10, i);
        e.item = id(3);
        e.style = 0;
        e.x = if i % 2 == 0 { 0. } else { -1000. };
        e.width = 40.;
        e.height = 30.;
        e.y = 0.;
        e.z = 3;
        let start = Instant::now();
        db.edit(target(2), edits(0, 1, vec![e])).unwrap();
        commits.push(start.elapsed().as_nanos());
        assert_eq!(
            reader
                .viewport(&target(2), &window(-1000., 0., 10.))
                .unwrap()
                .len(),
            (i % 2) as usize
        );
    }
    commits.sort_unstable();
    println!(
        "stored={n} transactional move/reverse p50/p95 us {:.1}/{:.1}",
        commits[49] as f64 / 1000.,
        commits[94] as f64 / 1000.
    );
}
#[test]
fn paging() {
    run(1000)
}
#[test]
#[ignore = "manual canvas stress"]
fn spatial() {
    group_cost();
    for n in [1000, 10000, 100000] {
        run(n)
    }
}

use visual_knowledge_manager::storage::edits::{Card, Edit, Gesture, Stack};
fn card_edit(n: usize, revision: i64) -> Edit {
    Edit {
        copy_of: None,
        vector: None,
        org: None,
        id: id(n),
        item: id(1000000 + n),
        x: 5.,
        y: 5.,
        width: 180.,
        height: 100.,
        revision,
        z: n as i32,
        color: 3,
        style: 2,
        cluster: Some(id(71)),
        stationary: false,
        whole_group: None,
        remove: false,
        restore: None,
        item_revision: None,
        card: (revision == 0).then(|| Card {
            bookmark: None,
            file: None,
            rich: false,
            document: None,
            title: "Plan".into(),
            text: "Keep me".into(),
            revision: 0,
        }),
    }
}
fn edits(offset: usize, total: usize, edits: Vec<Edit>) -> Gesture {
    Gesture {
        token: id(70),
        offset,
        total,
        edits,
    }
}
#[test]
fn atomic_gestures_conflicts_shared_items_and_reopen() {
    let (dir, mut db) = setup();
    let t = target(2);
    let stack = Stack {
        limit: None,
        ascending: true,
        cluster: Some(id(71)),
        after: None,
    };
    db.edit(
        target(2),
        edits(0, 101, (10..110).map(|n| card_edit(n, 0)).collect()),
    )
    .unwrap();
    assert!(db.stack(&t, &stack).unwrap().is_empty());
    db.edit(target(2), edits(100, 101, vec![card_edit(110, 0)]))
        .unwrap();
    let rows = db.stack(&t, &stack).unwrap();
    assert_eq!(rows.len(), 100);
    assert_eq!(rows[0].card.as_ref().unwrap().text, "Keep me");
    assert_eq!(rows[0].color, 3);
    assert_eq!(
        db.stack(
            &t,
            &Stack {
                after: Some((109, id(109))),
                ..stack
            }
        )
        .unwrap()[0]
            .id,
        id(110)
    );
    let mut edit = card_edit(10, 1);
    edit.card = Some(Card {
        bookmark: None,
        file: None,
        rich: false,
        document: None,
        title: "Changed".into(),
        text: "New".into(),
        revision: 1,
    });
    edit.x = 500.;
    db.edit(target(2), edits(0, 2, vec![edit])).unwrap();
    let mut other = Store::open(dir.path()).unwrap();
    other
        .edit(target(2), edits(0, 1, vec![card_edit(11, 1)]))
        .unwrap();
    assert_eq!(
        db.edit(target(2), edits(1, 2, vec![card_edit(11, 1)])),
        Err(Error::Conflict)
    );
    assert!(db.viewport(&t, &window(500., 0., 20.)).unwrap().is_empty());
    let mut edit = card_edit(10, 1);
    edit.x = 500.;
    edit.width = 300.;
    edit.cluster = None;
    db.edit(target(2), edits(0, 1, vec![edit])).unwrap();
    drop(db);
    let mut db = Store::open(dir.path()).unwrap();
    let a = db.viewport(&t, &window(799., 0., 20.)).unwrap();
    assert_eq!(a[0].revision, 2);
    assert_eq!(a[0].card.as_ref().unwrap().text, "Keep me");
    let mut delete = card_edit(10, 2);
    delete.remove = true;
    db.edit(target(2), edits(0, 1, vec![delete])).unwrap();
    assert!(db.viewport(&t, &window(500., 0., 20.)).unwrap().is_empty());
    assert!(db.get(Kind::Item, &id(1000010)).is_ok());
    let mut restore = card_edit(10, 0);
    restore.card = None;
    restore.restore = Some(2);
    db.edit(target(2), edits(0, 1, vec![restore])).unwrap();
    assert_eq!(db.get(Kind::Placement, &id(10)).unwrap().revision, 3);
    let mut wrong = target(2);
    wrong.workspace = id(999);
    assert!(db.edit(wrong, edits(0, 1, vec![card_edit(10, 3)])).is_err());
    let mut edit = card_edit(10, 3);
    edit.card = Some(Card {
        bookmark: None,
        file: None,
        rich: false,
        document: None,
        title: "Test".into(),
        text: "Lost?".into(),
        revision: 2,
    });
    assert_eq!(
        db.edit(target(2), edits(0, 1, vec![edit])),
        Err(Error::Conflict)
    );
}
#[test]
fn reject_invalid_and_incomplete_gestures() {
    let (dir, mut db) = setup();
    let mut bad = card_edit(10, 0);
    bad.width = 95.;
    assert_eq!(
        db.edit(target(2), edits(0, 1, vec![bad])),
        Err(Error::Invalid)
    );
    let mut bad = card_edit(10, 0);
    bad.card.as_mut().unwrap().text = "ø".repeat(751);
    assert_eq!(
        db.edit(target(2), edits(0, 1, vec![bad])),
        Err(Error::Invalid)
    );
    for total in [0, 12001] {
        assert_eq!(
            db.edit(target(2), edits(0, total, vec![card_edit(10, 0)])),
            Err(Error::Invalid)
        );
    }
    db.edit(target(2), edits(0, 2, vec![card_edit(10, 0)]))
        .unwrap();
    drop(db);
    let mut db = Store::open(dir.path()).unwrap();
    assert_eq!(
        db.edit(target(2), edits(1, 2, vec![card_edit(11, 0)])),
        Err(Error::Conflict)
    );
    assert!(db.get(Kind::Item, &id(1000010)).is_err());
}
#[test]
fn schema_four_migrates_existing_views_and_spatial_entries() {
    let dir = tempfile::tempdir().unwrap();
    let conn = Connection::open(dir.path().join(FILE)).unwrap();
    conn.execute_batch("CREATE TABLE preferences(key TEXT PRIMARY KEY,value TEXT NOT NULL);")
        .unwrap();
    for migration in [
        include_str!("../src/storage/002.sql"),
        include_str!("../src/storage/003.sql"),
        include_str!("../src/storage/004.sql"),
    ] {
        conn.execute_batch(migration).unwrap();
    }
    conn.execute_batch("PRAGMA user_version=4;
 INSERT INTO workspaces(id,title,created_at,updated_at,revision) VALUES(printf('%032x',1),'w',1,1,1);
 INSERT INTO boards(id,workspace,title,created_at,updated_at,revision) VALUES(printf('%032x',2),printf('%032x',1),'b',1,1,1);
 INSERT INTO items VALUES(printf('%032x',3),printf('%032x',1),'private',1,'legacy',1,1,1);
 INSERT INTO placements VALUES(printf('%032x',4),printf('%032x',1),printf('%032x',2),printf('%032x',3),10,20,30,40,2,1,1,1);
 UPDATE board_views SET zoom=2.5;").unwrap();
    let db = Store::open(dir.path()).unwrap();
    assert_eq!(db.camera(&target(2)).unwrap().zoom, 2.5);
    let rows = db.viewport(&target(2), &window(10., 20., 3.)).unwrap();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].card.is_none());
    assert_eq!(rows[0].style, 0);
    assert!(dir.path().read_dir().unwrap().flatten().any(|f| f
        .file_name()
        .to_string_lossy()
        .ends_with(".v4.backup.sqlite3")));
}

#[test]
fn rejected_chunks_cannot_resume_and_late_failures_roll_back() {
    let (_dir, mut db) = setup();
    let first = || edits(0, 101, (10..110).map(|n| card_edit(n, 0)).collect());
    db.edit(target(2), first()).unwrap();
    let mut bad = card_edit(110, 0);
    bad.color = 6;
    assert_eq!(
        db.edit(target(2), edits(100, 101, vec![bad])),
        Err(Error::Invalid)
    );
    assert_eq!(
        db.edit(target(2), edits(100, 101, vec![card_edit(110, 0)])),
        Err(Error::Conflict)
    );
    db.edit(target(2), first()).unwrap();
    assert_eq!(
        db.edit(target(2), edits(100, 101, vec![card_edit(10, 0)])),
        Err(Error::Invalid)
    );
    assert!(db
        .viewport(&target(2), &window(0., 0., 100.))
        .unwrap()
        .is_empty());
    assert!(db.get(Kind::Item, &id(1000010)).is_err());
    db.edit(target(2), first()).unwrap();
    assert_eq!(
        db.edit(target(999), edits(100, 101, vec![card_edit(110, 0)])),
        Err(Error::Conflict)
    );
    db.edit(target(2), first()).unwrap();
    db.edit(target(2), edits(100, 101, vec![card_edit(110, 0)]))
        .unwrap();
    let mut q = Stack {
        limit: Some(1),
        ascending: false,
        after: None,
        cluster: None,
    };
    let edge = db.stack(&target(2), &q).unwrap();
    assert_eq!(edge.len(), 1);
    assert_eq!(edge[0].id, id(110));
    for n in [0, 101] {
        q.limit = Some(n);
        assert!(matches!(db.stack(&target(2), &q), Err(Error::Invalid)));
    }
}

#[test]
fn stationary_edits_verify_geometry_and_skip_spatial_writes() {
    let (dir, mut db) = setup();
    db.edit(target(2), edits(0, 1, vec![card_edit(10, 0)]))
        .unwrap();
    let probe = Connection::open(dir.path().join(FILE)).unwrap();
    probe.execute_batch("CREATE TRIGGER spatial_probe AFTER UPDATE OF x,y,width,height ON placements BEGIN SELECT RAISE(ABORT,'unexpected spatial work'); END;").unwrap();
    let mut edit = card_edit(10, 1);
    edit.stationary = true;
    edit.z = i32::MAX;
    edit.cluster = None;
    db.edit(target(2), edits(0, 1, vec![edit])).unwrap();
    let mut stale = card_edit(10, 2);
    stale.stationary = true;
    stale.y = 500.;
    assert_eq!(
        db.edit(target(2), edits(0, 1, vec![stale])),
        Err(Error::Conflict)
    );
    let row = &db.viewport(&target(2), &window(5., 5., 10.)).unwrap()[0];
    assert_eq!(
        (row.z, row.revision, row.cluster.as_ref()),
        (i32::MAX, 2, None)
    );
}

#[test]
fn newly_joined_group_member_prevents_partial_delete() {
    let (_dir, mut db) = setup();
    db.edit(
        target(2),
        edits(0, 2, vec![card_edit(10, 0), card_edit(11, 0)]),
    )
    .unwrap();
    let remove = |n| {
        let mut edit = card_edit(n, 1);
        edit.remove = true;
        edit.whole_group = Some(id(71));
        edit
    };
    assert_eq!(
        db.edit(target(2), edits(0, 1, vec![remove(10)])),
        Err(Error::Conflict)
    );
    assert_eq!(
        db.viewport(&target(2), &window(0., 0., 100.))
            .unwrap()
            .len(),
        2
    );
    db.edit(target(2), edits(0, 2, vec![remove(10), remove(11)]))
        .unwrap();
    assert!(db
        .viewport(&target(2), &window(0., 0., 100.))
        .unwrap()
        .is_empty());
}

fn group_cost() {
    let (_dir, mut db) = setup();
    let mut motion = vec![];
    let mut metadata = vec![];
    for revision in 0..=60 {
        let start = Instant::now();
        let fixed = revision % 2 == 0;
        for offset in (0..1000).step_by(100) {
            let changes = (offset..offset + 100)
                .map(|n| {
                    let mut e = card_edit(n + 10, revision);
                    if revision > 0 {
                        e.item_revision = Some(1);
                        e.whole_group = e.cluster.clone();
                        e.stationary = fixed;
                    }
                    e.x = n as f64 * 200. + ((revision + 1) / 2 % 2) as f64;
                    e.color = (revision / 2 % 6) as u8;
                    e
                })
                .collect();
            db.edit(target(2), edits(offset, 1000, changes)).unwrap();
        }
        if revision > 0 {
            let samples = if fixed { &mut metadata } else { &mut motion };
            samples.push(start.elapsed().as_secs_f64() * 1000.);
        }
    }
    for (name, mut times) in [("motion", motion), ("metadata", metadata)] {
        times.sort_by(f64::total_cmp);
        println!(
            "group=1000 {name} p50/p95 ms {:.2}/{:.2}",
            times[14], times[28]
        );
    }
    assert_eq!(
        db.viewport(&target(2), &window(0., 0., 10.)).unwrap()[0].revision,
        61
    );
}

fn rich(n: usize, revision: i64, text: &str) -> Edit {
    let mut edit = card_edit(n, revision);
    edit.card = Some(Card {
        bookmark: None,
        file: None,
        title: "日本語".into(),
        text: text.chars().take(320).collect(),
        revision,
        rich: true,
        document: Some(serde_json::json!({
          "type":"doc","content":[{"type":"paragraph","attrs":{"align":"center"},
              "content":[{"type":"text","text":text,"marks":[{"type":"strong"},{"type":"color","attrs":{"tone":"jade"}}]}]}]
        })),
    });
    edit.stationary = revision > 0;
    edit
}
#[test]
fn legacy_note_upgrade_shared_projection_and_restart() {
    let (dir, mut db) = setup();
    let item = id(1000010);
    db.edit(target(2), edits(0, 1, vec![card_edit(10, 0)]))
        .unwrap();
    drop(db);
    Connection::open(dir.path().join(FILE))
        .unwrap()
        .execute_batch(concat!(concat!(include_str!("common/pre14history.sql"),include_str!("common/pre14trash.sql"),include_str!("common/pre11.sql")),include_str!("common/pre10.sql"),"DROP TRIGGER protect_bookmark; DROP TABLE bookmark_search; DROP TABLE bookmarks; DROP TABLE bookmark_privacy; DROP TABLE file_totals; DROP TABLE file_cards; DROP TRIGGER protect_file_ref; DROP TABLE file_assets; DROP INDEX asset_dates; DROP INDEX asset_sizes; DROP INDEX note_locations; DROP INDEX note_titles; DROP TABLE note_documents; PRAGMA user_version=5;"))
        .unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    assert!(std::fs::read_dir(dir.path()).unwrap().any(|p| p
        .unwrap()
        .file_name()
        .to_string_lossy()
        .ends_with("v5.backup.sqlite3")));
    let q = window(0., 0., 100.);
    let legacy = db
        .viewport(&target(2), &q)
        .unwrap()
        .pop()
        .unwrap()
        .card
        .unwrap();
    assert_eq!(legacy.text, "Keep me");
    assert!(!legacy.rich);
    db.organize(&Mutation {
        workspace: id(1),
        kind: NodeKind::Board,
        id: id(2),
        expected: 1,
        action: Action::Duplicate {
            copy: id(8),
            title: "Also here".into(),
        },
    })
    .unwrap();
    let body = "🪴".repeat(40000);
    let change = rich(10, 1, &body);
    let doc = change.card.as_ref().unwrap().document.clone().unwrap();
    db.edit(target(2), edits(0, 1, vec![change])).unwrap();
    drop(db);
    let mut db = Store::open(dir.path()).unwrap();
    for t in [target(2), target(8)] {
        let row = db.viewport(&t, &q).unwrap().pop().unwrap();
        let card = row.card.unwrap();
        assert_eq!(card.text, "🪴".repeat(320));
        assert!(card.document.is_none() && card.rich);
        assert_eq!(db.note(&t, &item, 2).unwrap(), doc);
        assert_eq!(db.note(&t, &item, 1), Err(Error::Conflict));
        if t.board == id(8) {
            let mut stale = rich(10, 1, "stale");
            stale.id = row.id;
            assert_eq!(db.edit(t, edits(0, 1, vec![stale])), Err(Error::Conflict));
        }
    }
    assert!(db.note(&target(77), &item, 2).is_err());
    let sql = Connection::open(dir.path().join(FILE)).unwrap();
    assert_eq!(
        sql.query_row("SELECT plain_text FROM note_documents", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        body
    );
}
#[test]
fn rejects_unsafe_or_unbounded_documents_atomically() {
    let (_dir, mut db) = setup();
    for url in [
        "javascript:alert(1)",
        "file:///private",
        "https://me:pwd@host",
        "data:text/html,x",
    ] {
        let mut e = rich(11, 0, "unsafe");
        e.card.as_mut().unwrap().document.as_mut().unwrap()["content"][0]["content"][0]["marks"] =
            serde_json::json!([{"type":"link","attrs":{"href":url}}]);
        assert_eq!(
            db.edit(target(2), edits(0, 2, vec![rich(10, 0, "safe"), e])),
            Err(Error::Invalid)
        );
        assert!(db.get(Kind::Item, &id(1000010)).is_err());
    }
    let mut mismatch = rich(11, 0, "real");
    mismatch.card.as_mut().unwrap().text = "spoof".into();
    for e in [mismatch, rich(11, 0, &"🪴".repeat(41000))] {
        assert_eq!(
            db.edit(target(2), edits(0, 1, vec![e])),
            Err(Error::Invalid)
        );
    }
    let large = "x".repeat(110000);
    db.edit(target(2), edits(0, 2, vec![rich(10, 0, &large)]))
        .unwrap();
    assert_eq!(
        db.edit(target(2), edits(1, 2, vec![rich(11, 0, &large)])),
        Err(Error::Invalid)
    );
    assert_eq!(db.extent(&target(2)).unwrap(), None);
}

#[test]
#[ignore = "manual structured note storage benchmark"]
fn note_latency() {
    for length in [1024, 16384, 120 * 1024] {
        let (_dir, mut db) = setup();
        let mut reads = vec![];
        let mut writes = vec![];
        let key = id(1000010);
        for revision in 0..55 {
            let text = if revision % 2 == 0 { "a" } else { "b" }.repeat(length);
            let change = rich(10, revision, &text);
            let now = Instant::now();
            db.edit(target(2), edits(0, 1, vec![change])).unwrap();
            let elapsed = now.elapsed().as_micros();
            let now = Instant::now();
            let doc = db.note(&target(2), &key, revision + 1).unwrap();
            let read = now.elapsed().as_micros();
            assert_eq!(doc["content"][0]["content"][0]["text"], text);
            if revision >= 5 {
                writes.push(elapsed);
                reads.push(read);
            }
        }
        reads.sort_unstable();
        writes.sort_unstable();
        println!(
            "{length} text bytes, p50/p95 us write {}/{} read {}/{}",
            writes[24], writes[47], reads[24], reads[47]
        );
    }
}

fn technical(reference: usize) -> serde_json::Value {
    use serde_json::json;
    let paragraph = |s: &str| json!({"type":"paragraph","attrs":{"align":"left"},"content":[{"type":"text","text":s}]});
    json!({"type":"doc","content":[
        {"type":"bullet_list","content":[{"type":"list_item","attrs":{"checked":true},"content":[paragraph("Done"),
        {"type":"bullet_list","content":[{"type":"list_item","attrs":{"checked":false},"content":[paragraph("Next")]}]}]}]},
        {"type":"horizontal_rule"},
        {"type":"code_block","attrs":{"language":"rust","wrap":true,"numbers":false},"content":[{"type":"text","text":"fn demo() {}"}]},
        {"type":"table","content":[{"type":"table_row","content":[{"type":"table_header","attrs":{"colspan":2,"rowspan":1,"colwidth":[90,120],"align":"right"},"content":[paragraph("風")]}]}]},
        {"type":"paragraph","attrs":{"align":"left"},"content":[{"type":"reference","attrs":{"item":id(reference),"label":"Plan"}}]}
    ]})
}

const TECHNICAL: &str = "[x] Done\n[ ] Next\n---\nfn demo() {}\n風\n[[Plan]]";

#[test]
fn v6_to_v7_keeps_original_documents_and_resolves_shared_targets_after_rename() {
    let (dir, mut db) = setup();
    db.edit(target(2), edits(0, 1, vec![rich(10, 0, "Before")]))
        .unwrap();
    let old = db.note(&target(2), &id(1000010), 1).unwrap();
    drop(db);
    let conn = Connection::open(dir.path().join(FILE)).unwrap();
    conn.execute_batch(concat!(concat!(include_str!("common/pre14history.sql"),include_str!("common/pre14trash.sql"),include_str!("common/pre11.sql")),include_str!("common/pre10.sql"),"DROP TRIGGER protect_bookmark; DROP TABLE bookmark_search; DROP TABLE bookmarks; DROP TABLE bookmark_privacy; DROP TABLE file_totals; DROP TABLE file_cards; DROP TRIGGER protect_file_ref; DROP TABLE file_assets; DROP INDEX asset_dates; DROP INDEX asset_sizes; ALTER TABLE note_documents RENAME TO original; DROP INDEX note_locations; DROP INDEX note_titles;")).unwrap();
    conn.execute_batch(include_str!("../src/storage/006.sql"))
        .unwrap();
    conn.execute_batch("INSERT INTO note_documents SELECT item,2,document,plain_text FROM original; DROP TABLE original; PRAGMA user_version=6;").unwrap();
    drop(conn);
    let mut db = Store::open(dir.path()).unwrap();
    assert_eq!(db.note(&target(2), &id(1000010), 1).unwrap(), old);
    assert!(std::fs::read_dir(dir.path()).unwrap().any(|p| p
        .unwrap()
        .file_name()
        .to_string_lossy()
        .ends_with("v6.backup.sqlite3")));
    let mut edit = rich(11, 0, TECHNICAL);
    edit.card.as_mut().unwrap().document = Some(technical(1000010));
    db.edit(target(2), edits(0, 1, vec![edit])).unwrap();
    db.organize(&Mutation {
        workspace: id(1),
        kind: NodeKind::Board,
        id: id(2),
        expected: 1,
        action: Action::Duplicate {
            copy: id(8),
            title: "Copy".into(),
        },
    })
    .unwrap();
    let mut rename = rich(10, 1, "After");
    rename.card.as_mut().unwrap().title = "Renamed".into();
    db.edit(target(2), edits(0, 1, vec![rename])).unwrap();
    drop(db);
    let db = Store::open(dir.path()).unwrap();
    let hit = db.references(&target(8), "ren", None).unwrap();
    assert_eq!(hit.len(), 1);
    assert_eq!(hit[0].board, id(8));
    assert_eq!(
        db.references(&target(2), "", Some(&id(1000010))).unwrap()[0]
            .shape
            .card
            .as_ref()
            .unwrap()
            .title,
        "Renamed"
    );
    assert!(db.references(&target(2), "%", None).unwrap().is_empty());
    assert!(db
        .references(
            &BoardRef {
                workspace: id(99),
                board: id(2)
            },
            "",
            Some(&id(1000010))
        )
        .unwrap()
        .is_empty());
    assert_eq!(
        db.note(&target(8), &id(1000011), 1).unwrap(),
        technical(1000010)
    );
    let conn = Connection::open(dir.path().join(FILE)).unwrap();
    let row: (usize, String) = conn
        .query_row(
            "SELECT format_version,plain_text FROM note_documents WHERE item=?1",
            [id(1000011)],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(row, (3, TECHNICAL.to_owned()));
}

#[test]
fn rejects_foreign_references_invalid_tables_and_code_attributes() {
    let (_dir, mut db) = setup();
    db.apply(&[
        workspace(60),
        put(
            61,
            Fields::Item {
                workspace: id(60),
                title: "Private".into(),
                format_version: 1,
                content: Some("secret".into()),
            },
        ),
    ])
    .unwrap();
    use serde_json::json;
    let cell = "/content/3/content/0/content/0/attrs/";
    for (pointer, value) in [
        (format!("{cell}colspan"), json!(17)),
        (format!("{cell}rowspan"), json!(2)),
        (format!("{cell}colwidth"), json!([1, 0])),
        (format!("{cell}align"), json!("unknown")),
        ("/content/2/attrs/language".into(), json!("script>")),
        ("/content/2/attrs/wrap".into(), json!("true")),
        ("/content/0/content/0/attrs/checked".into(), json!(1)),
        ("/content/4/content/0/attrs/item".into(), json!(id(61))),
    ] {
        let mut change = rich(10, 0, TECHNICAL);
        let mut doc = technical(3);
        *doc.pointer_mut(&pointer).unwrap() = value;
        change.card.as_mut().unwrap().document = Some(doc);
        assert_eq!(
            db.edit(target(2), edits(0, 1, vec![change])),
            Err(Error::Invalid),
            "{pointer}"
        );
    }
    assert!(db.get(Kind::Item, &id(1000010)).is_err());
}

#[test]
#[ignore = "manual mixed storage, import, autosave and simulated refresh workload"]
fn mixed_session() {
    use visual_knowledge_manager::{
        bookmarks::{html, parse, Report},
        files,
    };
    let (dir, mut db) = setup();
    let conn = Connection::open(dir.path().join(FILE)).unwrap();
    let t = Instant::now();
    conn.execute_batch("BEGIN;
    CREATE TEMP TABLE fixture AS WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100000)
      SELECT i,printf('%032x',i+2000000) AS key,printf('%032x',1) AS w FROM n;
    INSERT INTO items SELECT key,w,'Site '||i,1,'',i,i,1 FROM fixture;
    INSERT INTO bookmarks(item,workspace,original,normalized,domain,title,created)
      SELECT key,w,'https://example.org/'||i,'https://example.org/'||i,'example.org','Site '||i,i FROM fixture;
    INSERT INTO bookmark_search(rowid,value) SELECT seq,title||' '||original FROM bookmarks;
    INSERT INTO assets SELECT key,w,key,i,'image/png',i,i,1 FROM fixture;
    INSERT INTO file_assets SELECT key,w,'File '||i,printf('%064x',i),'synthetic','available' FROM fixture;
    INSERT INTO items SELECT printf('%032x',i+3000000),w,'Card '||i,1,'Body',i,i,1 FROM fixture WHERE i<=10000 AND i%3<>0;
    INSERT INTO asset_refs SELECT key,w,printf('%032x',i+3000000),key,i,i,1 FROM fixture WHERE i<=10000 AND i%3=1;
    INSERT INTO file_cards SELECT item,id FROM asset_refs;
    INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,style,color,created_at,updated_at,revision)
      SELECT key,w,printf('%032x',2),CASE WHEN i%3=0 THEN key ELSE printf('%032x',i+3000000) END,
      (i%100)*350,(i/100)*185,332,166,i,1,0,1,1,1 FROM fixture WHERE i<=9999;
    COMMIT;").unwrap();
    println!(
        "100k bookmarks and assets + mixed board seeded in {:?}",
        t.elapsed()
    );
    drop(conn);
    let file = dir.path().join("sample.bin");
    std::fs::File::create(&file)
        .unwrap()
        .set_len(128 << 20)
        .unwrap();
    let root = dir.path().join("private");
    std::fs::create_dir(&root).unwrap();
    let url = parse("https://example.org/").unwrap();
    let mut samples = [vec![], vec![], vec![]];
    let start = Instant::now();
    std::thread::scope(|scope| {
        let import = scope.spawn(|| {
            files::ingest(&root, &id(1), &file, false, &Default::default(), |_, _| {}).unwrap()
        });
        for i in 0..100 {
            let change = rich(10, i, &"墨".repeat(40000));
            let now = Instant::now();
            db.edit(target(2), edits(0, 1, vec![change])).unwrap();
            samples[0].push(now.elapsed().as_micros());
            let now = Instant::now();
            let report = Report {
                metadata: Some(html::extract(&url, b"<title>Station</title>")),
                ..Report::failure("cached")
            };
            db.record_fetch(&id(1), &id(2000003), i + 1, report)
                .unwrap();
            samples[1].push(now.elapsed().as_micros());
            let now = Instant::now();
            assert_eq!(
                db.viewport(&target(2), &window((i % 20) as f64 * 350., 0., 4000.))
                    .unwrap()
                    .len(),
                100
            );
            samples[2].push(now.elapsed().as_micros());
        }
        db.register(&id(1), &import.join().unwrap(), None).unwrap();
    });
    println!("100 cycles + 128 MiB import in {:?}", start.elapsed());
    for (label, mut values) in ["save", "refresh", "viewport"].into_iter().zip(samples) {
        values.sort_unstable();
        println!("{label} p50/p95 us {}/{}", values[49], values[94]);
    }
    db.diagnostics(Default::default()).unwrap();
}
