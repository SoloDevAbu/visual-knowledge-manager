mod common;
use common::*;
use rusqlite::Connection;
use serde_json::{json, Value};
use visual_knowledge_manager::{
    error::Result,
    storage::{
        organization::{Action, Kind, Mutation},
        Store, FILE,
    },
};
fn run(db: &mut Store, q: Value) -> Result<Value> {
    db.graph(&id(1), serde_json::from_value(q).unwrap())
}
fn neighbors(item: usize, incoming: bool) -> Value {
    json!({"op":"neighbors","items":[id(item)],"incoming":incoming,"offset":0})
}
fn wires(board: usize) -> Value {
    json!({"op":"wires","board":id(board),"bounds":{"left":100,"right":120,"top":0,"bottom":45},"after":0})
}
fn put_wire(n: usize, a: usize, b: usize, revision: i64) -> Value {
    json!({"op":"wire","board":id(2),"id":id(n),"revision":revision,"value":{"a":id(a),"b":id(b),"style":{"label":"研究","color":1,"width":2,"route":1,"both":true,"dash":0}}})
}
#[test]
fn connector_lifecycle() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[
        workspace(1),
        workspace(9),
        board(2),
        board(8),
        item(3),
        item(4),
        placement(5, 2, 3),
        placement(6, 2, 4),
        placement(7, 2, 3),
        placement(10, 8, 4),
    ])
    .unwrap();
    let sql = Connection::open(dir.path().join(FILE)).unwrap();
    sql.execute("UPDATE placements SET x=200 WHERE id=?", [id(6)])
        .unwrap();
    let rev = run(&mut db, put_wire(20, 5, 6, 0))
        .unwrap()
        .as_i64()
        .unwrap();
    assert!(run(&mut db, put_wire(21, 5, 6, 0)).is_err());
    assert!(run(&mut db, put_wire(21, 5, 7, 0)).is_err());
    assert!(run(&mut db, put_wire(21, 5, 10, 0)).is_err());
    assert!(run(&mut db, put_wire(20, 5, 6, rev + 1)).is_err());
    assert!(db
        .graph(
            &id(9),
            serde_json::from_value(put_wire(20, 5, 6, rev)).unwrap()
        )
        .is_err());
    assert_eq!(run(&mut db, wires(2)).unwrap()[0]["style"]["label"], "研究");
    run(&mut db, put_wire(21, 7, 6, 0)).unwrap();
    for incoming in [true, false] {
        assert_eq!(run(&mut db, neighbors(3, incoming)).unwrap()["count"], 1);
    }
    assert_eq!(
        run(&mut db, json!({"op":"locations","item":id(4),"after":""}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
    db.organize(&Mutation {
        workspace: id(1),
        kind: Kind::Board,
        id: id(2),
        expected: 1,
        action: Action::Duplicate {
            copy: id(11),
            title: "Copy".into(),
        },
    })
    .unwrap();
    let copies = run(&mut db, wires(11)).unwrap();
    assert_eq!(copies.as_array().unwrap().len(), 2);
    assert_ne!(copies[0]["a"]["id"], id(5));
    sql.execute("UPDATE placements SET x=15 WHERE id=?", [id(6)])
        .unwrap();
    assert_eq!(run(&mut db, wires(2)).unwrap(), json!([]));
    sql.execute("UPDATE placements SET x=200 WHERE id=?", [id(6)])
        .unwrap();
    sql.execute_batch("CREATE TEMP TABLE saved AS SELECT * FROM placements WHERE x=200 AND board=printf('%032x',2); DELETE FROM placements WHERE id IN(SELECT id FROM saved);").unwrap();
    assert_eq!(run(&mut db, wires(2)).unwrap(), json!([]));
    sql.execute_batch("INSERT INTO placements SELECT * FROM saved")
        .unwrap();
    assert_eq!(run(&mut db, wires(2)).unwrap().as_array().unwrap().len(), 2);
    let mut remove = put_wire(20, 5, 6, rev);
    remove["value"] = Value::Null;
    run(&mut db, remove).unwrap();
    assert_eq!(run(&mut db, neighbors(3, false)).unwrap()["count"], 1);
    db.diagnostics(Default::default()).unwrap();
}
#[test]
fn migrate_mentions() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[workspace(1), item(3), item(4), edge(7, 4, 3)])
        .unwrap();
    drop(db);
    let sql = Connection::open(dir.path().join(FILE)).unwrap();
    sql.execute_batch(concat!(
        concat!(
            include_str!("common/pre14history.sql"),
            include_str!("common/pre14trash.sql"),
            include_str!("common/pre11.sql")
        ),
        include_str!("common/pre10.sql")
    ))
    .unwrap();
    let doc = json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"reference","attrs":{"item":id(4),"label":"old"}}]}]});
    sql.execute(
        "INSERT INTO note_documents VALUES(?,3,?,'[[old]]')",
        [id(3), doc.to_string()],
    )
    .unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    assert!(dir
        .path()
        .read_dir()
        .unwrap()
        .flatten()
        .any(|f| f.file_name().to_string_lossy().contains(".v9.backup")));
    assert_eq!(run(&mut db, neighbors(4, true)).unwrap()["count"], 1);
    sql.execute("UPDATE items SET title='Renamed' WHERE id=?", [id(4)])
        .unwrap();
    assert_eq!(
        run(&mut db, neighbors(3, false)).unwrap()["edges"][0]["node"]["title"],
        "Renamed"
    );
    sql.execute("UPDATE note_documents SET document='{}'", [])
        .unwrap();
    assert_eq!(run(&mut db, neighbors(4, true)).unwrap()["count"], 0);
    sql.execute("UPDATE note_documents SET document=?", [doc.to_string()])
        .unwrap();
    assert_eq!(run(&mut db, neighbors(4, true)).unwrap()["count"], 1);
    sql.execute("DELETE FROM note_documents", []).unwrap();
    assert_eq!(run(&mut db, neighbors(4, true)).unwrap()["count"], 0);
}

