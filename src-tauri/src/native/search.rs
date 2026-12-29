use super::{authorized, Managed};
use serde::Deserialize;
use serde_json::Value;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{State, WebviewWindow};
use visual_knowledge_manager::{
    domain::{ensure, valid_id, MAX_REQUEST, MAX_RESPONSE},
    error::{Error, Result},
    search::{self, Change, Query},
    worker::Workers,
};

#[derive(Default)]
pub struct Searches(Mutex<Option<(String, Arc<AtomicBool>)>>);
impl Searches {
    pub fn cancel(&self, id: Option<&str>) -> Result<()> {
        let mut current = self.0.lock().map_err(|_| Error::Worker)?;
        if current
            .as_ref()
            .is_some_and(|(key, _)| id.is_none_or(|v| key == v))
        {
            if let Some((_, flag)) = current.take() {
                flag.store(true, Ordering::Release)
            }
        }
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(tag = "op", deny_unknown_fields, rename_all = "camelCase")]
enum Command {
    Search {
        workspace: Option<String>,
        query: Query,
        offset: u32,
        id: String,
    },
    Cancel {
        id: String,
    },
    Catalog {
        workspace: String,
        offset: u32,
    },
    Change {
        workspace: String,
        change: Change,
    },
    Resolve {
        workspace: String,
        scope: String,
        id: String,
        placement: Option<String>,
    },
    Maintain {
        rebuild: bool,
    },
}
async fn execute(workers: &Workers, state: &Searches, request: &str) -> Result<Value> {
    ensure(request.len() <= MAX_REQUEST)?;
    let command: Command = serde_json::from_str(request).map_err(|_| Error::Invalid)?;
    let value = match command {
        Command::Search {
            workspace,
            query,
            offset,
            id,
        } => {
            ensure(valid_id(&id))?;
            let flag = Arc::new(AtomicBool::new(false));
            if let Some((_, old)) = state
                .0
                .lock()
                .map_err(|_| Error::Worker)?
                .replace((id.clone(), flag.clone()))
            {
                old.store(true, Ordering::Release)
            }
            let result = workers
                .search(move |db| {
                    search::search(
                        db.search_connection(),
                        workspace.as_deref(),
                        &query,
                        offset,
                        flag,
                    )
                })
                .await;
            state.cancel(Some(&id))?;
            result?
        }
        Command::Cancel { id } => {
            ensure(valid_id(&id))?;
            state.cancel(Some(&id))?;
            Value::Null
        }
        Command::Catalog { workspace, offset } => {
            workers
                .search(move |db| search::catalog(db.search_connection(), &workspace, offset))
                .await?
        }
        Command::Resolve {
            workspace,
            scope,
            id,
            placement,
        } => {
            workers
                .search(move |db| db.resolve_hit(&workspace, &scope, &id, placement))
                .await?
        }
        Command::Change { workspace, change } => {
            workers
                .files(true, move |db| {
                    search::change(db.search_connection(), &workspace, change)
                })
                .await?;
            Value::Null
        }
        Command::Maintain { rebuild } => {
            workers
                .files(true, move |db| {
                    search::maintain(db.search_connection(), rebuild)
                })
                .await?;
            Value::Null
        }
    };
    ensure(value.to_string().len() <= MAX_RESPONSE)?;
    Ok(value)
}
#[tauri::command]
pub async fn universal_search(
    window: WebviewWindow,
    state: State<'_, Managed>,
    searches: State<'_, Searches>,
    request: String,
) -> Result<Value> {
    execute(
        authorized(window.label(), state.inner())?,
        &searches,
        &request,
    )
    .await
}

#[test]
fn worker_roundtrip_and_committed_notifications() {
    use serde_json::json;
    use std::sync::atomic::AtomicUsize;
    let dir = tempfile::tempdir().unwrap();
    let changes = Arc::new(AtomicUsize::new(0));
    let events = changes.clone();
    let workers = Workers::watch(dir.path().to_owned(), move || {
        events.fetch_add(1, Ordering::SeqCst);
    })
    .unwrap();
    let state = Searches::default();
    let w = "a".repeat(32);
    let run = |v: Value| tauri::async_runtime::block_on(execute(&workers, &state, &v.to_string()));
    tauri::async_runtime::block_on(workers.initialize()).unwrap();
    tauri::async_runtime::block_on(workers.files(true,|db|{
 db.search_connection().execute("INSERT INTO workspaces(id,title,created_at,updated_at,revision) VALUES(?,'Marine biology',1,1,1)",["a".repeat(32)])?;
 Ok(())
 })).unwrap();
    let query = json!({"op":"search","workspace":w,"id":w,"query":{"text":"marine","rules":[],"any":false},"offset":0});
    assert_eq!(run(query.clone()).unwrap()["count"], 1);
    let change = json!({"op":"change","workspace":w,"change":{"op":"tag","id":w,"name":"Ideas"}});
    run(change).unwrap();
    assert_eq!(
        run(json!({"op":"catalog","workspace":w,"offset":0})).unwrap()["tags"][0]["name"],
        "Ideas"
    );
    assert_eq!(changes.load(Ordering::SeqCst), 2);
    assert_eq!(
        run(json!({"op":"maintain","rebuild":true,"sql":"invalid"})),
        Err(Error::Invalid)
    );
    run(json!({"op":"maintain","rebuild":true})).unwrap();
    workers.shutdown();
    assert_eq!(run(query), Err(Error::Worker));
}
