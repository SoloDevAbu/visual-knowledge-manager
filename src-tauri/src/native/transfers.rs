use super::{authorized, Managed};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{
    async_runtime::spawn_blocking, DragDropEvent, Manager, State, WebviewWindow, Window,
    WindowEvent,
};
use visual_knowledge_manager::{
    domain::{ensure, valid_id, MAX_REQUEST},
    error::{Error, Result},
    files as io,
    storage::assets::Filter,
};

struct Batch {
    ticket: String,
    paths: VecDeque<PathBuf>,
    stop: Arc<AtomicBool>,
    last: Instant,
}
#[derive(Default)]
pub struct Transfers {
    active: Mutex<Option<Batch>>,
    cleaned: std::sync::Once,
}
static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
static THUMBS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
static PICKER: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
impl Transfers {
    pub fn recover(&self, window: WebviewWindow) {
        self.cleaned.call_once(move||{
            let Ok(root)=window.app_handle().path().app_local_data_dir() else{return};
            spawn_blocking(move||{
                let state=window.state::<Managed>();
                let Ok(workers)=authorized(window.label(),state.inner()) else{return};
                if io::reconcile(&root,|w,info|{
                    tauri::async_runtime::block_on(workers.files(true,move|db|db.register(&w,&info,None).map(|_|())))
                }).is_err(){
                    let _=window.eval("window.dispatchEvent(new CustomEvent('vkm-files',{detail:{kind:'drop',error:'disk'}}))");
                }
            });
        });
    }
    pub fn cancel(&self) {
        if let Ok(mut guard) = self.active.lock() {
            if let Some(b) = guard.take() {
                b.stop.store(true, Ordering::Release)
            }
        }
    }
    fn start(&self, paths: Vec<PathBuf>) -> Result<Value> {
        ensure(!paths.is_empty() && paths.len() <= 1000)?;
        let mut guard = self.active.lock().map_err(|_| Error::Worker)?;
        if let Some(b) = guard.as_ref() {
            if b.last.elapsed() < Duration::from_secs(900)
                && (!b.paths.is_empty() || Arc::strong_count(&b.stop) > 1)
            {
                return Err(Error::Busy);
            }
            b.stop.store(true, Ordering::Release);
        }
        let mut nonce = [0u8; 16];
        getrandom::fill(&mut nonce).map_err(|_| Error::Worker)?;
        let ticket = format!("{:032x}", u128::from_le_bytes(nonce));
        let response = json!({"ticket":ticket,"count":paths.len()});
        *guard = Some(Batch {
            ticket,
            paths: paths.into(),
            stop: Arc::new(AtomicBool::new(false)),
            last: Instant::now(),
        });
        Ok(response)
    }
    fn next(&self, ticket: &str) -> Result<(PathBuf, Arc<AtomicBool>)> {
        let mut guard = self.active.lock().map_err(|_| Error::Worker)?;
        let b = guard
            .as_mut()
            .filter(|b| b.ticket == ticket && b.last.elapsed() < Duration::from_secs(900))
            .ok_or(Error::Cancelled)?;
        b.last = Instant::now();
        Ok((b.paths.pop_front().ok_or(Error::Cancelled)?, b.stop.clone()))
    }
}
pub fn drops(window: &Window, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, position }) = event {
        let selection = if paths.len() > 1000 {
            Err(Error::Invalid)
        } else {
            window.state::<Transfers>().start(paths.clone())
        };
        let detail = json!({"batch":selection.as_ref().ok(),"error":selection.as_ref().err(),"x":position.x,"y":position.y});
        if let Some(web) = window.get_webview_window("main") {
            let _ = web.eval(format!(
                "window.dispatchEvent(new CustomEvent('vkm-drop',{{detail:{detail}}}))"
            ));
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    List { filter: Filter },
    Pick,
    Cancel { ticket: String },
    Import { ticket: String, linked: bool },
    Check { id: String },
    Reveal { id: String },
    Convert { id: String },
    Relink { id: String },
}
async fn background<T: Send + 'static>(
    f: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    spawn_blocking(f).await.map_err(|_| Error::Worker)?
}

