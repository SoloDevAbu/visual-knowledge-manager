//! A single revocable transfer. Native code selects the next durable job;
//! the renderer can neither name a path nor redirect a completion.
use super::{authorized, Managed};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{Manager, State, WebviewWindow};
use visual_knowledge_manager::{
    domain::{ensure, MAX_REQUEST},
    error::{Error, Result},
    search::{finish_document, next_document, Document},
    storage::{assets::Source, Store},
};

struct Job {
    token: String,
    workspace: String,
    source: Source,
    stop: AtomicBool,
    complete: AtomicBool,
    transfer: Mutex<Option<(Document, Store, usize)>>,
}
impl Job {
    fn read(&self, root: &Path) -> Result<Vec<u8>> {
        if self.stop.load(Ordering::Acquire) || self.complete.load(Ordering::Acquire) {
            return Err(Error::Cancelled);
        }
        let mut state = self.transfer.lock().map_err(|_| Error::Worker)?;
        if state.is_none() {
            *state = Some((
                Document::open(root, &self.workspace, &self.source, &self.stop)?,
                Store::reader(root)?,
                0,
            ));
        }
        let (document, reader, offset) = state.as_mut().ok_or(Error::Worker)?;
        let data = document.chunk(reader, &self.stop)?.ok_or(Error::Invalid)?;
        *offset += data.len();
        if *offset == self.source.asset.badge.bytes as usize {
            state.take();
            self.complete.store(true, Ordering::Release);
        }
        Ok(data)
    }
    fn finish(&self, db: &mut Store, body: Option<&str>) -> Result<()> {
        if self.stop.load(Ordering::Acquire) {
            return Err(Error::Cancelled);
        }
        ensure(body.is_none() || self.complete.load(Ordering::Acquire))?;
        let asset = &self.source.asset;
        finish_document(
            db.search_connection(),
            &self.workspace,
            &asset.badge.id,
            asset.badge.revision,
            &asset.hash,
            body,
        )
    }
}

#[derive(Default)]
pub struct Indexing(Mutex<Option<Arc<Job>>>);
impl Indexing {
    fn get(&self, token: &str) -> Result<Arc<Job>> {
        self.0
            .lock()
            .map_err(|_| Error::Worker)?
            .as_ref()
            .filter(|job| job.token == token)
            .cloned()
            .ok_or(Error::Denied)
    }
    fn close(&self, token: Option<&str>) {
        if let Ok(mut state) = self.0.lock() {
            if let Some(job) = state.as_ref() {
                if token.is_none_or(|token| job.token == token) {
                    job.stop.store(true, Ordering::Release);
                    state.take();
                }
            }
        }
    }
    pub fn cancel(&self) {
        self.close(None)
    }
}
// Backpressure also applies when a compromised caller races multiple requests.
static LANE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

#[tauri::command]
pub async fn index_next(
    window: WebviewWindow,
    state: State<'_, Managed>,
    index: State<'_, Indexing>,
    retry: bool,
) -> Result<Value> {
    let workers = authorized(window.label(), state.inner())?;
    let _permit = LANE.try_acquire().map_err(|_| Error::Busy)?;
    // A reloaded webview may have abandoned a pending job.
    index.cancel();
    if retry {
        workers
            .files(true, |store| {
                store
                    .search_connection()
                    .execute("UPDATE search_text SET failed=0 WHERE failed=1", [])?;
                Ok(())
            })
            .await?;
    }
    let (mut data, job) = workers
        .files(false, |store| {
            let db = store.search_connection();
            let Some(data) = next_document(db)? else {
                let failed: bool = db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM search_text WHERE failed=1)",
                    [],
                    |r| r.get(0),
                )?;
                return Ok((json!({"failed":failed}), None));
            };
            let workspace = data["workspace"].as_str().ok_or(Error::Damaged)?.to_owned();
            let source = store.file(&workspace, data["id"].as_str().ok_or(Error::Damaged)?)?;
            ensure(
                source.asset.hash == data["hash"]
                    && source.asset.badge.revision == data["revision"],
            )?;
            let mut random = [0; 16];
            getrandom::fill(&mut random).map_err(|_| Error::Worker)?;
            let token = format!("{:032x}", u128::from_le_bytes(random));
            Ok((
                data,
                Some(Job {
                    token,
                    workspace,
                    source,
                    stop: AtomicBool::new(false),
                    complete: AtomicBool::new(false),
                    transfer: Mutex::default(),
                }),
            ))
        })
        .await?;
    if let Some(job) = job {
        data["token"] = Value::String(job.token.clone());
        *index.0.lock().map_err(|_| Error::Worker)? = Some(Arc::new(job));
    }
    Ok(data)
}

