//! One FIFO writer, two shared readers and one dedicated search reader. Connections
//! live on their owning thread and open only on the first request.
use crate::{
    domain::*,
    error::{Error, Result},
    storage::canvas::{BoardRef, Camera, Viewport},
    storage::edits::{Gesture, Stack},
    storage::organization::{Browse, Kind as NodeKind, Mutation},
    storage::Store,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    panic::{catch_unwind, AssertUnwindSafe},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{sync_channel, SyncSender, TrySendError},
        Arc, Mutex, Weak,
    },
    thread::{self, JoinHandle},
};
use tokio::sync::oneshot;

const CAPACITY: usize = 16;
type Job = Box<dyn FnOnce(&mut Store) -> Result<Value> + Send>;
enum Work {
    Database(Job),
    Blocking(Box<dyn FnOnce() -> Result<Value> + Send>),
}
struct Task {
    job: Work,
    reply: oneshot::Sender<Result<Value>>,
}
type Log = Arc<Mutex<VecDeque<Error>>>;

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    References {
        target: BoardRef,
        query: String,
        item: Option<String>,
    },
    Note {
        target: BoardRef,
        item: String,
        revision: i64,
    },
    Edit {
        target: BoardRef,
        gesture: Gesture,
    },
    Stack {
        target: BoardRef,
        query: Stack,
    },
    Camera {
        target: BoardRef,
    },
    SaveCamera {
        target: BoardRef,
        camera: Camera,
    },
    Extent {
        target: BoardRef,
    },
    Viewport {
        target: BoardRef,
        query: Viewport,
    },
    Browse {
        query: Browse,
    },
    Trail {
        workspace: String,
        kind: NodeKind,
        id: String,
    },
    Organize {
        mutation: Mutation,
    },
    Get {
        kind: Kind,
        id: String,
    },
    Page {
        page: Page,
    },
    Apply {
        changes: Vec<Change>,
    },
    Preferences {},
    Save {
        preferences: Preferences,
    },
    Reset {
        expected: i64,
    },
    Diagnose {},
    Cancel {},
}

impl Request {
    pub fn parse(input: &str) -> Result<Self> {
        ensure(input.len() <= MAX_REQUEST)?;
        let request: Self = serde_json::from_str(input).map_err(|_| Error::Invalid)?;
        match &request {
            Self::Get { id, .. } => ensure(valid_id(id))?,
            Self::Page { page } => page.validate()?,
            Self::Apply { changes } => {
                ensure((1..=MAX_BATCH).contains(&changes.len()))?;
                for change in changes {
                    change.validate()?
                }
            }
            Self::Save { preferences } => preferences.validate()?,
            Self::Reset { expected } => ensure(*expected > 0 && valid_revision(*expected))?,
            _ => (),
        }
        Ok(request)
    }
}

// Large strokes can fill an IPC envelope before the requested row count.
// Preserve the existing cursor and let the adapter finish the logical page.
fn shape_page(mut rows: Vec<crate::storage::canvas::Shape>) -> Result<Value> {
    if rows.iter().any(|p| p.vector.is_some() || p.org.is_some()) {
        let mut remaining = MAX_RESPONSE - 32;
        for i in 0..rows.len() {
            let n = serde_json::to_vec(&rows[i])
                .map_err(|_| Error::Worker)?
                .len()
                + 1;
            if n > remaining {
                ensure(i > 0)?;
                rows.truncate(i);
                return response(json!({"part":rows}));
            }
            remaining -= n;
        }
    }
    response(rows)
}
fn response(data: impl Serialize) -> Result<Value> {
    let encoded = serde_json::to_vec(&data).map_err(|_| Error::Worker)?;
    ensure(encoded.len() <= MAX_RESPONSE)?;
    serde_json::from_slice(&encoded).map_err(|_| Error::Worker)
}

struct Pool {
    writer: SyncSender<Task>,
    readers: SyncSender<Task>,
    search: SyncSender<Task>,
    handles: Vec<JoinHandle<()>>,
}

