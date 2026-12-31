use std::{fs, sync::atomic::AtomicBool, time::Instant};
use visual_knowledge_manager::{
    error::Error,
    exchange::{Folder, Format, Output, Publication, Sources},
};

#[test]
fn decode_odd_width_and_rows_split_across_binary_requests() {
    let home = tempfile::tempdir().unwrap();
    let dst = tempfile::tempdir().unwrap();
    for (fmt, name) in [(Format::Png, "Plan.png"), (Format::Jpeg, "Plan.jpg")] {
        let path = dst.path().join(name);
        let dest = Publication::new(home.path(), path.clone(), fmt.extensions()).unwrap();
        let mut encoder = Output::new(dest, fmt, 27, 53, 98).unwrap();
        let raw = (0..53)
            .flat_map(|y| {
                if y < 24 {
                    [255, 0, 0, 255]
                } else {
                    [0, 0, 255, 128]
                }
                .repeat(27)
            })
            .collect::<Vec<_>>();
        for chunk in raw.chunks(71) {
            encoder.push(chunk).unwrap();
        }
        assert!(!path.exists());
        encoder.finish(&AtomicBool::new(false)).unwrap();
        let decoded = image::open(path).unwrap().to_rgba8();
        assert_eq!(decoded.dimensions(), (27, 53));
        assert!(decoded[(0, 0)][0] > 245);
        assert!(decoded[(26, 52)][2] > 245);
        if matches!(fmt, Format::Png) {
            assert_eq!(decoded.as_raw(), &raw)
        }
    }
}
#[test]
fn failed_partial_and_cancelled_outputs_leave_originals() {
    let home = tempfile::tempdir().unwrap();
    let dst = tempfile::tempdir().unwrap();
    let path = dst.path().join("existing.png");
    let new = || Publication::new(home.path(), path.clone(), &["png"]);
    for (n, cancel) in [(4, false), (16, true)] {
        let mut enc = Output::new(new().unwrap(), Format::Png, 2, 2, 95).unwrap();
        enc.push(&[0; 16][..n]).unwrap();
        assert!(enc.finish(&AtomicBool::new(cancel)).is_err());
        assert_eq!(dst.path().read_dir().unwrap().count(), 0);
    }
    assert!(Output::new(new().unwrap(), Format::Jpeg, 20_000, 20_000, 90).is_err());
    let original = new().unwrap();
    fs::write(&path, "original").unwrap();
    assert!(original.publish(&AtomicBool::new(false)).is_err());
    assert!(matches!(new(), Err(Error::Conflict)));
    assert_eq!(fs::read(path).unwrap(), b"original");
    assert!(Publication::new(home.path(), home.path().join("original.png"), &["png"]).is_err());
}
#[test]
fn staged_directory_is_all_or_nothing() {
    let home = tempfile::tempdir().unwrap();
    let dst = tempfile::tempdir().unwrap();
    let create = || Folder::new(home.path(), dst.path()).unwrap();
    let mut folder = create();
    for bad in [
        "../evil.md",
        "/etc/test.txt",
        "dir\\name.md",
        "LPT1.html",
        "c:another.md",
        "script.exe",
        "file\u{202e}.md",
    ] {
        assert!(folder.begin(bad, 0).is_err());
    }
    folder.begin("雪.md", 6).unwrap();
    folder.push(b"abc").unwrap();
    assert!(folder.publish(&AtomicBool::new(false)).is_err());
    assert_eq!(dst.path().read_dir().unwrap().count(), 0);
    let mut folder = create();
    folder.begin("雪.md", 6).unwrap();
    folder.push(b"abc").unwrap();
    folder.push(b"def").unwrap();
    assert!(folder.begin("雪.md", 3).is_err());
    folder.publish(&AtomicBool::new(false)).unwrap();
    let p = dst
        .path()
        .read_dir()
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(fs::read(p.join("雪.md")).unwrap(), b"abcdef")
}
#[test]
fn source_inventory_is_bounded_relative_and_revalidated() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let sub = source.path().join("Topic");
    fs::create_dir(&sub).unwrap();
    fs::write(sub.join("Leaf.md"), "café").unwrap();
    fs::write(sub.join("TooBig.txt"), vec![1; 500 * 1024]).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(home.path(), source.path().join("junction")).unwrap();
    let scan = |cancel| {
        Sources::scan(
            home.path(),
            vec![source.path().to_owned()],
            true,
            &AtomicBool::new(cancel),
        )
    };
    assert!(matches!(scan(true), Err(Error::Cancelled)));
    let entries = scan(false).unwrap();
    assert_eq!(entries.summary()["count"], 2);
    assert_eq!(entries.list(0)[0]["path"], "Topic/Leaf.md");
    assert_eq!(entries.read(home.path(), 0).unwrap(), "café".as_bytes());
    assert!(entries.read(home.path(), 1).is_err());
    assert!(entries.read(home.path(), 2).is_err());
    fs::write(sub.join("Leaf.md"), "modified").unwrap();
    assert_eq!(entries.read(home.path(), 0), Err(Error::Conflict));
}

#[test]
#[ignore = "manual 32 MP encoding throughput and cancellation"]
fn raster_scale() {
    let home = tempfile::tempdir().unwrap();
    let dst = tempfile::tempdir().unwrap();
    let stop = AtomicBool::new(false);
    let pixels: Vec<_> = (0..8192 * 6)
        .flat_map(|i| {
            if i % 90 < 3 {
                [25, 87, 137, 255]
            } else {
                [248, 250, 246, 255]
            }
        })
        .collect();
    for (name, format) in [("a.jpg", Format::Jpeg), ("a.png", Format::Png)] {
        let path = dst.path().join(name);
        let start = Instant::now();
        let dest = Publication::new(home.path(), path.clone(), format.extensions()).unwrap();
        let mut enc = Output::new(dest, format, 8192, 4092, 90).unwrap();
        let mut samples = Vec::new();
        for _ in 0..682 {
            let t = Instant::now();
            enc.push(&pixels).unwrap();
            samples.push(t.elapsed())
        }
        samples.sort_unstable();
        enc.finish(&stop).unwrap();
        println!(
            "{name} total {:?}, chunk p50 {:?} p95 {:?}, bytes {}",
            start.elapsed(),
            samples[341],
            samples[647],
            path.metadata().unwrap().len()
        );
    }
    let path = dst.path().join("abort.png");
    let dest = Publication::new(home.path(), path.clone(), &["png"]).unwrap();
    let mut enc = Output::new(dest, Format::Png, 8192, 4092, 90).unwrap();
    for _ in 0..100 {
        enc.push(&pixels).unwrap();
    }
    let now = Instant::now();
    assert_eq!(enc.finish(&AtomicBool::new(true)), Err(Error::Cancelled));
    println!("partial cleanup {:?}", now.elapsed());
    assert!(!path.exists());
}
