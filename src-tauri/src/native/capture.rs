//! No filesystem paths, clipboard permissions or general storage requests are
//! exposed to the auxiliary webview. Its only file authority is the last user
//! selection or drop, scoped to this window and a short-lived random token.
use super::Managed;
use global_hotkey::{
    hotkey::{HotKey, Modifiers, CMD_OR_CTRL},
    GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState,
};
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, DragDropEvent, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    Window, WindowEvent,
};
use visual_knowledge_manager::{
    domain::{ensure, valid_id, MAX_REQUEST},
    error::{Error, Result},
    files, inbox,
};

const LABEL: &str = "capture";
const DEFAULT: &str = "Mod+Shift+Space";
static OPEN: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static SAVE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static APP: Mutex<Option<AppHandle>> = Mutex::new(None);
thread_local! {
    // Win32 owns the shortcut window on the event-loop thread.
    static SHORTCUT: RefCell<Option<(GlobalHotKeyManager, HotKey, String)>> = const { RefCell::new(None) };
}

#[derive(Default)]
pub struct Capture {
    pending: Mutex<Option<Selection>>,
    failed: AtomicBool,
    retirement: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}
struct Selection {
    token: String,
    path: PathBuf,
    issued: Instant,
    stop: Arc<AtomicBool>,
}
impl Drop for Selection {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}
impl Capture {
    fn cancel_retirement(&self) {
        if let Ok(mut slot) = self.retirement.lock() {
            if let Some(task) = slot.take() {
                task.abort();
            }
        }
    }
    fn reset(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.take();
        }
    }
    fn select(&self, path: PathBuf) -> Result<Value> {
        let mut nonce = [0u8; 16];
        getrandom::fill(&mut nonce).map_err(|_| Error::Worker)?;
        let token = format!("{:032x}", u128::from_le_bytes(nonce));
        let name = path
            .file_name()
            .and_then(|v| v.to_str())
            .filter(|s| s.len() <= 256 && !s.contains(char::is_control))
            .ok_or(Error::Invalid)?;
        let response = json!({"token":token,"name":name});
        *self.pending.lock().map_err(|_| Error::Worker)? = Some(Selection {
            token,
            path,
            issued: Instant::now(),
            stop: Default::default(),
        });
        Ok(response)
    }
    fn selected(&self, token: &str) -> Result<(PathBuf, Arc<AtomicBool>)> {
        let guard = self.pending.lock().map_err(|_| Error::Worker)?;
        let file = guard
            .as_ref()
            .filter(|s| s.token == token && s.issued.elapsed() < Duration::from_secs(900))
            .ok_or(Error::Denied)?;
        Ok((file.path.clone(), file.stop.clone()))
    }
}

fn allowed(label: &str, expected: &str) -> Result<()> {
    if label == expected {
        Ok(())
    } else {
        Err(Error::Denied)
    }
}

