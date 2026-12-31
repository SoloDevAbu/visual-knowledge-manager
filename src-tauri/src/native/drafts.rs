use tauri::{Manager, WebviewWindow};
use visual_knowledge_manager::{
    domain::{ensure, MAX_REQUEST},
    error::{Error, Result},
    files::drafts,
};

// Block only a bounded pool of blocking jobs, never the SQLite writer or event loop.
static JOBS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

#[tauri::command]
pub async fn draft_checkpoint(window: WebviewWindow, request: String) -> Result<serde_json::Value> {
    let label = window.label().to_owned();
    if !matches!(label.as_str(), "main" | "capture") {
        return Err(Error::Denied);
    }
    ensure(request.len() <= MAX_REQUEST)?;
    let permit = JOBS.try_acquire().map_err(|_| Error::Busy)?;
    let root = window
        .path()
        .app_local_data_dir()
        .map_err(|_| Error::Permission)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        drafts::request(&root, &label, &request)
    })
    .await
    .map_err(|_| Error::Worker)?
}
