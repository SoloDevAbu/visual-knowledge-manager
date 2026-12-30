use super::{authorized, Managed};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use tauri::{State, WebviewWindow};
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

fn session(db: &mut Connection, update: Option<Session>) -> Result<Value> {
    if let Some(s) = update {
        let tx = db.transaction()?;
        tx.execute_batch(include_str!("productivity.sql"))?;
        tx.execute(
            "INSERT OR REPLACE INTO productivity_session VALUES(1,?1)",
            [json!(s).to_string()],
        )?;
        tx.commit()?;
        return Ok(Value::Null);
    }
    let mut response = json!(Session::default());
    if db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='productivity_session'")?
        .exists([])?
    {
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
    let update = update.as_deref().map(parse).transpose()?;
    workers
        .files(update.is_some(), move |db| {
            session(db.search_connection(), update)
        })
        .await
}

#[test]
fn restores_only_existing_owned_boards() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    db.execute_batch("CREATE TABLE boards(workspace TEXT,id TEXT,title TEXT)")?;
    let w = "a".repeat(32);
    let b = "b".repeat(32);
    db.execute("INSERT INTO boards VALUES(?1,?2,'Plan')", [&w, &b])?;
    let s = json!({"tabs":[{"workspace":w,"id":b},{"workspace":b,"id":w}],"pinned":["board"],"keys":{"focus":"Mod+Shift+F"},"recent":[]});
    session(&mut db, Some(parse(&s.to_string())?))?;
    let saved = session(&mut db, None)?;
    assert_eq!(
        saved["tabs"],
        json!([{"workspace":w,"id":b,"title":"Plan"}])
    );
    assert_eq!(saved["keys"], s["keys"]);
    db.execute("DELETE FROM boards", [])?;
    assert_eq!(session(&mut db, None)?["tabs"], json!([]));
    assert!(parse(&s.to_string().replace("Mod+Shift+F", "<bad>")).is_err());
    Ok(())
}
