//! Persistent checkpoints deliberately do not depend on the editor's undo log.
//! Items have self-contained before images. Other targets use reverse deltas.
use super::Store;
use crate::{
    domain::{ensure, title_ok, valid_id, valid_revision, MAX_RESPONSE},
    error::{Error, Result},
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Targets { filter: String, offset: u32 },
    List { target: String, offset: u32 },
    Save { target: String, name: String },
    Preview { id: i64 },
    Restore { id: i64 },
    Copy { id: i64 },
}
impl Request {
    pub fn writes(&self) -> bool {
        !matches!(
            self,
            Self::Targets { .. } | Self::List { .. } | Self::Preview { .. }
        )
    }
}

mod api;
mod canvas;
mod item;

pub fn request(store: &mut Store, workspace: &str, request: Request) -> Result<Value> {
    ensure(valid_id(workspace))?;
    let mode = if request.writes() {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    };
    let db = store.search_connection().transaction_with_behavior(mode)?;
    let response = api::run(&db, workspace, request)?;
    ensure(response.to_string().len() <= MAX_RESPONSE)?;
    db.commit()?;
    Ok(response)
}