pub struct Workers {
    pool: Mutex<Option<Pool>>,
    ready: Arc<AtomicBool>,
    diagnostic: Mutex<Weak<AtomicBool>>,
    recent: Log,
}

impl Workers {
    pub fn new(root: PathBuf) -> Result<Self> {
        Self::watch(root, || {})
    }
    pub fn watch(root: PathBuf, notify: impl Fn() + Send + Sync + 'static) -> Result<Self> {
        let notify = Arc::new(notify);
        let (search, searches) = sync_channel::<Task>(CAPACITY);
        let searches = Arc::new(Mutex::new(searches));
        let (writer, writes) = sync_channel::<Task>(CAPACITY);
        let (readers, reads) = sync_channel::<Task>(CAPACITY);
        let reads = Arc::new(Mutex::new(reads));
        let writes = Arc::new(Mutex::new(writes));
        let recent = Log::default();
        let mut handles = Vec::new();
        for i in 0..4 {
            let notify = notify.clone();
            let write = i == 0;
            let queue = match i {
                0 => writes.clone(),
                3 => searches.clone(),
                _ => reads.clone(),
            };
            let path = root.clone();
            let log = recent.clone();
            let handle = thread::Builder::new()
                .name(format!("storage-{i}"))
                .spawn(move || {
                    let mut store = None;
                    let dirty = Arc::new(AtomicBool::new(false));
                    loop {
                        // Drop the receiver lock before running work.
                        // Sleep indefinitely unless the writer has abandoned
                        // edit buffers to reclaim. No polling when idle.
                        let timeout = store.as_mut().and_then(Store::pending_timeout);
                        let task = {
                            let receiver = queue.lock().expect("receiver lock");
                            if let Some(t) = timeout {
                                match receiver.recv_timeout(t) {
                                    Ok(task) => task,
                                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                                    Err(_) => break,
                                }
                            } else {
                                let Ok(task) = receiver.recv() else { break };
                                task
                            }
                        };
                        let result = catch_unwind(AssertUnwindSafe(|| {
                            let job = match task.job {
                                Work::Blocking(run) => return run(),
                                Work::Database(job) => job,
                            };
                            if store.is_none() {
                                store = Some(if write {
                                    let mut db = Store::open(&path)?;
                                    crate::storage::portable::reconcile(&path, &db)?;
                                    let changed = dirty.clone();
                                    db.search_connection().update_hook(Some(
                                        move |_: rusqlite::hooks::Action,
                                              _: &str,
                                              table: &str,
                                              _: i64| {
                                            if matches!(
                                                table,
                                                "search_docs"
                                                    | "search_tags"
                                                    | "search_saved"
                                                    | "search_history"
                                                    | "placements"
                                                    | "search_text"
                                            ) {
                                                changed.store(true, Ordering::Relaxed);
                                            }
                                        },
                                    ))?;
                                    db
                                } else {
                                    Store::reader(&path)?
                                });
                            }
                            job(store.as_mut().ok_or(Error::Worker)?)
                        }))
                        .unwrap_or_else(|_| {
                            store = None;
                            Err(Error::Worker)
                        });
                        if let Err(err) = &result {
                            if let Ok(mut codes) = log.lock() {
                                if codes.len() == 32 {
                                    codes.pop_front();
                                }
                                codes.push_back(*err);
                            }
                        }
                        if dirty.swap(false, Ordering::Relaxed) && result.is_ok() {
                            notify();
                        }
                        let _ = task.reply.send(result);
                    }
                })
                .map_err(|_| Error::Worker)?;
            handles.push(handle);
        }
        Ok(Self {
            pool: Mutex::new(Some(Pool {
                writer,
                readers,
                search,
                handles,
            })),
            ready: Arc::new(AtomicBool::new(false)),
            diagnostic: Mutex::default(),
            recent,
        })
    }

    fn queue(&self, write: bool, job: Job) -> Result<oneshot::Receiver<Result<Value>>> {
        self.submit(write, Work::Database(job))
    }

