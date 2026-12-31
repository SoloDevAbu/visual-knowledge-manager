use super::{check, Publication};
use crate::{
    domain::ensure,
    error::{Error, Result},
};
use serde::Deserialize;
use std::{
    cell::{Cell, RefCell},
    fs::File,
    io::{self, BufWriter, Read, Seek, SeekFrom, Write},
    sync::atomic::{AtomicBool, Ordering},
};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Png,
    Jpeg,
    Pdf,
}
impl Format {
    pub fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Png => &["png"],
            Self::Jpeg => &["jpg", "jpeg"],
            Self::Pdf => &["pdf"],
        }
    }
}
enum Sink {
    Png(Box<png::StreamWriter<'static, File>>),
    Jpeg(File, u16, u16, u8),
    Pdf,
}
pub struct Output {
    sink: Sink,
    dest: Publication,
    left: usize,
}
impl Output {
    pub fn new(
        mut dest: Publication,
        format: Format,
        width: u32,
        height: u32,
        quality: u8,
    ) -> Result<Self> {
        let pixels = u64::from(width) * u64::from(height);
        if !matches!(format, Format::Pdf) {
            ensure((1..=128_000_000).contains(&pixels) && width <= 32768 && height <= 32768)?;
        }
        let sink = match format {
            Format::Png => {
                let mut encoder = png::Encoder::new(dest.file().try_clone()?, width, height);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
                encoder.set_compression(png::Compression::Fast);
                Sink::Png(Box::new(
                    encoder
                        .write_header()
                        .and_then(|w| w.into_stream_writer())
                        .map_err(|_| Error::Disk)?,
                ))
            }
            Format::Jpeg => {
                ensure((1..=100).contains(&quality))?;
                Sink::Jpeg(tempfile::tempfile()?, width as u16, height as u16, quality)
            }
            Format::Pdf => Sink::Pdf,
        };
        Ok(Self {
            sink,
            dest,
            left: if matches!(format, Format::Pdf) {
                128 * 1024 * 1024
            } else {
                pixels as usize * 4
            },
        })
    }
    pub fn push(&mut self, chunk: &[u8]) -> Result<()> {
        ensure(!chunk.is_empty() && chunk.len() <= self.left)?;
        match &mut self.sink {
            Sink::Png(writer) => writer.write_all(chunk)?,
            Sink::Jpeg(raw, ..) => raw.write_all(chunk)?,
            Sink::Pdf => self.dest.file().write_all(chunk)?,
        }
        self.left -= chunk.len();
        Ok(())
    }
    pub fn finish(mut self, stop: &AtomicBool) -> Result<()> {
        check(stop)?;
        let file = self.dest.file();
        if !matches!(self.sink, Sink::Pdf) {
            ensure(self.left == 0)?;
        }
        match self.sink {
            Sink::Png(writer) => {
                writer.finish().map_err(|_| Error::Disk)?;
                file.seek(SeekFrom::End(-12))?;
                let mut end = [0; 12];
                file.read_exact(&mut end)?;
                if &end != b"\0\0\0\0IEND\xaeB\x60\x82" {
                    return Err(Error::Disk);
                }
            }
            Sink::Jpeg(raw, w, h, q) => {
                let rows = Rows {
                    raw: RefCell::new(raw),
                    buffer: RefCell::new(vec![0; usize::from(w) * 4]),
                    failed: Cell::new(false),
                    w,
                    h,
                };
                let mut output = BufWriter::new(Checked(file, stop));
                let mut enc = jpeg_encoder::Encoder::new(&mut output, q);
                enc.set_sampling_factor(jpeg_encoder::SamplingFactor::F_1_1);
                let result = enc.encode_image(&rows);
                check(stop)?;
                if result.is_err() || rows.failed.get() {
                    return Err(Error::Disk);
                }
                output.flush()?;
            }
            Sink::Pdf => {
                file.rewind()?;
                let mut signature = [0; 5];
                file.read_exact(&mut signature)?;
                ensure(&signature == b"%PDF-")?;
                let mut end = [0; 32];
                file.seek(SeekFrom::End(-32))?;
                file.read_exact(&mut end)?;
                ensure(end.windows(5).any(|b| b == b"%%EOF"))?;
            }
        }
        self.dest.publish(stop)
    }
}
// JPEG's interleaved encoder requests complete rows, including padding.
// A private anonymous spool decouples these reads from tile and IPC boundaries.
struct Rows {
    raw: RefCell<File>,
    buffer: RefCell<Vec<u8>>,
    failed: Cell<bool>,
    w: u16,
    h: u16,
}
impl jpeg_encoder::ImageBuffer for &Rows {
    fn get_jpeg_color_type(&self) -> jpeg_encoder::JpegColorType {
        jpeg_encoder::JpegColorType::Ycbcr
    }
    fn width(&self) -> u16 {
        self.w
    }
    fn height(&self) -> u16 {
        self.h
    }
    fn fill_buffers(&self, y: u16, out: &mut [Vec<u8>; 4]) {
        let mut raw = self.raw.borrow_mut();
        let mut buf = self.buffer.borrow_mut();
        if raw
            .seek(SeekFrom::Start(u64::from(y) * u64::from(self.w) * 4))
            .and_then(|_| raw.read_exact(&mut buf))
            .is_err()
        {
            self.failed.set(true)
        }
        for p in buf.as_chunks::<4>().0 {
            let (y, b, r) = jpeg_encoder::rgb_to_ycbcr(p[0], p[1], p[2]);
            out[0].push(y);
            out[1].push(b);
            out[2].push(r)
        }
    }
}
struct Checked<'a>(&'a mut File, &'a AtomicBool);
impl Write for Checked<'_> {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        if self.1.load(Ordering::Acquire) {
            return Err(io::Error::other("cancelled"));
        }
        self.0.write(b)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}
