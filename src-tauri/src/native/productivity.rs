use super::{authorized, Managed};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use tauri::{Manager, State, WebviewWindow};
use visual_knowledge_manager::{
    domain::{ensure, valid_id},
    error::{Error, Result},
};

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Session {
    tabs: Vec<Tab>,
    pinned: Vec<String>,
    recent: Vec<String>,
    keys: BTreeMap<String, String>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Tab {
    workspace: String,
    id: String,
}

fn parse(raw: &str) -> Result<Session> {
    ensure(raw.len() <= 16384)?;
    let s: Session = serde_json::from_str(raw).map_err(|_| Error::Invalid)?;
    let mut ids = HashSet::new();
    ensure(
        s.tabs.len() <= 24
            && s.tabs
                .iter()
                .all(|t| valid_id(&t.workspace) && valid_id(&t.id) && ids.insert(&t.id)),
    )?;
    ensure(s.recent.len() <= 10 && s.pinned.len() <= 12 && s.keys.len() <= 96)?;
    ensure(
        s.recent
            .iter()
            .chain(&s.pinned)
            .chain(s.keys.keys())
            .all(|v| !v.is_empty() && v.len() <= 32 && v.bytes().all(|b| b.is_ascii_alphabetic())),
    )?;
    ensure(
        s.keys
            .values()
            .all(|v| v.len() <= 40 && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+')),
    )?;
    Ok(s)
}

fn session(db: &Connection, update: Option<Session>) -> Result<Value> {
    if let Some(s) = update {
        db.execute(
            "INSERT OR REPLACE INTO productivity_session VALUES(1,?1)",
            [json!(s).to_string()],
        )?;
        return Ok(Value::Null);
    }
    let mut response = json!(Session::default());
    if let Some(raw) = db
        .query_row(
            "SELECT data FROM productivity_session WHERE id=1",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        let s = parse(&raw)?;
        response = json!(s);
        let mut tabs = vec![];
        let mut lookup = db.prepare("SELECT title FROM boards WHERE workspace=?1 AND id=?2")?;
        for t in s.tabs {
            if let Some(title) = lookup
                .query_row([&t.workspace, &t.id], |r| r.get::<_, String>(0))
                .optional()?
            {
                tabs.push(json!({"workspace":t.workspace,"id":t.id,"title":title}));
            }
        }
        response["tabs"] = json!(tabs);
    }
    Ok(response)
}

#[tauri::command]
pub async fn productivity(
    window: WebviewWindow,
    state: State<'_, Managed>,
    update: Option<String>,
) -> Result<Value> {
    let workers = authorized(window.label(), state.inner())?;
    if update.is_none() && window.state::<super::desktop::Launch>().pending() {
        super::desktop::dispatch(&window, "openPackage");
    }
    let update = update.as_deref().map(parse).transpose()?;
    workers
        .files(update.is_some(), move |db| {
            session(db.search_connection(), update)
        })
        .await
}

#[test]
fn restores_only_existing_owned_boards() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut store = visual_knowledge_manager::storage::Store::open(dir.path())?;
    let db = store.search_connection();
    assert_eq!(session(db, None)?, json!(Session::default()));
    let w = "a".repeat(32);
    let b = "b".repeat(32);
    db.execute(
        "INSERT INTO workspaces(id,title,created_at,updated_at,revision) VALUES(?1,'Studio',1,2,1)",
        [&w],
    )?;
    db.execute("INSERT INTO boards(workspace,id,title,created_at,updated_at,revision) VALUES(?1,?2,'Plan',1,2,1)", [&w, &b])?;
    let s = json!({"tabs":[{"workspace":w,"id":b},{"workspace":b,"id":w}],"pinned":["board"],"keys":{"focus":"Mod+Shift+F"},"recent":[]});
    session(db, Some(parse(&s.to_string())?))?;
    let saved = session(db, None)?;
    assert_eq!(
        saved["tabs"],
        json!([{"workspace":w,"id":b,"title":"Plan"}])
    );
    assert_eq!(saved["keys"], s["keys"]);
    db.execute("DELETE FROM boards", [])?;
    assert_eq!(session(db, None)?["tabs"], json!([]));
    assert!(parse(&s.to_string().replace("Mod+Shift+F", "<bad>")).is_err());
    Ok(())
}
