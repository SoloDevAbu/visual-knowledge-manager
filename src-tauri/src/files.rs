//! Filesystem work runs outside SQLite workers. The webview never supplies a path.
pub mod drafts;
pub mod preview;
use crate::{
    domain::{ensure, title_ok, valid_id, MAX_INTEGER},
    error::{Error, Result},
    storage::assets::Source,
};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{BufReader, Read, Seek, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tempfile::NamedTempFile;

pub struct Info {
    pub name: String,
    pub hash: String,
    pub path: Option<String>,
    pub media: String,
    pub bytes: i64,
}
pub(crate) fn regular(path: &Path) -> Result<fs::Metadata> {
    let meta = fs::symlink_metadata(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            Error::Missing
        } else {
            e.into()
        }
    })?;
    ensure(!meta.is_symlink())?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        ensure(meta.file_attributes() & 0x400 == 0)?;
    }
    Ok(meta)
}
pub(crate) fn directory(path: &Path) -> Result<()> {
    match fs::create_dir(path) {
        Ok(()) => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e.into()),
    }
    ensure(regular(path)?.is_dir())
}
fn folder(root: &Path, w: &str) -> Result<PathBuf> {
    ensure(valid_id(w))?;
    let base = root.join("objects");
    directory(&base)?;
    let dir = base.join(w);
    directory(&dir)?;
    Ok(dir)
}
pub(crate) fn external(root: &Path, path: &Path) -> Result<String> {
    ensure(path.is_absolute() && !path.components().any(|c| matches!(c, Component::ParentDir)))?;
    #[cfg(windows)]
    {
        use std::path::Prefix;
        ensure(
            matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_))),
        )?;
        for c in path.components() {
            if let Component::Normal(n) = c {
                ensure(!n.to_string_lossy().contains(':'))?;
            }
        }
    }
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or(Error::Invalid)?;
    ensure(
        title_ok(name)
            && !name.contains([
                '\\', '/', '\u{202e}', '\u{202d}', '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}',
            ]),
    )?;
    // Reject symlinked ancestors as well as a symlink in the final component.
    for dir in path.ancestors().skip(1) {
        #[cfg(target_os = "macos")]
        if dir == Path::new("/var") || dir == Path::new("/tmp") {
            continue;
        }
        ensure(regular(dir)?.is_dir())?;
    }
    ensure(regular(path)?.is_file() && !path.canonicalize()?.starts_with(root.canonicalize()?))?;
    Ok(name.to_owned())
}
pub(crate) fn open(path: &Path) -> Result<File> {
    ensure(regular(path)?.is_file())?;
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.custom_flags(0x00200000);
    }
    let f = opts.open(path)?;
    let meta = f.metadata()?;
    ensure(meta.is_file() && meta.len() < MAX_INTEGER as u64)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        ensure(meta.file_attributes() & 0x400 == 0)?;
    }
    Ok(f)
}
pub(crate) fn media(b: &[u8]) -> &'static str {
    let signatures: &[(&[u8], &str)] = &[
        (b"\x89PNG\r\n\x1a\n", "image/png"),
        (b"\xff\xd8\xff", "image/jpeg"),
        (b"GIF8", "image/gif"),
        (b"%PDF-", "application/pdf"),
        (b"PK\x03\x04", "application/zip"),
        (b"\x1f\x8b", "application/gzip"),
        (b"7z\xbc\xaf\x27\x1c", "application/x-7z-compressed"),
        (b"ID3", "audio/mpeg"),
        (b"fLaC", "audio/flac"),
        (b"OggS", "audio/ogg"),
        (b"\x1aE\xdf\xa3", "video/webm"),
    ];
    for (sig, kind) in signatures {
        if b.starts_with(sig) {
            return kind;
        }
    }
    if b.get(4..8) == Some(b"ftyp") {
        return if b.get(8..11) == Some(b"M4A") {
            "audio/mp4"
        } else {
            "video/mp4"
        };
    }
    if b.starts_with(b"RIFF") {
        match b.get(8..12) {
            Some(b"WAVE") => return "audio/wav",
            Some(b"WEBP") => return "image/webp",
            Some(b"AVI ") => return "video/x-msvideo",
            _ => (),
        }
    }
    if b.len() > 1 && b[0] == 255 && b[1] & 0xe0 == 0xe0 {
        return "audio/mpeg";
    }
    if !b.is_empty() && !b.contains(&0) && std::str::from_utf8(b).is_ok() {
        "text/plain"
    } else {
        "application/octet-stream"
    }
}
fn check(stop: &AtomicBool) -> Result<()> {
    if stop.load(Ordering::Acquire) {
        Err(Error::Cancelled)
    } else {
        Ok(())
    }
}
fn stream(
    f: &mut File,
    mut dst: Option<&mut dyn Write>,
    stop: &AtomicBool,
    mut progress: impl FnMut(u64, u64),
) -> Result<(String, i64, String)> {
    let start = f.metadata()?;
    let mut buf = vec![0; 128 * 1024];
    let mut h = Sha256::new();
    let mut done = 0;
    let mut kind = "application/octet-stream";
    let mut last = Instant::now();
    loop {
        check(stop)?;
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        if done == 0 {
            kind = media(&buf[..n.min(512)])
        }
        done += n as u64;
        if done > start.len() {
            return Err(Error::Conflict);
        }
        h.update(&buf[..n]);
        if let Some(out) = dst.as_deref_mut() {
            out.write_all(&buf[..n])?;
        }
        if done == n as u64 || last.elapsed() >= Duration::from_millis(120) {
            progress(done, start.len());
            last = Instant::now()
        }
    }
    let end = f.metadata()?;
    if done != start.len() || end.len() != done || start.modified().ok() != end.modified().ok() {
        return Err(Error::Conflict);
    }
    check(stop)?;
    Ok((
        h.finalize().iter().map(|b| format!("{b:02x}")).collect(),
        done as i64,
        kind.into(),
    ))
}
pub(crate) fn staging(root: &Path) -> Result<PathBuf> {
    let path = root.join("incoming");
    directory(&path)?;
    Ok(path)
}
// Only our random temporary names, never published objects or source files.
pub fn reconcile(root: &Path, mut register: impl FnMut(String, Info) -> Result<()>) -> Result<()> {
    for entry in fs::read_dir(staging(root)?)? {
        let p = entry?.path();
        let Some(n) = p.file_name().and_then(|v| v.to_str()) else {
            continue;
        };
        if !n.starts_with("part-") && !n.starts_with("receipt-") {
            continue;
        }
        let Ok(mut file) = open(&p) else { continue };
        if file.try_lock().is_err() {
            continue;
        }
        if n.starts_with("receipt-") {
            // A receipt never names an external source. Rehash the published
            // object and rederive all metadata before adopting it.
            let mut data = Vec::new();
            Read::by_ref(&mut file).take(2048).read_to_end(&mut data)?;
            let Ok((w, hash, name)) = serde_json::from_slice::<(String, String, String)>(&data)
            else {
                continue;
            };
            if !valid_id(&w)
                || hash.len() != 64
                || !hash.bytes().all(|b| b.is_ascii_hexdigit())
                || !title_ok(&name)
            {
                continue;
            }
            match open(&folder(root, &w)?.join(&hash)) {
                Err(Error::Missing) => (), // Interrupted before publication.
                Ok(mut object) => {
                    let (actual, bytes, media) =
                        stream(&mut object, None, &AtomicBool::new(false), |_, _| {})?;
                    if actual != hash {
                        continue;
                    }
                    register(
                        w,
                        Info {
                            name,
                            bytes,
                            media,
                            path: None,
                            hash,
                        },
                    )?;
                }
                Err(_) => continue,
            }
        }
        fs::remove_file(p)?;
    }
    Ok(())
}
pub fn ingest(
    root: &Path,
    w: &str,
    path: &Path,
    linked: bool,
    stop: &AtomicBool,
    progress: impl FnMut(u64, u64),
) -> Result<Info> {
    prepare(root, w, path, linked, stop, progress).map(|(info, _)| info)
}
/// Hold the private receipt until SQLite acknowledges library registration.
/// An abrupt exit leaves it for idempotent recovery on the next launch.
pub fn prepare(
    root: &Path,
    w: &str,
    path: &Path,
    linked: bool,
    stop: &AtomicBool,
    mut progress: impl FnMut(u64, u64),
) -> Result<(Info, Option<NamedTempFile>)> {
    let mut receipt = None;
    ensure(valid_id(w))?;
    check(stop)?;
    let name = external(root, path)?;
    let mut file = open(path)?;
    let mut temp = if linked {
        None
    } else {
        let tmp = tempfile::Builder::new()
            .prefix("part-")
            .tempfile_in(staging(root)?)?;
        tmp.as_file().lock()?;
        Some(tmp)
    };
    let (hash, bytes, media) = stream(
        &mut file,
        temp.as_mut().map(|t| t.as_file_mut() as &mut dyn Write),
        stop,
        &mut progress,
    )?;
    if let Some(mut tmp) = temp {
        tmp.as_file().sync_all()?;
        tmp.rewind()?;
        if stream(tmp.as_file_mut(), None, stop, |_, _| {})?.0 != hash {
            return Err(Error::Damaged);
        }
        let dir = folder(root, w)?;
        let dest = dir.join(&hash);
        check(stop)?;
        let mut marker = tempfile::Builder::new()
            .prefix("receipt-")
            .tempfile_in(staging(root)?)?;
        marker.as_file().lock()?;
        marker.write_all(&serde_json::to_vec(&(w, &hash, &name)).map_err(|_| Error::Invalid)?)?;
        marker.as_file().sync_all()?;
        #[cfg(unix)]
        File::open(staging(root)?)?.sync_all()?;
        receipt = Some(marker);
        // Atomic no-replace publish, including across independent app processes.
        tmp.as_file().unlock()?;
        match tmp.persist_noclobber(&dest) {
            Ok(_) => {
                #[cfg(unix)]
                File::open(dir)?.sync_all()?;
            }
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
                if stream(&mut open(&dest)?, None, stop, |_, _| {})?.0 != hash {
                    return Err(Error::Damaged);
                }
            }
            Err(e) => return Err(e.error.into()),
        }
    }
    check(stop)?;
    Ok((
        Info {
            name,
            hash,
            path: if linked {
                Some(path.to_str().ok_or(Error::Invalid)?.into())
            } else {
                None
            },
            media,
            bytes,
        },
        receipt,
    ))
}
pub(crate) fn location(root: &Path, w: &str, s: &Source) -> Result<PathBuf> {
    if let Some(p) = &s.path {
        if p.is_empty() {
            return Err(Error::Missing);
        }
        let p = PathBuf::from(p);
        external(root, &p)?;
        Ok(p)
    } else {
        ensure(s.asset.hash.len() == 64 && s.asset.hash.bytes().all(|b| b.is_ascii_hexdigit()))?;
        Ok(folder(root, w)?.join(&s.asset.hash))
    }
}
pub fn verify(root: &Path, w: &str, s: &Source, stop: &AtomicBool) -> Result<PathBuf> {
    let p = location(root, w, s)?;
    let mut f = open(&p)?;
    if f.metadata()?.len() != s.asset.badge.bytes as u64
        || stream(&mut f, None, stop, |_, _| {})?.0 != s.asset.hash
    {
        return Err(Error::Damaged);
    }
    Ok(p)
}
pub fn reveal(path: &Path) -> Result<()> {
    #[cfg(windows)]
    let result = std::process::Command::new("explorer.exe")
        .arg("/select,")
        .arg(path)
        .spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(path)
        .spawn();
    #[cfg(target_os = "linux")]
    let result = std::process::Command::new("/usr/bin/xdg-open")
        .arg(path.parent().ok_or(Error::Invalid)?)
        .spawn();
    let mut child = result.map_err(|_| Error::Permission)?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}
