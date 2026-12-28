use super::{authorized, Managed};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{
    http::{Request, Response},
    Manager, State, WebviewWindow,
};
use visual_knowledge_manager::{
    domain::{ensure, valid_id},
    error::{Error, Result},
    files::preview::{range, Stream},
    storage::assets::Source,
    worker::Workers,
};

struct Lease {
    token: String,
    workspace: String,
    source: Source,
    stop: AtomicBool,
    stream: Mutex<Option<Stream>>,
}
#[derive(Default)]
pub struct Preview(Mutex<Option<Arc<Lease>>>);
impl Preview {
    fn get(&self, token: &str) -> Result<Arc<Lease>> {
        self.0
            .lock()
            .map_err(|_| Error::Worker)?
            .as_ref()
            .filter(|a| a.token == token)
            .cloned()
            .ok_or(Error::Denied)
    }
    fn revoke(&self, token: &str) -> Result<()> {
        let mut state = self.0.lock().map_err(|_| Error::Worker)?;
        if state.as_ref().is_some_and(|a| a.token == token) {
            if let Some(old) = state.take() {
                old.stop.store(true, Ordering::Release)
            }
        }
        Ok(())
    }
}
static DECODE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(8);

#[tauri::command]
pub async fn preview_begin(
    window: WebviewWindow,
    state: State<'_, Managed>,
    sessions: State<'_, Preview>,
    workspace: String,
    id: String,
    revision: i64,
) -> Result<Value> {
    let db = authorized(window.label(), state.inner())?;
    ensure(valid_id(&workspace) && valid_id(&id))?;
    let w = workspace.clone();
    let (source, adjacent) = db
        .files(false, move |db| {
            let s = db.file(&w, &id)?;
            if s.asset.badge.revision != revision {
                return Err(Error::Conflict);
            }
            let adjacent = db.adjacent(&w, &s.asset)?;
            Ok((s, adjacent))
        })
        .await?;
    let mut random = [0; 16];
    getrandom::fill(&mut random).map_err(|_| Error::Worker)?;
    let token = format!("{:032x}", u128::from_le_bytes(random));
    let result = json!({"token":token,"asset":source.asset,"adjacent":adjacent});
    let new = Arc::new(Lease {
        token,
        workspace,
        source,
        stop: AtomicBool::new(false),
        stream: Mutex::new(None),
    });
    if let Some(old) = sessions.0.lock().map_err(|_| Error::Worker)?.replace(new) {
        old.stop.store(true, Ordering::Release)
    }
    Ok(result)
}

#[tauri::command]
pub fn preview_close(
    window: WebviewWindow,
    sessions: State<'_, Preview>,
    token: String,
) -> Result<()> {
    ensure(window.label() == "main")?;
    sessions.revoke(&token)
}

