use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Instant,
};
use visual_knowledge_manager::{
    error::Error,
    search::*,
    storage::{Store, FILE, VERSION},
};

const W: &str = "00000000000000000000000000000001";
const OTHER: &str = "00000000000000000000000000000002";
const ID: &str = "00000000000000000000000000000003";
fn fixture() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    drop(Store::open(dir.path()).unwrap());
    let db = Connection::open(dir.path().join(FILE)).unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON;PRAGMA trusted_schema=OFF;")
        .unwrap();
    for w in [W, OTHER] {
        db.execute("INSERT INTO workspaces(id,title,created_at,updated_at,revision) VALUES(?,'Studio',1,2,1)",[w]).unwrap();
    }
    db.execute("INSERT INTO boards(id,workspace,title,created_at,updated_at,revision) VALUES(?1,?1,'Fieldwork',1,2,1)",[W]).unwrap();
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        VERSION
    );
    (dir, db)
}
fn run(db: &mut Connection, text: &str, rules: Value) -> Value {
    let query = Query {
        text: text.into(),
        rules: serde_json::from_value(rules).unwrap(),
        ..Default::default()
    };
    search(db, Some(W), &query, 0, Default::default()).unwrap()
}
fn apply(db: &mut Connection, v: Value) {
    change(db, W, serde_json::from_value(v).unwrap()).unwrap()
}
fn note(db: &Connection) {
    db.execute(
        "INSERT INTO items VALUES(?,?,'Marine ecology',1,'short',1,8,1)",
        [ID, W],
    )
    .unwrap();
    db.execute(
        "INSERT INTO note_documents VALUES(?,3,'{}',?)",
        params![ID, format!("{} deep coral reef", "a ".repeat(35000))],
    )
    .unwrap();
}
#[test]
fn projections() {
    let (_dir, mut db) = fixture();
    note(&db);
    db.execute(
        "INSERT INTO items VALUES(?1,?1,'Other',1,'marine',1,2,1)",
        [W],
    )
    .unwrap();
    db.execute(
        "INSERT INTO items VALUES(?1,?1,'Marine',1,'whale',1,2,1)",
        [OTHER],
    )
    .unwrap();
    db.execute("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision) VALUES(?1,?2,?2,?1,0,0,1,1,0,1,1,1)",[ID,W]).unwrap();
    let hits = run(&mut db, "mar", json!([]));
    assert_eq!(hits["count"], 2);
    assert_eq!(hits["hits"][0]["id"], ID);
    assert_eq!(hits["hits"][0]["location"]["placement"], ID);
    let phrase = run(&mut db, "\"coral reef\"", json!([]));
    assert!(phrase["hits"][0]["snippet"]
        .as_str()
        .unwrap()
        .contains("\u{1}coral reef"));
    assert_eq!(run(&mut db, "\"deep reef\"", json!([]))["count"], 0);
    db.execute_batch("BEGIN;UPDATE note_documents SET plain_text='changed';ROLLBACK;")
        .unwrap();
    assert_eq!(run(&mut db, "reef", json!([]))["count"], 1);
    db.execute_batch(
        "UPDATE note_documents SET plain_text='changed';DELETE FROM placements;DELETE FROM items;",
    )
    .unwrap();
    assert_eq!(run(&mut db, "changed", json!([]))["count"], 0);
    maintain(&db, true).unwrap();
}
#[test]
fn organization() {
    let (dir, mut db) = fixture();
    note(&db);
    let key = json!({"scope":"item","id":ID});
    for name in ["Draft", "Revised"] {
        apply(
            &mut db,
            json!({"op":"tag","id":ID,"name":name,"color":"#ffeedd"}),
        );
        apply(
            &mut db,
            json!({"op":"assign","items":[key],"tag":ID,"remove":false}),
        );
        assert_eq!(run(&mut db, name, json!([]))["count"], 1);
    }
    assert_eq!(run(&mut db, "draft", json!([]))["count"], 0);
    for (kind, value, valid) in [
        ("number", "NaN", false),
        ("date", "2025-02-29", false),
        ("boolean", "yes", false),
        ("text", "Pacific", true),
        ("date", "2024-02-29", true),
        ("boolean", "true", true),
        ("number", "42", true),
    ] {
        let op = json!({"op":"field","item":key,"name":"Score","kind":kind,"value":value});
        assert_eq!(
            change(&mut db, W, serde_json::from_value(op).unwrap()).is_ok(),
            valid
        );
    }
    let rules = json!([{"field":"tag","value":ID},{"field":"metadata","name":"Score","value":"42"},{"field":"modifiedAfter","value":"7"}]);
    assert_eq!(run(&mut db, "", rules.clone())["count"], 1);
    apply(
        &mut db,
        json!({"op":"save","id":ID,"smart":true,"name":"Favorites","query":{"text":"","any":false,"rules":rules}}),
    );
    drop(db);
    let mut reopened = Store::open(dir.path()).unwrap();
    let db = reopened.search_connection();
    let data = catalog(db, W, 0).unwrap();
    assert_eq!(data["tags"][0]["uses"], 1);
    assert_eq!(catalog(db, OTHER, 0).unwrap()["saved"], json!([]));
    let q: Query = serde_json::from_value(data["saved"][0]["query"].clone()).unwrap();
    assert_eq!(
        search(db, Some(W), &q, 0, Default::default()).unwrap()["count"],
        1
    );
    apply(db, json!({"op":"deleteTag","id":ID}));
    assert_eq!(
        search(db, Some(W), &q, 0, Default::default()).unwrap()["count"],
        0
    );
    assert_eq!(run(db, "revised", json!([]))["count"], 0);
    assert_eq!(run(db, "marine", json!([]))["count"], 1);
    maintain(db, false).unwrap();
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
fn extraction() {
    let (dir, mut db) = fixture();
    document(&db, ID);
    drop(db);
    db = Connection::open(dir.path().join(FILE)).unwrap();
    let job = next_document(&db).unwrap().unwrap();
    assert_eq!(job["id"], ID);
    let hash = "a".repeat(64);
    assert_eq!(
        finish_document(&db, W, ID, 2, &hash, Some("wrong")),
        Err(Error::Conflict)
    );
    finish_document(&db, W, ID, 1, &hash, Some("Plankton")).unwrap();
    assert!(next_document(&db).unwrap().is_none());
    assert_eq!(
        run(
            &mut db,
            "plank",
            json!([{"field":"minBytes","value":"400"}])
        )["count"],
        1
    );
    db.execute("UPDATE file_assets SET hash=?", ["b".repeat(64)])
        .unwrap();
    assert_eq!(run(&mut db, "plank", json!([]))["count"], 0);
    assert!(next_document(&db).unwrap().is_some());
}
#[test]
fn bookmark() {
    let (_dir, mut db) = fixture();
    db.execute(
        "INSERT INTO items VALUES(?,?,'Reference',1,'aquaculture',1,2,1)",
        [ID, W],
    )
    .unwrap();
    db.execute("INSERT INTO bookmarks(item,workspace,title,domain,original,normalized,created) VALUES(?,?,'Reference','example.org','https://example.org/fishes','https://example.org/fishes',1)",[ID,W]).unwrap();
    assert_eq!(
        run(
            &mut db,
            "aquac fishes",
            json!([{"field":"domain","value":"example.org"}])
        )["count"],
        1
    );
    let flag = Arc::new(AtomicBool::new(true));
    assert_eq!(
        search(&mut db, None, &Query::default(), 0, flag),
        Err(Error::Cancelled)
    );
}
#[test]
#[ignore = "generated Phase 12 library"]
fn scale() {
    let (dir, mut db) = fixture();
    // Compare the same inserts on schema 10 and the current schema. The actual upgrade
    // duration includes backup, trigger installation and verification.
    let (legacy, baseline) = fixture();
    baseline
        .execute_batch(concat!(
            include_str!("common/pre14history.sql"),
            include_str!("common/pre14trash.sql"),
            include_str!("common/pre11.sql")
        ))
        .unwrap();
    let batch="WITH RECURSIVE s(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM s WHERE x<100000)
       INSERT INTO items SELECT printf('%032x',x),printf('%032x',1),'Entry '||x,1,'Coastal habitat',1,1,1 FROM s;";
    let start = Instant::now();
    baseline.execute_batch(batch).unwrap();
    println!("v10 100k batch {:?}", start.elapsed());
    drop(baseline);
    let start = Instant::now();
    let mut upgraded = Store::open(legacy.path()).unwrap();
    println!(
        "v10 to v{VERSION} 100k backfill incl backup {:?}",
        start.elapsed()
    );
    let conn = upgraded.search_connection();
    assert_eq!(run(conn, "coastal", json!([]))["count"], 1001);
    conn.execute_batch("BEGIN IMMEDIATE; DELETE FROM items;")
        .unwrap();
    let start = Instant::now();
    conn.execute_batch(batch).unwrap();
    println!("v{VERSION} 100k batch {:?}", start.elapsed());
    conn.execute_batch("ROLLBACK").unwrap();
    drop(upgraded);
    let mut from = 0;
    for n in [1000, 10000, 100000] {
        let start = Instant::now();
        for base in (from..n).step_by(500) {
            let tx = db.transaction().unwrap();
            let mut insert = tx
                .prepare_cached("INSERT INTO items VALUES(?,?,?,1,?,1,2,1)")
                .unwrap();
            for i in base..base + 500 {
                insert
                    .execute(params![
                        format!("{i:032x}"),
                        W,
                        format!("Journal {i}"),
                        if i % 100 == 0 {
                            "ocean research"
                        } else {
                            "plain entry"
                        }
                    ])
                    .unwrap();
            }
            drop(insert);
            tx.commit().unwrap();
        }
        from = n;
        println!("{n} insert {:?}", start.elapsed());
        for (text, rules) in [
            ("ocean", json!([])),
            ("journal", json!([])),
            (
                "oce",
                json!([{"field":"kind","value":"note"},{"field":"createdBefore","value":"5"}]),
            ),
            (
                "",
                json!([{"field":"text","value":"ocean"},{"field":"kind","value":"note"}]),
            ),
        ] {
            let mut times = vec![];
            for _ in 0..10 {
                let t = Instant::now();
                assert!(run(&mut db, text, rules.clone())["count"].as_i64().unwrap() > 0);
                times.push(t.elapsed())
            }
            times.sort();
            println!("{text:?} median {:?} max {:?}", times[5], times[9]);
        }
        let start = Instant::now();
        maintain(&db, true).unwrap();
        println!(
            "rebuild {:?} bytes {}",
            start.elapsed(),
            db.query_row(
                "SELECT page_count*page_size FROM pragma_page_count,pragma_page_size",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap()
        );
    }
    let t = Instant::now();
    let tx = db.transaction().unwrap();
    for i in 0..1000 {
        let id = format!("{i:032x}");
        tx.execute("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision) VALUES(?1,?2,?2,?1,?3,0,1,1,0,1,1,1)",params![id,W,i]).unwrap();
        if i < 100 {
            tx.execute(
                "INSERT INTO note_documents VALUES(?,3,'{}',?)",
                params![id, "phytoplankton ".repeat(10000)],
            )
            .unwrap();
        }
    }
    tx.commit().unwrap();
    println!("100 large projections + 1000 placements {:?}", t.elapsed());
    let t = Instant::now();
    assert_eq!(run(&mut db, "phyto", json!([]))["count"], 100);
    println!("large query {:?}", t.elapsed());
    db.execute_batch(r#"WITH RECURSIVE s(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM s WHERE x<999)
        INSERT INTO relationships SELECT printf('%032x',x),printf('%032x',1),printf('%032x',x),printf('%032x',x-1),1,1,1 FROM s;
        INSERT INTO connectors(id,board,edge,a,b,style,revision)
        SELECT id,workspace,id,source,target,'{"route":0,"both":false}',1 FROM relationships;"#).unwrap();
    let gate = Arc::new(std::sync::Barrier::new(3));
    let mut search_reader = Store::reader(dir.path()).unwrap();
    let begin = gate.clone();
    let queries = std::thread::spawn(move || {
        let mut times = vec![];
        begin.wait();
        for _ in 0..50 {
            let start = Instant::now();
            let result = run(search_reader.search_connection(), "ocean", json!([]));
            assert_eq!(result["count"], 999);
            times.push(start.elapsed());
        }
        times.sort();
        println!(
            "search with graph reads, edits and indexing median {:?} p95 {:?}",
            times[25], times[47]
        );
    });
    let path = dir.path().join(FILE);
    let begin = gate.clone();
    let mut graph = Store::reader(dir.path()).unwrap();
    let reader = std::thread::spawn(move || {
        let db = Connection::open(path).unwrap();
        let mut samples = vec![];
        let mut links = vec![];
        begin.wait();
        for i in 0..500 {
            let t = Instant::now();
            db.query_row(
                "SELECT count(*) FROM placement_bounds WHERE b0<=1 AND b1>=1 AND x0<800 AND x1>0",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap();
            samples.push(t.elapsed());
            if i < 100 {
                let start = Instant::now();
                let q = json!({"op":"neighbors","items":[format!("{i:032x}")],"incoming":true,"offset":0});
                assert_eq!(
                    graph.graph(W, serde_json::from_value(q).unwrap()).unwrap()["count"],
                    1
                );
                links.push(start.elapsed());
            }
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        samples.sort();
        links.sort();
        println!("viewport p95 {:?}, graph p95 {:?}", samples[474], links[94]);
    });
    gate.wait();
    let start = Instant::now();
    for i in 0..1000 {
        let id = format!("{i:032x}");
        if i < 100 {
            db.execute("UPDATE placements SET x=x+1 WHERE id=?", [&id])
                .unwrap();
        }
        document(&db, &id);
        finish_document(
            &db,
            W,
            &id,
            1,
            &"a".repeat(64),
            Some(&"marine ".repeat(1500)),
        )
        .unwrap();
    }
    println!("1000 documents + 100 moves {:?}", start.elapsed());
    queries.join().unwrap();
    reader.join().unwrap();
    if let Ok(s) = std::fs::read_to_string("/proc/self/status") {
        println!("{:?}", s.lines().find(|s| s.starts_with("VmHWM")))
    }
    let start = Instant::now();
    for _ in 0..20 {
        let flag = Arc::new(AtomicBool::new(false));
        let token = flag.clone();
        let handle = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1));
            token.store(true, Ordering::Relaxed)
        });
        assert_eq!(
            search(
                &mut db,
                None,
                &Query {
                    text: "jour".into(),
                    ..Default::default()
                },
                0,
                flag
            ),
            Err(Error::Cancelled)
        );
        handle.join().unwrap();
    }
    println!("20 cancellations {:?}", start.elapsed());
}

// Stdio only, compiled exclusively into this integration test. No Tauri
// command, network listener or access to the user's profile.
#[test]
#[ignore = "driven by benchmarks/search.mjs"]
fn panel_fixture() {
    use std::io::BufRead;
    let (_dir, mut db) = fixture();
    db.execute("UPDATE workspaces SET title='North Inlet' WHERE id=?", [W])
        .unwrap();
    db.execute("UPDATE boards SET title='Shoreline survey' WHERE id=?", [W])
        .unwrap();
    for (i, (title, body)) in [
        (
            "Tidal patterns",
            "The morning survey exposed tidal pools along the western shelf. Return at low water.",
        ),
        (
            "Station 14 · Observations",
            "Compare tidal height with the June baseline before publishing the field report.",
        ),
        (
            "North Inlet Atlas",
            "A map of the tidal channels and salt marshes along the coast.",
        ),
        (
            "Field notebook",
            "Review the tidal charts with the sampling team on Thursday.",
        ),
        (
            "Equipment checklist",
            "Calibrate the tidal gauge before leaving the dock.",
        ),
    ]
    .iter()
    .enumerate()
    {
        let id = format!("{:032x}", i + 10);
        db.execute(
            "INSERT INTO items VALUES(?,?,?,1,?,1,2,1)",
            params![id, W, title, body],
        )
        .unwrap();
        db.execute("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision) VALUES(?1,?2,?2,?1,0,0,1,1,0,1,1,1)",[&id,W]).unwrap();
        if i == 2 {
            db.execute("INSERT INTO bookmarks(item,workspace,title,domain,original,normalized,created) VALUES(?,?,?,'example.org','https://example.org/atlas','https://example.org/atlas',1)",params![id,W,title]).unwrap();
        }
    }
    document(&db, ID);
    finish_document(
        &db,
        W,
        ID,
        1,
        &"a".repeat(64),
        Some("Tidal elevation and vegetation maps from the regional survey."),
    )
    .unwrap();
    apply(
        &mut db,
        json!({"op":"tag","id":ID,"name":"Fieldwork","color":"#26826f"}),
    );
    apply(
        &mut db,
        json!({"op":"assign","items":[{"scope":"item","id":format!("{:032x}",10)}],"tag":ID,"remove":false}),
    );
    for line in std::io::stdin().lock().lines() {
        let v: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let w = v["w"].as_str();
        let offset = v["offset"].as_u64().unwrap_or_default() as u32;
        let result = match v["op"].as_str().unwrap() {
            "catalog" => catalog(&db, w.unwrap(), offset),
            "search" => search(
                &mut db,
                w,
                &serde_json::from_value(v["query"].clone()).unwrap(),
                offset,
                Default::default(),
            ),
            "change" => change(
                &mut db,
                w.unwrap(),
                serde_json::from_value(v["change"].clone()).unwrap(),
            )
            .map(|_| Value::Null),
            _ => panic!(),
        };
        println!("REPLY {}", json!(result));
    }
}

#[test]
fn pages_boards_and_rules() {
    let (_dir, mut db) = fixture();
    for i in 0..24 {
        let id = format!("{i:032x}");
        db.execute(
            "INSERT INTO items VALUES(?,?,'Seagrass',1,'low tide',1,2,1)",
            [&id, W],
        )
        .unwrap();
        if i == 0 {
            db.execute("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision) VALUES(?1,?2,?2,?1,0,0,1,1,0,1,1,1)",[&id,W]).unwrap();
        }
    }
    let mut q:Query=serde_json::from_value(json!({"text":"sea","board":W,"any":true,"rules":[{"field":"title","value":"grass"},{"field":"text","value":"tide"}]})).unwrap();
    let first = search(&mut db, Some(W), &q, 0, Default::default()).unwrap();
    assert_eq!(first["count"], 1);
    assert_eq!(first["hits"][0]["location"]["board"], W);
    q.board = None;
    let page = search(&mut db, None, &q, 0, Default::default()).unwrap();
    let next = search(&mut db, None, &q, 20, Default::default()).unwrap();
    assert_eq!(page["hits"][19]["id"], format!("{:032x}", 19));
    assert_eq!(next["hits"][0]["id"], format!("{:032x}", 20));
    maintain(&db, true).unwrap();
    assert_eq!(
        search(&mut db, None, &q, 20, Default::default()).unwrap(),
        next
    );
    assert_eq!(
        search(&mut db, None, &q, 20, Default::default()).unwrap()["hits"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    q.any = false;
    assert_eq!(
        search(&mut db, None, &q, 0, Default::default()).unwrap()["count"],
        0
    );
    q.rules[0].name = Some("unused".into());
    assert_eq!(
        search(&mut db, None, &q, 0, Default::default()),
        Err(Error::Invalid)
    );
    q.rules[0].name = None;
    q.rules[0].field = "d.id OR 1=1".into();
    assert_eq!(
        search(&mut db, None, &q, 0, Default::default()),
        Err(Error::Invalid)
    );
    assert!(run(&mut db, "sea OR unseen", json!([]))["hits"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[test]
fn scoped_batch_rolls_back_and_history_is_bounded() {
    let (_dir, mut db) = fixture();
    note(&db);
    db.execute(
        "INSERT INTO items VALUES(?1,?1,'Marine',1,'whale',1,2,1)",
        [OTHER],
    )
    .unwrap();
    apply(&mut db, json!({"op":"tag","id":ID,"name":"Review"}));
    let batch = json!({"op":"assign","tag":ID,"remove":false,"items":[{"scope":"item","id":ID},{"scope":"item","id":OTHER}]});
    assert_eq!(
        change(&mut db, W, serde_json::from_value(batch).unwrap()),
        Err(Error::Missing)
    );
    assert_eq!(catalog(&db, W, 0).unwrap()["tags"][0]["uses"], 0);
    for i in 0..10 {
        apply(&mut db, json!({"op":"recent","term":i.to_string()}));
    }
    assert_eq!(
        catalog(&db, W, 0).unwrap()["recent"]
            .as_array()
            .unwrap()
            .len(),
        8
    );
    apply(&mut db, json!({"op":"recent","term":null}));
    assert_eq!(catalog(&db, W, 0).unwrap()["recent"], json!([]));
}

#[test]
fn verified_local_source() {
    let (dir, db) = fixture();
    let inputs = tempfile::tempdir().unwrap();
    let path = inputs.path().join("field.md");
    let stop = AtomicBool::new(false);
    std::fs::write(&path, "# Transect\nRocks and seaweed").unwrap();
    let info =
        visual_knowledge_manager::files::ingest(dir.path(), W, &path, true, &stop, |_, _| {})
            .unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let asset = store.register(W, &info, None).unwrap();
    let source = store.file(W, &asset.badge.id).unwrap();
    let mut stream = Document::open(dir.path(), W, &source, &stop).unwrap();
    let body = String::from_utf8(stream.chunk(&store, &stop).unwrap().unwrap()).unwrap();
    assert!(stream.chunk(&store, &stop).unwrap().is_none());
    finish_document(&db, W, &asset.badge.id, 1, &asset.hash, Some(&body)).unwrap();
    assert!(next_document(&db).unwrap().is_none());
    std::fs::write(path, "unverified replacement").unwrap();
    assert!(Document::open(dir.path(), W, &source, &stop).is_err());
}

#[test]
fn resolve_rechecks_current_placement_workspace_and_deletion() {
    let (dir, db) = fixture();
    note(&db);
    db.execute("INSERT INTO boards(id,workspace,title,created_at,updated_at,revision) VALUES(?,?,'Inlet',1,2,1)", [ID,W]).unwrap();
    db.execute("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision) VALUES(?1,?2,?2,?1,10,0,1,1,0,1,1,1)", [ID,W]).unwrap();
    let mut reader = Store::reader(dir.path()).unwrap();
    let before = run(reader.search_connection(), "marine", json!([]));
    assert_eq!(before["hits"][0]["location"]["board"], W);
    let resolve =
        |reader: &mut Store, w: &str| reader.resolve_hit(w, "item", ID, Some(ID.to_string()));
    assert_eq!(resolve(&mut reader, OTHER), Err(Error::Missing));
    db.execute(
        "UPDATE placements SET board=?, x=400 WHERE item=?",
        [ID, ID],
    )
    .unwrap();
    let moved = resolve(&mut reader, W).unwrap();
    assert_eq!(moved["board"], ID);
    assert_eq!(moved["shape"]["x"], 400.);
    db.execute("DELETE FROM placements WHERE item=?", [ID])
        .unwrap();
    assert_eq!(resolve(&mut reader, W).unwrap(), Value::Null);
    db.execute("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision) VALUES(?1,?2,?2,?3,10,0,1,1,0,1,1,1)", [OTHER,W,ID]).unwrap();
    assert_eq!(resolve(&mut reader, W).unwrap()["shape"]["id"], OTHER);
    db.execute_batch("DELETE FROM placements; DELETE FROM items;")
        .unwrap();
    assert_eq!(resolve(&mut reader, W), Err(Error::Missing));
    assert_eq!(
        run(reader.search_connection(), "marine", json!([]))["count"],
        0
    );
}