    // Internal blocking work shares the read budget without opening SQLite.
    pub async fn blocking(
        &self,
        run: impl FnOnce() -> Result<Value> + Send + 'static,
    ) -> Result<Value> {
        self.submit(false, Work::Blocking(Box::new(run)))?
            .await
            .map_err(|_| Error::Worker)?
    }

    fn submit(&self, write: bool, job: Work) -> Result<oneshot::Receiver<Result<Value>>> {
        self.dispatch(Some(write), job)
    }
    pub async fn search(
        &self,
        job: impl FnOnce(&mut Store) -> Result<Value> + Send + 'static,
    ) -> Result<Value> {
        if !self.ready.load(Ordering::Acquire) {
            return Err(Error::Worker);
        }
        self.dispatch(None, Work::Database(Box::new(job)))?
            .await
            .map_err(|_| Error::Worker)?
    }
    fn dispatch(&self, write: Option<bool>, job: Work) -> Result<oneshot::Receiver<Result<Value>>> {
        let guard = self.pool.lock().map_err(|_| Error::Worker)?;
        let pool = guard.as_ref().ok_or(Error::Worker)?;
        let sender = match write {
            Some(true) => &pool.writer,
            Some(false) => &pool.readers,
            None => &pool.search,
        };
        let (reply, receiver) = oneshot::channel();
        sender.try_send(Task { job, reply }).map_err(|e| match e {
            TrySendError::Full(_) => Error::Busy,
            TrySendError::Disconnected(_) => Error::Worker,
        })?;
        Ok(receiver)
    }

