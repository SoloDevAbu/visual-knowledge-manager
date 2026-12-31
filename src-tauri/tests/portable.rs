mod common;
use common::*;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Seek, Write},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Instant,
};
use visual_knowledge_manager::{
    error::Error,
    files, search,
    storage::{bookmarks::Form, portable, Store},
};
fn stop() -> AtomicBool {
    AtomicBool::new(false)
}
fn quiet(_: u64, _: u64) {}
fn fixture() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[
        workspace(1),
        workspace(100),
        board(2),
        board(3),
        item(4),
        item(5),
        placement(6, 2, 4),
        placement(7, 2, 5),
        placement(8, 3, 4),
        edge(9, 4, 5),
    ])
    .unwrap();
    (dir, db)
}
fn pack(root: &Path, board: Option<usize>, embed: bool) -> (File, String) {
    let mut db = Store::reader(root).unwrap();
    let mut file = tempfile::tempfile().unwrap();
    let result = portable::export(
        &mut db,
        root,
        &id(1),
        board.map(id).as_deref(),
        embed,
        &mut file,
        &stop(),
        &quiet,
    )
    .unwrap();
    let summary = portable::inspect(&mut file, &stop()).unwrap();
    assert_eq!(summary, result);
    (file, summary["checksum"].as_str().unwrap().into())
}
fn load(db: &mut Store, root: &Path, mut p: (File, String)) -> String {
    let summary = portable::import(db, root, &mut p.0, &p.1, &stop(), &quiet).unwrap();
    let w = summary["workspace"].as_str().unwrap();
    assert_ne!(w, id(1));
    w.to_string()
}
fn count(db: &Connection, w: &str, sql: &str) -> i64 {
    db.query_row(sql, [w], |r| r.get(0)).unwrap()
}
#[test]
fn remap_and_reopen() {
    let (dir, mut db) = fixture();
    let root = dir.path();
    let conn = db.search_connection();
    conn.execute(
        "UPDATE placements SET style=2,width=128,height=96 WHERE item=?",
        [id(4)],
    )
    .unwrap();
    conn.execute("UPDATE items SET content='[[Rain 🌧]]' WHERE id=?", [id(4)])
        .unwrap();
    let doc = json!({"type":"doc","content":[{"type":"paragraph","attrs":{"align":"left"},"content":[{"type":"reference","attrs":{"item":id(5),"label":"Rain 🌧"}}]}]});
    conn.execute(
        "INSERT INTO note_documents VALUES(?,3,?,'[[Rain 🌧]]')",
        params![id(4), doc.to_string()],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO connectors(id,board,edge,a,b,style,revision) VALUES(?,?,?,?,?,?,1)",
        params![
            id(10),
            id(2),
            id(9),
            id(6),
            id(7),
            json!({"label":"A","both":false,"dash":0,"color":0,"width":2,"route":1}).to_string()
        ],
    )
    .unwrap();
    let w = id(1);
    for (n, kind, parent) in [
        (11, "project", None),
        (12, "folder", Some(id(11))),
        (13, "collection", None),
    ] {
        conn.execute(
            "INSERT INTO containers VALUES(?,?,?,?,?,0,0,1,1,1,1)",
            params![id(n), w, kind, parent, kind],
        )
        .unwrap();
    }
    conn.execute("UPDATE boards SET parent=? WHERE id=?", [id(12), id(2)])
        .unwrap();
    conn.execute(
        "INSERT INTO collection_boards VALUES(?,?,?)",
        [&w, &id(13), &id(2)],
    )
    .unwrap();
    let frame = json!({"org":{"kind":"frame","rank":2}});
    let stroke = json!({"org":{"path":[id(14)]},"vector":{"kind":"pen","width":3,"opacity":80,"dash":0,"angle":30,"color":"#164bd2","fill":"none","points":[0,54,123,4095,2100,3960]}});
    conn.execute("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision,style,cluster,art) VALUES(?1,?2,?3,?4,-10,-10,300,100,0,1,1,1,1,?1,?5)",params![id(14),w,id(2),id(5),frame.to_string()]).unwrap();
    conn.execute(
        "UPDATE placements SET style=1,cluster=?,art=? WHERE id=?",
        params![id(14), stroke.to_string(), id(7)],
    )
    .unwrap();
    for op in [
        json!({"op":"tag","id":id(15),"name":"天气","color":null}),
        json!({"op":"assign","items":[{"scope":"item","id":id(4)}],"tag":id(15),"remove":false}),
        json!({"op":"field","item":{"scope":"item","id":id(4)},"name":"depth","kind":"number","value":"42"}),
        json!({"op":"save","id":id(16),"smart":true,"name":"Weather","query":{"text":"","any":false,"board":id(2),"rules":[{"field":"tag","value":id(15)}]}}),
    ] {
        search::change(conn, &w, serde_json::from_value(op).unwrap()).unwrap()
    }
    db.save_bookmark(
        &w,
        &id(17),
        0,
        Form {
            url: "https://example.org/#abc".into(),
            title: "保留".into(),
            description: "Manual override".into(),
            favorite: true,
            independent: false,
        },
    )
    .unwrap();
    let all = load(&mut db, root, pack(root, None, true));
    let one = load(&mut db, root, pack(root, Some(2), true));
    assert_ne!(all, one);
    drop(db);
    let mut db = Store::open(root).unwrap();
    for (target, boards, bookmarks) in [(&all, 2, 1), (&one, 1, 0)] {
        let c = db.search_connection();
        for (sql,n) in [
 ("SELECT count(*) FROM boards WHERE workspace=?",boards),
 ("SELECT count(*) FROM containers WHERE workspace=?",3),
 ("SELECT count(*) FROM collection_boards WHERE workspace=?",1),
 ("SELECT count(*) FROM mentions m JOIN items i ON m.target=i.id WHERE m.workspace=? AND i.workspace=m.workspace",1),
 ("SELECT count(*) FROM placements p JOIN note_documents d ON p.item=d.item WHERE workspace=?",boards),
 ("SELECT count(*) FROM connectors c JOIN boards b ON c.board=b.id JOIN wire_bounds w ON w.seq=c.seq WHERE b.workspace=?",1),
 ("SELECT count(*) FROM placements p JOIN placements f ON json_extract(p.art,'$.org.path[0]')=f.id WHERE p.workspace=? AND f.id=p.cluster AND json_extract(p.art,'$.vector.angle')=30",1),
 ("SELECT count(*) FROM bookmarks WHERE workspace=? AND custom_title='保留' AND custom_description='Manual override' AND favorite=1",bookmarks),
 ("SELECT count(*) FROM search_saved WHERE w=?",bookmarks),
 ("SELECT count(*) FROM search_fields WHERE w=? AND value='42'",1),
 ("SELECT count(*) FROM search_links WHERE w=?",1)
 ]{assert_eq!(count(c,target,sql),n,"{sql}")}
        let q = search::Query {
            text: "rain".into(),
            ..Default::default()
        };
        assert_eq!(
            search::search(c, Some(target), &q, 0, Default::default()).unwrap()["count"],
            1
        );
    }
    let data = search::catalog(db.search_connection(), &all, 0).unwrap();
    let query = &data["saved"][0]["query"];
    assert_eq!(query["rules"][0]["value"], data["tags"][0]["id"]);
    assert_ne!(query["board"], id(2));
    db.diagnostics(Default::default()).unwrap();
}
#[test]
fn managed_and_linked_assets_transfer_once_without_source_paths() {
    let (dir, mut db) = fixture();
    let root = dir.path();
    let private = tempfile::tempdir().unwrap();
    let p = private.path().join("ice.pdf");
    let bytes = b"%PDF-1.7\nprivate binary contents\n";
    fs::write(&p, bytes).unwrap();
    for (i, linked) in [false, true].into_iter().enumerate() {
        let info = files::ingest(root, &id(1), &p, linked, &stop(), quiet).unwrap();
        let asset = db.register(&id(1), &info, None).unwrap();
        let mark = json!({"stamp":11,"rect":{"x":50.0,"y":50.0,"width":120.0,"height":80.0},"vector":{"kind":"pen","width":4,"color":"#112233","fill":"none","opacity":90,"angle":0,"dash":0,"points":[25,66,2048,4095,70,3000]},"text":""});
        db.annotations(&id(1),serde_json::from_value(json!({"asset":asset.badge.id,"hash":asset.hash,"revision":1,"page":2,"action":{"op":"write","id":id(88+i),"expected":0,"mark":mark}})).unwrap()).unwrap();
        let c = db.search_connection();
        c.execute(
            "INSERT INTO asset_refs VALUES(?,?,?,?,1,1,1)",
            params![id(90 + i), id(1), id(4 + i), asset.badge.id],
        )
        .unwrap();
        c.execute(
            "INSERT INTO file_cards VALUES(?,?)",
            [id(4 + i), id(90 + i)],
        )
        .unwrap();
    }
    let (mut file, sum) = pack(root, None, true);
    file.rewind().unwrap();
    let mut encoded = Vec::new();
    file.read_to_end(&mut encoded).unwrap();
    assert_eq!(
        encoded.windows(bytes.len()).filter(|v| *v == bytes).count(),
        1
    );
    assert!(!String::from_utf8_lossy(&encoded).contains(private.path().to_str().unwrap()));
    // A forged outer checksum must not hide damaged attachment bytes.
    let footer = encoded.len() - 32;
    encoded[footer - 1] ^= 1;
    let digest = Sha256::digest(&encoded[..footer]);
    encoded[footer..].copy_from_slice(&digest);
    let mut tampered = tempfile::tempfile().unwrap();
    tampered.write_all(&encoded).unwrap();
    assert_eq!(
        portable::inspect(&mut tampered, &stop()),
        Err(Error::Damaged)
    );
    fs::remove_file(&p).unwrap();
    assert!(portable::export(
        &mut db,
        root,
        &id(1),
        None,
        true,
        &mut tempfile::tempfile().unwrap(),
        &stop(),
        &quiet
    )
    .is_err());
    let linked = load(&mut db, root, pack(root, None, false));
    let managed = load(&mut db, root, (file, sum));
    for (w, n) in [(&managed, 0), (&linked, 1)] {
        let c = db.search_connection();
        assert_eq!(count(c,w,"SELECT count(*) FROM file_assets WHERE workspace=? AND source='' AND status='missing'"),n);
        assert_eq!(count(c,w,"SELECT count(*) FROM annotation_pages p JOIN annotation_marks m ON p.number=m.layer WHERE p.workspace=? AND p.page=2"),2);
        assert_eq!(count(c,w,"SELECT count(*) FROM file_cards c JOIN asset_refs r ON c.ref=r.id WHERE r.workspace=?"),2);
        assert_eq!(
            count(c, w, "SELECT bytes FROM file_totals WHERE workspace=?"),
            bytes.len() as i64
        );
        let objects = fs::read_dir(root.join("objects").join(w))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(objects.len(), 1);
        assert_eq!(fs::read(objects[0].path()).unwrap(), bytes);
    }
}

