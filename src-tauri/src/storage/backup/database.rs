use super::super::{check, migrate, preferences, version};
use super::*;

pub(super) fn online(root: &Path, path: &Path, task: &Task<'_>) -> Result<Connection> {
    let mut src = connect(&root.join(FILE), false)?;
    let tx = src.transaction()?;
    ensure(version(&tx)? == VERSION)?;
    let mut db = connect(path, true)?;
    {
        let b = Backup::new(&tx, &mut db)?;
        loop {
            task.check()?;
            let step = b.step(128)?;
            let p = b.progress();
            task.progress(
                "Database",
                (p.pagecount - p.remaining) as u64,
                p.pagecount as u64,
            )?;
            match step {
                StepResult::Done => break,
                StepResult::More => std::thread::yield_now(),
                _ => return Err(Error::Busy),
            }
        }
    }
    tx.commit()?;
    db.execute_batch("PRAGMA journal_mode=DELETE;")?;
    validate(&db)?;
    Ok(db)
}

// Never accept another program's schema, trigger code or virtual table modules.
// The reference schema is constructed by the same verified migration sequence.
fn schema(db: &Connection) -> Result<Vec<(String, String)>> {
    let bytes:i64=db.query_row("SELECT coalesce(sum(length(cast(sql AS blob))+length(cast(name AS blob))),0) FROM sqlite_schema",[],|r|r.get(0))?;
    ensure(bytes <= 4 * 1024 * 1024)?;
    let mut stmt=db.prepare("SELECT name,coalesce(sql,'') FROM sqlite_schema WHERE name NOT IN ('sqlite_stat1','sqlite_stat4') ORDER BY name,type LIMIT 2049")?;
    let rows = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    ensure(rows.len() < 2049)?;
    Ok(rows)
}
pub(super) fn validate(db: &Connection) -> Result<()> {
    if version(db)? != VERSION {
        return Err(Error::Newer);
    }
    let mut reference = Connection::open_in_memory()?;
    migrate(&mut reference, None)?;
    if schema(db)? != schema(&reference)? {
        return Err(Error::Damaged);
    }
    check(db)?;
    preferences::read(db)?;
    if db.prepare("SELECT 1 FROM history_pause UNION ALL SELECT 1 FROM placements p LEFT JOIN placement_keys k USING(id) LEFT JOIN placement_bounds b USING(number) WHERE b.number IS NULL LIMIT 1")?.exists([])? {return Err(Error::Damaged)}
    Ok(())
}

pub(super) fn inventory(db: &Connection) -> Result<Vec<(Asset, Option<String>)>> {
    let mut stmt=db.prepare("SELECT f.workspace,f.id,f.hash,a.bytes,f.source,0 FROM file_assets f JOIN assets a ON a.id=f.id AND a.workspace=f.workspace
 UNION ALL SELECT f.workspace,f.id,f.hash,a.bytes,f.source,1 FROM trash_file_assets f JOIN trash_assets a ON a.trash=f.trash AND a.id=f.id AND a.workspace=f.workspace ORDER BY 1,2,6 LIMIT 100001")?;
    let rows = stmt
        .query_map([], |r| {
            let source: Option<String> = r.get(4)?;
            Ok((
                Asset {
                    workspace: r.get(0)?,
                    id: r.get(1)?,
                    hash: r.get(2)?,
                    size: r.get(3)?,
                    linked: source.is_some(),
                    trash: r.get(5)?,
                },
                source,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    ensure(rows.len() <= MAX_ROWS)?;
    Ok(rows)
}
pub(super) fn counts(db: &Connection) -> Result<(u64, u64, u64)> {
    Ok(db.query_row("SELECT (SELECT count(*) FROM workspaces),(SELECT count(*) FROM boards),(SELECT count(*) FROM items)",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?)
}

pub(super) fn restored(path: &Path, m: &Manifest) -> Result<()> {
    let mut db = connect(path, true)?;
    validate(&db)?;
    ensure(counts(&db)? == (m.workspaces, m.boards, m.items))?;
    let assets = inventory(&db)?;
    ensure(
        assets.len() == m.assets.len() && assets.iter().zip(&m.assets).all(|((a, _), b)| a == b),
    )?;
    let tx = db.transaction()?;
    // A transferred database cannot issue new filesystem capabilities. Only
    // explicitly included linked content becomes managed. Otherwise require relink.
    for table in ["file_assets", "trash_file_assets"] {
        let values = if m.include {
            "source=NULL,status='available'"
        } else {
            "source='',status='missing'"
        };
        tx.execute(
            &format!("UPDATE {table} SET {values} WHERE source IS NOT NULL"),
            [],
        )?;
    }
    tx.execute_batch(
        "DELETE FROM file_totals;
 INSERT INTO file_totals SELECT workspace,sum(bytes) FROM
 (SELECT f.workspace,f.hash,max(a.bytes) AS bytes FROM file_assets f JOIN assets a ON a.id=f.id
 WHERE f.source IS NULL GROUP BY f.workspace,f.hash) GROUP BY workspace;",
    )?;
    crate::search::maintain(&tx, true)?;
    tx.execute(
        "INSERT INTO bookmark_search(bookmark_search) VALUES('integrity-check')",
        [],
    )?;
    tx.commit()?;
    db.execute_batch("PRAGMA journal_mode=DELETE")?;
    check(&db)
}

pub fn diagnostics(root: &Path, task: &Task<'_>) -> Result<Value> {
    let tmp = NamedTempFile::new_in(root)?;
    let db = online(root, tmp.path(), task)?;
    let assets = inventory(&db)?;
    let mut missing = 0;
    let mut changed = 0;
    let mut known = BTreeSet::new();
    for (i, (a, source)) in assets.iter().enumerate() {
        task.progress("Check files", i as u64, assets.len() as u64)?;
        if !a.linked {
            known.insert((a.workspace.clone(), a.hash.clone()));
        }
        match source_file(root, a, source)
            .and_then(|mut f| copy(&mut f, a.size, &a.hash, &mut std::io::sink(), task))
        {
            Ok(()) => (),
            Err(Error::Cancelled) => return Err(Error::Cancelled),
            Err(Error::Damaged) => changed += 1,
            Err(_) => missing += 1,
        }
    }
    let mut orphan = 0;
    let objects = root.join("objects");
    if objects.try_exists()? {
        ensure(files::regular(&objects)?.is_dir())?;
        for dir in objects.read_dir()? {
            let dir = dir?;
            let w = dir.file_name().to_string_lossy().into_owned();
            if !valid_id(&w) || !files::regular(&dir.path())?.is_dir() {
                continue;
            }
            for item in dir.path().read_dir()? {
                task.check()?;
                let hash = item?.file_name().to_string_lossy().into_owned();
                if hash_ok(&hash) && !known.contains(&(w.clone(), hash)) {
                    orphan += 1;
                }
            }
        }
    }
    let search = crate::search::maintain(&db, false).is_ok();
    Ok(
        json!({"files":assets.len(),"missing":missing,"changed":changed,"orphan":orphan,"search":search}),
    )
}

pub(super) fn source_file(root: &Path, a: &Asset, source: &Option<String>) -> Result<File> {
    ensure(valid_id(&a.workspace) && hash_ok(&a.hash))?;
    if let Some(s) = source {
        let p = Path::new(s);
        files::external(root, p)?;
        return files::open(p);
    }
    let base = root.join("objects");
    ensure(files::regular(&base)?.is_dir())?;
    let owner = base.join(&a.workspace);
    ensure(files::regular(&owner)?.is_dir())?;
    files::open(&owner.join(&a.hash))
}