    // Transfer only short database jobs to the existing pool. Native path data
    // stays on a private oneshot and never becomes an IPC response.
    pub async fn files<T: Send + 'static>(
        &self,
        write: bool,
        f: impl FnOnce(&mut Store) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        if !self.ready.load(Ordering::Acquire) {
            return Err(Error::Worker);
        }
        let (tx, rx) = oneshot::channel();
        self.queue(
            write,
            Box::new(move |db| {
                let result = f(db)?;
                tx.send(result).map_err(|_| Error::Cancelled)?;
                Ok(Value::Null)
            }),
        )?
        .await
        .map_err(|_| Error::Worker)??;
        rx.await.map_err(|_| Error::Worker)
    }
    pub async fn initialize(&self) -> Result<Value> {
        let ready = self.ready.clone();
        self.queue(
            true,
            Box::new(move |db| {
                let preferences = db.preferences()?;
                ready.store(true, Ordering::Release);
                response(json!({"version":env!("CARGO_PKG_VERSION"),"preferences":preferences}))
            }),
        )?
        .await
        .map_err(|_| Error::Worker)?
    }

    fn cancel(&self) -> Result<bool> {
        let token = self.diagnostic.lock().map_err(|_| Error::Worker)?.upgrade();
        if let Some(token) = token {
            token.store(true, Ordering::Release);
            return Ok(true);
        }
        Ok(false)
    }

    pub async fn execute(&self, input: &str) -> Result<Value> {
        if !self.ready.load(Ordering::Acquire) {
            return Err(Error::Worker);
        }
        let request = Request::parse(input)?;
        let write = matches!(
            request,
            Request::Organize { .. }
                | Request::Save { .. }
                | Request::Edit { .. }
                | Request::SaveCamera { .. }
                | Request::Reset { .. }
                | Request::Apply { .. }
        );
        let job: Job = match request {
            Request::References {
                target,
                query,
                item,
            } => Box::new(move |db| response(db.references(&target, &query, item.as_deref())?)),
            Request::Note {
                target,
                item,
                revision,
            } => Box::new(move |db| response(db.note(&target, &item, revision)?)),
            Request::Edit { target, gesture } => Box::new(move |db| {
                db.edit(target, gesture)?;
                Ok(Value::Null)
            }),
            Request::Stack { target, query } => {
                Box::new(move |db| shape_page(db.stack(&target, &query)?))
            }
            Request::Camera { target } => Box::new(move |db| response(db.camera(&target)?)),
            Request::Extent { target } => Box::new(move |db| response(db.extent(&target)?)),
            Request::SaveCamera { target, camera } => {
                Box::new(move |db| response(db.save_camera(&target, &camera)?))
            }
            Request::Viewport { target, query } => {
                Box::new(move |db| shape_page(db.viewport(&target, &query)?))
            }
            Request::Browse { query } => Box::new(move |db| response(db.browse(&query)?)),
            Request::Trail {
                workspace,
                kind,
                id,
            } => Box::new(move |db| response(db.trail(&workspace, kind, &id)?)),
            Request::Organize { mutation } => Box::new(move |db| response(db.organize(&mutation)?)),
            Request::Get { kind, id } => Box::new(move |db| response(db.get(kind, &id)?)),
            Request::Page { page } => Box::new(move |db| response(db.page(&page)?)),
            Request::Apply { changes } => Box::new(move |db| {
                db.apply(&changes)?;
                Ok(Value::Null)
            }),
            Request::Save { preferences } => Box::new(move |db| response(db.save(&preferences)?)),
            Request::Reset { expected } => {
                Box::new(move |db| response(db.reset_preferences(expected)?))
            }
            Request::Preferences {} => Box::new(|db| response(db.preferences()?)),
            Request::Cancel {} => return Ok(Value::Bool(self.cancel()?)),
            Request::Diagnose {} => {
                let mut active = self.diagnostic.lock().map_err(|_| Error::Worker)?;
                if active.upgrade().is_some() {
                    return Err(Error::Busy);
                }
                let token = Arc::new(AtomicBool::new(false));
                *active = Arc::downgrade(&token);
                let log = self.recent.clone();
                Box::new(move |db| {
                    db.diagnostics(token)?;
                    response(&*log.lock().map_err(|_| Error::Worker)?)
                })
            }
        };
        self.queue(write, job)?.await.map_err(|_| Error::Worker)?
    }

    pub fn shutdown(&self) {
        let pool = self.pool.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(pool) = pool {
            self.ready.store(false, Ordering::Release);
            let _ = self.cancel();
            drop((pool.readers, pool.writer, pool.search));
            for handle in pool.handles {
                let _ = handle.join();
            }
        }
    }
}
impl Drop for Workers {
    fn drop(&mut self) {
        self.shutdown()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        future::Future,
        task::{Context, Waker},
        time::Duration,
    };
    use tauri::async_runtime::block_on;