#[test]
#[ignore = "manual performance workflow"]
fn graph_scale() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[workspace(1), board(2)]).unwrap();
    let sql = Connection::open(dir.path().join(FILE)).unwrap();
    sql.execute_batch(
        "WITH RECURSIVE s(x) AS(SELECT 1 UNION ALL SELECT x+1 FROM s WHERE x<100000)
    INSERT INTO items SELECT printf('%032x',x+100),printf('%032x',1),'Node '||x,1,'',x,x,1 FROM s;",
    )
    .unwrap();
    for count in [1000, 10000, 50000] {
        sql.execute_batch(&format!("DELETE FROM relationships;
        WITH RECURSIVE s(x) AS(SELECT 1 UNION ALL SELECT x+1 FROM s WHERE x<{count})
        INSERT INTO relationships SELECT printf('%032x',x),printf('%032x',1),printf('%032x',x+100),printf('%032x',x+101),x,x,1 FROM s;")).unwrap();
        let mut samples = vec![];
        for i in 0..100 {
            let start = std::time::Instant::now();
            assert_eq!(
                run(&mut db, neighbors(102 + i, i % 2 == 0)).unwrap()["count"],
                1
            );
            samples.push(start.elapsed().as_micros());
        }
        samples.sort();
        println!(
            "{count} relationships, adjacent page + count median/p95 µs {}/{}",
            samples[50], samples[95]
        );
    }
    sql.execute_batch("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision)
    SELECT id,workspace,printf('%032x',2),id,created_at%100*180,created_at/100*120,150,90,1,1,1,1 FROM items WHERE created_at<=10001;
    INSERT INTO connectors(id,board,edge,a,b,style,revision) SELECT id,printf('%032x',2),id,source,target,'{\"route\":0,\"both\":false}',1 FROM relationships WHERE created_at<=10000;").unwrap();
    let mut samples = vec![];
    let mut page = vec![];
    for i in 0..100 {
        let start = std::time::Instant::now();
        sql.execute("UPDATE placements SET x=x+1 WHERE id=?", [id(i + 102)])
            .unwrap();
        samples.push(start.elapsed().as_micros());
        let start = std::time::Instant::now();
        let mut q = wires(2);
        q["bounds"]["right"] = json!(2400);
        q["bounds"]["bottom"] = json!(1400);
        assert_eq!(run(&mut db, q).unwrap().as_array().unwrap().len(), 100);
        page.push(start.elapsed().as_micros());
    }
    samples.sort();
    page.sort();
    println!(
        "10k wires move median/p95 µs {}/{}, page µs {}/{}",
        samples[50], samples[95], page[50], page[95]
    );
}

#[test]
fn reattach_reverse_and_retire() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[
        workspace(1),
        board(2),
        item(3),
        item(4),
        placement(5, 2, 3),
        placement(6, 2, 4),
        item(7),
        placement(8, 2, 7),
    ])
    .unwrap();
    let rev = run(&mut db, put_wire(15, 5, 6, 0))
        .unwrap()
        .as_i64()
        .unwrap();
    assert!(run(&mut db, put_wire(16, 6, 5, 0)).is_err());
    run(&mut db, put_wire(15, 5, 8, rev)).unwrap();
    assert_eq!(run(&mut db, neighbors(4, true)).unwrap()["count"], 0);
    let mut mentions = neighbors(7, true);
    mentions["kind"] = json!("mention");
    assert_eq!(run(&mut db, mentions).unwrap()["count"], 0);
    drop(db);
    let sql = Connection::open(dir.path().join(FILE)).unwrap();
    sql.execute_batch("PRAGMA foreign_keys=ON; DELETE FROM placements WHERE item=printf('%032x',7); DELETE FROM items WHERE id=printf('%032x',7);").unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    assert_eq!(run(&mut db, neighbors(3, false)).unwrap()["count"], 0);
    db.diagnostics(Default::default()).unwrap();
}

