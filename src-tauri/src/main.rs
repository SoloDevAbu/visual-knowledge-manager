#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[path = "native/bookmarks.rs"]
mod bookmarks;
#[path = "native/capture.rs"]
mod capture;
#[path = "native/desktop.rs"]
mod desktop;
#[cfg(any(debug_assertions, test, windows, target_os = "macos"))]
#[path = "native/distribution/mod.rs"]
mod distribution;
// Linux is a development host. Its unsigned smoke binary has no store.
#[cfg(not(any(debug_assertions, test, windows, target_os = "macos")))]
mod distribution {
    #[tauri::command]
    pub fn distribution(window: tauri::WebviewWindow) -> Result<serde_json::Value, &'static str> {
        if window.label() != "main" {
            return Err("denied");
        }
        Ok(
            serde_json::json!({"version":env!("CARGO_PKG_VERSION"),"build":"internal","target":std::env::consts::ARCH,"state":"unconfigured"}),
        )
    }
}
#[path = "native/drafts.rs"]
mod drafts;
#[path = "native/exchange.rs"]
mod exchange;
#[path = "native/inbox.rs"]
mod inbox;
#[path = "native/indexing.rs"]
mod indexing;
#[path = "native/preview.rs"]
mod preview;
#[path = "native/productivity.rs"]
mod productivity;
#[path = "native/recovery.rs"]
mod recovery;
#[path = "native/search.rs"]
mod search;
#[path = "native/templates.rs"]
mod templates;
#[path = "native/transfers.rs"]
mod transfers;

use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Manager, State, WebviewWindow};
use visual_knowledge_manager::{
    error::{Error, Result},
    worker::Workers,
};

type Managed = Result<Workers>;

fn authorized<'a>(label: &str, state: &'a Managed) -> Result<&'a Workers> {
    if label != "main" {
        return Err(Error::Denied);
    }
    state.as_ref().map_err(|e| *e)
}

#[tauri::command]
async fn initialize(window: WebviewWindow, state: State<'_, Managed>) -> Result<Value> {
    let startup = authorized(window.label(), state.inner())?
        .initialize()
        .await?;
    window
        .state::<transfers::Transfers>()
        .recover(window.clone());
    recovery::start(&window);
    #[cfg(any(debug_assertions, test, windows, target_os = "macos"))]
    distribution::start(window.app_handle());
    Ok(startup)
}

#[tauri::command]
async fn annotations(
    window: WebviewWindow,
    state: State<'_, Managed>,
    workspace: String,
    request: String,
) -> Result<Value> {
    let db = authorized(window.label(), state.inner())?;
    visual_knowledge_manager::domain::ensure(request.len() <= 160 * 1024)?;
    let op: visual_knowledge_manager::storage::annotations::Request =
        serde_json::from_str(&request).map_err(|_| Error::Invalid)?;
    db.files(op.writes(), move |db| db.annotations(&workspace, op))
        .await
}

#[tauri::command]
async fn overview(
    window: WebviewWindow,
    state: State<'_, Managed>,
    target: visual_knowledge_manager::storage::canvas::BoardRef,
    frames: bool,
    after: String,
) -> Result<Value> {
    let db = authorized(window.label(), state.inner())?;
    db.files(false, move |db| db.overview(&target, frames, &after))
        .await
}
#[tauri::command]
async fn graph(
    window: WebviewWindow,
    state: State<'_, Managed>,
    workspace: String,
    request: String,
) -> Result<Value> {
    let db = authorized(window.label(), state.inner())?;
    visual_knowledge_manager::domain::ensure(request.len() <= 32768)?;
    let op: visual_knowledge_manager::storage::graph::Request =
        serde_json::from_str(&request).map_err(|_| Error::Invalid)?;
    db.files(op.writes(), move |db| db.graph(&workspace, op))
        .await
}

#[tauri::command]
async fn storage(
    window: WebviewWindow,
    state: State<'_, Managed>,
    request: String,
) -> Result<Value> {
    authorized(window.label(), state.inner())?
        .execute(&request)
        .await
}

// A normal window close or macOS Quit must wait for the active note's
// final acknowledged transaction. No extra IPC event/window permissions.
#[tauri::command]
fn editing(
    window: WebviewWindow,
    active: bool,
    quit: bool,
    guard: State<'_, AtomicBool>,
) -> Result<()> {
    if window.label() != "main" || (active && quit) {
        return Err(Error::Denied);
    }
    guard.store(active, Ordering::Release);
    if quit {
        window.app_handle().exit(0);
    }
    Ok(())
}

