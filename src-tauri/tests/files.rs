mod common;
use common::{board, id, workspace};
use rusqlite::Connection;
use std::{
    fs,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Instant,
};
use visual_knowledge_manager::{
    error::Error,
    files::*,
    storage::{
        assets::{Badge, Filter},
        canvas::BoardRef,
        edits::{Card, Edit, Gesture},
        Store, FILE,
    },
};

fn setup() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(&dir.path().join("data")).unwrap();
    db.apply(&[workspace(1), board(2), workspace(3)]).unwrap();
    (dir, db)
}
fn load(path: &Path, linked: bool) -> Info {
    ingest(
        &path.parent().unwrap().join("data"),
        &id(1),
        path,
        linked,
        &AtomicBool::new(false),
        |_, _| {},
    )
    .unwrap()
}
fn card(n: usize, file: &Badge) -> Edit {
    Edit {
        copy_of: None,
        vector: None,
        org: None,
        id: id(n),
        item: id(n + 100),
        revision: 0,
        x: 1.,
        y: 2.,
        width: 230.,
        height: 95.,
        z: 1,
        style: 1,
        color: 0,
        cluster: None,
        stationary: false,
        whole_group: None,
        remove: false,
        restore: None,
        item_revision: None,
        card: Some(Card {
            bookmark: None,
            title: format!("File {n}"),
            file: Some(file.clone()),
            text: "".into(),
            revision: 0,
            rich: false,
            document: None,
        }),
    }
}
fn target() -> BoardRef {
    BoardRef {
        workspace: id(1),
        board: id(2),
    }
}
fn group(edits: Vec<Edit>) -> Gesture {
    Gesture {
        token: id(40),
        total: edits.len(),
        edits,
        offset: 0,
    }
}
#[test]
fn managed_dedup_and_references_survive_rollback_delete_and_restart() {
    let (dir, mut db) = setup();
    let f = dir.path().join("test.pdf");
    fs::write(&f, b"%PDF-file").unwrap();
    let info = load(&f, false);
    let a = db.register(&id(1), &info, None).unwrap();
    assert_eq!(a.badge.media, "application/pdf");
    let alias = dir.path().join("second");
    fs::copy(&f, &alias).unwrap();
    assert_eq!(
        db.register(&id(1), &load(&alias, false), None)
            .unwrap()
            .badge
            .id,
        a.badge.id
    );
    assert!(db.file(&id(3), &a.badge.id).is_err());
    let foreign = db
        .register(
            &id(3),
            &ingest(
                &dir.path().join("data"),
                &id(3),
                &f,
                false,
                &AtomicBool::new(false),
                |_, _| {},
            )
            .unwrap(),
            None,
        )
        .unwrap();
    assert!(db
        .edit(
            target(),
            group(vec![card(10, &a.badge), card(11, &foreign.badge)])
        )
        .is_err());
    let root = dir.path().join("data");
    let conn = Connection::open(root.join(FILE)).unwrap();
    let count = |table: &str| {
        conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
            r.get::<_, usize>(0)
        })
        .unwrap()
    };
    assert_eq!(count("asset_refs"), 0);
    assert_eq!(count("items"), 0);
    db.edit(
        target(),
        group(vec![card(10, &a.badge), card(11, &a.badge)]),
    )
    .unwrap();
    assert_eq!(count("asset_refs"), 2);
    assert_eq!(count("placement_keys"), 2);
    for n in [10, 11] {
        let mut edit = card(n, &a.badge);
        edit.remove = true;
        edit.revision = 1;
        edit.card = None;
        db.edit(target(), group(vec![edit])).unwrap();
    }
    assert_eq!(count("asset_refs"), 2);
    assert!(!db.file(&id(1), &a.badge.id).unwrap().asset.placed);
    let mut restored = card(10, &a.badge);
    restored.restore = Some(1);
    restored.item_revision = Some(1);
    restored.card = None;
    db.edit(target(), group(vec![restored])).unwrap();
    drop(db);
    let db = Store::open(&root).unwrap();
    let rows = db
        .stack(
            &target(),
            &visual_knowledge_manager::storage::edits::Stack {
                ascending: true,
                limit: None,
                after: None,
                cluster: None,
            },
        )
        .unwrap();
    assert_eq!(
        rows[0].card.as_ref().unwrap().file.as_ref().unwrap().id,
        a.badge.id
    );
    fs::remove_file(&f).unwrap();
    let source = db.file(&id(1), &a.badge.id).unwrap();
    assert!(source.asset.placed);
    assert_eq!(
        fs::read(verify(&root, &id(1), &source, &AtomicBool::new(false)).unwrap()).unwrap(),
        b"%PDF-file"
    );
    assert_eq!(
        db.library(&id(1), Filter::default()).unwrap().usage,
        Some(9)
    );
}
#[test]
fn linked_missing_changed_relink_and_convert_keep_identity() {
    let (dir, mut db) = setup();
    let f = dir.path().join("α.txt");
    fs::write(&f, "old").unwrap();
    let a = db.register(&id(1), &load(&f, true), None).unwrap();
    let key = &a.badge.id;
    db.edit(target(), group(vec![card(5, &a.badge)])).unwrap();
    let root = dir.path().join("data");
    let check = |db: &Store| {
        verify(
            &root,
            &id(1),
            &db.file(&id(1), key).unwrap(),
            &AtomicBool::new(false),
        )
    };
    assert!(check(&db).is_ok());
    let replacement = f.with_extension("md");
    fs::rename(&f, &replacement).unwrap();
    assert_eq!(check(&db), Err(Error::Missing));
    db.availability(&id(1), key, 1, "missing").unwrap();
    assert_eq!(
        db.library(
            &id(1),
            Filter {
                state: "missing".into(),
                ..Default::default()
            }
        )
        .unwrap()
        .rows
        .len(),
        1
    );
    let other = load(&replacement, true);
    let b = db.register(&id(1), &other, Some((key, 1))).unwrap();
    assert!(b.placed);
    assert_eq!(
        db.register(&id(1), &other, Some((key, 1))).unwrap_err(),
        Error::Conflict
    );
    fs::write(&replacement, "new").unwrap();
    assert_eq!(check(&db), Err(Error::Damaged));
    fs::write(&replacement, "old").unwrap();
    let c = db
        .register(&id(1), &load(&replacement, false), Some((key, 2)))
        .unwrap();
    assert!(!c.badge.linked);
    assert_eq!(&c.badge.id, key);
    assert_eq!(fs::read(&replacement).unwrap(), b"old");
    fs::remove_file(&replacement).unwrap();
    assert!(check(&db).is_ok());
}
#[test]
fn concurrent_publish_rollback_orphan_cleanup_and_cancellation() {
    let (dir, db) = setup();
    drop(db);
    let root = dir.path().join("data");
    let f = dir.path().join("data.bin");
    fs::write(&f, vec![0u8; 256 * 1024]).unwrap();
    let stop = AtomicBool::new(true);
    assert!(matches!(
        ingest(&root, &id(1), &f, false, &stop, |_, _| {}),
        Err(Error::Cancelled)
    ));
    let info = load(&f, false); // Simulate interruption after publication, before SQLite registration.
    let orphan = root.join("incoming/part-abandoned");
    fs::write(&orphan, b"incomplete").unwrap();
    let busy = root.join("incoming/part-busy");
    let lock = fs::File::create(&busy).unwrap();
    lock.lock().unwrap();
    reconcile(&root, |_, _| panic!("no pending registration")).unwrap();
    assert!(!orphan.exists());
    assert!(busy.exists());
    drop(lock);
    std::thread::scope(|s| {
        let run = || {
            let a = load(&f, false);
            let mut db = Store::open(&root).unwrap();
            db.register(&id(1), &a, None).unwrap().badge.id
        };
        let x = s.spawn(run);
        let y = s.spawn(run);
        assert_eq!(x.join().unwrap(), y.join().unwrap());
    });
    let dir = root.join("objects").join(id(1));
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    fs::write(dir.join(info.hash), "damaged").unwrap();
    assert!(matches!(
        ingest(&root, &id(1), &f, false, &AtomicBool::new(false), |_, _| {}),
        Err(Error::Damaged)
    ));
    assert_eq!(fs::read_dir(root.join("incoming")).unwrap().count(), 1);
}
#[test]
fn unsafe_paths_and_invalid_images_are_never_decoded_as_documents() {
    let (dir, mut db) = setup();
    let root = dir.path().join("data");
    let bad =
        |p: &Path| ingest(&root, &id(1), p, false, &AtomicBool::new(false), |_, _| {}).is_err();
    let f = dir.path().join("script.png");
    fs::write(&f, b"\x89PNG\r\n\x1a\n<script>").unwrap();
    assert!(bad(&dir.path().join("data/../script.png")));
    assert!(bad(dir.path()));
    assert!(bad(&root.join(FILE)));
    #[cfg(unix)]
    {
        let alias = dir.path().join("link");
        std::os::unix::fs::symlink(&f, &alias).unwrap();
        assert!(bad(&alias));
    }
    let a = db.register(&id(1), &load(&f, false), None).unwrap();
    assert!(thumbnail(&root, &id(1), &db.file(&id(1), &a.badge.id).unwrap()).is_err());
    image::RgbaImage::new(5, 3).save(&f).unwrap();
    let b = db.register(&id(1), &load(&f, false), None).unwrap();
    let source = db.file(&id(1), &b.badge.id).unwrap();
    let first = thumbnail(&root, &id(1), &source).unwrap();
    assert_eq!(first.len(), PIXELS);
    let slot = root.join("thumbs").join(&source.asset.hash[..2]);
    let mut bytes = fs::read(&slot).unwrap();
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(&slot, bytes).unwrap();
    assert_eq!(thumbnail(&root, &id(1), &source).unwrap(), first);
    fs::write(&slot, b"corrupt").unwrap();
    assert_eq!(thumbnail(&root, &id(1), &source).unwrap(), first);
    assert_eq!(fs::read_dir(root.join("thumbs")).unwrap().count(), 1);
}
#[test]
fn upgrade_v7_preserves_legacy_assets_and_creates_backup() {
    let dir = tempfile::tempdir().unwrap();
    let db = Connection::open(dir.path().join(FILE)).unwrap();
    db.execute_batch("CREATE TABLE preferences(key TEXT PRIMARY KEY,value TEXT NOT NULL);")
        .unwrap();
    for sql in [
        include_str!("../src/storage/002.sql"),
        include_str!("../src/storage/003.sql"),
        include_str!("../src/storage/004.sql"),
        include_str!("../src/storage/005.sql"),
        include_str!("../src/storage/006.sql"),
        include_str!("../src/storage/007.sql"),
    ] {
        db.execute_batch(sql).unwrap();
    }
    db.execute_batch("PRAGMA user_version=7;INSERT INTO workspaces(id,title,created_at,updated_at,revision)VALUES(printf('%032x',1),'one',1,1,1);INSERT INTO assets VALUES(printf('%032x',3),printf('%032x',1),'legacy',9,'text/plain',1,1,1);").unwrap();
    drop(db);
    let db = Store::open(dir.path()).unwrap();
    assert!(db
        .get(visual_knowledge_manager::domain::Kind::Asset, &id(3))
        .is_ok());
    assert!(db.file(&id(1), &id(3)).is_err());
    assert!(dir
        .path()
        .read_dir()
        .unwrap()
        .flatten()
        .any(|p| p.file_name().to_string_lossy().contains(".v7.backup")));
}
#[test]
fn pages_are_stable_with_equal_values_and_literal_wildcards() {
    let (_dir, mut db) = setup();
    for i in 0..100 {
        let info = Info {
            name: format!("file%{i:03}"),
            hash: format!("{i:064x}"),
            media: "image/png".into(),
            bytes: 1,
            path: None,
        };
        db.register(&id(1), &info, None).unwrap();
    }
    for sort in ["name", "size", "date"] {
        let mut q = Filter {
            sort: sort.into(),
            prefix: "file%".into(),
            kind: "image".into(),
            ..Default::default()
        };
        let mut ids = std::collections::HashSet::new();
        loop {
            let rows = db.library(&id(1), q.clone()).unwrap().rows;
            for a in &rows {
                assert!(ids.insert(a.badge.id.clone()))
            }
            if rows.len() < 48 {
                break;
            }
            let a = &rows[47];
            q.after = Some((
                match sort {
                    "name" => a.name.clone(),
                    "size" => a.badge.bytes.to_string(),
                    _ => a.created.to_string(),
                },
                a.badge.id.clone(),
            ))
        }
        assert_eq!(ids.len(), 100)
    }
}
#[test]
fn mid_stream_abort_and_failed_registration_leave_no_partial_records() {
    let (dir, mut db) = setup();
    let root = dir.path().join("data");
    let file = dir.path().join("test");
    fs::write(&file, vec![42; 512 * 1024]).unwrap();
    let cancelled = AtomicBool::new(false);
    assert!(matches!(
        ingest(&root, &id(1), &file, false, &cancelled, |_, _| cancelled
            .store(true, Ordering::Release)),
        Err(Error::Cancelled)
    ));
    assert_eq!(fs::read_dir(root.join("incoming")).unwrap().count(), 0);
    db.apply(&[
        common::item(201),
        common::item(202),
        common::edge(203, 201, 202),
        common::placement(204, 2, 201),
    ])
    .unwrap();
    let conn = Connection::open(root.join(FILE)).unwrap();
    conn.execute_batch("CREATE TRIGGER simulate_failure BEFORE INSERT ON file_assets BEGIN SELECT RAISE(ABORT,'full'); END;").unwrap();
    assert!(db.register(&id(1), &load(&file, false), None).is_err());
    assert_eq!(
        db.library(&id(1), Filter::default()).unwrap().usage,
        Some(0)
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM assets", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}
fn rss() -> String {
    fs::read_to_string("/proc/self/status")
        .unwrap_or_default()
        .lines()
        .filter(|s| s.starts_with("VmRSS") || s.starts_with("VmHWM"))
        .collect::<Vec<_>>()
        .join(",")
}
#[test]
#[ignore = "manual generated file and library benchmark"]
fn file_scale() {
    let (dir, mut db) = setup();
    let root = dir.path().join("data");
    let file = dir.path().join("large");
    fs::File::create(&file)
        .unwrap()
        .set_len(64 * 1024 * 1024)
        .unwrap();
    let stop = AtomicBool::new(false);
    let t = Instant::now();
    println!("before {}", rss());
    let first = load(&file, false);
    db.register(&id(1), &first, None).unwrap();
    println!("64 MiB {:?} {}", t.elapsed(), rss());
    let t = Instant::now();
    let again = load(&file, false);
    db.register(&id(1), &again, None).unwrap();
    println!("duplicate {:?}", t.elapsed());
    let t = Instant::now();
    std::thread::scope(|s| {
        let jobs: Vec<_> = (0..2).map(|_| s.spawn(|| load(&file, false))).collect();
        let mut queries = vec![];
        while jobs.iter().any(|j| !j.is_finished()) {
            let start = Instant::now();
            db.library(&id(1), Filter::default()).unwrap();
            queries.push(start.elapsed().as_micros());
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        for job in jobs {
            db.register(&id(1), &job.join().unwrap(), None).unwrap();
        }
        queries.sort();
        println!(
            "two simultaneous {:?}, concurrent library p95 us {:?} {}",
            t.elapsed(),
            queries.get(queries.len() * 95 / 100),
            rss()
        );
    });
    let t = Instant::now();
    assert!(matches!(
        ingest(&root, &id(1), &file, false, &stop, |_, _| stop
            .store(true, Ordering::Release)),
        Err(Error::Cancelled)
    ));
    assert_eq!(fs::read_dir(root.join("incoming")).unwrap().count(), 0);
    println!("cancel + cleanup {:?}", t.elapsed());
    for count in [100, 1000] {
        let start = Instant::now();
        for i in 0..count {
            let path = dir.path().join(format!("batch-{count}-{i}"));
            fs::write(&path, format!("{count}/{i}{}", "x".repeat(4096))).unwrap();
            db.register(&id(1), &load(&path, false), None).unwrap();
        }
        println!("{count} files {:?} {}", start.elapsed(), rss());
    }
    let mut conn = Connection::open(root.join(FILE)).unwrap();
    for count in [10000usize, 100000] {
        let tx = conn.transaction().unwrap();
        let existing = tx
            .query_row("SELECT count(*) FROM file_assets", [], |r| {
                r.get::<_, usize>(0)
            })
            .unwrap();
        for i in existing..count {
            let key = id(300000 + i);
            tx.prepare_cached("INSERT INTO assets VALUES(?1,?2,?1,?3,'text/plain',?3,1,1)")
                .unwrap()
                .execute(rusqlite::params![key, id(1), i])
                .unwrap();
            tx.prepare_cached("INSERT INTO file_assets VALUES(?1,?2,?3,?4,'unused','available')")
                .unwrap()
                .execute(rusqlite::params![
                    key,
                    id(1),
                    format!("test-{i}"),
                    format!("{i:064x}")
                ])
                .unwrap();
        }
        tx.commit().unwrap();
        for sort in ["name", "date", "size"] {
            let mut samples = vec![];
            let mut filter = Filter {
                sort: sort.into(),
                ..Default::default()
            };
            for _ in 0..80 {
                let start = Instant::now();
                let page = db.library(&id(1), filter.clone()).unwrap();
                samples.push(start.elapsed().as_micros());
                let a = &page.rows[47];
                filter.after = Some((
                    match sort {
                        "name" => a.name.clone(),
                        "size" => a.badge.bytes.to_string(),
                        _ => a.created.to_string(),
                    },
                    a.badge.id.clone(),
                ))
            }
            samples.sort();
            println!(
                "{count} {sort} page us p50/p95 {}/{} {}",
                samples[39],
                samples[75],
                rss()
            );
        }
    }
}

#[test]
fn crash_after_publish_adopts_verified_bytes_without_placing_cards() {
    let (dir, mut db) = setup();
    let root = dir.path().join("data");
    let path = dir.path().join("specs");
    fs::write(&path, b"original").unwrap();
    let (info, marker) = prepare(
        &root,
        &id(1),
        &path,
        false,
        &AtomicBool::new(false),
        |_, _| {},
    )
    .unwrap();
    reconcile(&root, |_, _| panic!("still live")).unwrap();
    drop(marker.unwrap().keep().unwrap());
    fs::remove_file(path).unwrap();
    reconcile(&root, |w, data| {
        assert_eq!(info.hash, data.hash);
        db.register(&w, &data, None).map(|_| ())
    })
    .unwrap();
    let page = db.library(&id(1), Filter::default()).unwrap();
    assert_eq!(page.rows.len(), 1);
    assert!(!page.rows[0].placed);
    reconcile(&root, |_, _| panic!("already recovered")).unwrap();
}

#[test]
fn preview_identity_bounds_replacement_and_revocation() {
    let (dir, mut db) = setup();
    let root = dir.path().join("data");
    let path = dir.path().join("draft.txt");
    fs::write(&path, b"lighthouse").unwrap();
    let a = db.register(&id(1), &load(&path, true), None).unwrap();
    let key = &a.badge.id;
    let s = db.file(&id(1), key).unwrap();
    let stop = AtomicBool::new(false);
    assert!(db.current_file(&id(3), key, 1).is_err());
    let mut reader = preview::Stream::verified(&root, &id(1), &s, &stop).unwrap();
    assert_eq!(reader.read(1, 4, false, &stop).unwrap(), b"ight");
    assert!(reader.read(0, 524289, false, &stop).is_err());
    assert!(reader.read(u64::MAX, 2, false, &stop).is_err());
    stop.store(true, Ordering::Release);
    assert!(matches!(
        reader.read(0, 1, false, &stop),
        Err(Error::Cancelled)
    ));
    stop.store(false, Ordering::Release);
    fs::rename(&path, dir.path().join("moved")).unwrap();
    assert!(reader.read(0, 1, false, &stop).is_err());
    fs::write(&path, b"lighthouse").unwrap();
    assert!(reader.read(0, 1, false, &stop).is_err());
    fs::write(&path, b"other data").unwrap();
    assert!(preview::Stream::verified(&root, &id(1), &s, &stop).is_err());
    db.register(&id(1), &load(&path, true), Some((key, 1)))
        .unwrap();
    assert!(db.current_file(&id(1), key, 1).is_err());
}

#[test]
fn preview_images_and_order() {
    let (dir, mut db) = setup();
    let stop = AtomicBool::new(false);
    let mut images = Vec::new();
    for ext in ["jpg", "png", "webp", "bmp", "gif"] {
        let path = dir.path().join(format!("test.{ext}"));
        image::RgbImage::new(12, 9).save(&path).unwrap();
        let a = db.register(&id(1), &load(&path, false), None).unwrap();
        let s = db.file(&id(1), &a.badge.id).unwrap();
        let mut stream =
            preview::Stream::verified(&dir.path().join("data"), &id(1), &s, &stop).unwrap();
        assert!(!stream.playable());
        assert_eq!(stream.read(0, 432, true, &stop).unwrap().len(), 432);
        assert!(stream.read(1, 432, true, &stop).is_err());
        assert!(stream.image.is_some());
        assert!(stream.read(0, 1, true, &stop).is_err());
        images.push(a);
    }
    images.sort_by_key(|a| (a.created, a.badge.id.clone()));
    let [prev, next] = db.adjacent(&id(1), &images[2]).unwrap();
    assert_eq!(prev.unwrap().badge.id, images[3].badge.id);
    assert_eq!(next.unwrap().badge.id, images[1].badge.id);
}

#[test]
#[ignore = "manual high-resolution image and concurrent import benchmark"]
fn preview_scale() {
    let (dir, mut db) = setup();
    let root = dir.path().join("data");
    let image_path = dir.path().join("wide.jpg");
    image::RgbImage::from_fn(6000, 3500, |x, y| {
        image::Rgb([(x >> 4) as u8, (y >> 4) as u8, 180])
    })
    .save(&image_path)
    .unwrap();
    let asset = db
        .register(&id(1), &load(&image_path, false), None)
        .unwrap();
    let source = db.file(&id(1), &asset.badge.id).unwrap();
    let stop = AtomicBool::new(false);
    let large = dir.path().join("import");
    fs::File::create(&large)
        .unwrap()
        .set_len(128 << 20)
        .unwrap();
    println!("before preview {}", rss());
    for pass in 0..3 {
        std::thread::scope(|scope| {
            let importer = (pass == 1).then(|| scope.spawn(|| load(&large, false)));
            let t = Instant::now();
            let mut reader = preview::Stream::verified(&root, &id(1), &source, &stop).unwrap();
            let opened = t.elapsed();
            let stripe = reader.read(0, 524288, true, &stop).unwrap();
            println!(
                "6000x3500 pass {pass} concurrent={} open {:?} first stripe {:?} {}",
                importer.is_some(),
                opened,
                t.elapsed(),
                rss()
            );
            assert_eq!(stripe.len(), 524288);
            if let Some(job) = importer {
                db.register(&id(1), &job.join().unwrap(), None).unwrap();
            }
        });
        println!("closed {}", rss());
    }
}
