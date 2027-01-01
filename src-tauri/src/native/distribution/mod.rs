mod client;
mod engine;
mod protocol;
pub use engine::{start, Service};
#[cfg(test)]
mod tests;
#[tauri::command]
pub async fn distribution(
    window: tauri::WebviewWindow,
    request: String,
) -> Result<serde_json::Value, &'static str> {
    use tauri::Manager;
    if window.label() != "main" || request.len() > 1024 {
        return Err("denied");
    }
    engine::call(window.app_handle(), &request).await
}
