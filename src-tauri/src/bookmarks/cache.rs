//! Workspace keyed, fixed-size replacement slots. Never persist source bytes.
use crate::{
    domain::{ensure, valid_id},
    error::{Error, Result},
    files::{directory, open, staging},
};
use sha2::{Digest, Sha256};
use std::{
    io::{Cursor, Read, Write},
    path::Path,
};
fn size(icon: bool) -> (u32, u32) {
    if icon {
        (32, 32)
    } else {
        (224, 128)
    }
}
pub fn load(root: &Path, w: &str, key: &str, icon: bool) -> Result<Vec<u8>> {
    ensure(valid_id(w) && key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()))?;
    let base = root.join(if icon { "site-icons" } else { "site-images" });
    directory(&base)?;
    let mut f = open(&base.join(&key[..2]))?;
    let (x, y) = size(icon);
    let mut bytes = vec![0; (x * y * 4) as usize];
    f.read_exact(&mut bytes)?;
    ensure(digest(w, &bytes) == key)?;
    Ok(bytes)
}
fn digest(w: &str, p: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::new();
    for byte in Sha256::new()
        .chain_update(w.as_bytes())
        .chain_update(p)
        .finalize()
    {
        let _ = write!(out, "{byte:02x}");
    }
    out
}
pub fn save(root: &Path, w: &str, bytes: Vec<u8>, icon: bool) -> Result<String> {
    use image::ImageFormat::*;
    ensure(valid_id(w) && bytes.len() <= 2 * 1024 * 1024)?;
    let mut reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    ensure(matches!(reader.format(), Some(Png | Jpeg | WebP | Ico)))?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(3072);
    limits.max_image_height = Some(3072);
    limits.max_alloc = Some(24 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader.decode().map_err(|_| Error::Invalid)?;
    let min = if icon { 12 } else { 64 };
    ensure(decoded.width() >= min && decoded.height() >= min)?;
    let (x, y) = size(icon);
    let small = decoded.thumbnail(x, y);
    let mut out = image::RgbaImage::new(x, y);
    image::imageops::overlay(
        &mut out,
        &small.to_rgba8(),
        ((x - small.width()) / 2).into(),
        ((y - small.height()) / 2).into(),
    );
    let hash = digest(w, &out);
    if load(root, w, &hash, icon).is_err() {
        let mut tmp = tempfile::Builder::new()
            .prefix("part-")
            .tempfile_in(staging(root)?)?;
        tmp.as_file().lock()?;
        tmp.write_all(&out)?;
        tmp.as_file().unlock()?;
        let base = root.join(if icon { "site-icons" } else { "site-images" });
        tmp.persist(base.join(&hash[..2]))
            .map_err(|e| Error::from(e.error))?;
    }
    Ok(hash)
}
