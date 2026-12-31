//! Portable document stream, never an executable SQLite database or file tree.
mod records;
mod restore;
mod stage;

use super::{assets, Store};
use crate::{
    domain::{ensure, title_ok, valid_id},
    error::{Error, Result},
    files,
};
use records::Row;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
pub use stage::reconcile;
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufReader, BufWriter, Read, Seek, Write},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

const MAGIC: &[u8; 8] = b"VKM\x1a\r\n\x01\0";
const MAX_FILE: u64 = 64 << 30;
const MAX_DATA: u64 = 2 << 30;
const MAX_ROWS: usize = 1_000_000;
const MAX_ASSETS: usize = 100_000;
const MAX_RECORD: usize = 1 << 20;
const TEMPLATE_CHARS: usize = 131072;
const TEMPLATE_BYTES: usize = 2 << 20;
const BLOCK: usize = 128 * 1024;
type Progress<'a> = &'a dyn Fn(u64, u64);

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u32,
    workspace: String,
    title: String,
    board: Option<String>,
    embed: bool,
}
struct Blob {
    id: String,
    bytes: u64,
    media: String,
}
struct PartialTemplate {
    id: String,
    name: String,
    version: u8,
    next: u8,
    bytes: usize,
}
struct Inventory {
    captures: usize,
    templates: usize,
    partial: Option<PartialTemplate>,
    manifest: Manifest,
    blobs: BTreeMap<String, Blob>,
    records: usize,
    items: usize,
    boards: usize,
    assets: usize,
    missing: usize,
    metadata: u64,
    binary: u64,
}
fn hash_ok(v: &str) -> bool {
    v.len() == 64
        && v.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
fn check(stop: &AtomicBool) -> Result<()> {
    if stop.load(Ordering::Acquire) {
        Err(Error::Cancelled)
    } else {
        Ok(())
    }
}
fn parse<T: serde::de::DeserializeOwned>(data: &[u8]) -> Result<T> {
    serde_json::from_slice(data).map_err(|_| Error::Invalid)
}
pub(super) fn hex(b: &[u8]) -> String {
    b.iter().map(|n| format!("{n:02x}")).collect()
}
impl Inventory {
    fn new(manifest: Manifest) -> Result<Self> {
        if manifest.version != 1 {
            return Err(Error::Newer);
        }
        ensure(
            valid_id(&manifest.workspace)
                && title_ok(&manifest.title)
                && manifest.board.as_deref().is_none_or(valid_id),
        )?;
        Ok(Self {
            captures: 0,
            templates: 0,
            partial: None,
            manifest,
            blobs: BTreeMap::new(),
            records: 0,
            items: 0,
            boards: 0,
            assets: 0,
            missing: 0,
            metadata: 0,
            binary: 0,
        })
    }
    fn track(&mut self, row: &Row, len: usize) -> Result<bool> {
        self.records += 1;
        self.metadata += 4 + len as u64;
        ensure(len <= MAX_RECORD && self.records <= MAX_ROWS && self.metadata <= MAX_DATA)?;
        ensure((self.records == 1) == matches!(row, Row::Workspace(..)))?;
        ensure(self.partial.is_none() || matches!(row, Row::Template(..)))?;
        match row {
            Row::Capture(id, kind, state) => {
                ensure(
                    self.manifest.board.is_none()
                        && valid_id(id)
                        && matches!(kind.as_str(), "file" | "bookmark" | "text" | "note")
                        && matches!(state.as_str(), "inbox" | "filed" | "archived"),
                )?;
                self.captures += 1;
            }
            Row::Template(id, name, version, part, last, fragment) => {
                ensure(
                    self.manifest.board.is_none()
                        && valid_id(id)
                        && title_ok(name)
                        && matches!(version, 1 | 2)
                        && *part < 16
                        && *last <= 1,
                )?;
                let count = fragment.chars().count();
                ensure(
                    count > 0 && count <= TEMPLATE_CHARS && (*last == 1 || count == TEMPLATE_CHARS),
                )?;
                let current = self.partial.get_or_insert_with(|| PartialTemplate {
                    id: id.clone(),
                    name: name.clone(),
                    version: *version,
                    next: 0,
                    bytes: 0,
                });
                ensure(
                    current.id == *id
                        && current.name == *name
                        && current.version == *version
                        && current.next == *part,
                )?;
                current.next += 1;
                current.bytes += fragment.len();
                ensure(current.bytes <= TEMPLATE_BYTES)?;
                if *last == 1 {
                    self.partial = None;
                    self.templates += 1;
                }
            }
            Row::Board(id, ..) => {
                ensure(self.manifest.board.as_ref().is_none_or(|b| b == id))?;
                self.boards += 1;
            }
            Row::Item(..) => self.items += 1,
            Row::Asset(id, _, bytes, media, _, _, name, hash, linked) => {
                self.assets += 1;
                ensure(
                    self.assets <= MAX_ASSETS
                        && valid_id(id)
                        && *bytes <= MAX_FILE
                        && media.len() <= 80,
                )?;
                if let (Some(hash), Some(name)) = (hash, name) {
                    ensure(
                        hash_ok(hash)
                            && title_ok(name)
                            && !matches!(name.as_str(), "." | "..")
                            && !media.is_empty()
                            && media
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"!#$&^_-.+/".contains(&b))
                            && !name.contains([
                                '/', '\\', '\u{202e}', '\u{202d}', '\u{2066}', '\u{2067}',
                                '\u{2068}', '\u{2069}',
                            ]),
                    )?;
                    if *linked && !self.manifest.embed {
                        self.missing += 1;
                    } else if let Some(old) = self.blobs.get(hash) {
                        ensure(old.bytes == *bytes && old.media == *media)?;
                        return Ok(true);
                    } else {
                        self.binary += bytes;
                        ensure(self.binary <= MAX_FILE)?;
                        self.blobs.insert(
                            hash.clone(),
                            Blob {
                                id: id.clone(),
                                bytes: *bytes,
                                media: media.clone(),
                            },
                        );
                    }
                } else {
                    ensure(name.is_none() && hash.is_none() && !*linked)?;
                    self.missing += 1;
                }
            }
            _ => (),
        }
        Ok(false)
    }
    fn summary(&self, workspace: &str, checksum: &str, bytes: u64) -> Result<Value> {
        ensure(self.partial.is_none())?;
        ensure(self.records > 0 && (self.manifest.board.is_none() || self.boards == 1))?;
        Ok(
            json!({"workspace":workspace,"captures":self.captures,"templates":self.templates,"title":self.manifest.title,"boards":self.boards,"items":self.items,"assets":self.assets,"bytes":bytes,"missing":self.missing,"checksum":checksum}),
        )
    }
}

