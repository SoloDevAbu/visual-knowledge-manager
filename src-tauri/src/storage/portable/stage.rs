//! A random, unregistered workspace is unreachable until the single database
//! commit. The locked receipt covers process death during object publication.
use super::*;
use std::{fs, io::ErrorKind, path::PathBuf};
use tempfile::NamedTempFile;

const PREFIX: &str = "vkm-import-";
const CLAIM: &str = ".incomplete";
pub(super) struct Stage {
    pub id: String,
    pub salt: [u8; 32],
    rows: BufWriter<File>,
    dir: PathBuf,
    receipt: NamedTempFile,
    committed: bool,
}
impl Stage {
    pub fn new(root: &Path) -> Result<Self> {
        let mut salt = [0; 32];
        getrandom::fill(&mut salt).map_err(|_| Error::Worker)?;
        let id = hex(&salt[..16]);
        let incoming = files::staging(root)?;
        let rows = BufWriter::with_capacity(BLOCK, tempfile::tempfile_in(&incoming)?);
        let mut receipt = tempfile::Builder::new()
            .prefix(PREFIX)
            .tempfile_in(&incoming)?;
        receipt.as_file().lock()?;
        receipt.write_all(hex(&salt).as_bytes())?;
        receipt.as_file().sync_all()?;
        let objects = root.join("objects");
        files::directory(&objects)?;
        let dir = objects.join(&id);
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&dir)?;
        let stage = Self {
            id,
            salt,
            rows,
            dir,
            receipt,
            committed: false,
        };
        let mut claim = stage.create(CLAIM)?;
        claim.write_all(hex(&salt).as_bytes())?;
        claim.sync_all()?;
        #[cfg(unix)]
        for p in [&incoming, &objects, &stage.dir] {
            File::open(p)?.sync_all()?
        }
        Ok(stage)
    }
    pub fn record(&mut self, b: &[u8]) -> Result<()> {
        self.rows.write_all(&(b.len() as u32).to_le_bytes())?;
        self.rows.write_all(b)?;
        Ok(())
    }
    pub fn reader(&mut self) -> Result<BufReader<&mut File>> {
        self.rows.flush()?;
        self.rows.get_mut().rewind()?;
        Ok(BufReader::with_capacity(BLOCK, self.rows.get_mut()))
    }
    pub fn create(&self, name: &str) -> Result<File> {
        ensure(hash_ok(name) || name == CLAIM)?;
        Ok(File::create_new(self.dir.join(name))?)
    }
    pub fn sync(&self) -> Result<()> {
        #[cfg(unix)]
        File::open(&self.dir)?.sync_all()?;
        Ok(())
    }
    pub fn commit(&mut self) {
        self.committed = true
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        let _ = finish(&self.dir, self.committed);
        let _ = self.receipt.as_file().unlock();
    }
}

fn finish(dir: &Path, committed: bool) -> Result<()> {
    ensure(files::regular(dir)?.is_dir())?;
    if !committed {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if entry.file_type()?.is_file() && entry.file_name().to_str().is_some_and(hash_ok) {
                fs::remove_file(entry.path())?;
            }
        }
    }
    fs::remove_file(dir.join(CLAIM))?;
    if !committed {
        fs::remove_dir(dir)?
    }
    Ok(())
}

fn token(f: &File) -> Result<String> {
    let mut s = String::new();
    f.take(65).read_to_string(&mut s)?;
    ensure(hash_ok(&s))?;
    Ok(s)
}
pub fn reconcile(root: &Path, db: &Store) -> Result<()> {
    let incoming = files::staging(root)?;
    for e in fs::read_dir(incoming)? {
        let e = e?;
        if !e.file_name().to_string_lossy().starts_with(PREFIX) {
            continue;
        }
        let Ok(receipt) = files::open(&e.path()) else {
            continue;
        };
        if receipt.try_lock().is_err() {
            continue;
        }
        let Ok(nonce) = token(&receipt) else { continue };
        let id = &nonce[..32];
        let objects = root.join("objects");
        files::directory(&objects)?;
        let dir = objects.join(id);
        match fs::symlink_metadata(&dir) {
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Ok(meta) if meta.is_dir() && !meta.is_symlink() => {
                files::directory(&dir)?;
                if let Ok(claim) = files::open(&dir.join(CLAIM)) {
                    if token(&claim).ok().as_ref() != Some(&nonce) {
                        continue;
                    }
                    drop(claim);
                    let committed =
                        db.0.prepare_cached("SELECT 1 FROM workspaces WHERE id=?")?
                            .exists([id])?;
                    finish(&dir, committed)?;
                }
            }
            _ => continue,
        }
        drop(receipt);
        fs::remove_file(e.path())?;
    }
    Ok(())
}