fn parse(combo: &str) -> Result<HotKey> {
    let (key, modifier) = if let Some(k) = combo.strip_prefix("Mod+Shift+") {
        (k, Modifiers::SHIFT)
    } else if let Some(k) = combo.strip_prefix("Mod+Alt+") {
        (k, Modifiers::ALT)
    } else {
        return Err(Error::Invalid);
    };
    ensure(key == "Space" || (key.len() == 1 && key.as_bytes()[0].is_ascii_uppercase()))?;
    let code = if key == "Space" {
        "Space".to_string()
    } else {
        format!("Key{key}")
    };
    Ok(HotKey::new(
        Some(CMD_OR_CTRL | modifier),
        code.parse().map_err(|_| Error::Invalid)?,
    ))
}
fn config(app: &AppHandle) -> Result<PathBuf> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|_| Error::Permission)?
        .join("capture-shortcut"))
}
fn write_combo(path: &Path, combo: &str) -> Result<()> {
    let dir = path.parent().ok_or(Error::Invalid)?;
    std::fs::create_dir_all(dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    temp.write_all(combo.as_bytes())?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|_| Error::Disk)?;
    Ok(())
}
fn register(combo: String, persist: Option<&Path>) -> Result<()> {
    if cfg!(target_os = "linux")
        && !combo.is_empty()
        && (std::env::var_os("DISPLAY").is_none() || std::env::var_os("WAYLAND_DISPLAY").is_some())
    {
        return Err(Error::Worker);
    }

    let key = if combo.is_empty() {
        None
    } else {
        Some(parse(&combo)?)
    };
    SHORTCUT.with_borrow_mut(|current| {
        let old = current.as_ref().map(|(_, hotkey, _)| *hotkey);
        if old == key {
            if let Some(path) = persist {
                write_combo(path, &combo)?
            }
            return Ok(());
        }
        let manager = if current.is_none() && key.is_some() {
            Some(GlobalHotKeyManager::new().map_err(|_| Error::Worker)?)
        } else {
            None
        };
        let service = current
            .as_ref()
            .map(|v| &v.0)
            .or(manager.as_ref())
            .ok_or(Error::Worker)?;
        // A conflict must leave the old binding intact.
        if let Some(key) = key {
            service.register(key).map_err(|_| Error::Conflict)?
        }
        let commit = (|| {
            if let Some(old) = old {
                service.unregister(old).map_err(|_| Error::Worker)?;
            }
            if let Some(path) = persist {
                write_combo(path, &combo)?
            }
            Ok(())
        })();
        if let Err(error) = commit {
            if let Some(key) = key {
                let _ = service.unregister(key);
            }
            if let Some(old) = old {
                let _ = service.register(old);
            }
            return Err(error);
        }
        let manager = manager.or_else(|| current.take().map(|v| v.0));
        *current = manager.zip(key).map(|(m, k)| (m, k, combo));
        Ok(())
    })
}

pub fn setup(app: &AppHandle) {
    if let Ok(mut holder) = APP.lock() {
        *holder = Some(app.clone());
    }
    GlobalHotKeyEvent::set_event_handler(Some(|event: GlobalHotKeyEvent| {
        if event.state == HotKeyState::Pressed {
            let handle = APP.lock().ok().and_then(|guard| guard.clone());
            if let Some(handle) = handle {
                tauri::async_runtime::spawn(async move {
                    let _ = show(handle).await;
                });
            }
        }
    }));
    let initial = || -> Result<()> {
        let path = config(app)?;
        let combo = if path.try_exists()? {
            ensure(path.metadata()?.len() <= 32)?;
            std::fs::read_to_string(path)?
        } else {
            DEFAULT.into()
        };
        register(combo, None)
    };
    app.state::<Capture>()
        .failed
        .store(initial().is_err(), Ordering::Release);
}
pub fn shutdown(app: &AppHandle) {
    if let Ok(mut holder) = APP.lock() {
        holder.take();
    }
    app.state::<Capture>().cancel_retirement();
    app.state::<Capture>().reset();
    SHORTCUT.with_borrow_mut(|current| {
        if let Some((manager, key, _)) = current.take() {
            let _ = manager.unregister(key);
        }
    })
}

#[tauri::command]
pub async fn capture_shortcut(window: WebviewWindow, combo: Option<String>) -> Result<String> {
    allowed(window.label(), "main")?;
    ensure(combo.as_ref().is_none_or(|s| s.len() <= 32))?;
    let app = window.app_handle().clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let result = (|| {
                let state = app.state::<Capture>();
                if let Some(combo) = combo {
                    register(combo, Some(&config(&app)?))?;
                    state.failed.store(false, Ordering::Release);
                }
                if state.failed.load(Ordering::Acquire) {
                    return Err(Error::Conflict);
                }
                Ok(SHORTCUT
                    .with_borrow(|slot| slot.as_ref().map(|v| v.2.clone()).unwrap_or_default()))
            })();
            let _ = tx.send(result);
        })
        .map_err(|_| Error::Worker)?;
    rx.await.map_err(|_| Error::Worker)?
}

