use super::{client::Store, protocol::*};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, Manager};
use tokio::sync::Notify;
use visual_knowledge_manager::storage::VERSION;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    Status {},
    Progress {},
    Cancel {},
    Activate { code: String },
    Refresh {},
    Deactivate {},
    Forget { confirm: bool },
    Automatic { enabled: bool },
    Check {},
    Download {},
    Install { confirm: String },
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields, default)]
struct Preferences {
    automatic: bool,
    last: u64,
    pending: Option<String>,
}
impl Preferences {
    fn read(path: &Path) -> Self {
        let Ok(meta) = path.symlink_metadata() else {
            return Self::default();
        };
        if !meta.is_file() || meta.len() > 1024 {
            return Self::default();
        }
        std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }
    fn save(&self, path: &Path) -> Result<()> {
        let mut f =
            tempfile::NamedTempFile::new_in(path.parent().ok_or("space")?).map_err(|_| "space")?;
        f.write_all(&serde_json::to_vec(self).map_err(|_| INVALID)?)
            .map_err(|_| "space")?;
        f.as_file().sync_all().map_err(|_| "space")?;
        f.persist(path).map_err(|_| "space")?;
        Ok(())
    }
    fn due(&self, t: u64) -> bool {
        self.automatic && t.saturating_sub(self.last) >= 86400
    }
}

#[derive(Default)]
struct Data {
    // This slot is used only by explicitly configured debug fixtures.
    fixture: Option<Session>,
    offer: Option<Offer>,
    file: Option<File>,
    outcome: Option<&'static str>,
}
#[derive(Default)]
pub struct Service {
    data: tokio::sync::Mutex<Data>,
    started: AtomicBool,
    stop: AtomicBool,
    interrupt: Notify,
    received: AtomicU64,
    stage: Mutex<(&'static str, u64)>,
}

fn configuration() -> Option<(Config, bool)> {
    if cfg!(feature = "commercial") {
        let c = Config {
            origin: option_env!("VKM_STORE_ORIGIN")?.into(),
            license: option_env!("VKM_LICENSE_PUBLIC_KEY")?.into(),
            updater: option_env!("VKM_UPDATE_PUBLIC_KEY")?.into(),
        };
        c.validate(false).ok()?;
        return Some((c, false));
    }
    #[cfg(debug_assertions)]
    if let Ok(raw) = std::env::var("VKM_STORE_MOCK") {
        let c: Config = serde_json::from_str(&raw).ok()?;
        c.validate(true).ok()?;
        return Some((c, true));
    }
    None
}

#[cfg(any(windows, target_os = "macos"))]
fn credential() -> Result<keyring::Entry> {
    keyring::Entry::new(PRODUCT, "abu-store-v1").map_err(|_| "credentials")
}
async fn load(data: &Data, mock: bool) -> Result<Option<Session>> {
    if mock {
        return Ok(data.fixture.clone());
    }
    #[cfg(any(windows, target_os = "macos"))]
    return tauri::async_runtime::spawn_blocking(|| match credential()?.get_secret() {
        Ok(b) => serde_json::from_slice(&b).map(Some).map_err(|_| INVALID),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("credentials"),
    })
    .await
    .map_err(|_| "credentials")?;
    #[cfg(not(any(windows, target_os = "macos")))]
    Err("credentials")
}
async fn save(data: &mut Data, mock: bool, next: Option<Session>) -> Result<()> {
    if mock {
        data.fixture = next
    } else {
        #[cfg(any(windows, target_os = "macos"))]
        tauri::async_runtime::spawn_blocking(move || {
            let entry = credential()?;
            if let Some(s) = next {
                let bytes = serde_json::to_vec(&s).map_err(|_| INVALID)?;
                if bytes.len() > 2400 {
                    return Err(INVALID);
                }
                entry.set_secret(&bytes).map_err(|_| "credentials")
            } else {
                match entry.delete_credential() {
                    Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                    _ => Err("credentials"),
                }
            }
        })
        .await
        .map_err(|_| "credentials")??;
        #[cfg(not(any(windows, target_os = "macos")))]
        return Err("credentials");
    }
    data.offer = None;
    data.file = None;
    data.outcome = None;
    Ok(())
}

fn paths(app: &AppHandle, mock: bool) -> Result<PathBuf> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| "space")?
        .join(if mock {
            "mock-updates.json"
        } else {
            "updates.json"
        }))
}
fn idle(app: &AppHandle) -> Result<()> {
    if app.state::<AtomicBool>().load(Ordering::Acquire)
        || app
            .get_webview_window("capture")
            .is_some_and(|w| w.is_visible().unwrap_or(true))
    {
        return Err("editing");
    }
    Ok(())
}
fn space(size: u64) -> Result<()> {
    let exe = std::env::current_exe().map_err(|_| "space")?;
    for p in [&std::env::temp_dir(), exe.parent().ok_or("space")?] {
        if fs2::available_space(p).map_err(|_| "space")? < size * 4 + (64 << 20) {
            return Err("space");
        }
    }
    Ok(())
}