// Raw, fixed-size RGBA over binary IPC. No file URLs, data URLs or expanded CSP.
pub const PIXELS: usize = 112 * 80 * 4;
pub fn thumbnail(root: &Path, w: &str, s: &Source) -> Result<Vec<u8>> {
    ensure(
        matches!(s.asset.badge.media.as_str(), "image/png" | "image/jpeg")
            && s.asset.badge.bytes <= 8 * 1024 * 1024,
    )?;
    let path = location(root, w, s)?;
    let mut file = open(&path)?;
    ensure(file.metadata()?.len() == s.asset.badge.bytes as u64)?;
    let hash = &s.asset.hash;
    ensure(hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))?;
    if s.path.is_some() {
        ensure(stream(&mut file, None, &AtomicBool::new(false), |_, _| {})?.0 == *hash)?;
        file.rewind()?;
    }
    let base = root.join("thumbs");
    directory(&base)?;
    let key = format!("{w}{hash}");
    // Direct mapped slots bound the cache globally, including stale revisions.
    let slot = base.join(&hash[..2]);
    if let Ok(mut cached) = open(&slot) {
        let mut head = [0; 96];
        let mut checksum = [0; 32];
        if cached.metadata()?.len() == (128 + PIXELS) as u64
            && cached.read_exact(&mut head).is_ok()
            && head == key.as_bytes()
        {
            let mut pixels = vec![0; PIXELS];
            cached.read_exact(&mut checksum)?;
            cached.read_exact(&mut pixels)?;
            if Sha256::digest(&pixels)[..] == checksum {
                return Ok(pixels);
            }
        }
    }
    if s.path.is_none() {
        ensure(stream(&mut file, None, &AtomicBool::new(false), |_, _| {})?.0 == *hash)?;
        file.rewind()?;
    }
    let mut reader = image::ImageReader::new(BufReader::new(file)).with_guessed_format()?;
    ensure(matches!(
        reader.format(),
        Some(image::ImageFormat::Png | image::ImageFormat::Jpeg)
    ))?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(32 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader.decode().map_err(|_| Error::Invalid)?;
    let small = decoded.thumbnail(112, 80).to_rgba8();
    let mut out = image::RgbaImage::new(112, 80);
    image::imageops::overlay(
        &mut out,
        &small,
        ((112 - small.width()) / 2).into(),
        ((80 - small.height()) / 2).into(),
    );
    let pixels = out.into_raw();
    let mut tmp = tempfile::Builder::new()
        .prefix("part-")
        .tempfile_in(staging(root)?)?;
    tmp.as_file().lock()?;
    tmp.write_all(key.as_bytes())?;
    tmp.write_all(&Sha256::digest(&pixels))?;
    tmp.write_all(&pixels)?;
    tmp.as_file().unlock()?;
    tmp.persist(slot).map_err(|e| Error::from(e.error))?;
    Ok(pixels)
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fault(std::io::ErrorKind);
    impl Write for Fault {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            Err(self.0.into())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    #[test]
    fn failed_streams_propagate_disk_and_permission_errors() {
        let mut src = tempfile::tempfile().unwrap();
        src.write_all(b"important").unwrap();
        for (kind, error) in [
            (std::io::ErrorKind::StorageFull, Error::Disk),
            (std::io::ErrorKind::PermissionDenied, Error::Permission),
        ] {
            src.rewind().unwrap();
            assert_eq!(
                stream(
                    &mut src,
                    Some(&mut Fault(kind)),
                    &AtomicBool::new(false),
                    |_, _| {}
                ),
                Err(error)
            )
        }
    }
}
