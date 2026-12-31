use super::{authorized, Managed};
use serde_json::Value;
use tauri::{State, WebviewWindow};
use visual_knowledge_manager::{error::Result, templates::Command};

#[tauri::command]
pub async fn templates(
    window: WebviewWindow,
    state: State<'_, Managed>,
    workspace: String,
    request: String,
) -> Result<Value> {
    let workers = authorized(window.label(), state.inner())?;
    let command = Command::parse(&workspace, &request)?;
    workers
        .files(command.writes(), move |store| {
            command.run(store.search_connection(), &workspace)
        })
        .await
}
