//! Transfer capabilities are issued only by native pickers. Relative source
//! names are for display and link resolution, never accepted as read paths.
mod raster;
use crate::{
    domain::ensure,
    error::{Error, Result},
    files,
};
pub use raster::{Format, Output};
use serde_json::{json, Value};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::SystemTime,
};
use tempfile::{NamedTempFile, TempDir};

fn safe_name(name: &str) -> Result<()> {
    ensure(
        !name.trim().is_empty()
            && name.len() <= 240
            && !name.starts_with(['.', ' '])
            && !name.ends_with(['.', ' '])
            && !name.chars().any(|c| {
                c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
            })
            && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']),
    )?;
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_uppercase();
    ensure(
        !matches!(
            stem.as_str(),
            "CON" | "AUX" | "PRN" | "NUL" | "CONIN$" | "CONOUT$"
        ) && !((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.chars().count() == 4
            && stem.ends_with(char::is_numeric)),
    )
}
fn directory(root: &Path, dir: &Path) -> Result<PathBuf> {
    ensure(dir.is_absolute())?;
    #[cfg(windows)]
    ensure(
        matches!(dir.components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_))),
    )?;
    for d in dir.ancestors() {
        #[cfg(target_os = "macos")]
        if d == Path::new("/var") || d == Path::new("/tmp") {
            continue;
        }
        ensure(files::regular(d)?.is_dir())?;
    }
    let path = dir.canonicalize()?;
    ensure(!path.starts_with(root.canonicalize()?))?;
    Ok(path)
}
pub struct Publication {
    path: PathBuf,
    temp: NamedTempFile,
}
impl Publication {
    pub fn new(root: &Path, path: PathBuf, extensions: &[&str]) -> Result<Self> {
        let parent = directory(root, path.parent().ok_or(Error::Invalid)?)?;
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or(Error::Invalid)?;
        safe_name(name)?;
        ensure(
            path.extension()
                .and_then(|s| s.to_str())
                .is_some_and(|s| extensions.iter().any(|ext| s.eq_ignore_ascii_case(ext))),
        )?;
        let path = parent.join(name);
        if path.try_exists()? {
            return Err(Error::Conflict);
        }
        let temp = NamedTempFile::new_in(parent)?;
        Ok(Self { path, temp })
    }
    pub fn file(&mut self) -> &mut File {
        self.temp.as_file_mut()
    }
    pub fn publish(self, stop: &AtomicBool) -> Result<()> {
        self.temp.as_file().sync_all()?;
        check(stop)?;
        self.temp
            .persist_noclobber(self.path)
            .map_err(|e| Error::from(e.error))?;
        Ok(())
    }
}
pub fn check(stop: &AtomicBool) -> Result<()> {
    if stop.load(Ordering::Acquire) {
        Err(Error::Cancelled)
    } else {
        Ok(())
    }
}

// Staging directory and target are siblings. The random final suffix makes
// simultaneous exports independent even on case-insensitive volumes.
pub struct Folder {
    dir: TempDir,
    target: PathBuf,
    count: usize,
    total: usize,
    current: Option<(File, usize)>,
}
impl Folder {
    pub fn new(root: &Path, parent: &Path) -> Result<Self> {
        let parent = directory(root, parent)?;
        let dir = tempfile::Builder::new()
            .prefix(".vkm-stage-")
            .tempdir_in(&parent)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700))?;
        }
        let target = parent.join(format!("VKM Notes {}", nonce()?));
        Ok(Self {
            dir,
            target,
            count: 0,
            total: 0,
            current: None,
        })
    }
    pub fn begin(&mut self, name: &str, size: usize) -> Result<()> {
        safe_name(name)?;
        ensure(
            matches!(name.rsplit_once('.'), Some((_, "html" | "md" | "txt")))
                && size <= 4 * 1024 * 1024
                && self.count < 10000
                && self.total + size <= 1024 * 1024 * 1024
                && self.current.is_none(),
        )?;
        let file = File::create_new(self.dir.path().join(name))?;
        self.current = Some((file, size));
        self.count += 1;
        self.total += size;
        if size == 0 {
            self.push(&[])?
        }
        Ok(())
    }
    pub fn push(&mut self, bytes: &[u8]) -> Result<()> {
        let (f, left) = self.current.as_mut().ok_or(Error::Invalid)?;
        ensure(bytes.len() <= *left)?;
        f.write_all(bytes)?;
        *left -= bytes.len();
        if *left == 0 {
            f.sync_all()?;
            self.current = None;
        }
        Ok(())
    }
    pub fn publish(self, stop: &AtomicBool) -> Result<()> {
        ensure(self.count > 0 && self.current.is_none() && !self.target.try_exists()?)?;
        check(stop)?;
        fs::rename(self.dir.path(), self.target)?;
        let _ = self.dir.keep();
        Ok(())
    }
}
pub fn nonce() -> Result<String> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| Error::Worker)?;
    Ok(format!("{:032x}", u128::from_le_bytes(bytes)))
}

