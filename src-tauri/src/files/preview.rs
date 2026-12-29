//! One verified descriptor per active preview. The caller checks the database
//! revision on each read. The descriptor is never reopened to serve bytes.
use super::*;
use crate::domain::MAX_RESPONSE;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use same_file::Handle;
use serde::Serialize;
use std::io::{BufRead, SeekFrom};
use std::time::SystemTime;

#[derive(Clone, Serialize)]
pub struct Raster {
    width: u32,
    height: u32,
    original: [u32; 2],
    #[serde(skip)]
    pixels: Vec<u8>,
}
fn decode(input: impl BufRead + Seek, artwork: bool, full: bool) -> Result<Raster> {
    let mut reader = ImageReader::new(input).with_guessed_format()?;
    ensure(matches!(
        reader.format(),
        Some(
            ImageFormat::Png
                | ImageFormat::Jpeg
                | ImageFormat::WebP
                | ImageFormat::Bmp
                | ImageFormat::Gif
        )
    ))?;
    let mut limit = image::Limits::default();
    let side = if artwork { 2048 } else { 16384 };
    limit.max_image_width = Some(side);
    limit.max_image_height = Some(side);
    limit.max_alloc = Some(96 << 20);
    reader.limits(limit);
    let mut decoder = reader.into_decoder().map_err(|_| Error::Invalid)?;
    let (w, h) = decoder.dimensions();
    ensure(
        w > 0
            && h > 0
            && u64::from(w) * u64::from(h) <= 24_000_000
            && decoder.total_bytes() <= 96 << 20,
    )?;
    let orientation = decoder.orientation().map_err(|_| Error::Invalid)?;
    let mut img = DynamicImage::from_decoder(decoder).map_err(|_| Error::Invalid)?;
    img.apply_orientation(orientation);
    let original = [img.width(), img.height()];
    // Use whole-pixel area averages for the fit raster. The general resize
    // path allocates a floating-point intermediate larger than the image.
    let target = if artwork {
        448
    } else if full {
        16384
    } else {
        4096
    };
    if original.iter().any(|d| *d > target) {
        let factor = original[0].max(original[1]).div_ceil(target);
        img = img.thumbnail(original[0].div_ceil(factor), original[1].div_ceil(factor));
    }
    Ok(Raster {
        width: img.width(),
        height: img.height(),
        original,
        pixels: img.into_rgba8().into_raw(),
    })
}

// Only attached pictures from a small, uncompressed ID3v2.3 tag. Ignore
// external artwork, unknown encodings and malformed frames.
fn artwork(file: &mut File) -> Option<Raster> {
    let mut head = [0; 10];
    file.read_exact(&mut head).ok()?;
    if &head[..4] != b"ID3\x03" || head[5] != 0 || head[6..].iter().any(|v| *v > 127) {
        return None;
    }
    let size = head[6..]
        .iter()
        .fold(0usize, |acc, v| acc * 128 + *v as usize);
    if size > 1024 * 1024 {
        return None;
    }
    let mut tag = vec![0; size];
    file.read_exact(&mut tag).ok()?;
    let mut frames = tag.as_slice();
    while let Some(header) = frames.get(..10) {
        let n = u32::from_be_bytes(header[4..8].try_into().ok()?) as usize;
        let f = frames.get(10..10 + n)?;
        if &header[..4] == b"APIC" && header[9] == 0 && f.first() == Some(&0) {
            let mut fields = f[1..].splitn(2, |b| *b == 0);
            if !matches!(fields.next()?, b"image/png" | b"image/jpeg") {
                return None;
            }
            let body = fields.next()?.get(1..)?;
            let bytes = body.get(body.iter().position(|b| *b == 0)? + 1..)?;
            return decode(std::io::Cursor::new(bytes), true, false).ok();
        }
        frames = frames.get(10 + n..)?;
    }
    None
}
pub struct Stream {
    file: File,
    identity: Handle,
    path: PathBuf,
    modified: SystemTime,
    pub size: u64,
    pub mime: String,
    pub image: Option<Raster>,
}