fn main() {
    let builder = tauri::Builder::default().manage(desktop::Launch::initial());
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
        desktop::activate(app, args.into_iter().nth(1).map(Into::into));
    }));
    #[cfg(any(windows, target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(any(debug_assertions, test, windows, target_os = "macos"))]
    let builder = builder.manage(distribution::Service::default());
    builder
        .manage(AtomicBool::new(false))
        .manage(exchange::Sessions::default())
        .manage(transfers::Transfers::default())
        .manage(visual_knowledge_manager::bookmarks::Fetcher::default())
        .manage(preview::Preview::default())
        .manage(search::Searches::default())
        .manage(indexing::Indexing::default())
        .register_asynchronous_uri_scheme_protocol("vkm-media", preview::media)
        .manage(capture::Capture::default())
        .on_window_event(|window, event| {
            transfers::drops(window, event);
            capture::events(window, event);
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let queued = std::sync::Arc::new(AtomicBool::new(false));
            let workers = app
                .path()
                .app_local_data_dir()
                .map_err(|_| Error::Permission)
                .and_then(|root| {
                    app.manage(recovery::Recovery::new(&root)?);
                    Workers::watch(root, move || {
                        if queued.swap(true, Ordering::AcqRel) {
                            return;
                        }
                        let queued = queued.clone();
                        let handle = handle.clone();
                        tauri::async_runtime::spawn(async move {
                            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
                            queued.store(false, Ordering::Release);
                            if let Some(window) = handle.get_webview_window("main") {
                                let _ = window
                                    .eval("window.dispatchEvent(new Event('search-changed'))");
                            }
                        });
                    })
                });
            app.manage(workers);
            desktop::setup(app.handle())?;
            capture::setup(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            initialize,
            distribution::distribution,
            drafts::draft_checkpoint,
            recovery::backups,
            recovery::recovery_records,
            exchange::exchange,
            exchange::documents,
            exchange::source_bytes,
            exchange::exchange_bytes,
            productivity::productivity,
            capture::capture_save,
            capture::capture_control,
            capture::capture_pick,
            capture::capture_shortcut,
            inbox::capture_targets,
            inbox::inbox,
            templates::templates,
            search::universal_search,
            indexing::index_next,
            indexing::index_read,
            indexing::index_finish,
            indexing::index_close,
            graph,
            annotations,
            overview,
            bookmarks::bookmarks,
            bookmarks::bookmark_pixels,
            storage,
            editing,
            transfers::files,
            transfers::thumbnail,
            preview::preview_begin,
            preview::preview_open,
            preview::preview_read,
            preview::preview_close
        ])
        .build(tauri::generate_context!())
        .expect("Desktop runtime failed")
        .run(|app, event| {
            if desktop::handle(app, &event) {
                return;
            }
            if app.state::<AtomicBool>().load(Ordering::Acquire) {
                match &event {
                    tauri::RunEvent::WindowEvent {
                        event: tauri::WindowEvent::CloseRequested { api, .. },
                        label,
                        ..
                    } if label == "main" => api.prevent_close(),
                    tauri::RunEvent::ExitRequested { api, .. } => api.prevent_exit(),
                    _ => return,
                }
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.eval("window.dispatchEvent(new Event('vkm-close'))");
                }
                return;
            }
            if let tauri::RunEvent::Exit = event {
                if let Some(recovery) = app.try_state::<std::sync::Arc<recovery::Recovery>>() {
                    recovery.shutdown();
                }
                #[cfg(any(debug_assertions, test, windows, target_os = "macos"))]
                app.state::<distribution::Service>().cancel();
                capture::shutdown(app);
                app.state::<transfers::Transfers>().cancel();
                app.state::<exchange::Sessions>().stop();
                let _ = app.state::<search::Searches>().cancel(None);
                app.state::<indexing::Indexing>().cancel();
                if let Ok(workers) = app.state::<Managed>().inner() {
                    workers.shutdown()
                }
            }
        });
}

#[test]
fn rejects_unknown_windows() {
    assert!(matches!(
        authorized("other", &Err(Error::Worker)),
        Err(Error::Denied)
    ));
}