#[cfg(any(windows, target_os = "macos"))]
fn install(app: &AppHandle, c: &Config, offer: &Offer, bytes: &[u8]) -> Result<()> {
    use tauri_plugin_updater::UpdaterExt;
    let endpoint = url::Url::parse(&format!("{}/v1/download", c.origin)).map_err(|_| INVALID)?;
    let updater = app
        .updater_builder()
        .pubkey(&c.updater)
        .endpoints(vec![endpoint.clone()])
        .map_err(|_| INVALID)?
        .build()
        .map_err(|_| "install")?;
    // The plugin re-verifies both the package and its signed version. The
    // constructed URL contains no grant and is never used to fetch anything.
    let update = updater
        .restore_update(
            json!({"version":offer.version,"signature":offer.signature,"url":endpoint.as_str()}),
        )
        .map_err(|_| SIGNATURE)?
        .ok_or("incompatible")?;
    update.verify(bytes).map_err(|_| SIGNATURE)?;
    idle(app)?;
    update.install(bytes).map_err(|_| "install")?;
    #[cfg(target_os = "macos")]
    app.request_restart();
    Ok(())
}
#[cfg(not(any(windows, target_os = "macos")))]
fn install(_: &AppHandle, _: &Config, _: &Offer, _: &[u8]) -> Result<()> {
    Err("internal")
}

