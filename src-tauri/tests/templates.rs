use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{sync::atomic::AtomicBool, time::Instant};
use visual_knowledge_manager::{
    error::{Error, Result},
    files::ingest,
    storage::{canvas::BoardRef, Store},
    templates::Command,
};
const HOME: &str = "11111111111111111111111111111111";
const AWAY: &str = "22222222222222222222222222222222";
fn run(db: &mut Connection, w: &str, q: Value) -> Result<Value> {
    Command::parse(w, &q.to_string())?.run(db, w)
}
fn fixture() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let db = store.search_connection();
    for w in [HOME, AWAY] {
        db.execute("INSERT INTO workspaces(id,title,created_at,updated_at,revision) VALUES(?,'Studio',1,1,1)",[w]).unwrap();
    }
    (dir, store)
}
fn apply(db: &mut Connection, builtin: usize) -> String {
    run(
        db,
        HOME,
        json!({"op":"apply","builtin":builtin,"name":"Studio"}),
    )
    .unwrap()["board"]
        .as_str()
        .unwrap()
        .into()
}
fn count(db: &Connection, query: &str) -> i64 {
    db.query_row(query, [], |r| r.get(0)).unwrap()
}
#[test]
fn gallery_and_atomic_append() {
    let (_dir, mut store) = fixture();
    let db = store.search_connection();
    let board = apply(db, 0);
    for i in 1..10 {
        apply(db, i);
    }
    assert!(db.table_exists(None, "board_templates").unwrap());
    assert_eq!(count(db, "SELECT count(*) FROM boards"), 10);
    assert_eq!(
        count(db, "SELECT count(*) FROM placements"),
        count(db, "SELECT count(*) FROM note_documents")
    );
    assert_eq!(
        count(db, "SELECT count(*) FROM connectors"),
        count(db, "SELECT count(*) FROM wire_bounds")
    );
    let append = json!({"op":"apply","builtin":0,"board":board,"name":"Studio"});
    assert_eq!(run(db, AWAY, append.clone()), Err(Error::Missing));
    run(db, HOME, append.clone()).unwrap();
    let gap:f64=db.query_row("SELECT min(x) FILTER(WHERE z>5)-max(x+width) FILTER(WHERE z<=5) FROM placements WHERE board=?",[&board],|r|r.get(0)).unwrap();
    assert_eq!(gap, 80.);
    db.execute("UPDATE placements SET z=2147483647 WHERE board=?", [&board])
        .unwrap();
    let n = count(db, "SELECT count(*) FROM items");
    assert_eq!(run(db, HOME, append), Err(Error::Invalid));
    assert_eq!(n, count(db, "SELECT count(*) FROM items"));
    assert_eq!(
        run(db, HOME, json!({"op":"apply","name":"Studio","builtin":10})),
        Err(Error::Invalid)
    );
    assert_eq!(
        run(
            db,
            HOME,
            json!({"op":"apply","name":"Studio","builtin":1,"cards":[]})
        ),
        Err(Error::Invalid)
    );
}
#[test]
fn custom_snapshot_remaps_mentions_groups_and_wires_after_restart() {
    let (dir, mut store) = fixture();
    let db = store.search_connection();
    let board = apply(db, 0);
    let (source, target): (String, String) = db
        .query_row("SELECT source,target FROM relationships LIMIT 1", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    let doc = json!({"type":"doc","content":[{"type":"paragraph","attrs":{"align":"left"},"content":[{"type":"reference","attrs":{"item":target,"label":"Next"}}]}]});
    db.execute("UPDATE items SET content='[[Next]]' WHERE id=?", [&source])
        .unwrap();
    db.execute(
        "UPDATE note_documents SET document=?,plain_text='[[Next]]' WHERE item=?",
        params![doc.to_string(), source],
    )
    .unwrap();
    db.execute("UPDATE placements SET cluster=?", [HOME])
        .unwrap();
    db.execute("INSERT INTO placements SELECT ?1,workspace,board,item,x+10,y,width,height,6,created_at,updated_at,revision,style,color,cluster,art FROM placements WHERE item=?2",params![AWAY,source]).unwrap();
    let save = json!({"op":"save","name":"Group","board":board});
    assert_eq!(run(db, AWAY, save.clone()), Err(Error::Missing));
    let id = run(db, HOME, save).unwrap()["id"].clone();
    let copy =
        run(db, HOME, json!({"op":"duplicate","name":"Group 2","id":id})).unwrap()["id"].clone();
    run(db, HOME, json!({"op":"delete","id":id})).unwrap();
    run(db, HOME, json!({"op":"rename","id":copy,"name":"Renamed"})).unwrap();
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    let db = store.search_connection();
    let list = json!({"op":"list","offset":0,"filter":"name"});
    let page = run(db, HOME, list.clone()).unwrap();
    assert_eq!(page["rows"][0]["name"], "Renamed");
    assert!(!page.to_string().contains("Next"));
    assert_eq!(run(db, AWAY, list).unwrap()["rows"], json!([]));
    // Version 1 templates have no art fields. Their body is unchanged
    // when all placements are plain cards.
    assert_eq!(count(db, "SELECT version FROM board_templates"), 2);
    db.execute("UPDATE board_templates SET version=1", [])
        .unwrap();
    let clone = json!({"op":"apply","id":copy,"name":"Studio 2"});
    assert_eq!(run(db, AWAY, clone.clone()), Err(Error::Missing));
    run(db, HOME, clone).unwrap();
    assert_eq!(count(db, "SELECT count(*) FROM placements"), 12);
    assert_eq!(
        count(db, "SELECT count(DISTINCT cluster) FROM placements"),
        2
    );
    assert_eq!(count(db, "SELECT count(*) FROM items"), 10);
    assert_eq!(count(db, "SELECT count(*) FROM wire_bounds"), 8);
    assert_eq!(count(db, "SELECT count(*) FROM visual_origins"), 8);
    assert_eq!(count(db,"SELECT count(DISTINCT m.target) FROM mentions m JOIN relationships r USING(source,target)"),2);
    assert_eq!(
        count(db, "SELECT count(*) FROM pragma_foreign_key_check"),
        0
    );
}
#[test]
fn mixed_templates_remap_hidden_descendants_and_legacy_groups() {
    let (dir, mut store) = fixture();
    let board = apply(store.search_connection(), 0);
    let key = |n: u32| format!("{n:032x}");
    let frame = key(4);
    let section = key(3);
    let inner = key(85);
    let ink = json!({"kind":"pen","width":3,"opacity":80,"dash":0,"angle":0,
                     "color":"#164bd2","fill":"none","points":[0,54,123,4095,2100,3960]});
    let diamond = json!({"kind":"diamond","width":1,"opacity":95,"dash":1,
                         "angle":35,"color":"#125bc3","fill":"#ffea97"});
    // Children precede their containers. The collapsed section must retain a
    // wire, a pressure stroke and the group to restore after dissolving.
    let mut rows = vec![];
    for n in 1..=5 {
        let mut p = json!({
            "id":key(n),"item":key(n+10),"style":1,"color":0,"x":900+n*10,"y":12,
            "width":200,"height":100,"z":5+n,"revision":0,"remove":false,
            "card":{"title":format!("Drawing {n}"),"text":"","revision":0},
            "cluster":frame
        });
        match n {
            1 | 2 => {
                p["height"] = json!(8);
                p["vector"] = ink.clone();
                p["org"] = json!({"path":[frame,section],"inner":inner,"hidden":true});
            }
            3 => p["org"] = json!({"kind":"section","collapsed":true,"path":[frame]}),
            4 => p["org"] = json!({"kind":"frame","rank":8}),
            _ => {
                p["org"] = json!({"path":[frame],"locked":true});
                p["vector"] = diamond.clone();
            }
        }
        rows.push(p);
    }
    let target = BoardRef {
        workspace: HOME.into(),
        board: board.clone(),
    };
    store
        .edit(
            target,
            serde_json::from_value(json!({
                "token":key(99),"offset":0,"total":rows.len(),"edits":rows
            }))
            .unwrap(),
        )
        .unwrap();
    store.graph(HOME, serde_json::from_value(json!({"op":"wire","id":key(90),"board":board,"revision":0,
        "value":{"a":key(1),"b":key(5),"style":{"label":"Flow","width":2,"color":1,"route":0,"both":false,"dash":0}}
    })).unwrap()).unwrap();
    let db = store.search_connection();
    let id =
        run(db, HOME, json!({"op":"save","board":board,"name":"Canvas"})).unwrap()["id"].clone();
    let list = run(db, HOME, json!({"op":"list","offset":0,"filter":""})).unwrap();
    let preview = list["rows"][0]["cards"].as_array().unwrap();
    assert_eq!(preview.len(), 8);
    assert_eq!(preview[5][5], "section");
    assert_eq!(preview[6][5], "frame");
    assert_eq!(preview[7][5], "diamond");
    assert!(!list.to_string().contains("#125bc3"));
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    let db = store.search_connection();
    let copy = run(db, HOME, json!({"op":"apply","id":id,"name":"Copy"})).unwrap();
    let target = BoardRef {
        workspace: HOME.into(),
        board: copy["board"].as_str().unwrap().into(),
    };
    let stack = store
        .stack(
            &target,
            &serde_json::from_value(json!({"ascending":true})).unwrap(),
        )
        .unwrap();
    let cards = json!(stack);
    let root = &cards[8]["id"];
    assert_ne!(root, &json!(frame));
    assert_eq!(cards[8]["org"]["rank"], 8);
    assert_eq!(cards[7]["org"]["collapsed"], true);
    assert_eq!(cards[7]["org"]["path"], json!([root]));
    for n in 5..10 {
        assert_eq!(&cards[n]["cluster"], root);
    }
    assert_eq!(cards[5]["org"]["path"], json!([root, cards[7]["id"]]));
    assert_eq!(cards[5]["org"]["inner"], cards[6]["org"]["inner"]);
    assert_ne!(cards[5]["org"]["inner"], inner);
    assert_ne!(cards[5]["org"]["inner"], cards[5]["id"]);
    assert_eq!(cards[5]["vector"], ink);
    assert_eq!(cards[5]["height"], 8.);
    assert_eq!(cards[9]["vector"], diamond);
    assert_eq!(cards[9]["org"]["locked"], true);
    assert_eq!(
        cards[9]["x"].as_f64().unwrap() - cards[5]["x"].as_f64().unwrap(),
        40.
    );
    assert_eq!(
        store
            .overview(&target, false, "")
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        8
    );
    let db = store.search_connection();
    let wire: (String, String, String) = db
        .query_row(
            "SELECT id,a,b FROM connectors WHERE board=? AND json_extract(style,'$.label')='Flow'",
            [&target.board],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_ne!(wire.0, key(90));
    assert_eq!(wire.1, cards[5]["id"]);
    assert_eq!(wire.2, cards[9]["id"]);
    run(
        db,
        HOME,
        json!({"op":"apply","id":id,"board":board,"name":"Append"}),
    )
    .unwrap();
    assert_eq!(
        count(db, "SELECT count(DISTINCT cluster) FROM placements"),
        3
    );
    assert_eq!(
        count(
            db,
            "SELECT count(DISTINCT json_extract(art,'$.org.inner')) FROM placements"
        ),
        3
    );
    assert_eq!(count(db, "SELECT count(*) FROM placement_bounds"), 30);
    assert_eq!(count(db, "SELECT count(*) FROM wire_bounds"), 15);
    // Even a damaged local snapshot cannot bypass gesture checks. Flip
    // visibility under a collapsed ancestor and verify complete rollback.
    db.execute(
        "UPDATE board_templates SET body=json_set(body,'$.cards[5].art.org.hidden',json('false'))",
        [],
    )
    .unwrap();
    assert_eq!(
        run(db, HOME, json!({"op":"apply","id":id,"name":"Invalid"})),
        Err(Error::Invalid)
    );
    assert_eq!(count(db, "SELECT count(*) FROM boards"), 2);
    assert_eq!(count(db, "SELECT count(*) FROM items"), 30);
    assert_eq!(count(db, "SELECT count(*) FROM placement_bounds"), 30);
    assert_eq!(
        count(db, "SELECT count(*) FROM pragma_foreign_key_check"),
        0
    );
}
#[test]
fn annotated_file_copy_shares_the_original_layer_without_serializing_it() {
    let (dir, mut store) = fixture();
    let board = apply(store.search_connection(), 0);
    let external = tempfile::tempdir().unwrap();
    let path = external.path().join("source.pdf");
    std::fs::write(&path, b"%PDF-local").unwrap();
    let info = ingest(
        dir.path(),
        HOME,
        &path,
        true,
        &AtomicBool::new(false),
        |_, _| {},
    )
    .unwrap();
    let asset = store.register(HOME, &info, None).unwrap();
    let layer = json!({
        "asset":asset.badge.id, "hash":asset.hash, "revision":asset.badge.revision, "page":1,
        "action":{"op":"write","id":HOME,"expected":0,"mark":{
            "stamp":12,"text":"Private markup","rect":{"x":10,"y":15,"width":30,"height":25},
            "vector":{"kind":"rect","width":2,"color":"#234567","fill":"none","angle":0,"dash":0,"opacity":90}
        }}
    });
    store
        .annotations(HOME, serde_json::from_value(layer).unwrap())
        .unwrap();
    let batch = json!({"token":HOME,"offset":0,"total":1,"edits":[{
        "id":HOME,"item":AWAY,"style":1,"color":0,"x":4,"y":12,"width":200,"height":100,
        "z":6,"revision":0,"remove":false,"org":{"locked":true},
        "card":{"title":"Review","text":"","revision":0,"file":asset.badge}
    }]});
    store
        .edit(
            BoardRef {
                workspace: HOME.into(),
                board: board.clone(),
            },
            serde_json::from_value(batch).unwrap(),
        )
        .unwrap();
    let db = store.search_connection();
    let id =
        run(db, HOME, json!({"op":"save","board":board,"name":"Review"})).unwrap()["id"].clone();
    let body: String = db
        .query_row("SELECT body FROM board_templates", [], |r| r.get(0))
        .unwrap();
    assert!(!body.contains("source.pdf") && !body.contains("Private markup"));
    run(db, HOME, json!({"op":"apply","id":id,"name":"Review copy"})).unwrap();
    assert_eq!(count(db, "SELECT count(*) FROM annotation_marks"), 1);
    assert_eq!(
        count(
            db,
            "SELECT count(DISTINCT r.id) FROM file_cards c JOIN asset_refs r ON c.ref=r.id
        JOIN annotation_pages a ON a.workspace=r.workspace AND a.asset=r.asset
        JOIN annotation_marks m ON m.layer=a.number"
        ),
        2
    );
}
#[test]
#[ignore = "manual productivity audit"]
fn template_benchmark() {
    let (_dir, mut store) = fixture();
    let db = store.search_connection();
    let board = apply(db, 3);
    let id = run(db, HOME, json!({"op":"save","name":"0","board":board})).unwrap()["id"].clone();
    let start = Instant::now();
    for n in 1..1000 {
        run(
            db,
            HOME,
            json!({"op":"duplicate","id":id,"name":format!("Mind map {n}")}),
        )
        .unwrap();
    }
    eprintln!("999 duplicates: {:?}", start.elapsed());
    for q in [
        json!({"op":"list","offset":984,"filter":"map"}),
        json!({"op":"apply","id":id,"name":"Map"}),
        json!({"op":"apply","builtin":3,"name":"Mind map"}),
    ] {
        let mut samples = Vec::new();
        for _ in 0..100 {
            let start = Instant::now();
            run(db, HOME, q.clone()).unwrap();
            samples.push(start.elapsed());
        }
        samples.sort();
        eprintln!("{q} p50 {:?} p95 {:?}", samples[49], samples[94]);
    }
}