#[test]
fn workspace_transfers_inbox_and_chunked_templates_without_changing_capture_destination() {
    use visual_knowledge_manager::{
        inbox::{save, Capture},
        templates::Command,
    };
    let (dir, mut store) = fixture();
    let root = dir.path();
    let w = id(1);
    store.apply(&[board(11)]).unwrap();
    for (n, kind, body) in [
        (20, "note", "Sea ice".into()),
        (21, "bookmark", "https://example.org/ice".into()),
        (22, "note", "Placeholder".into()),
        (23, "note", "tide ".repeat(12000)),
        (24, "note", "浮氷 ".repeat(4096)),
    ] {
        save(
            &mut store,
            Capture {
                id: id(n),
                workspace: w.clone(),
                board: (n >= 22).then(|| id(11)),
                tags: vec![],
                kind: kind.into(),
                title: format!("Capture {n}"),
                body,
                asset: None,
            },
        )
        .unwrap();
    }
    let files = tempfile::tempdir().unwrap();
    let file = files.path().join("Survey.csv");
    fs::write(&file, "site,temperature\nBay,-2").unwrap();
    let info = files::ingest(root, &w, &file, false, &stop(), quiet).unwrap();
    let asset = store.register(&w, &info, None).unwrap().badge.id;
    save(
        &mut store,
        Capture {
            id: id(25),
            workspace: w.clone(),
            board: Some(id(11)),
            tags: vec![],
            kind: "file".into(),
            title: "Capture 25".into(),
            body: String::new(),
            asset: Some(asset.clone()),
        },
    )
    .unwrap();
    let db = store.search_connection();
    db.execute(
        "UPDATE capture_entries SET state='archived' WHERE item=?",
        [id(21)],
    )
    .unwrap();
    // A reference outside the template must point into the new inbox after applying it.
    let doc = json!({"type":"doc","content":[{"type":"paragraph","attrs":{"align":"left"},"content":[{"type":"reference","attrs":{"item":id(20),"label":"Ice"}}]}]});
    db.execute("UPDATE items SET content='[[Ice]]' WHERE id=?", [id(22)])
        .unwrap();
    db.execute(
        "UPDATE note_documents SET document=?,plain_text='[[Ice]]' WHERE item=?",
        params![doc.to_string(), id(22)],
    )
    .unwrap();
    let save = json!({"op":"save","name":"Field kit","board":id(11)});
    let old = Command::parse(&w, &save.to_string())
        .unwrap()
        .run(db, &w)
        .unwrap();
    assert!(
        count(
            db,
            &w,
            "SELECT length(body) FROM board_templates WHERE workspace=?"
        ) > 131072
    );

    let mut package = pack(root, None, false);
    let summary = portable::inspect(&mut package.0, &stop()).unwrap();
    assert_eq!(summary["captures"], 6);
    assert_eq!(summary["templates"], 1);
    let target = load(&mut store, root, package);
    let board_only = load(&mut store, root, pack(root, Some(11), false));
    drop(store);
    let mut store = Store::open(root).unwrap();
    let db = store.search_connection();
    for table in ["board_templates", "capture_entries"] {
        assert_eq!(
            count(
                db,
                &board_only,
                &format!("SELECT count(*) FROM {table} WHERE workspace=?")
            ),
            0
        );
    }
    assert_eq!(
        count(
            db,
            &w,
            "SELECT count(*) FROM capture_destination WHERE workspace=?"
        ),
        1
    );
    assert_eq!(count(db,&target,"SELECT count(*) FROM capture_entries c
        JOIN items i ON i.id=c.item AND i.workspace=c.workspace
        JOIN items prior ON prior.title=i.title AND prior.workspace!=i.workspace
        JOIN capture_entries original ON original.item=prior.id
        WHERE c.workspace=? AND original.kind=c.kind AND original.state=c.state AND c.receipt!=original.receipt"),6);
    let copy: String = db
        .query_row(
            "SELECT id FROM board_templates WHERE workspace=? AND name='Field kit'",
            [&target],
            |r| r.get(0),
        )
        .unwrap();
    assert_ne!(old["id"], copy);
    let apply = json!({"op":"apply","id":copy,"name":"New expedition"});
    let applied = Command::parse(&target, &apply.to_string())
        .unwrap()
        .run(db, &target)
        .unwrap();
    let board = applied["board"].as_str().unwrap();
    assert_eq!(
        count(
            db,
            board,
            "SELECT count(*) FROM placements p JOIN mentions m ON m.source=p.item
        JOIN capture_entries c ON c.item=m.target AND c.workspace=p.workspace
        WHERE p.board=? AND c.state='inbox'"
        ),
        1
    );
    let applied_asset:String = db.query_row("SELECT r.asset FROM placements p JOIN asset_refs r ON r.item=p.item AND r.workspace=p.workspace
        JOIN asset_refs original ON original.asset=r.asset AND original.workspace=r.workspace
        JOIN capture_entries c ON c.item=original.item AND c.kind='file'
        WHERE p.board=? AND p.item!=c.item", [board], |r|r.get(0)).unwrap();
    assert_ne!(applied_asset, asset);
    let plain: String = db
        .query_row(
            "SELECT d.plain_text FROM note_documents d JOIN placements p ON d.item=p.item
        JOIN items i ON i.id=d.item WHERE p.board=? AND i.title='Capture 24'",
            [board],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(plain, "浮氷 ".repeat(4096));
    store.diagnostics(Default::default()).unwrap();
}

fn malicious(extra: Value) -> (File, String) {
    let mut data = b"VKM\x1a\r\n\x01\0".to_vec();
    for row in [
        json!({"version":1,"workspace":id(1),"title":"Injected","board":null,"embed":true}),
        json!({"workspace":[1,1,0,0]}),
        json!({"item":[id(2),"Held","",1,1]}),
        extra,
    ] {
        let bytes = row.to_string();
        data.extend((bytes.len() as u32).to_le_bytes());
        data.extend(bytes.as_bytes());
    }
    data.extend([0; 4]);
    let sum = Sha256::digest(&data);
    data.extend(sum);
    let mut f = tempfile::tempfile().unwrap();
    f.write_all(&data).unwrap();
    (f, sum.iter().map(|b| format!("{b:02x}")).collect())
}
#[test]
fn invalid_input_bad_digests_and_cancellation_leave_no_rows_or_files() {
    let (dir, mut db) = fixture();
    let root = dir.path();
    for bad in [
        json!({"asset":[id(2),"",0,"text/plain",1,1,"../outside","a".repeat(64),false]}),
        json!({"wire":[id(77),id(2),id(3),id(4),id(5),"{}"]}),
        json!({"document":[id(2),3,"{\"type\":\"script\"}"]}),
        json!({"container":[id(6),"folder",id(6),"loop",0,0,1,1,1]}),
        json!({"item":[id(2),"overwrite","",1,1]}),
        json!({"reference":[id(9),id(2),id(5),1,1]}),
        json!({"capture":[id(2),"file","inbox"]}),
        json!({"capture":[id(2),"note","illegal"]}),
        json!({"capture":[id(9),"note","inbox"]}),
        json!({"template":[id(3),"Invalid",2,0,1,"{}"]}),
        json!({"template":[id(3),"Incomplete",2,0,0,"{"]}),
        json!({"template":[id(3),"Gap",2,1,1,"{}"]}),
        json!({"sql":["DELETE FROM items"]}),
    ] {
        let (mut f, sum) = malicious(bad);
        assert!(portable::import(&mut db, root, &mut f, &sum, &stop(), &quiet).is_err());
    }
    let (mut f, sum) = pack(root, None, true);
    assert!(matches!(
        portable::stage(root, &mut f, &"a".repeat(64), &stop(), &quiet),
        Err(Error::Conflict)
    ));
    let s = portable::stage(root, &mut f, &sum, &stop(), &quiet).unwrap();
    portable::reconcile(root, &db).unwrap();
    assert_eq!(
        s.apply(&mut db, &AtomicBool::new(true)),
        Err(Error::Cancelled)
    );
    let end = f.metadata().unwrap().len();
    f.seek(std::io::SeekFrom::End(-32)).unwrap();
    f.write_all(&[0u8; 32]).unwrap();
    assert_eq!(portable::inspect(&mut f, &stop()), Err(Error::Damaged));
    f.set_len(end - 1).unwrap();
    assert!(portable::inspect(&mut f, &stop()).is_err());
    f.rewind().unwrap();
    f.write_all(b"VKM\x1a\r\n\x02\0").unwrap();
    assert_eq!(portable::inspect(&mut f, &stop()), Err(Error::Newer));
    f.rewind().unwrap();
    f.write_all(b"VKM\x1a\r\n\x01\0\xff\xff\xff\xff").unwrap();
    assert_eq!(portable::inspect(&mut f, &stop()), Err(Error::Invalid));
    for path in ["incoming", "objects"] {
        assert_eq!(fs::read_dir(root.join(path)).unwrap().count(), 0)
    }
    let c = db.search_connection();
    assert_eq!(
        c.query_row("SELECT count(*) FROM workspaces", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    db.diagnostics(Default::default()).unwrap();
}

#[test]
fn interrupted_stage_recovery_preserves_committed_bytes_and_unrelated_files() {
    let (dir, db) = fixture();
    let root = dir.path();
    fs::create_dir_all(root.join("incoming")).unwrap();
    for (i, committed) in [(1, true), (88, false)] {
        let nonce = format!("{}{}", id(i), id(888));
        let objects = root.join("objects").join(id(i));
        fs::create_dir_all(&objects).unwrap();
        let digest = objects.join("a".repeat(64));
        fs::write(&digest, "object").unwrap();
        let receipt = root.join("incoming").join(format!("vkm-import-{i}"));
        fs::write(&receipt, &nonce).unwrap();
        fs::write(objects.join(".incomplete"), &nonce).unwrap();
        portable::reconcile(root, &db).unwrap();
        assert_eq!(digest.exists(), committed);
        assert_eq!(objects.exists(), committed);
        assert!(!receipt.exists());
    }
    let private = root.join("objects").join(id(77));
    fs::create_dir_all(&private).unwrap();
    fs::write(private.join("b".repeat(64)), "leave this alone").unwrap();
    fs::write(
        root.join("incoming/vkm-import-forged"),
        format!("{}{}", id(77), id(888)),
    )
    .unwrap();
    portable::reconcile(root, &db).unwrap();
    assert!(private.join("b".repeat(64)).exists());
}

#[test]
#[cfg(unix)]
fn refuse_symlinked_staging_directories() {
    let (dir, mut db) = fixture();
    let external = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (mut f, sum) = pack(root, None, true);
    std::os::unix::fs::symlink(external.path(), root.join("objects")).unwrap();
    assert!(portable::import(&mut db, root, &mut f, &sum, &stop(), &quiet).is_err());
    assert_eq!(fs::read_dir(external.path()).unwrap().count(), 0);
}

#[test]
#[ignore = "64 MiB asset, 10,000 file references and placements"]
fn package_scale() {
    let (dir, mut db) = fixture();
    let root = dir.path();
    let private = tempfile::tempdir().unwrap();
    let p = private.path().join("large.bin");
    File::create(&p).unwrap().set_len(64 << 20).unwrap();
    let info = files::ingest(root, &id(1), &p, false, &stop(), quiet).unwrap();
    let asset = db.register(&id(1), &info, None).unwrap();
    let tx = db.search_connection().transaction().unwrap();
    tx.execute_batch(
        "WITH RECURSIVE n(x) AS (SELECT 1000 UNION ALL SELECT x+1 FROM n WHERE x<10999)
 INSERT INTO items SELECT printf('%032x',x),printf('%032x',1),'File '||x,1,'',1,1,1 FROM n;",
    )
    .unwrap();
    tx.execute("INSERT INTO asset_refs SELECT lower(hex(randomblob(16))),workspace,id,?,1,1,1 FROM items WHERE title LIKE 'File %'",[asset.badge.id]).unwrap();
    tx.execute_batch("INSERT INTO file_cards SELECT item,id FROM asset_refs;
 INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision,style) SELECT lower(hex(randomblob(16))),workspace,printf('%032x',2),item,1,2,128,96,1,1,1,1,1 FROM asset_refs;").unwrap();
    tx.commit().unwrap();
    let mut f = tempfile::tempfile().unwrap();
    let start = Instant::now();
    let summary =
        portable::export(&mut db, root, &id(1), None, true, &mut f, &stop(), &quiet).unwrap();
    let write = start.elapsed();
    let start = Instant::now();
    assert_eq!(portable::inspect(&mut f, &stop()).unwrap(), summary);
    let inspect = start.elapsed();
    let expected = summary["checksum"].as_str().unwrap();
    let start = Instant::now();
    let cancel = stop();
    let abort = portable::stage(root, &mut f, expected, &cancel, &|n, _| {
        if n > 16 << 20 {
            cancel.store(true, Ordering::Release)
        }
    });
    assert!(matches!(abort, Err(Error::Cancelled)));
    assert_eq!(fs::read_dir(root.join("incoming")).unwrap().count(), 0);
    let until_cancel = start.elapsed();
    let start = Instant::now();
    let staged = portable::stage(root, &mut f, expected, &stop(), &quiet).unwrap();
    let stage = start.elapsed();
    let start = Instant::now();
    let (result, commit) = std::thread::scope(|scope| {
        let reader = Store::reader(root).unwrap();
        let worker = scope.spawn(|| staged.apply(&mut db, &stop()).unwrap());
        let mut timings = Vec::new();
        let board = visual_knowledge_manager::storage::canvas::BoardRef {
            workspace: id(1),
            board: id(2),
        };
        while !worker.is_finished() {
            let before = Instant::now();
            reader.camera(&board).unwrap();
            timings.push(before.elapsed());
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let result = worker.join().unwrap();
        let commit = start.elapsed();
        timings.sort_unstable();
        if !timings.is_empty() {
            println!(
                "concurrent camera reads n={} median={:?} p95={:?}",
                timings.len(),
                timings[timings.len() / 2],
                timings[95 * timings.len() / 100]
            );
        }
        (result, commit)
    });
    #[cfg(target_os = "linux")]
    if let Ok(data) = fs::read_to_string("/proc/self/status") {
        if let Some(line) = data.lines().find(|l| l.starts_with("VmHWM:")) {
            println!("{line}");
        }
    }
    let w = result["workspace"].as_str().unwrap();
    assert_eq!(
        count(
            db.search_connection(),
            w,
            "SELECT count(*) FROM asset_refs WHERE workspace=?"
        ),
        10000
    );
    assert_eq!(
        count(
            db.search_connection(),
            w,
            "SELECT bytes FROM file_totals WHERE workspace=?"
        ),
        64 << 20
    );
    println!("bytes={} export={write:?} inspect={inspect:?} cancel_at_16MiB_and_cleanup={until_cancel:?} stage={stage:?} commit={commit:?}",summary["bytes"]);
}

#[test]
fn native_schema_12_export_remains_readable_after_productivity_migration() {
    let (dir, mut db) = fixture();
    let mut file = File::open(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../docs/examples/Studio.vkm"
    ))
    .unwrap();
    let report = portable::inspect(&mut file, &stop()).unwrap();
    assert_eq!(report["templates"], 0);
    assert_eq!(report["captures"], 0);
    let workspace = load(
        &mut db,
        dir.path(),
        (file, report["checksum"].as_str().unwrap().to_owned()),
    );
    assert_eq!(
        count(
            db.search_connection(),
            &workspace,
            "SELECT count(*) FROM placements WHERE workspace=?"
        ),
        2
    );
    db.diagnostics(Default::default()).unwrap();
}