    #[test]
    fn blocking_work_runs_off_thread_without_storage() {
        let dir = tempfile::tempdir().unwrap();
        let pool = Workers::new(dir.path().into()).unwrap();
        let caller = thread::current().id();
        assert_eq!(
            block_on(pool.blocking(move || Ok(Value::Bool(thread::current().id() != caller))))
                .unwrap(),
            true
        );
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn validation_rejects_unknown_fields_and_oversized_input() {
        for request in [
            r#"{"op":"preferences","sql":"select 1"}"#,
            r#"{"op":"get","kind":"item","id":"../bad"}"#,
            r#"{"op":"page","page":{"collection":"workspaces","limit":101}}"#,
            r#"{"op":"save","preferences":{"theme":"dark","revision":-1}}"#,
            r#"{"op":"apply","changes":[]}"#,
            r#"{"op":"save","preferences":{"theme":"other","revision":0}}"#,
            r#"{"op":"apply","changes":[{"op":"delete","kind":"item","id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","expected":0}]}"#,
            &" ".repeat(MAX_REQUEST + 1),
        ] {
            assert!(
                matches!(Request::parse(request), Err(Error::Invalid)),
                "{}",
                request.len()
            );
        }
        assert_eq!(response("x".repeat(MAX_RESPONSE)), Err(Error::Invalid));
    }

    #[test]
    fn backpressure_worker_failure_and_shutdown() {
        let dir = tempfile::tempdir().unwrap();
        let workers = Workers::new(dir.path().into()).unwrap();
        block_on(workers.initialize()).unwrap();
        let (go, wait) = sync_channel(1);
        let (started, ready) = sync_channel(1);
        let running = workers
            .queue(
                true,
                Box::new(move |_| {
                    started.send(()).unwrap();
                    wait.recv_timeout(Duration::from_secs(5)).unwrap();
                    panic!("test failure");
                }),
            )
            .unwrap();
        ready.recv_timeout(Duration::from_secs(5)).unwrap();
        let queued: Vec<_> = (0..CAPACITY)
            .map(|_| {
                workers
                    .queue(true, Box::new(|db| response(db.preferences()?)))
                    .unwrap()
            })
            .collect();
        assert!(matches!(
            workers.queue(true, Box::new(|_| Ok(Value::Null))),
            Err(Error::Busy)
        ));
        go.send(()).unwrap();
        assert_eq!(running.blocking_recv().unwrap(), Err(Error::Worker));
        workers.shutdown();
        for rx in queued {
            assert_eq!(rx.blocking_recv().unwrap().unwrap()["revision"], 0)
        }
        assert_eq!(block_on(workers.initialize()), Err(Error::Worker));
        workers.shutdown();
    }

    #[test]
    fn cancellation_precedes_queued_diagnostic_and_releases_slot() {
        let dir = tempfile::tempdir().unwrap();
        let workers = Workers::new(dir.path().into()).unwrap();
        block_on(workers.initialize()).unwrap();
        let mut releases = Vec::new();
        for _ in 0..2 {
            let (go, wait) = sync_channel(1);
            releases.push(go);
            let _pending = workers
                .queue(
                    false,
                    Box::new(move |_| {
                        wait.recv_timeout(Duration::from_secs(5)).unwrap();
                        Ok(Value::Null)
                    }),
                )
                .unwrap();
        }
        let mut slow = Box::pin(workers.execute(r#"{"op":"diagnose"}"#));
        assert!(slow
            .as_mut()
            .poll(&mut Context::from_waker(Waker::noop()))
            .is_pending());
        assert_eq!(
            block_on(workers.execute(r#"{"op":"diagnose"}"#)),
            Err(Error::Busy)
        );
        assert_eq!(
            block_on(workers.execute(r#"{"op":"cancel"}"#)).unwrap(),
            true
        );
        for go in releases {
            go.send(()).unwrap()
        }
        assert_eq!(block_on(slow), Err(Error::Cancelled));
        assert_eq!(
            block_on(workers.execute(r#"{"op":"diagnose"}"#)).unwrap(),
            json!(["cancelled"])
        );
    }

    #[test]
    fn concurrent_edits_have_one_winner_and_reopen_through_ipc() {
        let dir = tempfile::tempdir().unwrap();
        let workers = Workers::new(dir.path().into()).unwrap();
        assert_eq!(
            block_on(workers.initialize()).unwrap()["preferences"]["revision"],
            0
        );
        let save = r#"{"op":"save","preferences":{"theme":"dark","workspace":null,"board":null,"revision":0}}"#;
        thread::scope(|s| {
            let a = s.spawn(|| block_on(workers.execute(save)));
            let b = s.spawn(|| block_on(workers.execute(save)));
            let results = [a.join().unwrap(), b.join().unwrap()];
            assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
            assert!(results.contains(&Err(Error::Conflict)));
        });
        let apply = r#"{"op":"apply","changes":[{"op":"put","id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","expected":0,"fields":{"kind":"workspace","title":"test"}}]}"#;
        assert_eq!(block_on(workers.execute(apply)).unwrap(), Value::Null);
        let rows = block_on(
            workers.execute(r#"{"op":"page","page":{"collection":"workspaces","limit":1}}"#),
        )
        .unwrap();
        assert_eq!(rows[0]["fields"]["title"], "test");
        drop(workers);
        let reopened = Workers::new(dir.path().into()).unwrap();
        assert_eq!(
            block_on(reopened.initialize()).unwrap()["preferences"]["theme"],
            "dark"
        );
    }
}
