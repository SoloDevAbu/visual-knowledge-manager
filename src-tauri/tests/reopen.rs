use visual_knowledge_manager::storage::initialize;

#[test]
fn reopening_keeps_existing_preferences() {
    let dir = tempfile::tempdir().unwrap();
    initialize(dir.path()).unwrap();
    let conn = rusqlite::Connection::open(dir.path().join("workspace.sqlite3")).unwrap();
    conn.execute("INSERT INTO preferences VALUES ('theme','dark')", [])
        .unwrap();
    initialize(dir.path()).unwrap();
    assert_eq!(
        conn.query_row("SELECT value FROM preferences WHERE key='theme'", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "dark"
    );
}
