use visual_knowledge_manager::storage::Store;

#[test]
fn reopening_keeps_existing_preferences() {
    let dir = tempfile::tempdir().unwrap();
    Store::open(dir.path()).unwrap();
    let conn = rusqlite::Connection::open(dir.path().join("workspace.sqlite3")).unwrap();
    conn.execute(
        "INSERT INTO preferences (key,value) VALUES ('theme','dark')",
        [],
    )
    .unwrap();
    Store::open(dir.path()).unwrap();
    assert_eq!(
        conn.query_row("SELECT value FROM preferences WHERE key='theme'", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "dark"
    );
}
