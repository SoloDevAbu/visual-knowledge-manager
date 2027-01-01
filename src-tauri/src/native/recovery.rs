//! Only the main webview can request a backup or confirm a replacement.
//! One shared job slot covers automatic and manual work, including inspection.
use super::{authorized, Managed};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{Manager, State, WebviewWindow};
use tokio::sync::Notify;
use visual_knowledge_manager::{
    domain::{ensure, MAX_REQUEST, MAX_RESPONSE},
    error::{Error, Result},
    storage::{
        backup::{self, Task, Vault},
        history, trash,
    },
};

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Policy {
    folder: Option<PathBuf>,
    hours: u32,
    keep: usize,
    include: bool,
    last: u64,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            folder: None,
            hours: 0,
            keep: 14,
            include: false,
            last: 0,
        }
    }
}
impl Policy {
    fn validate(&self) -> Result<()> {
        ensure(
            self.hours <= 8760
                && (1..=365).contains(&self.keep)
                && (self.hours == 0 || self.folder.is_some()),
        )
    }
    fn path(root: &Path) -> PathBuf {
        root.join("backup-policy.json")
    }
    fn read(root: &Path) -> Result<Self> {
        let p = Self::path(root);
        if !p.try_exists()? {
            return Ok(Self::default());
        }
        let meta = p.symlink_metadata()?;
        ensure(meta.is_file() && meta.len() <= 16384)?;
        let policy: Self = serde_json::from_slice(&fs::read(p)?).map_err(|_| Error::Damaged)?;
        policy.validate()?;
        Ok(policy)
    }
    fn persist(&self, root: &Path) -> Result<()> {
        self.validate()?;
        let mut f = tempfile::NamedTempFile::new_in(root)?;
        f.write_all(&serde_json::to_vec(self).map_err(|_| Error::Invalid)?)?;
        f.as_file().sync_all()?;
        f.persist(Self::path(root))
            .map_err(|e| Error::from(e.error))?;
        Ok(())
    }
    fn due(&self, now: u64) -> Option<u64> {
        (self.hours > 0).then(|| {
            self.last
                .saturating_add(u64::from(self.hours) * 3600000)
                .saturating_sub(now)
        })
    }
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    Status,
    Cancel,
    Choose,
    Configure {
        hours: u32,
        keep: usize,
        include: bool,
    },
    List {
        offset: usize,
        safety: bool,
    },
    Create,
    Inspect {
        id: String,
        offset: usize,
        safety: bool,
    },
    Separate {
        id: String,
        workspace: String,
        safety: bool,
    },
    Stage {
        id: String,
        confirm: String,
        safety: bool,
    },
    Discard,
    Diagnose,
}
struct Job {
    policy: Policy,
    busy: bool,
    progress: Value,
    error: Option<Error>,
    reviewed: Option<(String, bool)>,
}
pub struct Recovery {
    _profile: backup::Profile,
    root: PathBuf,
    job: Mutex<Job>,
    stop: AtomicBool,
    shutdown: AtomicBool,
    started: AtomicBool,
    changed: Notify,
}
impl Recovery {
    pub fn new(root: &Path) -> Result<Arc<Self>> {
        let profile = backup::startup(root)?;
        let policy = Policy::read(root);
        let error = policy.as_ref().err().copied();
        Ok(Arc::new(Self {
            _profile: profile,
            root: root.to_owned(),
            job: Mutex::new(Job {
                policy: policy.unwrap_or_default(),
                busy: false,
                progress: Value::Null,
                error,
                reviewed: None,
            }),
            stop: AtomicBool::new(false),
            shutdown: AtomicBool::new(false),
            started: AtomicBool::new(false),
            changed: Notify::new(),
        }))
    }
    pub fn shutdown(&self) {
        self.shutdown.store(true, Ordering::Release);
        self.stop.store(true, Ordering::Release);
        self.changed.notify_one();
    }
    fn lock(&self) -> std::sync::MutexGuard<'_, Job> {
        self.job.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn begin(&self) -> Result<Policy> {
        let mut j = self.lock();
        if j.busy || self.shutdown.load(Ordering::Acquire) {
            return Err(Error::Busy);
        }
        j.busy = true;
        j.error = None;
        j.progress = Value::Null;
        self.stop.store(false, Ordering::Release);
        Ok(j.policy.clone())
    }
    fn status(&self) -> Value {
        let j = self.lock();
        let p = &j.policy;
        json!({"folder":p.folder.as_ref().and_then(|d|d.file_name()).and_then(|n|n.to_str()).or(p.folder.as_ref().map(|_|"Selected folder")),"hours":p.hours,"keep":p.keep,"include":p.include,"last":p.last,"error":j.error,"busy":j.busy,"progress":j.progress,"pending":self.root.join("restore-pending").exists(),"outcome":self._profile.outcome})
    }
    fn finish(&self, error: Option<Error>) {
        let mut j = self.lock();
        j.busy = false;
        j.error = error;
        j.progress = Value::Null;
    }
    // Reserve the same slot as backups and staged restores until handoff.
    #[cfg(any(debug_assertions, test, windows, target_os = "macos"))]
    pub fn with_update(
        &self,
        migrates: bool,
        handoff: impl FnOnce() -> std::result::Result<(), &'static str>,
    ) -> std::result::Result<(), &'static str> {
        self.begin().map_err(|_| "busy")?;
        let verify = || -> Result<()> {
            ensure(!self.root.join("restore-pending").try_exists()?)?;
            if migrates {
                let task = Task {
                    stop: &self.stop,
                    report: &|_, _, _| {},
                };
                let vault = Vault::safety(&self.root)?;
                let m = vault.create(&self.root, false, false, &task)?;
                vault.inspect(m["id"].as_str().ok_or(Error::Backup)?, 0, &task)?;
            }
            Ok(())
        };
        let checked = verify();
        let result = checked.map_err(|_| "recovery").and_then(|_| handoff());
        self.finish(checked.err());
        result
    }
    fn run(&self, command: Command, mut policy: Policy, auto: bool) -> Result<Output> {
        let task = Task {
            stop: &self.stop,
            report: &|phase, n, total| {
                self.lock().progress = json!({"phase":phase,"n":n,"total":total});
            },
        };
        let root = &self.root;
        let vault = |safety| {
            if safety {
                Vault::safety(root)
            } else {
                Vault::open(policy.folder.as_ref().ok_or(Error::Missing)?, root)
            }
        };
        let out = match command {
            Command::Status | Command::Cancel => return Err(Error::Invalid),
            Command::Choose | Command::Configure { .. } => {
                policy.persist(root)?;
                let mut j = self.lock();
                j.policy = policy;
                j.reviewed = None;
                self.changed.notify_one();
                Value::Null
            }
            Command::List { offset, safety } => vault(safety)?.list(offset)?,
            Command::Create => {
                let v = vault(false)?;
                let result = v.create(root, auto, policy.include, &task)?;
                policy.last = backup::now();
                policy.persist(root)?;
                self.lock().policy = policy.clone();
                self.changed.notify_one();
                v.prune(policy.keep, &task)?;
                result
            }
            Command::Inspect { id, offset, safety } => {
                let r = vault(safety)?.inspect(&id, offset, &task)?;
                self.lock().reviewed = Some((id, safety));
                r
            }
            Command::Separate {
                id,
                workspace,
                safety,
            } => {
                ensure(self.lock().reviewed.as_ref() == Some(&(id.clone(), safety)))?;
                return Ok(Output::Workspace(Box::new(
                    vault(safety)?.separate(&id, &workspace, root, &task)?,
                )));
            }
            Command::Stage {
                id,
                confirm,
                safety,
            } => {
                ensure(
                    confirm == "RESTORE"
                        && self.lock().reviewed.as_ref() == Some(&(id.clone(), safety)),
                )?;
                vault(safety)?.stage(&id, root, &task)?;
                Value::Null
            }
            Command::Discard => {
                backup::cancel_pending(root)?;
                Value::Null
            }
            Command::Diagnose => backup::diagnostics(root, &task)?,
        };
        ensure(out.to_string().len() <= MAX_RESPONSE)?;
        Ok(Output::Json(out))
    }
}
enum Output {
    Json(Value),
    Workspace(Box<visual_knowledge_manager::storage::portable::Prepared>),
}
pub fn start(window: &WebviewWindow) {
    let Some(state) = window.try_state::<Arc<Recovery>>() else {
        return;
    };
    let recovery = state.inner().clone();
    if recovery.started.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let mut cleanup = 0;
        let mut retry = 0u64;
        while !recovery.shutdown.load(Ordering::Acquire) {
            let now = backup::now();
            if cleanup <= now {
                if let Ok(db) = app.state::<Managed>().inner() {
                    let _ = db
                        .files(true, |s| trash::request(s, "", trash::Request::Expire))
                        .await;
                }
                cleanup = now + 86_400_000;
            }
            let wait = recovery
                .lock()
                .policy
                .due(now)
                .unwrap_or(u64::MAX)
                .max(retry.saturating_sub(now))
                .min(cleanup.saturating_sub(now));
            if wait != 0 {
                tokio::select! {_=recovery.changed.notified()=>(),_=tokio::time::sleep(Duration::from_millis(wait))=>()}
                continue;
            }
            retry = now + 60_000;
            if let Ok(policy) = recovery.begin() {
                let r = recovery.clone();
                let result = tauri::async_runtime::spawn_blocking(move || {
                    r.run(Command::Create, policy, true)
                })
                .await
                .unwrap_or(Err(Error::Worker));
                if result.is_err() {
                    retry = now + 900_000;
                }
                recovery.finish(result.err());
            }
        }
    });
}

