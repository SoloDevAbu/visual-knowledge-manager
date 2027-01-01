//! Immutable local snapshots. A digest-named manifest is the commit record.
//! No paths, SQL or archive names supplied by the webview are interpreted here.
mod activate;
pub use database::diagnostics;
mod database;
mod vault;
pub use activate::{cancel_pending, startup, Profile};
pub use vault::Vault;

use super::{connect, portable, Store, FILE, VERSION};
use crate::{
    domain::{ensure, valid_id},
    error::{Error, Result},
    files,
};
use rusqlite::{
    backup::{Backup, StepResult},
    Connection,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, File},
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::{NamedTempFile, TempDir};

const CHUNK: u64 = 1024 * 1024;
const MAX_DB: u64 = 64 * 1024 * CHUNK;
const MAX_BYTES: u64 = 1024 * 1024 * CHUNK;
const MAX_ROWS: usize = 100_000;
const MAX_MANIFEST: u64 = 32 * CHUNK;
const MAX_SNAPSHOTS: usize = 1000;
pub type Report<'a> = &'a dyn Fn(&str, u64, u64);
pub struct Task<'a> {
    pub stop: &'a AtomicBool,
    pub report: Report<'a>,
}
impl Task<'_> {
    fn check(&self) -> Result<()> {
        if self.stop.load(Ordering::Acquire) {
            Err(Error::Cancelled)
        } else {
            Ok(())
        }
    }
    fn progress(&self, phase: &str, n: u64, total: u64) -> Result<()> {
        (self.report)(phase, n, total);
        self.check()
    }
}
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn digest(data: &[u8]) -> String {
    portable::hex(&Sha256::digest(data))
}
fn hash_ok(s: &str) -> bool {
    s.len() == 64
        && s.as_bytes()
            .iter()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
fn sync(dir: &Path) -> Result<()> {
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}
fn read(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let f = files::open(path)?;
    ensure(f.metadata()?.len() <= limit)?;
    f.take(limit + 1).read_to_end(&mut bytes)?;
    ensure(bytes.len() as u64 <= limit)?;
    Ok(bytes)
}
fn publish(path: &Path, data: &[u8]) -> Result<()> {
    let parent = path.parent().ok_or(Error::Invalid)?;
    let mut tmp = tempfile::Builder::new()
        .prefix(".pending-")
        .tempfile_in(parent)?;
    tmp.write_all(data)?;
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(path)
        .map_err(|e| Error::from(e.error))?;
    sync(parent)
}
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Asset {
    workspace: String,
    id: String,
    hash: String,
    size: u64,
    linked: bool,
    trash: bool,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u32,
    schema: i64,
    time: u64,
    automatic: bool,
    include: bool,
    size: u64,
    chunks: Vec<String>,
    assets: Vec<Asset>,
    workspaces: u64,
    boards: u64,
    items: u64,
    missing: u64,
}
impl Manifest {
    fn validate(&self) -> Result<()> {
        if self.version != 1 || self.schema != VERSION {
            return Err(Error::Newer);
        }
        ensure(
            self.size > 0
                && self.size <= MAX_DB
                && self.chunks.len() as u64 == self.size.div_ceil(CHUNK)
                && self.chunks.iter().all(|s| hash_ok(s))
                && self.assets.len() <= MAX_ROWS,
        )?;
        let mut total = self.size;
        for a in &self.assets {
            ensure(
                valid_id(&a.workspace)
                    && valid_id(&a.id)
                    && hash_ok(&a.hash)
                    && a.size <= MAX_BYTES,
            )?;
            total = total.checked_add(a.size).ok_or(Error::Invalid)?;
            ensure(total <= MAX_BYTES)?;
        }
        Ok(())
    }
    fn objects(&self) -> impl Iterator<Item = &Asset> {
        self.assets.iter().filter(|a| !a.linked || self.include)
    }
    fn summary(&self, id: &str) -> Value {
        let linked = self.assets.iter().filter(|a| a.linked).count();
        json!({"id":id,"time":self.time,"automatic":self.automatic,"schema":self.schema,"managed":self.assets.len()-linked,"linked":linked,"included":self.include,"missing":self.missing,"workspaces":self.workspaces,"boards":self.boards,"items":self.items,"bytes":self.size+self.objects().map(|a|a.size).sum::<u64>()})
    }
}
fn copy(
    file: &mut File,
    size: u64,
    hash: &str,
    out: &mut dyn Write,
    task: &Task<'_>,
) -> Result<()> {
    let meta = file.metadata()?;
    if meta.len() != size {
        return Err(Error::Damaged);
    }
    let mut sum = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    let mut left = size;
    while left > 0 {
        task.check()?;
        let n = left.min(buf.len() as u64) as usize;
        let bytes = &mut buf[..n];
        file.read_exact(bytes)?;
        sum.update(&*bytes);
        out.write_all(bytes)?;
        left -= bytes.len() as u64;
    }
    let after = file.metadata()?;
    if portable::hex(&sum.finalize()) != hash
        || after.len() != size
        || after.modified().ok() != meta.modified().ok()
    {
        return Err(Error::Damaged);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{self, ErrorKind};

    struct FailingVolume(ErrorKind);
    impl Write for FailingVolume {
        fn write(&mut self, _: &[u8]) -> io::Result<usize> {
            Err(self.0.into())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    #[test]
    fn failed_stream_never_reports_verified() {
        let stop = AtomicBool::new(false);
        let task = Task {
            stop: &stop,
            report: &|_, _, _| {},
        };
        for (cause, expected) in [
            (ErrorKind::StorageFull, Error::Disk),
            (ErrorKind::PermissionDenied, Error::Permission),
        ] {
            let mut f = tempfile::tempfile().unwrap();
            f.write_all(b"asset").unwrap();
            f.rewind().unwrap();
            assert_eq!(
                copy(
                    &mut f,
                    5,
                    &digest(b"asset"),
                    &mut FailingVolume(cause),
                    &task
                ),
                Err(expected)
            );
        }
    }
}