impl Lease {
    async fn current(&self, db: &Workers) -> Result<()> {
        if self.stop.load(Ordering::Acquire) {
            return Err(Error::Cancelled);
        }
        let w = self.workspace.clone();
        let b = self.source.asset.badge.clone();
        db.files(false, move |db| db.current_file(&w, &b.id, b.revision))
            .await
    }
}
#[tauri::command]
pub async fn preview_open(
    window: WebviewWindow,
    state: State<'_, Managed>,
    sessions: State<'_, Preview>,
    token: String,
    full: bool,
) -> Result<Value> {
    let db = authorized(window.label(), state.inner())?;
    let s = sessions.get(&token)?;
    let root = window
        .path()
        .app_local_data_dir()
        .map_err(|_| Error::Permission)?;
    let _permit = DECODE.acquire().await.map_err(|_| Error::Worker)?;
    s.current(db).await?;
    let job = s.clone();
    let verified = tauri::async_runtime::spawn_blocking(move || {
        job.stream.lock().map_err(|_| Error::Worker)?.take();
        Stream::resolution(&root, &job.workspace, &job.source, &job.stop, full)
    })
    .await
    .map_err(|_| Error::Worker)?;
    s.current(db).await?;
    let status = match &verified {
        Ok(_) => "available",
        Err(Error::Missing) => "missing",
        Err(Error::Conflict | Error::Damaged) => "changed",
        Err(Error::Permission) => "denied",
        Err(e) => return Err(*e),
    };
    let b = &s.source.asset.badge;
    if b.status != status {
        let w = s.workspace.clone();
        let b = b.clone();
        db.files(true, move |db| {
            db.availability(&w, &b.id, b.revision, status)
        })
        .await?;
    }
    let stream = verified?;
    let result = json!({"image":stream.image,"mime":stream.mime});
    *s.stream.lock().map_err(|_| Error::Worker)? = Some(stream);
    Ok(result)
}
async fn read<T: Send + 'static>(
    db: &Workers,
    s: &Preview,
    token: &str,
    f: impl FnOnce(&mut Stream, &AtomicBool) -> Result<T> + Send + 'static,
) -> Result<T> {
    let _guard = READS.try_acquire().map_err(|_| Error::Busy)?;
    let lease = s.get(token)?;
    lease.current(db).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut stream = lease.stream.lock().map_err(|_| Error::Worker)?;
        f(stream.as_mut().ok_or(Error::Denied)?, &lease.stop)
    })
    .await
    .map_err(|_| Error::Worker)?
}

#[tauri::command]
pub async fn preview_read(
    window: WebviewWindow,
    state: State<'_, Managed>,
    sessions: State<'_, Preview>,
    token: String,
    offset: u64,
    length: usize,
    pixels: bool,
) -> Result<tauri::ipc::Response> {
    let db = authorized(window.label(), state.inner())?;
    let bytes = read(db, &sessions, &token, move |stream, stop| {
        // Some webviews reject custom schemes for media. Permit a bounded
        // in-memory fallback only for small, already verified streams.
        ensure(
            pixels
                || if stream.playable() {
                    stream.size <= 8 << 20
                } else {
                    stream.image.is_none()
                },
        )?;
        stream.read(offset, length, pixels, stop)
    })
    .await?;
    Ok(tauri::ipc::Response::new(bytes))
}

pub fn media(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    req: Request<Vec<u8>>,
    res: tauri::UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let main = ctx.webview_label() == "main";
    tauri::async_runtime::spawn(async move {
        let response = async {
            ensure(main && matches!(req.method().as_str(), "GET" | "HEAD"))?;
            let token = req.uri().path().trim_start_matches('/').to_owned();
            ensure(valid_id(&token))?;
            let state = app.state::<Managed>();
            let db = authorized("main", state.inner())?;
            let sessions = app.state::<Preview>();
            read(db, &sessions, &token, move |s, stop| {
                ensure(s.playable())?;
                let head = req.method() == "HEAD";
                let header = req.headers().get("range").map(|h| h.to_str().unwrap_or(""));
                let mut builder = Response::builder()
                    .header("Content-Type", s.mime.as_str())
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Security-Policy", "default-src 'none'; sandbox")
                    .header("Cache-Control", "no-store")
                    .header("Accept-Ranges", "bytes");
                let Ok((start, n)) = range(header, s.size) else {
                    return Ok(builder
                        .status(416)
                        .header("Content-Range", format!("bytes */{}", s.size))
                        .body(Vec::new())
                        .unwrap());
                };
                let partial = header.is_some() || (!head && s.size > n as u64);
                if partial {
                    builder = builder.status(206).header(
                        "Content-Range",
                        format!("bytes {}-{}/{}", start, start + n as u64 - 1, s.size),
                    );
                }
                let bytes = if head {
                    vec![]
                } else {
                    s.read(start, n, false, stop)?
                };
                builder
                    .header("Content-Length", if partial { n as u64 } else { s.size })
                    .body(bytes)
                    .map_err(|_| Error::Invalid)
            })
            .await
        }
        .await;
        res.respond(
            response.unwrap_or_else(|_| Response::builder().status(403).body(vec![]).unwrap()),
        );
    });
}
