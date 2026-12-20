#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;
use visual_knowledge_manager::storage;

#[tauri::command]
async fn initialize(window: tauri::WebviewWindow) -> Result<&'static str, &'static str> {
    if window.label() != "main" {
        return Err("Access denied");
    }
    let root = window
        .path()
        .app_local_data_dir()
        .map_err(|_| "No local directory")?;
    tauri::async_runtime::spawn_blocking(move || storage::initialize(&root))
        .await
        .map_err(|_| "Worker unavailable")?
        .map_err(|_| "Storage unavailable")?;
    Ok(env!("CARGO_PKG_VERSION"))
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![initialize])
        .run(tauri::generate_context!())
        .expect("Desktop runtime failed");
}
