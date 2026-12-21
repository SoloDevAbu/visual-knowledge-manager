#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::Value;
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
    authorized(window.label(), state.inner())?
        .initialize()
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

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let workers = app
                .path()
                .app_local_data_dir()
                .map_err(|_| Error::Permission)
                .and_then(Workers::new);
            app.manage(workers);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![initialize, storage])
        .build(tauri::generate_context!())
        .expect("Desktop runtime failed")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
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