struct Sink<'a> {
    out: BufWriter<&'a mut File>,
    hash: Sha256,
    bytes: u64,
}
impl Sink<'_> {
    fn push(&mut self, b: &[u8]) -> Result<()> {
        self.bytes += b.len() as u64;
        ensure(self.bytes + 32 <= MAX_FILE)?;
        self.hash.update(b);
        self.out.write_all(b)?;
        Ok(())
    }
    fn frame(&mut self, b: &[u8]) -> Result<()> {
        ensure(b.len() <= MAX_RECORD)?;
        self.push(&(b.len() as u32).to_le_bytes())?;
        self.push(b)
    }
}

#[allow(clippy::too_many_arguments)]
pub fn export(
    db: &mut Store,
    root: &Path,
    workspace: &str,
    board: Option<&str>,
    embed: bool,
    output: &mut File,
    cancel: &AtomicBool,
    progress: Progress<'_>,
) -> Result<Value> {
    check(cancel)?;
    ensure(
        valid_id(workspace)
            && board.is_none_or(valid_id)
            && output.metadata()?.len() == 0
            && output.stream_position()? == 0,
    )?;
    let tx = db.0.transaction()?;
    let title = tx.query_row(
        "SELECT title FROM workspaces WHERE id=?",
        [workspace],
        |r| r.get(0),
    )?;
    let mut inv = Inventory::new(Manifest {
        version: 1,
        workspace: workspace.into(),
        title,
        board: board.map(str::to_owned),
        embed,
    })?;
    let mut sink = Sink {
        out: BufWriter::with_capacity(BLOCK, output),
        hash: Sha256::new(),
        bytes: 0,
    };
    sink.push(MAGIC)?;
    sink.frame(&serde_json::to_vec(&inv.manifest).map_err(|_| Error::Invalid)?)?;
    for sql in records::select() {
        let mut stmt = tx.prepare(&sql)?;
        let mut rows = stmt.query(params![workspace, board])?;
        while let Some(r) = rows.next()? {
            check(cancel)?;
            let data: String = r.get(0)?;
            let row: Row = parse(data.as_bytes())?;
            if inv.track(&row, data.len())? {
                if let Row::Asset(id, ..) = row {
                    // Verify duplicate linked identities even though the stream
                    // will contain exactly one copy of their shared bytes.
                    files::verify(
                        root,
                        workspace,
                        &assets::source(&tx, workspace, &id)?,
                        cancel,
                    )?;
                }
            }
            sink.frame(data.as_bytes())?;
            if inv.records.is_multiple_of(256) {
                progress(sink.bytes, 0)
            }
        }
    }
    // A template snapshot can be larger than a record. Split at Unicode
    // boundaries before JSON quoting, keeping at most one snapshot in memory.
    if board.is_none() {
        let mut stmt = tx.prepare(
            "SELECT id,name,version,body FROM board_templates WHERE workspace=? ORDER BY id",
        )?;
        let mut rows = stmt.query([workspace])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let name: String = row.get(1)?;
            let version: u8 = row.get(2)?;
            let body: String = row.get(3)?;
            ensure(!body.is_empty() && body.len() <= TEMPLATE_BYTES)?;
            let mut rest = body.as_str();
            for part in 0..16 {
                check(cancel)?;
                let end = rest
                    .char_indices()
                    .nth(TEMPLATE_CHARS)
                    .map_or(rest.len(), |(i, _)| i);
                let (fragment, tail) = rest.split_at(end);
                let data =
                    json!({"template":[id,name,version,part,u8::from(tail.is_empty()),fragment]})
                        .to_string();
                inv.track(&parse(data.as_bytes())?, data.len())?;
                sink.frame(data.as_bytes())?;
                rest = tail;
                if rest.is_empty() {
                    break;
                }
            }
            ensure(rest.is_empty())?;
            progress(sink.bytes, 0);
        }
    }
    sink.frame(&[])?;
    let bytes = sink.bytes + inv.binary + 32;
    ensure(bytes <= MAX_FILE)?;
    let mut buf = vec![0; BLOCK];
    for (hash, blob) in &inv.blobs {
        check(cancel)?;
        let source = assets::source(&tx, workspace, &blob.id)?;
        let mut file = files::open(&files::location(root, workspace, &source)?)?;
        let meta = file.metadata()?;
        ensure(meta.len() == blob.bytes)?;
        let mut digest = Sha256::new();
        let mut left = blob.bytes;
        while left > 0 {
            check(cancel)?;
            let chunk = &mut buf[..left.min(BLOCK as u64) as usize];
            file.read_exact(chunk)?;
            digest.update(&*chunk);
            sink.push(chunk)?;
            left -= chunk.len() as u64;
            progress(sink.bytes, bytes);
        }
        let after = file.metadata()?;
        if hex(&digest.finalize()) != *hash
            || after.len() != blob.bytes
            || after.modified().ok() != meta.modified().ok()
        {
            return Err(Error::Conflict);
        }
    }
    check(cancel)?;
    let sum = sink.hash.finalize();
    sink.out.write_all(&sum)?;
    sink.out.flush()?;
    tx.commit()?;
    inv.summary(workspace, &hex(&sum), bytes)
}