struct Entry {
    path: PathBuf,
    name: String,
    size: u64,
    modified: SystemTime,
}
#[derive(Default)]
pub struct Sources {
    entries: Vec<Entry>,
    skipped: usize,
    seen: usize,
}
impl Sources {
    pub fn scan(root: &Path, paths: Vec<PathBuf>, folder: bool, stop: &AtomicBool) -> Result<Self> {
        ensure(!paths.is_empty() && paths.len() <= 10000)?;
        let mut result = Self::default();
        for path in paths {
            if folder {
                directory(root, &path)?;
                result.visit(root, &path, &path, 0, stop)?;
            } else {
                let base = path.parent().ok_or(Error::Invalid)?.to_owned();
                result.add(root, &base, path)?;
            }
        }
        result.entries.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(result)
    }
    fn visit(
        &mut self,
        root: &Path,
        base: &Path,
        dir: &Path,
        depth: usize,
        stop: &AtomicBool,
    ) -> Result<()> {
        ensure(depth <= 32)?;
        for entry in fs::read_dir(dir)? {
            check(stop)?;
            self.seen += 1;
            ensure(self.seen <= 10000)?;
            let p = entry?.path();
            if p.file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with('.'))
            {
                self.skipped += 1;
                continue;
            }
            match files::regular(&p) {
                Ok(m) if m.is_dir() && directory(root, &p).is_ok() => {
                    self.visit(root, base, &p, depth + 1, stop)?
                }
                Ok(m) if m.is_file() => self.add(root, base, p)?,
                _ => self.skipped += 1,
            }
        }
        Ok(())
    }
    fn add(&mut self, root: &Path, base: &Path, path: PathBuf) -> Result<()> {
        let name = path
            .strip_prefix(base)
            .ok()
            .and_then(|n| n.to_str())
            .map(|n| n.replace(std::path::MAIN_SEPARATOR, "/"));
        let Some(name) =
            name.filter(|n| n.len() <= 1024 && n.split('/').all(|s| safe_name(s).is_ok()))
        else {
            self.skipped += 1;
            return Ok(());
        };
        if files::external(root, &path).is_err() {
            self.skipped += 1;
            return Ok(());
        }
        let m = files::regular(&path)?;
        self.entries.push(Entry {
            path,
            name,
            size: m.len(),
            modified: m.modified()?,
        });
        Ok(())
    }
    pub fn summary(&self) -> Value {
        json!({"count":self.entries.len(),"skipped":self.skipped})
    }
    pub fn list(&self, offset: usize) -> Value {
        Value::Array(
            self.entries
                .iter()
                .enumerate()
                .skip(offset)
                .take(100)
                .map(|(index, e)| json!({"index":index,"path":e.name,"size":e.size}))
                .collect(),
        )
    }
    pub fn path(&self, root: &Path, index: usize) -> Result<PathBuf> {
        let e = self.entries.get(index).ok_or(Error::Invalid)?;
        files::external(root, &e.path)?;
        let m = files::regular(&e.path)?;
        if m.len() != e.size || m.modified()? != e.modified {
            return Err(Error::Conflict);
        }
        Ok(e.path.clone())
    }
    pub fn read(&self, root: &Path, index: usize) -> Result<Vec<u8>> {
        let path = self.path(root, index)?;
        let mut data = Vec::new();
        const MAX: u64 = 480 * 1024;
        ensure(self.entries[index].size <= MAX)?;
        files::open(&path)?.take(MAX + 1).read_to_end(&mut data)?;
        ensure(data.len() as u64 == self.entries[index].size)?;
        self.path(root, index)?;
        Ok(data)
    }
}
pub fn package(root: &Path, path: &Path) -> Result<File> {
    files::external(root, path)?;
    ensure(
        path.extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("vkm")),
    )?;
    files::open(path)
}
