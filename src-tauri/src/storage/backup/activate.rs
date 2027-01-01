//! Swap exclusively on a cold start. No database or object handle belonging
//! to this application is live until this protocol has finished.
use super::*;
const PENDING: &str = "restore-pending";
const PARTS: [&str; 6] = [
    FILE,
    "workspace.sqlite3-wal",
    "workspace.sqlite3-shm",
    "workspace.sqlite3-journal",
    "objects",
    "incoming",
];
pub struct Profile {
    _lock: File,
    pub outcome: &'static str,
}
fn file_hash(path: &Path, task: &Task<'_>) -> Result<String> {
    let mut f = files::open(path)?;
    ensure(f.metadata()?.len() <= MAX_DB)?;
    let mut h = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    loop {
        task.check()?;
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(portable::hex(&h.finalize()))
}
// Only these unpublished scratch trees are disposable. A pending or
// interrupted switch lives outside this directory and must never be swept.
pub(super) fn staging(root: &Path) -> Result<TempDir> {
    let scratch = root.join("recovery-scratch");
    files::directory(&scratch)?;
    Ok(tempfile::Builder::new()
        .prefix("stage-")
        .tempdir_in(scratch)?)
}
fn cleanup(root: &Path) -> Result<()> {
    let scratch = root.join("recovery-scratch");
    if !scratch.try_exists()? {
        return Ok(());
    }
    ensure(files::regular(&scratch)?.is_dir())?;
    for entry in scratch.read_dir()? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with("stage-")
            && files::regular(&entry.path())?.is_dir()
        {
            fs::remove_dir_all(entry.path())?;
        }
    }
    Ok(())
}
pub(super) fn arm(root: &Path, tmp: TempDir, task: &Task<'_>) -> Result<()> {
    let pending = root.join(PENDING);
    ensure(!pending.try_exists()?)?;
    let db = tmp.path().join(FILE);
    ensure(files::regular(&db)?.is_file())?;
    File::options().write(true).open(&db)?.sync_all()?;
    publish(
        &tmp.path().join("approved"),
        file_hash(&db, task)?.as_bytes(),
    )?;
    task.check()?;
    sync(tmp.path())?;
    fs::rename(tmp.path(), pending)?;
    sync(root)
}
pub fn cancel_pending(root: &Path) -> Result<()> {
    let p = root.join(PENDING);
    ensure(files::regular(&p)?.is_dir() && !p.join("old").try_exists()?)?;
    fs::remove_dir_all(p)?;
    sync(root)
}
fn verify(p: &Path, task: &Task<'_>) -> Result<()> {
    let path = p.join(FILE);
    ensure(read(&p.join("approved"), 64)? == file_hash(&path, task)?.as_bytes())?;
    for name in &PARTS[1..4] {
        ensure(!p.join(name).try_exists()?)?;
    }
    let db = connect(&path, false)?;
    database::validate(&db)?;
    // Publish only the exact managed inventory. Even a linked-only profile
    // installs the staged directory, so validate it independently of rows.
    let objects = p.join("objects");
    ensure(files::regular(&objects)?.is_dir())?;
    let mut counts = std::collections::BTreeMap::new();
    let mut seen = BTreeSet::new();
    for (a, source) in database::inventory(&db)? {
        if let Some(path) = source {
            ensure(path.is_empty())?;
            continue;
        }
        if seen.insert((a.workspace.clone(), a.hash.clone(), a.size)) {
            *counts.entry(a.workspace.clone()).or_insert(0usize) += 1;
            copy(
                &mut database::source_file(p, &a, &None)?,
                a.size,
                &a.hash,
                &mut std::io::sink(),
                task,
            )?;
        }
    }
    // Each expected path was opened and hashed above. Reject extra entries
    // without traversing anything outside those checked directories.
    let exact = |path: &Path, count: usize| -> Result<()> {
        let mut entries = path.read_dir()?;
        for _ in 0..count {
            entries.next().ok_or(Error::Damaged)??;
        }
        ensure(entries.next().is_none())
    };
    exact(&objects, counts.len())?;
    for (owner, count) in counts {
        exact(&objects.join(owner), count)?;
    }
    Ok(())
}
fn archive(root: &Path, p: &Path, prefix: &str) -> Result<()> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| Error::Worker)?;
    fs::rename(p, root.join(format!("{prefix}-{}", digest(&bytes))))?;
    sync(root)
}
fn rollback(root: &Path, p: &Path) -> Result<()> {
    let old = p.join("old");
    ensure(files::regular(&old)?.is_dir())?;
    // Each rename is idempotent, including a second crash during rollback.
    for name in PARTS {
        let saved = old.join(name);
        let current = root.join(name);
        let staged = p.join(name);
        if saved.try_exists()? {
            if current.try_exists()? {
                ensure(!staged.try_exists()?)?;
                fs::rename(&current, &staged)?;
                sync(p)?;
                sync(root)?;
            }
            fs::rename(&saved, &current)?;
            sync(&old)?;
            sync(root)?;
        }
    }
    archive(root, p, "restore-interrupted")
}
fn switch(root: &Path, p: &Path) -> Result<()> {
    let old = p.join("old");
    fs::create_dir(&old)?;
    sync(p)?;
    for name in PARTS {
        let source = root.join(name);
        if source.try_exists()? {
            files::regular(&source)?;
            fs::rename(&source, old.join(name))?;
            sync(&old)?;
            sync(root)?;
        }
    }
    // A profile without managed assets may have no objects directory.
    // Save an empty one so rollback can always quarantine incoming bytes,
    // even if publication stops between the two renames.
    if !old.join("objects").try_exists()? {
        files::directory(&old.join("objects"))?;
        sync(&old)?;
    }
    for name in ["objects", FILE] {
        fs::rename(p.join(name), root.join(name))?;
        sync(root)?;
        sync(p)?;
    }
    database::validate(&connect(&root.join(FILE), false)?)?;
    archive(root, p, "restore-previous")
}
pub fn startup(root: &Path) -> Result<Profile> {
    fs::create_dir_all(root)?;
    let path = root.join("profile.lock");
    if !path.try_exists()? {
        publish(&path, b"VKM")?;
    }
    let lock = files::open(&path)?;
    lock.try_lock().map_err(|_| Error::Busy)?;
    let p = root.join(PENDING);
    let _ = cleanup(root);
    let mut outcome = "idle";
    if p.try_exists()? {
        ensure(files::regular(&p)?.is_dir())?;
        if p.join("old").try_exists()? {
            rollback(root, &p)?;
            outcome = "rolledBack";
        } else {
            let task = Task {
                stop: &AtomicBool::new(false),
                report: &|_, _, _| {},
            };
            let prepare = || -> Result<()> {
                verify(&p, &task)?;
                // This second snapshot includes even writes made after the restore was
                // requested. Refuse to replace a database that cannot be backed up.
                let vault = Vault::safety(root)?;
                let summary = vault.create(root, false, false, &task)?;
                vault.inspect(summary["id"].as_str().ok_or(Error::Backup)?, 0, &task)?;
                Ok(())
            };
            if prepare().is_err() {
                archive(root, &p, "restore-rejected")?;
                outcome = "rejected";
            } else if switch(root, &p).is_err() {
                rollback(root, &p)?;
                outcome = "rolledBack";
            } else {
                outcome = "restored";
            }
        }
    }
    Ok(Profile {
        _lock: lock,
        outcome,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rollback_isolates_incoming_assets_even_with_no_previous_store() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        fs::write(root.join(FILE), b"original")?;
        let pending = root.join(PENDING);
        fs::create_dir_all(pending.join("objects"))?;
        fs::write(pending.join("objects/incoming"), b"private")?;
        // Failure after the incoming object store moved but before database publication.
        assert!(switch(root, &pending).is_err());
        assert!(root.join("objects/incoming").exists());
        assert_eq!(startup(root)?.outcome, "rolledBack");
        assert_eq!(fs::read(root.join(FILE))?, b"original");
        assert!(!root.join("objects/incoming").exists());
        let archive = root
            .read_dir()?
            .flatten()
            .find(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("restore-interrupted")
            })
            .unwrap();
        assert_eq!(
            fs::read(archive.path().join("objects/incoming"))?,
            b"private"
        );
        assert_eq!(startup(root)?.outcome, "idle");
        Ok(())
    }
}