async fn show(app: AppHandle) -> Result<()> {
    let _permit = OPEN.try_acquire().map_err(|_| Error::Busy)?;
    let _main = app.get_webview_window("main").ok_or(Error::Cancelled)?;
    app.state::<Capture>().cancel_retirement();
    if let Some(web) = app.get_webview_window(LABEL) {
        if web.is_minimized().unwrap_or(false) {
            let _ = web.unminimize();
        }
        web.show()
            .and_then(|_| web.set_focus())
            .map_err(|_| Error::Worker)?;
        let _ = web.eval("window.dispatchEvent(new Event('capture-show'))");
        return Ok(());
    }
    // GTK process startup dominates cold capture. Share only the local
    // WebKit renderer. Wry still creates a distinct user content manager
    // and Tauri still checks the requesting window label on every command.
    #[cfg(target_os = "linux")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        _main
            .with_webview(move |main| {
                let _ = tx.send(build(&app).with_related_view(main.inner()).build().is_ok());
            })
            .map_err(|_| Error::Worker)?;
        if !rx.await.unwrap_or(false) {
            return Err(Error::Worker);
        }
    }
    #[cfg(not(target_os = "linux"))]
    build(&app).build().map_err(|_| Error::Worker)?;
    Ok(())
}

fn build(app: &AppHandle) -> WebviewWindowBuilder<'_, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("capture.html".into()))
        .title("Quick capture")
        .inner_size(510., 490.)
        .min_inner_size(420., 420.)
        .always_on_top(true)
        .center()
        .skip_taskbar(true)
        .focused(true)
}

#[tauri::command]
pub async fn capture_control(window: WebviewWindow, open: bool) -> Result<()> {
    if open {
        allowed(window.label(), "main")?;
        return show(window.app_handle().clone()).await;
    }
    allowed(window.label(), LABEL)?;
    let _permit = OPEN.acquire().await.map_err(|_| Error::Worker)?;
    let state = window.state::<Capture>();
    state.cancel_retirement();
    state.reset();
    window.hide().map_err(|_| Error::Worker)?;
    // Keep a single cleared webview warm for a short burst, never a permanent
    // hidden editor. Only retire the same, still-hidden session.
    let handle = window.app_handle().clone();
    *state.retirement.lock().map_err(|_| Error::Worker)? =
        Some(tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(10)).await;
            let _permit = OPEN.acquire().await;
            if let Some(web) = handle.get_webview_window(LABEL) {
                if matches!(web.is_visible(), Ok(false)) {
                    let _ = web.destroy();
                }
            }
        }));
    Ok(())
}

pub fn events(window: &Window, event: &WindowEvent) {
    if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
        if let Some(web) = window.get_webview_window(LABEL) {
            let _ = web.destroy();
        }
        return;
    }
    if window.label() != LABEL {
        return;
    }
    let state = window.state::<Capture>();
    match event {
        WindowEvent::Destroyed => state.reset(),
        WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
            let Ok(_permit) = SAVE.try_acquire() else {
                return;
            };
            let data = if paths.len() == 1 {
                state.select(paths[0].clone()).ok()
            } else {
                None
            };
            if let Some(web) = window.get_webview_window(LABEL) {
                let _ = web.eval(format!(
                    "window.dispatchEvent(new CustomEvent('capture-file',{{detail:{}}}))",
                    json!(data)
                ));
            }
        }
        _ => (),
    }
}

#[tauri::command]
pub async fn capture_pick(window: WebviewWindow, state: State<'_, Capture>) -> Result<Value> {
    allowed(window.label(), LABEL)?;
    let _permit = SAVE.try_acquire().map_err(|_| Error::Busy)?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title("Capture a local file")
        .pick_file()
        .await
    else {
        return Ok(Value::Null);
    };
    state.select(file.path().to_owned())
}

