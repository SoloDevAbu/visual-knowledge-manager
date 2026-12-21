mod common;
use common::*;
use std::{sync::Barrier, thread, time::Instant};
use visual_knowledge_manager::{
    domain::{Change, Collection, Fields, Kind, Page, MAX_BATCH},
    storage::{Store, FILE},
};

fn insert(db: &mut Store, n: usize, make: impl Fn(usize) -> Change) {
    let start = Instant::now();
    for base in (0..n).step_by(MAX_BATCH) {
        let batch: Vec<_> = (base..n.min(base + MAX_BATCH)).map(&make).collect();
        db.apply(&batch).unwrap();
    }
    println!(
        "{n} rows: {:.0} rows/s",
        n as f64 / start.elapsed().as_secs_f64()
    );
}

fn samples(name: &str, mut run: impl FnMut(usize)) {
    let mut elapsed = [0; 100];
    for (i, sample) in elapsed.iter_mut().enumerate() {
        let start = Instant::now();
        run(i);
        *sample = start.elapsed().as_nanos();
    }
    elapsed.sort_unstable();
    println!(
        "{name} p50/p95 us: {:.1}/{:.1}",
        elapsed[49] as f64 / 1000.,
        elapsed[94] as f64 / 1000.
    );
}

fn exercise(n: usize, placements: usize, edges: usize) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let start = Instant::now();
    let mut db = Store::open(root).unwrap();
    println!("items={n} init_us={}", start.elapsed().as_micros());
    let size = || root.join(FILE).metadata().unwrap().len();
    let empty = size();
    db.apply(&[workspace(1), board(2)]).unwrap();
    insert(&mut db, n, item);
    insert(&mut db, placements, |i| placement(i, 2, i % n));
    insert(&mut db, edges, |i| edge(i, i % n, (i + 1 + i / n) % n));
    drop(db);
    println!("bytes {} -> {}", empty, size());
    let start = Instant::now();
    let mut db = Store::open(root).unwrap();
    println!("reopen_us={}", start.elapsed().as_micros());
    let mut page = Page {
        collection: Collection::Items,
        owner: Some(id(1)),
        after: None,
        limit: 50,
    };
    samples("metadata 50", |i| {
        let cursor = (i * 997) % (n - 50);
        page.after = Some(id(cursor));
        let rows = db.page(&page).unwrap();
        assert_eq!(rows.len(), 50);
        assert_eq!(rows[0].id, id(cursor + 1));
        assert!(matches!(rows[0].fields, Fields::Item { content: None, .. }));
    });
    samples("detail", |i| {
        let row = db.get(Kind::Item, &id(i * 997 % n)).unwrap();
        assert!(matches!(row.fields,Fields::Item{content:Some(body),..} if body.len()==256));
    });
    for (name, collection, owner) in [
        ("out", Collection::Outgoing, 0),
        ("in", Collection::Incoming, 1),
        ("placements", Collection::Placements, 2),
    ] {
        let p = Page {
            collection,
            owner: Some(id(owner)),
            after: None,
            limit: 50,
        };
        samples(name, |_| assert!(!db.page(&p).unwrap().is_empty()));
    }
    let mut update = |i: usize| {
        let mut record = item(0);
        if let Change::Put {
            expected,
            fields: Fields::Item { title, .. },
            ..
        } = &mut record
        {
            *expected = i as i64 + 1;
            *title = format!("edit {i}");
        }
        db.apply(&[record]).unwrap()
    };
    samples("update", &mut update);
    let ready = Barrier::new(2);
    thread::scope(|s| {
        s.spawn(|| {
            let reader = Store::reader(root).unwrap();
            ready.wait();
            samples("concurrent read", |_| {
                assert!(reader.get(Kind::Item, &id(0)).unwrap().revision >= 101)
            });
        });
        ready.wait();
        samples("concurrent write", |i| update(i + 100));
    });
    assert_eq!(db.get(Kind::Item, &id(0)).unwrap().revision, 201);
    if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
        for row in status
            .lines()
            .filter(|s| s.starts_with("VmRSS:") || s.starts_with("VmHWM:"))
        {
            println!("{row}")
        }
    }
}