#[tauri::command]
pub async fn backups(
    window: WebviewWindow,
    state: State<'_, Managed>,
    request: String,
) -> Result<Value> {
    let db = authorized(window.label(), state.inner())?;
    ensure(request.len() <= MAX_REQUEST)?;
    let command: Command = serde_json::from_str(&request).map_err(|_| Error::Invalid)?;
    let r = window
        .try_state::<Arc<Recovery>>()
        .ok_or(Error::Worker)?
        .inner()
        .clone();
    match command {
        Command::Status => return Ok(r.status()),
        Command::Cancel => {
            r.stop.store(true, Ordering::Release);
            return Ok(Value::Null);
        }
        _ => (),
    }
    let mut policy = r.begin()?;
    let work = async {
        match command {
            Command::Choose => {
                let Some(folder) = rfd::AsyncFileDialog::new()
                    .set_title("Choose parent folder for VKM Backups")
                    .pick_folder()
                    .await
                else {
                    return Ok(Value::Null);
                };
                policy.folder = Some(folder.path().to_owned());
                policy.hours = 0;
                policy.last = 0;
            }
            Command::Configure {
                hours,
                keep,
                include,
            } => {
                policy.hours = hours;
                policy.keep = keep;
                policy.include = include;
            }
            _ => (),
        }
        let next = r.clone();
        let output = tauri::async_runtime::spawn_blocking(move || {
            if matches!(command, Command::Choose) {
                Vault::open(policy.folder.as_ref().ok_or(Error::Invalid)?, &next.root)?;
            }
            next.run(command, policy, false)
        })
        .await
        .map_err(|_| Error::Worker)??;
        match output {
            Output::Json(out) => Ok(out),
            Output::Workspace(prepared) => {
                let copy = r.clone();
                db.files(true, move |store| prepared.apply(store, &copy.stop))
                    .await
            }
        }
    }
    .await;
    r.finish(work.as_ref().err().copied());
    work
}