#[test]
fn search_upgrade_preserves_graph_and_restorable_backup() {
    use visual_knowledge_manager::{
        error::Error,
        search::{maintain, search, Query},
    };
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    store
        .apply(&[
            workspace(1),
            board(2),
            item(3),
            item(4),
            placement(5, 2, 3),
            placement(6, 2, 4),
        ])
        .unwrap();
    run(&mut store, put_wire(20, 5, 6, 0)).unwrap();
    let conn = store.search_connection();
    conn.execute_batch(concat!(
        include_str!("common/pre14history.sql"),
        include_str!("common/pre14trash.sql"),
        include_str!("common/pre11.sql")
    ))
    .unwrap();
    let doc = json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"reference","attrs":{"item":id(4),"label":"Kelp"}}]}]});
    conn.execute(
        "INSERT INTO note_documents VALUES(?,3,?,'[[Kelp]]')",
        [id(3), doc.to_string()],
    )
    .unwrap();
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    let target = Query {
        text: "kelp".into(),
        ..Default::default()
    };
    let lookup = |store: &mut Store| {
        search(
            store.search_connection(),
            Some(&id(1)),
            &target,
            0,
            Default::default(),
        )
        .unwrap()
    };
    assert_eq!(
        lookup(&mut store)["hits"][0]["location"]["placement"],
        id(5)
    );
    let mut mentions = neighbors(4, true);
    mentions["kind"] = json!("mention");
    assert_eq!(run(&mut store, mentions.clone()).unwrap()["count"], 1);
    store
        .search_connection()
        .execute("UPDATE placements SET x=200 WHERE id=?", [id(6)])
        .unwrap();
    assert_eq!(
        run(&mut store, wires(2)).unwrap()[0]["style"]["label"],
        "研究"
    );
    store
        .search_connection()
        .execute(
            "UPDATE note_documents SET document='{}',plain_text='updated'",
            [],
        )
        .unwrap();
    assert_eq!(run(&mut store, mentions.clone()).unwrap()["count"], 0);
    assert_eq!(lookup(&mut store)["count"], 0);
    drop(store);
    let mut reopened = Store::open(dir.path()).unwrap();
    assert_eq!(lookup(&mut reopened)["count"], 0);
    maintain(reopened.search_connection(), false).unwrap();

    let backup = dir
        .path()
        .read_dir()
        .unwrap()
        .flatten()
        .find(|p| {
            p.file_name()
                .to_string_lossy()
                .ends_with("v10.backup.sqlite3")
        })
        .unwrap()
        .path();
    let restored = tempfile::tempdir().unwrap();
    let copy = restored.path().join(FILE);
    std::fs::copy(&backup, &copy).unwrap();
    // Abort partway through v11. All earlier DDL and the version must roll back.
    Connection::open(&copy)
        .unwrap()
        .execute("CREATE TABLE search_tags(dummy TEXT)", [])
        .unwrap();
    assert!(matches!(
        Store::open(restored.path()),
        Err(Error::Migration)
    ));
    let conn = Connection::open(&copy).unwrap();
    assert_eq!(
        conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        10
    );
    assert!(conn.prepare("SELECT * FROM search_text").is_err());
    assert_eq!(
        conn.query_row("SELECT count(*) FROM wire_bounds", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    drop(conn);
    std::fs::copy(backup, copy).unwrap();
    let mut recovered = Store::open(restored.path()).unwrap();
    assert_eq!(lookup(&mut recovered)["count"], 1);
    assert_eq!(run(&mut recovered, mentions).unwrap()["count"], 1);
}
