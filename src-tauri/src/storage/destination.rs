use super::{canvas, Store};
use crate::{
    domain::{ensure, valid_id},
    error::Result,
};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

impl Store {
    pub fn resolve_hit(
        &mut self,
        w: &str,
        scope: &str,
        id: &str,
        preferred: Option<String>,
    ) -> Result<Value> {
        ensure(valid_id(w) && valid_id(id) && preferred.as_deref().is_none_or(valid_id))?;
        let tx = self.0.transaction()?;
        tx.query_row(
            "SELECT 1 FROM search_docs WHERE w=? AND scope=? AND id=? AND kind!='card'",
            [w, scope, id],
            |_| Ok(()),
        )?;
        if !matches!(scope, "item" | "asset") {
            return Ok(Value::Null);
        }
        let items = if scope == "asset" {
            "SELECT c.item FROM asset_refs r JOIN file_cards c ON c.ref=r.id WHERE r.workspace=?1 AND r.asset=?2"
        } else {
            "SELECT ?2"
        };
        let result=tx.query_row(&format!("SELECT {},p.board,b.title FROM placements p JOIN boards b ON b.id=p.board JOIN items i ON i.id=p.item
 WHERE p.workspace=?1 AND p.item IN ({items}) ORDER BY p.id=?3 DESC,p.id LIMIT 1",canvas::PROJECTION),
 params![w,id,preferred],|r|Ok(json!({"shape":canvas::decode(r)?,"board":r.get::<_,String>(19)?,"name":r.get::<_,String>(20)?}))).optional()?;
        tx.commit()?;
        Ok(result.unwrap_or_default())
    }
}
