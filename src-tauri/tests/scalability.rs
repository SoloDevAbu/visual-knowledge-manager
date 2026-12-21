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
