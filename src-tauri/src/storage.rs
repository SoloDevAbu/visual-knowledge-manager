use rusqlite::Connection;
use std::path::Path;

fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    match tx.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))? {
        0 => tx.execute_batch(
            "CREATE TABLE preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                                PRAGMA user_version = 1;",
        )?,
        1 => (),
        _ => return Err(rusqlite::Error::InvalidQuery),
    }
    tx.commit()
}

pub fn initialize(root: &Path) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    std::fs::create_dir_all(root)?;
    let mut conn = Connection::open(root.join("workspace.sqlite3"))?;
    migrate(&mut conn)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_newer_schema() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA user_version = 2").unwrap();
        assert!(migrate(&mut conn).is_err());
        assert_eq!(
            conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
    }
    #[test]
    fn bundled_search_works() -> rusqlite::Result<()> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(
            "CREATE VIRTUAL TABLE docs USING fts5(body);
                            INSERT INTO docs VALUES ('local library'), ('other');",
        )?;
        assert_eq!(
            conn.query_row(
                "SELECT body FROM docs WHERE docs MATCH ?1",
                ["library"],
                |r| r.get::<_, String>(0)
            )?,
            "local library"
        );
        Ok(())
    }
}