#[tauri::command]
pub async fn capture_save(
    window: WebviewWindow,
    db: State<'_, Managed>,
    state: State<'_, Capture>,
    request: String,
    token: Option<String>,
) -> Result<()> {
    allowed(window.label(), LABEL)?;
    let _permit = SAVE.try_acquire().map_err(|_| Error::Busy)?;
    ensure(request.len() <= MAX_REQUEST)?;
    let mut input: inbox::Capture = serde_json::from_str(&request).map_err(|_| Error::Invalid)?;
    ensure(
        valid_id(&input.id)
            && valid_id(&input.workspace)
            && input.asset.is_none()
            && (input.kind == "file") == token.is_some(),
    )?;
    let workers = db.inner().as_ref().map_err(|e| *e)?;
    if let Some(token) = token {
        let (path, stop) = state.selected(&token)?;
        let proposed = input.clone();
        workers
            .files(false, move |db| inbox::validate_file(db, &proposed))
            .await?;
        let root = window
            .path()
            .app_local_data_dir()
            .map_err(|_| Error::Permission)?;
        let workspace = input.workspace.clone();
        let signal = stop.clone();
        let (info, receipt) = tauri::async_runtime::spawn_blocking(move || {
            files::prepare(&root, &workspace, &path, false, &signal, |_, _| {})
        })
        .await
        .map_err(|_| Error::Worker)??;
        let workspace = input.workspace.clone();
        let id = workers
            .files(true, move |store| {
                if stop.load(Ordering::Acquire) {
                    return Err(Error::Cancelled);
                }
                let asset = store.register(&workspace, &info, None)?;
                drop(receipt);
                Ok(asset.badge.id)
            })
            .await?;
        input.asset = Some(id);
    }
    workers
        .files(true, move |store| inbox::save(store, input))
        .await?;
    state.reset();
    if let Some(web) = window.get_webview_window("main") {
        let _ = web.eval("window.dispatchEvent(new Event('inbox-changed'))");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scope_and_selection() {
        assert_eq!(allowed("main", LABEL), Err(Error::Denied));
        assert_eq!(allowed(LABEL, "main"), Err(Error::Denied));
        let state = Capture::default();
        let file = state.select(PathBuf::from("/private/notes.txt")).unwrap();
        assert!(!file.to_string().contains("private"));
        let token = file["token"].as_str().unwrap();
        assert!(state.selected(token).is_ok());
        assert!(state.selected("notes.txt").is_err());
        state.reset();
        assert!(state.selected(token).is_err());
    }
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "requires a dedicated X11 server, run under xvfb-run"]
    fn registration_and_conflict() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("shortcut");
        let contender = GlobalHotKeyManager::new().unwrap();
        let blocked = parse("Mod+Alt+R")?;
        contender.register(blocked).unwrap();
        let started = Instant::now();
        register(DEFAULT.into(), Some(&path))?;
        println!("register+persist {:?}", started.elapsed());
        assert_eq!(
            register("Mod+Alt+R".into(), Some(&path)),
            Err(Error::Conflict)
        );
        assert_eq!(std::fs::read_to_string(&path)?, DEFAULT);
        assert!(contender.register(parse(DEFAULT)?).is_err());
        assert!(register("Mod+Alt+P".into(), Some(dir.path())).is_err());
        assert!(contender.register(parse(DEFAULT)?).is_err());
        register(String::new(), Some(&path))?;
        assert_eq!(std::fs::read_to_string(&path)?, "");
        // The X11 backend releases its connection asynchronously. Require
        // the other client to acquire it within a bounded grace period.
        let end = Instant::now() + Duration::from_secs(1);
        while let Err(error) = contender.register(parse(DEFAULT)?) {
            assert!(Instant::now() < end, "{error}");
            std::thread::sleep(Duration::from_millis(10));
        }
        Ok(())
    }
    #[test]
    fn bindings() {
        assert!(parse(DEFAULT).is_ok());
        assert!(parse("Mod+Alt+K").is_ok());
        for key in ["", "Ctrl+X", "Mod+K", "Mod+Shift+1", "Mod+Shift+Escape"] {
            assert!(parse(key).is_err())
        }
    }
}