struct Input<'a> {
    file: BufReader<&'a mut File>,
    hash: Sha256,
    pos: u64,
}
impl Input<'_> {
    fn read(&mut self, b: &mut [u8]) -> Result<()> {
        self.file.read_exact(b).map_err(|_| Error::Damaged)?;
        self.hash.update(&*b);
        self.pos += b.len() as u64;
        Ok(())
    }
    fn frame(&mut self, b: &mut Vec<u8>) -> Result<()> {
        let mut size = [0; 4];
        self.read(&mut size)?;
        let len = u32::from_le_bytes(size) as usize;
        ensure(len <= MAX_RECORD)?;
        b.resize(len, 0);
        self.read(b)
    }
}
fn receive(
    file: &mut File,
    cancel: &AtomicBool,
    progress: Progress<'_>,
    mut stage: Option<&mut stage::Stage>,
) -> Result<(Inventory, String, u64)> {
    check(cancel)?;
    file.rewind()?;
    let size = file.metadata()?.len();
    ensure(size <= MAX_FILE)?;
    let mut input = Input {
        file: BufReader::with_capacity(BLOCK, file),
        pos: 0,
        hash: Sha256::new(),
    };
    let mut magic = [0; 8];
    input.read(&mut magic)?;
    ensure(magic[..6] == MAGIC[..6])?;
    if &magic != MAGIC {
        return Err(Error::Newer);
    }
    let mut b = Vec::new();
    input.frame(&mut b)?;
    let mut inv = Inventory::new(parse(&b)?)?;
    loop {
        check(cancel)?;
        input.frame(&mut b)?;
        if b.is_empty() {
            break;
        }
        inv.track(&parse(&b)?, b.len())?;
        if let Some(s) = stage.as_mut() {
            s.record(&b)?
        }
        if inv.records.is_multiple_of(256) {
            progress(input.pos, size)
        }
    }
    ensure(input.pos + inv.binary + 32 == size)?;
    b.resize(BLOCK, 0);
    for (hash, blob) in &inv.blobs {
        check(cancel)?;
        let mut out = stage.as_mut().map(|s| s.create(hash)).transpose()?;
        let mut digest = Sha256::new();
        let mut left = blob.bytes;
        while left > 0 {
            check(cancel)?;
            let chunk = &mut b[..left.min(BLOCK as u64) as usize];
            input.read(chunk)?;
            if left == blob.bytes {
                ensure(files::media(&chunk[..chunk.len().min(512)]) == blob.media)?
            }
            digest.update(&*chunk);
            if let Some(f) = out.as_mut() {
                f.write_all(chunk)?
            }
            left -= chunk.len() as u64;
            progress(input.pos, size);
        }
        if blob.bytes == 0 {
            ensure(blob.media == "application/octet-stream")?
        }
        if let Some(f) = out {
            f.sync_all()?
        }
        if hex(&digest.finalize()) != *hash {
            return Err(Error::Damaged);
        }
    }
    let mut expected = [0; 32];
    input.file.read_exact(&mut expected)?;
    if input.hash.finalize()[..] != expected || input.file.get_ref().metadata()?.len() != size {
        return Err(Error::Damaged);
    }
    check(cancel)?;
    Ok((inv, hex(&expected), size))
}
pub fn inspect(file: &mut File, cancel: &AtomicBool) -> Result<Value> {
    let (inv, checksum, size) = receive(file, cancel, &|_, _| {}, None)?;
    inv.summary(&inv.manifest.workspace, &checksum, size)
}