impl Service {
    fn stage(&self, name: &'static str, total: u64) {
        *self.stage.lock().unwrap_or_else(|e| e.into_inner()) = (name, total);
    }
    fn progress(&self) -> Value {
        let (phase, total) = *self.stage.lock().unwrap_or_else(|e| e.into_inner());
        json!({"phase":phase,"total":total,"received":self.received.load(Ordering::Acquire)})
    }
    pub fn cancel(&self) {
        self.stop.store(true, Ordering::Release);
        self.interrupt.notify_waiters();
    }
    async fn run(&self, app: &AppHandle, op: Action, auto: bool) -> Result<Value> {
        if matches!(op, Action::Progress {}) {
            return Ok(self.progress());
        }
        if matches!(op, Action::Cancel {}) {
            self.cancel();
            return Ok(Value::Null);
        }
        let mut data = self.data.try_lock().map_err(|_| "busy")?;
        let Some((c, mock)) = configuration() else {
            return Ok(
                json!({"version":BUILD,"build":"internal","target":target().unwrap_or(std::env::consts::ARCH),"state":"unconfigured"}),
            );
        };
        let platform = target()
            .or(mock.then_some("windows-x86_64"))
            .ok_or("incompatible")?;
        let path = paths(app, mock)?;
        let mut prefs = Preferences::read(&path);
        if auto && !prefs.due(now()) {
            return Ok(Value::Null);
        }
        self.received.store(0, Ordering::Release);
        self.stop.store(false, Ordering::Release);
        self.stage("working", 0);
        if let Action::Automatic { enabled } = op {
            prefs.automatic = enabled;
            prefs.save(&path)?;
            return Ok(Value::Null);
        }
        if let Action::Forget { confirm: true } = op {
            save(&mut data, mock, None).await?;
            return Ok(Value::Null);
        }
        let stored = load(&data, mock).await;
        if matches!(op, Action::Status {}) {
            let (state, until) = match stored {
                Ok(Some(s)) => match s.validate(&c, now()) {
                    Ok(r) => ("active", Some(r.expires)),
                    Err(e) => (e, None),
                },
                Ok(None) => ("inactive", None),
                Err(e) => (e, None),
            };
            let available = data.offer.as_ref().map(
                |o| json!({"version":o.version,"notes":o.notes,"size":o.size,"schema":o.schema}),
            );
            let failed = prefs.pending.as_deref().is_some_and(|s| {
                semver::Version::parse(s).ok() > semver::Version::parse(BUILD).ok()
            });
            return Ok(json!({
                "version": BUILD,
                "build": if mock { "mock" } else { "commercial" },
                "target": platform,
                "state": state,
                "expires": until,
                "automatic": prefs.automatic,
                "last": prefs.last,
                "outcome": data.outcome,
                "available": available,
                "ready": data.file.is_some(),
                "failedRestart": failed
            }));
        }
        let stored = stored?;
        let client = Store::new(&c)?;
        if let Action::Activate { code } = op {
            if stored.is_some() {
                return Err("occupied");
            }
            let next = client.activate(&code).await?;
            save(&mut data, mock, Some(next)).await?;
            return Ok(Value::Null);
        }
        let session = stored.ok_or("inactive")?;
        match session.validate(&c, now()) {
            Ok(_) => (),
            Err("expired") if matches!(op, Action::Refresh {} | Action::Deactivate {}) => (),
            Err(e) => return Err(e),
        }
        match op {
            Action::Refresh {} => {
                let next = client.refresh(&session).await?;
                save(&mut data, mock, Some(next)).await?;
            }
            Action::Deactivate {} => {
                client.deactivate(&session).await?;
                save(&mut data, mock, None).await?;
            }
            Action::Check {} => {
                self.stage("checking", 0);
                prefs.last = now();
                prefs.save(&path)?;
                data.file = None;
                data.offer = None;
                let result = client.check(&session, platform).await;
                data.outcome = Some(match &result {
                    Ok(Some(_)) => "available",
                    Ok(None) => "current",
                    Err(e) => e,
                });
                data.offer = result?;
            }
            Action::Download {} => {
                let o = data.offer.clone().ok_or("stale")?;
                space(o.size)?;
                data.file = None;
                self.stage("downloading", o.size);
                // Register before checking the flag so that a cancellation during
                // credential access also prevents redemption of a download ticket.
                let cancelled = self.interrupt.notified();
                if self.stop.load(Ordering::Acquire) {
                    return Err("cancelled");
                }
                let bytes = tokio::select! {
                    _ = cancelled => return Err("cancelled"),
                    result = client.download(&session, &o, platform, &self.received, &self.stop) => result?,
                };
                if self.stop.load(Ordering::Acquire) {
                    return Err("cancelled");
                }
                // Anonymous temporary storage is reclaimed even on crash. Never execute
                // an installer chosen by the webview or found by scanning a directory.
                data.file = Some(
                    tauri::async_runtime::spawn_blocking(move || {
                        let mut f = tempfile::tempfile().map_err(|_| "space")?;
                        f.write_all(&bytes).map_err(|_| "space")?;
                        Ok::<_, &'static str>(f)
                    })
                    .await
                    .map_err(|_| "space")??,
                );
            }
            Action::Install { confirm } => {
                if mock {
                    return Err("internal");
                }
                idle(app)?;
                let offer = data.offer.clone().ok_or("stale")?;
                if confirm != offer.version {
                    return Err(INVALID);
                }
                offer.validate(platform, now())?;
                let mut file = data.file.take().ok_or("stale")?;
                self.stage("installing", 0);
                let app = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    space(offer.size)?;
                    file.rewind().map_err(|_| "corrupt")?;
                    let mut bytes = Vec::new();
                    file.take(offer.size + 1)
                        .read_to_end(&mut bytes)
                        .map_err(|_| "corrupt")?;
                    offer.verify(&c, &bytes)?;
                    let recovery = app
                        .try_state::<Arc<crate::recovery::Recovery>>()
                        .ok_or("recovery")?;
                    recovery.with_update(offer.schema > VERSION, || {
                        idle(&app)?;
                        session.validate(&c, now())?;
                        offer.validate(platform, now())?;
                        prefs.pending = Some(offer.version.clone());
                        prefs.save(&path)?;
                        if let Err(e) = install(&app, &c, &offer, &bytes) {
                            prefs.pending = None;
                            prefs.save(&path)?;
                            return Err(e);
                        }
                        Ok(())
                    })
                })
                .await
                .map_err(|_| "install")??;
            }
            _ => return Err(INVALID),
        }
        Ok(Value::Null)
    }
}

pub fn start(app: &AppHandle) {
    let service = app.state::<Service>();
    if service.started.swap(true, Ordering::AcqRel) || configuration().is_none() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let service = app.state::<Service>();
        let _ = service.run(&app, Action::Check {}, true).await;
    });
}
pub async fn call(app: &AppHandle, request: &str) -> Result<Value> {
    let action = serde_json::from_str(request).map_err(|_| INVALID)?;
    app.state::<Service>().run(app, action, false).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opt_in_is_bounded_persistent_and_off_by_default() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("updates.json");
        assert!(!Preferences::read(&path).due(100000));
        Preferences {
            automatic: true,
            last: 100,
            pending: None,
        }
        .save(&path)
        .unwrap();
        let saved = Preferences::read(&path);
        assert!(!saved.due(86499));
        assert!(saved.due(86500));
        std::fs::write(&path, b"damaged").unwrap();
        assert!(!Preferences::read(&path).due(u64::MAX));
        assert!(
            serde_json::from_str::<Action>(r#"{"op":"download","url":"file:///tmp"}"#).is_err()
        );
        assert!(serde_json::from_str::<Action>(r#"{"op":"install"}"#).is_err());
    }
}