#[tauri::command]
pub async fn index_read(
    window: WebviewWindow,
    state: State<'_, Managed>,
    index: State<'_, Indexing>,
    token: String,
) -> Result<tauri::ipc::Response> {
    authorized(window.label(), state.inner())?;
    let job = index.get(&token)?;
    let root = window
        .path()
        .app_local_data_dir()
        .map_err(|_| Error::Permission)?;
    let permit = LANE.try_acquire().map_err(|_| Error::Busy)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        job.read(&root).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|_| Error::Worker)?
}

#[tauri::command]
pub async fn index_finish(
    window: WebviewWindow,
    state: State<'_, Managed>,
    index: State<'_, Indexing>,
    token: String,
    body: Option<String>,
) -> Result<()> {
    let workers = authorized(window.label(), state.inner())?;
    let _permit = LANE.try_acquire().map_err(|_| Error::Busy)?;
    ensure(
        body.as_ref()
            .is_none_or(|s| s.len() <= 163840 && json!(s).to_string().len() + 100 <= MAX_REQUEST),
    )?;
    let job = index.get(&token)?;
    let result = workers
        .files(true, move |store| job.finish(store, body.as_deref()))
        .await;
    index.close(Some(&token));
    result
}

#[tauri::command]
pub fn index_close(
    window: WebviewWindow,
    state: State<'_, Managed>,
    index: State<'_, Indexing>,
    token: String,
) -> Result<()> {
    authorized(window.label(), state.inner())?;
    index.close(Some(&token));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use visual_knowledge_manager::{domain::MAX_RESPONSE, files::ingest};

    #[test]
    fn interrupted_ticket_cannot_publish_and_restart_reopens_verified_data() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("database");
        let path = dir.path().join("field.md");
        std::fs::write(&path, vec![b'a'; MAX_RESPONSE + 10]).unwrap();
        let workspace = "1".repeat(32);
        let mut store = Store::open(&root).unwrap();
        store.search_connection().execute("INSERT INTO workspaces(id,title,created_at,updated_at,revision) VALUES(?,'Fieldwork',1,2,1)",[&workspace]).unwrap();
        let info = ingest(
            &root,
            &workspace,
            &path,
            true,
            &AtomicBool::new(false),
            |_, _| {},
        )
        .unwrap();
        let id = store.register(&workspace, &info, None).unwrap().badge.id;
        let lease = |store: &Store, token: &str| {
            Arc::new(Job {
                token: token.into(),
                workspace: workspace.clone(),
                source: store.file(&workspace, &id).unwrap(),
                stop: AtomicBool::new(false),
                complete: AtomicBool::new(false),
                transfer: Mutex::default(),
            })
        };
        let first = lease(&store, "ticket-1");
        let index = Indexing(Mutex::new(Some(first.clone())));
        assert!(index.get("foreign").is_err());
        assert_eq!(first.read(&root).unwrap().len(), MAX_RESPONSE);
        assert_eq!(
            first.finish(&mut store, Some("partial")),
            Err(Error::Invalid)
        );
        index.cancel();
        assert_eq!(first.read(&root), Err(Error::Cancelled));
        assert_eq!(first.finish(&mut store, None), Err(Error::Cancelled));
        drop(first);
        drop(store);
        let mut store = Store::open(&root).unwrap();
        assert_eq!(
            next_document(store.search_connection()).unwrap().unwrap()["id"],
            id
        );
        let next = lease(&store, "ticket-2");
        assert_eq!(next.read(&root).unwrap().len(), MAX_RESPONSE);
        assert_eq!(next.read(&root).unwrap().len(), 10);
        next.finish(&mut store, Some("recovered")).unwrap();
        assert_eq!(next.finish(&mut store, Some("stale")), Err(Error::Conflict));
        assert!(next_document(store.search_connection()).unwrap().is_none());
    }
}
