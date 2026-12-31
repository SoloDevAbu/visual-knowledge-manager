use super::{authorized, Managed};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::File,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{
    async_runtime::spawn_blocking,
    ipc::{InvokeBody, Request, Response},
    Manager, State, WebviewWindow,
};
use visual_knowledge_manager::{
    domain::{ensure, valid_id, MAX_REQUEST, MAX_RESPONSE},
    error::{Error, Result},
    exchange::{self as io, Folder, Format, Output, Publication, Sources},
    files,
    storage::{documents, portable, Store},
};

enum Resource {
    Sources(Sources),
    Folder(Folder),
    Output(Output),
    Archive(File, Option<String>),
    Destination(Publication),
}
struct Job {
    data: Mutex<Option<Resource>>,
    stop: AtomicBool,
}
impl Job {
    fn access<T>(&self, f: impl FnOnce(&mut Resource) -> Result<T>) -> Result<T> {
        io::check(&self.stop)?;
        let mut guard = self.data.try_lock().map_err(|_| Error::Busy)?;
        f(guard.as_mut().ok_or(Error::Cancelled)?)
    }
    fn take(&self) -> Result<Resource> {
        io::check(&self.stop)?;
        self.data
            .try_lock()
            .map_err(|_| Error::Busy)?
            .take()
            .ok_or(Error::Cancelled)
    }
}
#[derive(Default)]
pub struct Sessions(Mutex<HashMap<String, (Instant, Arc<Job>)>>);
const EXPIRY: Duration = Duration::from_secs(1800);
impl Sessions {
    pub fn stop(&self) {
        if let Ok(mut m) = self.0.lock() {
            for (_, (_, j)) in m.drain() {
                j.stop.store(true, Ordering::Release)
            }
        }
    }
    fn insert(&self, data: Resource) -> Result<String> {
        let mut map = self.0.lock().map_err(|_| Error::Worker)?;
        map.retain(|_, (last, j)| last.elapsed() < EXPIRY || Arc::strong_count(j) > 1);
        if map.len() >= 4 {
            return Err(Error::Busy);
        }
        let token = io::nonce()?;
        map.insert(
            token.clone(),
            (
                Instant::now(),
                Arc::new(Job {
                    data: Mutex::new(Some(data)),
                    stop: AtomicBool::new(false),
                }),
            ),
        );
        Ok(token)
    }
    fn get(&self, token: &str) -> Result<Arc<Job>> {
        ensure(valid_id(token))?;
        let mut map = self.0.lock().map_err(|_| Error::Worker)?;
        let (last, job) = map.get_mut(token).ok_or(Error::Cancelled)?;
        if last.elapsed() >= EXPIRY {
            return Err(Error::Cancelled);
        }
        *last = Instant::now();
        Ok(job.clone())
    }
    fn cancel(&self, token: &str) -> Result<()> {
        if let Some((_, job)) = self.0.lock().map_err(|_| Error::Worker)?.remove(token) {
            job.stop.store(true, Ordering::Release)
        }
        Ok(())
    }
}
static PICKER: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static IO: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
async fn work<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    let slot = IO.try_acquire().map_err(|_| Error::Busy)?;
    spawn_blocking(move || {
        let _slot = slot;
        f()
    })
    .await
    .map_err(|_| Error::Worker)?
}
fn root(window: &WebviewWindow) -> Result<PathBuf> {
    window
        .path()
        .app_local_data_dir()
        .map_err(|_| Error::Permission)
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    Claim,
    Sources {
        folder: bool,
    },
    List {
        token: String,
        offset: usize,
    },
    Asset {
        token: String,
        index: usize,
        workspace: String,
    },
    Folder,
    Document {
        token: String,
        name: String,
        size: usize,
    },
    Output {
        name: String,
        format: Format,
        width: u32,
        height: u32,
        quality: u8,
    },
    Finish {
        token: String,
    },
    Cancel {
        token: String,
    },
    Package {
        save: bool,
    },
    Inspect {
        token: String,
    },
    Pack {
        token: String,
        workspace: String,
        board: Option<String>,
        embed: bool,
    },
    Restore {
        token: String,
    },
}
async fn save(name: String, ext: &[&str]) -> Result<Option<PathBuf>> {
    ensure(name.len() <= 512)?;
    let name: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "/\\:*?\"<>|".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let _p = PICKER.try_acquire().map_err(|_| Error::Busy)?;
    Ok(rfd::AsyncFileDialog::new()
        .set_title("Export to a new file")
        .add_filter("Output", ext)
        .set_file_name(name)
        .save_file()
        .await
        .map(|f| f.path().to_owned()))
}
fn progress(window: WebviewWindow, token: String) -> impl Fn(u64, u64) {
    let last = Mutex::new(Instant::now());
    move |done, total| {
        let Ok(mut when) = last.lock() else { return };
        if when.elapsed() < Duration::from_millis(120) && done != total {
            return;
        }
        *when = Instant::now();
        let detail = json!({"token":token,"done":done,"total":total});
        let _ = window.eval(format!(
            "window.dispatchEvent(new CustomEvent('vkm-package',{{detail:{detail}}}))"
        ));
    }
}
#[tauri::command]
pub async fn exchange(
    window: WebviewWindow,
    state: State<'_, Managed>,
    sessions: State<'_, Sessions>,
    request: String,
) -> Result<Value> {
    let workers = authorized(window.label(), state.inner())?;
    ensure(request.len() <= 4096)?;
    let root = root(&window)?;
    let action: Action = serde_json::from_str(&request).map_err(|_| Error::Invalid)?;
    match action {
        Action::Claim => {
            let Some(path) = window.state::<super::desktop::Launch>().claim() else {
                return Ok(Value::Null);
            };
            let file = work(move || io::package(&root, &path)).await?;
            Ok(json!(sessions.insert(Resource::Archive(file, None))?))
        }
        Action::Cancel { token } => {
            sessions.cancel(&token)?;
            Ok(Value::Null)
        }
        Action::Sources { folder } => {
            let _p = PICKER.try_acquire().map_err(|_| Error::Busy)?;
            let picker = rfd::AsyncFileDialog::new().set_title("Choose files to review");
            let paths = if folder {
                picker.pick_folder().await.map(|p| vec![p])
            } else {
                picker.pick_files().await
            };
            let Some(paths) = paths else {
                return Ok(Value::Null);
            };
            let paths = paths.into_iter().map(|p| p.path().to_owned()).collect();
            let sources =
                work(move || Sources::scan(&root, paths, folder, &AtomicBool::new(false))).await?;
            let mut summary = sources.summary();
            summary["token"] = json!(sessions.insert(Resource::Sources(sources))?);
            Ok(summary)
        }
        Action::List { token, offset } => sessions.get(&token)?.access(|r| match r {
            Resource::Sources(s) => Ok(s.list(offset)),
            _ => Err(Error::Invalid),
        }),
        Action::Asset {
            token,
            index,
            workspace,
        } => {
            ensure(valid_id(&workspace))?;
            let job = sessions.get(&token)?;
            let owner = workspace.clone();
            let signal = job.clone();
            let (info, receipt) = work(move || {
                let p = job.access(|r| match r {
                    Resource::Sources(s) => s.path(&root, index),
                    _ => Err(Error::Invalid),
                })?;
                files::prepare(&root, &owner, &p, false, &job.stop, |_, _| {})
            })
            .await?;
            workers
                .files(true, move |db| {
                    let _receipt = receipt;
                    io::check(&signal.stop)?;
                    let mut item = db.register(&workspace, &info, None)?;
                    item.name = info.name;
                    Ok(json!(item))
                })
                .await
        }
        Action::Folder => {
            let _p = PICKER.try_acquire().map_err(|_| Error::Busy)?;
            let Some(p) = rfd::AsyncFileDialog::new()
                .set_title("Create a new VKM Notes folder here")
                .pick_folder()
                .await
            else {
                return Ok(Value::Null);
            };
            let d = work(move || Folder::new(&root, p.path())).await?;
            Ok(json!(sessions.insert(Resource::Folder(d))?))
        }
        Action::Document { token, name, size } => {
            let job = sessions.get(&token)?;
            work(move || {
                job.access(|r| match r {
                    Resource::Folder(d) => d.begin(&name, size),
                    _ => Err(Error::Invalid),
                })
            })
            .await?;
            Ok(Value::Null)
        }
        Action::Output {
            name,
            format,
            width,
            height,
            quality,
        } => {
            let Some(path) = save(name, format.extensions()).await? else {
                return Ok(Value::Null);
            };
            let dest = work(move || {
                Output::new(
                    Publication::new(&root, path, format.extensions())?,
                    format,
                    width,
                    height,
                    quality,
                )
            })
            .await?;
            Ok(json!(sessions.insert(Resource::Output(dest))?))
        }
        Action::Finish { token } => {
            let job = sessions.get(&token)?;
            let result = work(move || match job.take()? {
                Resource::Folder(f) => f.publish(&job.stop),
                Resource::Output(f) => f.finish(&job.stop),
                _ => Err(Error::Invalid),
            })
            .await;
            sessions.cancel(&token)?;
            result?;
            Ok(Value::Null)
        }
        Action::Package { save: write } => {
            let r = if write {
                let Some(p) = save("Workspace.vkm".into(), &["vkm"]).await? else {
                    return Ok(Value::Null);
                };
                work(move || Publication::new(&root, p, &["vkm"]).map(Resource::Destination))
                    .await?
            } else {
                let _p = PICKER.try_acquire().map_err(|_| Error::Busy)?;
                let Some(p) = rfd::AsyncFileDialog::new()
                    .add_filter("VKM package", &["vkm"])
                    .pick_file()
                    .await
                else {
                    return Ok(Value::Null);
                };
                work(move || io::package(&root, p.path()).map(|f| Resource::Archive(f, None)))
                    .await?
            };
            Ok(json!(sessions.insert(r)?))
        }
        Action::Inspect { token } => {
            let job = sessions.get(&token)?;
            work(move || {
                job.access(|r| {
                    let Resource::Archive(f, sum) = r else {
                        return Err(Error::Invalid);
                    };
                    let summary = portable::inspect(f, &job.stop)?;
                    *sum = Some(
                        summary["checksum"]
                            .as_str()
                            .ok_or(Error::Invalid)?
                            .to_owned(),
                    );
                    Ok(summary)
                })
            })
            .await
        }
        Action::Pack {
            token,
            workspace,
            board,
            embed,
        } => {
            let job = sessions.get(&token)?;
            let report = progress(window, token.clone());
            let result = work(move || {
                let Resource::Destination(mut out) = job.take()? else {
                    return Err(Error::Invalid);
                };
                let mut reader = Store::reader(&root)?;
                let summary = portable::export(
                    &mut reader,
                    &root,
                    &workspace,
                    board.as_deref(),
                    embed,
                    out.file(),
                    &job.stop,
                    &report,
                )?;
                out.publish(&job.stop)?;
                Ok(summary)
            })
            .await;
            sessions.cancel(&token)?;
            result
        }
        Action::Restore { token } => {
            let job = sessions.get(&token)?;
            let signal = job.clone();
            let report = progress(window, token.clone());
            let ready = work(move || {
                let Resource::Archive(mut f, Some(expected)) = job.take()? else {
                    return Err(Error::Invalid);
                };
                portable::stage(&root, &mut f, &expected, &job.stop, &report)
            })
            .await;
            let result = match ready {
                Ok(bundle) => {
                    workers
                        .files(true, move |db| bundle.apply(db, &signal.stop))
                        .await
                }
                Err(e) => Err(e),
            };
            sessions.cancel(&token)?;
            result
        }
    }
}
#[tauri::command]
pub async fn source_bytes(
    window: WebviewWindow,
    state: State<'_, Managed>,
    sessions: State<'_, Sessions>,
    token: String,
    index: usize,
) -> Result<Response> {
    authorized(window.label(), state.inner())?;
    let root = root(&window)?;
    let job = sessions.get(&token)?;
    work(move || {
        job.access(|r| match r {
            Resource::Sources(s) => s.read(&root, index).map(Response::new),
            _ => Err(Error::Invalid),
        })
    })
    .await
}
#[tauri::command]
pub async fn exchange_bytes(
    window: WebviewWindow,
    state: State<'_, Managed>,
    sessions: State<'_, Sessions>,
    request: Request<'_>,
) -> Result<()> {
    authorized(window.label(), state.inner())?;
    let token = request
        .headers()
        .get("x-vkm-transfer")
        .and_then(|s| s.to_str().ok())
        .ok_or(Error::Invalid)?;
    let job = sessions.get(token)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(Error::Invalid);
    };
    ensure(!bytes.is_empty() && bytes.len() <= MAX_REQUEST)?;
    let bytes = bytes.clone();
    let result = work(move || {
        job.access(|r| match r {
            Resource::Output(o) => o.push(&bytes),
            Resource::Folder(d) => d.push(&bytes),
            _ => Err(Error::Invalid),
        })
    })
    .await;
    if result.is_err() {
        sessions.cancel(token)?
    }
    result
}
#[tauri::command]
pub async fn documents(
    window: WebviewWindow,
    state: State<'_, Managed>,
    workspace: String,
    request: String,
) -> Result<Value> {
    let workers = authorized(window.label(), state.inner())?;
    ensure(valid_id(&workspace) && request.len() <= MAX_REQUEST)?;
    let op: documents::Request = serde_json::from_str(&request).map_err(|_| Error::Invalid)?;
    workers
        .files(op.writes(), move |db| {
            let out = db.documents(&workspace, op)?;
            ensure(serde_json::to_vec(&out).map_err(|_| Error::Worker)?.len() <= MAX_RESPONSE)?;
            Ok(out)
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn revoked_sessions_interrupt_work_and_reject_replay() {
        let sessions = Sessions::default();
        let create = || sessions.insert(Resource::Sources(Sources::default()));
        let id = create().unwrap();
        let job = sessions.get(&id).unwrap();
        assert!(sessions.get("../../private").is_err());
        sessions.cancel(&id).unwrap();
        assert!(matches!(job.take(), Err(Error::Cancelled)));
        assert!(matches!(sessions.get(&id), Err(Error::Cancelled)));
        let id = create().unwrap();
        for _ in 0..3 {
            create().unwrap();
        }
        assert_eq!(create(), Err(Error::Busy));
        sessions.0.lock().unwrap().get_mut(&id).unwrap().0 = Instant::now() - EXPIRY;
        assert!(sessions.get(&id).is_err());
        let fresh = create().unwrap();
        assert_ne!(fresh, id);
        sessions.stop();
        assert!(sessions.get(&fresh).is_err());
    }
}