#[test]
fn regression() {
    exercise(200, 100, 200)
}

#[test]
#[ignore = "manual release benchmark"]
fn scale() {
    for n in [1000, 10_000, 100_000] {
        exercise(n, 10_000, 50_000)
    }
}

fn navigation(boards: usize, groups: usize, depth: usize) {
    use visual_knowledge_manager::{
        domain::Preferences,
        storage::organization::{Browse, Kind as NodeKind},
    };
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&(1..=100).map(workspace).collect::<Vec<_>>())
        .unwrap();
    insert(&mut db, boards, |i| board(10000 + i));
    let conn = rusqlite::Connection::open(dir.path().join(FILE)).unwrap();
    // Deterministic fixture construction is outside the timed path.
    conn.execute(
        "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<?1)
 INSERT INTO containers SELECT printf('%032x',n+100),printf('%032x',1),
 CASE WHEN n<=?2 OR n%2=0 THEN 'folder' ELSE 'project' END,
 CASE WHEN n>1 AND n<=?2 THEN printf('%032x',n+99) END,'Group '||n,0,1,n,1,1,1 FROM seq",
        [groups, depth],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO containers VALUES(?1,?2,'collection',NULL,'Pinned',0,0,10001,1,1,1)",
        [id(8000), id(1)],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO collection_boards SELECT workspace,?1,id FROM boards",
        [id(8000)],
    )
    .unwrap();
    println!("100 workspaces, {groups} groups, {boards} boards and memberships, {depth} levels");
    let mut q = Browse {
        workspace: Some(id(1)),
        scope: "branches".into(),
        parent: None,
        after: None,
        filter: None,
        sort: None,
        limit: 18,
    };
    samples("branches", |_| assert!(!db.browse(&q).unwrap().is_empty()));
    samples("deep trail", |_| {
        assert_eq!(
            db.trail(&id(1), NodeKind::Folder, &id(100 + depth))
                .unwrap()
                .len(),
            depth + 1
        )
    });
    q.scope = "members".into();
    q.parent = Some(id(8000));
    samples("collection", |_| {
        assert_eq!(db.browse(&q).unwrap().len(), 18)
    });
    q.scope = "children".into();
    q.parent = None;
    for sort in ["manual", "name", "created", "modified"] {
        q.sort = Some(sort.into());
        samples(sort, |_| assert_eq!(db.browse(&q).unwrap().len(), 18));
    }
    q.sort = Some("name".into());
    q.filter = Some("Board 100".into());
    samples("prefix", |_| assert_eq!(db.browse(&q).unwrap().len(), 18));
    let mut p = Preferences::default();
    samples("switch workspace", |i| {
        p.workspace = Some(id(1 + i));
        p = db.save(&p).unwrap();
        assert_eq!(
            db.trail(&id(1 + i), NodeKind::Workspace, &id(1 + i))
                .unwrap()
                .len(),
            1
        );
    });
    p.workspace = Some(id(1));
    samples("open and close", |i| {
        p.board = Some(id(10000 + i % boards));
        p = db.save(&p).unwrap();
        p.board = None;
        p = db.save(&p).unwrap();
    });
    for sql in ["SELECT id FROM boards WHERE workspace='w' AND parent IS NULL ORDER BY position,id LIMIT 18","SELECT id FROM boards WHERE workspace='w' AND title LIKE 'Board 100%' ORDER BY title COLLATE NOCASE,id LIMIT 18","SELECT id FROM containers WHERE workspace='w' AND parent IS NULL ORDER BY position,id LIMIT 18","SELECT board FROM collection_boards WHERE collection='c'"] {
 let plan:String=conn.query_row(&format!("EXPLAIN QUERY PLAN {sql}"),[],|r|r.get(3)).unwrap();
 assert!(plan.starts_with("SEARCH"),"{plan}");
 }
}
#[test]
fn navigation_regression() {
    navigation(120, 30, 8)
}
#[test]
#[ignore = "manual hierarchy benchmark"]
fn hierarchy() {
    navigation(10000, 1000, 48)
}
