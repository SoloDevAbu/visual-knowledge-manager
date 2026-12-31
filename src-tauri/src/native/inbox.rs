use super::{authorized, Managed};
use serde_json::Value;
use tauri::{State, WebviewWindow};
use visual_knowledge_manager::{
    domain::{ensure, MAX_REQUEST},
    error::{Error, Result},
    inbox as captures,
};

#[tauri::command]
pub async fn capture_targets(
    window: WebviewWindow,
    state: State<'_, Managed>,
    workspace: Option<String>,
    offset: u32,
) -> Result<Value> {
    if window.label() != "capture" {
        return Err(Error::Denied);
    }
    ensure(workspace.as_ref().is_none_or(|v| v.len() == 32))?;
    state
        .inner()
        .as_ref()
        .map_err(|e| *e)?
        .files(false, move |db| captures::targets(db, workspace, offset))
        .await
}

#[tauri::command]
pub async fn inbox(
    window: WebviewWindow,
    state: State<'_, Managed>,
    workspace: String,
    request: String,
) -> Result<Value> {
    let workers = authorized(window.label(), state.inner())?;
    ensure(workspace.len() == 32 && request.len() <= MAX_REQUEST)?;
    let op: captures::Request = serde_json::from_str(&request).map_err(|_| Error::Invalid)?;
    let write = op.writes();
    let result = workers
        .files(write, move |db| captures::request(db, &workspace, op))
        .await?;
    if write {
        let _ = window.eval("window.dispatchEvent(new Event('inbox-changed'))");
    }
    Ok(result)
}