#[tauri::command]
pub async fn files(
    window: WebviewWindow,
    state: State<'_, Managed>,
    transfers: State<'_, Transfers>,
    workspace: String,
    request: String,
) -> Result<Value> {
    let workers = authorized(window.label(), state.inner())?;
    ensure(request.len() <= MAX_REQUEST)?;
    let req: Request = serde_json::from_str(&request).map_err(|_| Error::Invalid)?;
    ensure(valid_id(&workspace) || matches!(req, Request::Cancel { .. }))?;
    let root = window
        .app_handle()
        .path()
        .app_local_data_dir()
        .map_err(|_| Error::Permission)?;
    let w = workspace.clone();
    match req {
        Request::List { filter } => {
            workers
                .files(false, move |db| Ok(json!(db.library(&w, filter)?)))
                .await
        }
        Request::Cancel { ticket } => {
            let mut guard = transfers.active.lock().map_err(|_| Error::Worker)?;
            if guard.as_ref().is_some_and(|b| b.ticket == ticket) {
                if let Some(b) = guard.take() {
                    b.stop.store(true, Ordering::Release)
                }
            }
            Ok(Value::Null)
        }
        Request::Pick => {
            let _guard = PICKER.try_acquire().map_err(|_| Error::Busy)?;
            let Some(files) = rfd::AsyncFileDialog::new()
                .set_title("Import local files")
                .pick_files()
                .await
            else {
                return Ok(Value::Null);
            };
            transfers.start(files.into_iter().map(|f| f.path().to_owned()).collect())
        }
        Request::Import { ticket, linked } => {
            let _slot = SLOTS.try_acquire().map_err(|_| Error::Busy)?;
            let (path, stop) = transfers.next(&ticket)?;
            let signal = stop.clone();
            let handle = window.clone();
            let (info,receipt)=background(move||{
                io::prepare(&root,&w,&path,linked,&signal,|done,size|{
                    if size<=128*1024{return}
                    let progress=json!({"ticket":ticket,"done":done,"size":size});
                    let _=handle.eval(format!(
                        "window.dispatchEvent(new CustomEvent('vkm-progress',{{detail:{progress}}}))"
                    ));
                })
            }).await?;
            workers
                .files(true, move |db| {
                    let _receipt = receipt;
                    if stop.load(Ordering::Acquire) {
                        return Err(Error::Cancelled);
                    }
                    let mut item = db.register(&workspace, &info, None)?;
                    item.name = info.name;
                    Ok(json!(item))
                })
                .await
        }
        Request::Check { ref id }
        | Request::Reveal { ref id }
        | Request::Convert { ref id }
        | Request::Relink { ref id } => {
            let _slot = SLOTS.try_acquire().map_err(|_| Error::Busy)?;
            let key = id.clone();
            let original = workers.files(false, move |db| db.file(&w, &key)).await?;
            let revision = original.asset.badge.revision;
            let key = id.clone();
            let w = workspace.clone();
            if matches!(req, Request::Check { .. } | Request::Reveal { .. }) {
                let reveal = matches!(req, Request::Reveal { .. });
                let result =
                    background(move || io::verify(&root, &w, &original, &AtomicBool::new(false)))
                        .await;
                let status = match &result {
                    Ok(_) => "available",
                    Err(Error::Missing) => "missing",
                    Err(Error::Damaged | Error::Conflict) => "changed",
                    Err(_) => "denied",
                };
                let item = workers
                    .files(true, move |db| {
                        db.availability(&workspace, &key, revision, status)
                    })
                    .await?;
                if reveal {
                    let path = result?;
                    background(move || io::reveal(&path)).await?;
                }
                return Ok(json!(item));
            }
            let source = original.path.ok_or(Error::Invalid)?;
            let relink = matches!(req, Request::Relink { .. });
            let _guard = PICKER.try_acquire().map_err(|_| Error::Busy)?;
            let path = if relink {
                rfd::AsyncFileDialog::new()
                    .set_title("Locate linked file")
                    .pick_file()
                    .await
                    .ok_or(Error::Cancelled)?
                    .path()
                    .to_owned()
            } else {
                PathBuf::from(source)
            };
            let info = background(move || {
                io::ingest(&root, &w, &path, relink, &AtomicBool::new(false), |_, _| {})
            })
            .await?;
            if info.hash != original.asset.hash {
                if !relink {
                    return Err(Error::Conflict);
                }
                let answer=rfd::AsyncMessageDialog::new().set_title("Different file content").set_description("This replacement differs from the original. Update every reference in this workspace?").set_buttons(rfd::MessageButtons::YesNo).show().await;
                if answer != rfd::MessageDialogResult::Yes {
                    return Err(Error::Cancelled);
                }
            }
            workers
                .files(true, move |db| {
                    Ok(json!(db.register(
                        &workspace,
                        &info,
                        Some((&key, revision))
                    )?))
                })
                .await
        }
    }
}

#[tauri::command]
pub async fn thumbnail(
    window: WebviewWindow,
    state: State<'_, Managed>,
    workspace: String,
    id: String,
    revision: i64,
) -> Result<tauri::ipc::Response> {
    let workers = authorized(window.label(), state.inner())?;
    ensure(valid_id(&workspace) && valid_id(&id))?;
    let _guard = THUMBS.try_acquire().map_err(|_| Error::Busy)?;
    let w = workspace.clone();
    let asset = workers.files(false, move |db| db.file(&w, &id)).await?;
    ensure(asset.asset.badge.revision == revision)?;
    let root = window
        .app_handle()
        .path()
        .app_local_data_dir()
        .map_err(|_| Error::Permission)?;
    Ok(tauri::ipc::Response::new(
        background(move || io::thumbnail(&root, &workspace, &asset)).await?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn capabilities_are_opaque_revocable_and_single_use() {
        let state = Transfers::default();
        let result = state.start(vec!["private-name".into()]).unwrap();
        assert!(!result.to_string().contains("private"));
        let token = result["ticket"].as_str().unwrap();
        assert!(state.next("fake").is_err());
        let (_, signal) = state.next(token).unwrap();
        assert!(state.next(token).is_err());
        state.cancel();
        assert!(signal.load(Ordering::Acquire));
        assert!(serde_json::from_str::<Request>(
            r#"{"op":"import","ticket":"fake","linked":true,"path":"/private"}"#
        )
        .is_err());
    }
}
