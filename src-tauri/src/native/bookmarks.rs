use super::{authorized, Managed};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{ipc::Response, Manager, State, WebviewWindow};
use visual_knowledge_manager::{
    bookmarks::{cache, parse, Fetcher},
    domain::{ensure, valid_id, MAX_RESPONSE},
    error::{Error, Result},
    storage::bookmarks::{Form, Query},
};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    Privacy,
    Consent {
        automatic: bool,
    },
    List {
        query: Query,
    },
    Get {
        id: String,
    },
    Save {
        id: String,
        revision: i64,
        form: Form,
    },
    Remove {
        id: String,
        revision: i64,
    },
    Open {
        id: String,
        revision: i64,
    },
    Refresh {
        id: String,
        revision: i64,
        automatic: bool,
    },
    Cancel {
        id: String,
    },
}
#[tauri::command]
pub async fn bookmarks(
    window: WebviewWindow,
    state: State<'_, Managed>,
    pool: State<'_, Fetcher>,
    workspace: String,
    request: String,
) -> Result<Value> {
    let workers = authorized(window.label(), state.inner())?;
    ensure(request.len() <= 32768)?;
    let op: Action = serde_json::from_str(&request).map_err(|_| Error::Invalid)?;
    let w = workspace;
    ensure(valid_id(&w) || matches!(op, Action::Privacy | Action::Consent { .. }))?;
    let result = match op {
        Action::Privacy => workers.files(false, |db| Ok(json!(db.privacy()?))).await?,
        Action::Consent { automatic } => {
            workers
                .files(true, move |db| db.set_privacy(automatic))
                .await?;
            if !automatic {
                pool.revoke_automatic()?;
            }
            Value::Null
        }
        Action::List { query } => {
            workers
                .files(false, move |db| Ok(json!(db.list_bookmarks(&w, query)?)))
                .await?
        }
        Action::Get { id } => workers.files(false, move |db| db.bookmark(&w, &id)).await?,
        Action::Save { id, revision, form } => {
            workers
                .files(true, move |db| db.save_bookmark(&w, &id, revision, form))
                .await?
        }
        Action::Remove { id, revision } => {
            workers
                .files(true, move |db| db.remove_bookmark(&w, &id, revision))
                .await?;
            Value::Null
        }
        Action::Cancel { id } => {
            ensure(valid_id(&id))?;
            let key = id.clone();
            workers
                .files(false, move |db| db.bookmark(&w, &key))
                .await?;
            pool.cancel(&id);
            Value::Null
        }
        Action::Refresh {
            id,
            revision,
            automatic,
        } => {
            let (ws, key) = (w.clone(), id.clone());
            let consent = automatic.then(|| pool.consent_epoch()).transpose()?;
            let url = workers
                .files(false, move |db| {
                    db.bookmark_url(&ws, &key, revision, automatic)
                })
                .await?;
            let root = window
                .path()
                .app_local_data_dir()
                .map_err(|_| Error::Permission)?;
            let report = pool.run(id.clone(), w.clone(), url, root, consent).await?;
            workers
                .files(true, move |db| {
                    if automatic && db.privacy()? != Some(true) {
                        return Err(Error::Cancelled);
                    }
                    db.record_fetch(&w, &id, revision, report)
                })
                .await?
        }
        Action::Open { id, revision } => {
            let (ws, key) = (w.clone(), id.clone());
            let url = workers
                .files(false, move |db| db.bookmark_url(&ws, &key, revision, false))
                .await?;
            workers
                .blocking(move || {
                    let url = parse(&url)?;
                    webbrowser::open(url.as_str()).map_err(|_| Error::Denied)?;
                    Ok(Value::Null)
                })
                .await?;
            workers
                .files(true, move |db| db.accessed(&w, &id, revision))
                .await?
        }
    };
    ensure(
        serde_json::to_vec(&result)
            .map_err(|_| Error::Invalid)?
            .len()
            <= MAX_RESPONSE,
    )?;
    Ok(result)
}
#[tauri::command]
pub async fn bookmark_pixels(
    window: WebviewWindow,
    state: State<'_, Managed>,
    workspace: String,
    id: String,
    key: String,
    icon: bool,
) -> Result<Response> {
    let workers = authorized(window.label(), state.inner())?;
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let _permit = SLOTS.try_acquire().map_err(|_| Error::Busy)?;
    ensure(key.len() == 64)?;
    let root = window
        .path()
        .app_local_data_dir()
        .map_err(|_| Error::Permission)?;
    let w = workspace.clone();
    let entry = workers.files(false, move |db| db.bookmark(&w, &id)).await?;
    ensure(entry[if icon { "icon" } else { "image" }].as_str() == Some(&key))?;
    let pixels =
        tauri::async_runtime::spawn_blocking(move || cache::load(&root, &workspace, &key, icon))
            .await
            .map_err(|_| Error::Worker)??;
    Ok(Response::new(pixels))
}