impl Stream {
    pub fn verified(root: &Path, w: &str, s: &Source, stop: &AtomicBool) -> Result<Self> {
        Self::resolution(root, w, s, stop, false)
    }
    pub fn resolution(
        root: &Path,
        w: &str,
        s: &Source,
        stop: &AtomicBool,
        full: bool,
    ) -> Result<Self> {
        let path = location(root, w, s)?;
        let mut file = open(&path)?;
        let meta = file.metadata()?;
        let modified = meta.modified()?;
        if meta.len() != s.asset.badge.bytes as u64 {
            return Err(Error::Damaged);
        }
        let (hash, _, mut mime) = stream(&mut file, None, stop, |_, _| {})?;
        if hash != s.asset.hash {
            return Err(Error::Damaged);
        }
        file.rewind()?;
        let mut header = [0; 16];
        let n = file.read(&mut header)?;
        let head = &header[..n];
        file.rewind()?;
        if head.starts_with(b"BM") {
            mime = "image/bmp".into()
        }
        if head.get(8..12) == Some(b"qt  ") && mime == "video/mp4" {
            mime = "video/quicktime".into()
        }
        if head.len() > 1 && head[0] == 255 && head[1] & 0xf6 == 0xf0 {
            mime = "audio/aac".into()
        }
        let image = if mime.starts_with("image/") {
            ensure(meta.len() <= 64 << 20)?;
            Some(decode(BufReader::new(&file), false, full)?)
        } else if mime == "audio/mpeg" {
            artwork(&mut file)
        } else {
            None
        };
        let result = Self {
            identity: Handle::from_file(file.try_clone()?)?,
            path,
            modified,
            size: meta.len(),
            file,
            mime,
            image,
        };
        result.check(stop)?;
        Ok(result)
    }
    pub fn playable(&self) -> bool {
        self.mime.starts_with("video/") || self.mime.starts_with("audio/")
    }
    fn check(&self, stop: &AtomicBool) -> Result<()> {
        check(stop)?;
        let current = open(&self.path)?;
        let m = current.metadata()?;
        if m.len() != self.size
            || m.modified()? != self.modified
            || Handle::from_file(current)? != self.identity
        {
            return Err(Error::Conflict);
        }
        Ok(())
    }
    pub fn read(
        &mut self,
        offset: u64,
        length: usize,
        pixels: bool,
        stop: &AtomicBool,
    ) -> Result<Vec<u8>> {
        self.check(stop)?;
        ensure(length > 0 && length <= MAX_RESPONSE)?;
        let end = offset.checked_add(length as u64).ok_or(Error::Invalid)?;
        if pixels {
            let data = &mut self.image.as_mut().ok_or(Error::Invalid)?.pixels;
            ensure(end <= data.len() as u64)?;
            // The webview consumes stripes in order. Keep the descriptor and
            // raster metadata (also a raw-read guard), not a second bitmap.
            let stripe = data[offset as usize..end as usize].to_vec();
            if end == data.len() as u64 {
                *data = Vec::new();
            }
            return Ok(stripe);
        }
        ensure(end <= self.size)?;
        let mut buf = vec![0; length];
        self.file.seek(SeekFrom::Start(offset))?;
        self.file.read_exact(&mut buf)?;
        self.check(stop)?;
        Ok(buf)
    }
}

/// Parse a single inclusive HTTP byte range, capping each partial response.
pub fn range(header: Option<&str>, size: u64) -> Result<(u64, usize)> {
    ensure(size > 0)?;
    let (a, b) = header
        .unwrap_or("bytes=0-")
        .strip_prefix("bytes=")
        .and_then(|h| h.split_once('-'))
        .ok_or(Error::Invalid)?;
    let number = |v: &str| {
        ensure(v.bytes().all(|b| b.is_ascii_digit()))?;
        v.parse::<u64>().map_err(|_| Error::Invalid)
    };
    let start = if a.is_empty() {
        size.saturating_sub(number(b)?)
    } else {
        number(a)?
    };
    let end = if a.is_empty() || b.is_empty() {
        size - 1
    } else {
        number(b)?.min(size - 1)
    };
    ensure(start <= end)?;
    Ok((start, (end - start + 1).min(MAX_RESPONSE as u64) as usize))
}
#[test]
fn http_ranges() {
    assert_eq!(range(Some("bytes=-4"), 9).unwrap(), (5, 4));
    assert_eq!(range(Some("bytes=2-5"), 9).unwrap(), (2, 4));
    assert_eq!(
        range(Some("bytes=100-"), 9999999).unwrap(),
        (100, MAX_RESPONSE)
    );
    for bad in [
        "bytes=+1-2",
        "bytes=3-2",
        "bytes=9-",
        "bytes=-0",
        "bytes=2-4,6-7",
        "x",
    ] {
        assert!(range(Some(bad), 9).is_err());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::ImageEncoder;
    #[test]
    fn applies_exif_before_sizing_and_rejects_oversized_and_truncated_headers() {
        let mut data = vec![];
        let mut encoder = image::codecs::jpeg::JpegEncoder::new(&mut data);
        // TIFF little-endian orientation 6 (clockwise quarter-turn).
        encoder
            .set_exif_metadata(vec![
                73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0,
            ])
            .unwrap();
        encoder
            .encode(&[180; 18], 3, 2, image::ExtendedColorType::Rgb8)
            .unwrap();
        let img = decode(std::io::Cursor::new(data), false, false).unwrap();
        assert_eq!(img.original, [2, 3]);
        let mut png = vec![];
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&vec![0; 16385], 16385, 1, image::ExtendedColorType::L8)
            .unwrap();
        assert!(decode(std::io::Cursor::new(png), false, false).is_err());
        assert!(decode(std::io::Cursor::new(b"GIF89a"), false, false).is_err());
    }
}