pub fn import(
    db: &mut Store,
    root: &Path,
    file: &mut File,
    expected: &str,
    cancel: &AtomicBool,
    progress: Progress<'_>,
) -> Result<Value> {
    stage(root, file, expected, cancel, progress)?.apply(db, cancel)
}

/// Verified data is private until apply publishes it as a new workspace.
/// Dropping an unapplied bundle releases all temporary files and staged objects.
pub struct Prepared {
    inventory: Inventory,
    storage: stage::Stage,
    summary: Value,
}
impl Prepared {
    pub fn apply(mut self, db: &mut Store, cancel: &AtomicBool) -> Result<Value> {
        check(cancel)?;
        restore::apply(db, &self.inventory, &mut self.storage, cancel)?;
        Ok(self.summary)
    }
}

pub fn stage(
    root: &Path,
    file: &mut File,
    expected: &str,
    cancel: &AtomicBool,
    progress: Progress<'_>,
) -> Result<Prepared> {
    ensure(hash_ok(expected))?;
    check(cancel)?;
    let mut stage = stage::Stage::new(root)?;
    let (inv, checksum, size) = receive(file, cancel, progress, Some(&mut stage))?;
    if expected != checksum {
        return Err(Error::Conflict);
    }
    let summary = inv.summary(&stage.id, &checksum, size)?;
    Ok(Prepared {
        inventory: inv,
        storage: stage,
        summary,
    })
}