#[tauri::command]
pub async fn recovery_records(
    window: WebviewWindow,
    state: State<'_, Managed>,
    workspace: String,
    request: String,
    versions: bool,
) -> Result<Value> {
    let db = authorized(window.label(), state.inner())?;
    ensure(request.len() <= MAX_REQUEST && workspace.len() <= 32)?;
    if versions {
        let q: history::Request = serde_json::from_str(&request).map_err(|_| Error::Invalid)?;
        db.files(q.writes(), move |store| {
            history::request(store, &workspace, q)
        })
        .await
    } else {
        let q: trash::Request = serde_json::from_str(&request).map_err(|_| Error::Invalid)?;
        db.files(q.writes(), move |store| {
            trash::request(store, &workspace, q)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn upgrade_handoff_requires_verified_snapshot_and_no_pending_restore() {
        let dir = tempfile::tempdir().unwrap();
        let r = Recovery::new(dir.path()).unwrap();
        assert_eq!(
            r.with_update(true, || panic!("unprotected installation")),
            Err("recovery")
        );
        let _db = visual_knowledge_manager::storage::Store::open(dir.path()).unwrap();
        r.with_update(true, || {
            assert!(r.begin().is_err());
            let v = Vault::safety(dir.path()).unwrap();
            assert_eq!(v.list(0).unwrap()["count"], 1);
            Ok(())
        })
        .unwrap();
        fs::create_dir(dir.path().join("restore-pending")).unwrap();
        assert_eq!(
            r.with_update(false, || panic!("pending restore")),
            Err("recovery")
        );
    }
    #[test]
    fn schedule_survives_restart_and_enforces_retention() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut p = Policy::default();
        assert_eq!(p.due(10), None);
        p.hours = 1;
        p.last = 200;
        assert!(p.persist(dir.path()).is_err());
        p.folder = Some(dir.path().into());
        p.persist(dir.path())?;
        assert_eq!(Policy::read(dir.path())?.due(201), Some(3599999));
        assert_eq!(p.due(4000000), Some(0));
        p.keep = 0;
        assert!(p.validate().is_err());
        Ok(())
    }
}
