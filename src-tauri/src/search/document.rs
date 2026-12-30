//! A private stream for the indexing lane, independent of active previews.
//! Resolve the Source on a reader, then open and read on the transfer thread.
use crate::{
    domain::{ensure, valid_id, MAX_RESPONSE},
    error::{Error, Result},
    files::preview::Stream,
    storage::{assets::Source, Store},
};
use std::{path::Path, sync::atomic::AtomicBool};

pub struct Document {
    stream: Stream,
    workspace: String,
    id: String,
    revision: i64,
    hash: String,
    offset: usize,
    size: usize,
}
impl Document {
    pub fn open(root: &Path, w: &str, source: &Source, stop: &AtomicBool) -> Result<Self> {
        let badge = &source.asset.badge;
        ensure(
            valid_id(w) && badge.status == "available" && (1..=16_777_216).contains(&badge.bytes),
        )?;
        ensure(
            badge.media.starts_with("text/")
                || matches!(badge.media.as_str(), "application/pdf" | "application/json")
                || matches!(
                    source.asset.name.to_ascii_lowercase().rsplit('.').next(),
                    Some("md" | "csv")
                ),
        )?;
        let stream = Stream::verified(root, w, source, stop)?;
        Ok(Self {
            stream,
            workspace: w.into(),
            id: badge.id.clone(),
            revision: badge.revision,
            hash: source.asset.hash.clone(),
            offset: 0,
            size: badge.bytes as usize,
        })
    }
    // Never expose offsets, source paths or the live viewer's capability.
    pub fn chunk(&mut self, reader: &Store, stop: &AtomicBool) -> Result<Option<Vec<u8>>> {
        let current = reader.file(&self.workspace, &self.id)?.asset;
        if current.badge.revision != self.revision
            || current.hash != self.hash
            || current.badge.status != "available"
        {
            return Err(Error::Conflict);
        }
        if self.offset == self.size {
            return Ok(None);
        }
        let data = self.stream.read(
            self.offset as u64,
            MAX_RESPONSE.min(self.size - self.offset),
            false,
            stop,
        )?;
        self.offset += data.len();
        Ok(Some(data))
    }
}
