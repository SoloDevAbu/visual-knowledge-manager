use super::Store;
use crate::{
    domain::{ensure, valid_id, Change, Collection, Fields, Kind, Page, Record, MAX_BATCH},
    error::{Error, Result},
};
use rusqlite::{params, Connection, Row, ToSql, TransactionBehavior};

pub(super) const KINDS: [Kind; 7] = [
    Kind::Workspace,
    Kind::Board,
    Kind::Item,
    Kind::Placement,
    Kind::Relationship,
    Kind::Asset,
    Kind::AssetRef,
];

impl Kind {
    // All SQL identifiers come from closed enums. Only values come from IPC.
    pub(super) fn table(self) -> &'static str {
        match self {
            Kind::Workspace => "workspaces",
            Kind::Board => "boards",
            Kind::Item => "items",
            Kind::Placement => "placements",
            Kind::Relationship => "relationships",
            Kind::Asset => "assets",
            Kind::AssetRef => "asset_refs",
        }
    }
    pub(super) fn columns(self) -> &'static str {
        match self {
            Kind::Workspace => "title",
            Kind::Board => "workspace,title",
            Kind::Item => "workspace,title,format_version,content",
            Kind::Placement => "workspace,board,item,x,y,width,height,z",
            Kind::Relationship => "workspace,source,target",
            Kind::Asset => "workspace,digest,bytes,media_type",
            Kind::AssetRef => "workspace,item,asset",
        }
    }
    fn select(self, detail: bool) -> String {
        let columns = if self == Kind::Item && !detail {
            "workspace,title,format_version,NULL AS content"
        } else {
            self.columns()
        };
        format!(
            "SELECT id,created_at,updated_at,revision,{columns} FROM {}",
            self.table()
        )
    }

    fn decode(self, r: &Row<'_>) -> rusqlite::Result<Record> {
        let fields = match self {
            Kind::Workspace => Fields::Workspace {
                title: r.get("title")?,
            },
            Kind::Board => Fields::Board {
                workspace: r.get("workspace")?,
                title: r.get("title")?,
            },
            Kind::Item => Fields::Item {
                workspace: r.get("workspace")?,
                title: r.get("title")?,
                format_version: r.get("format_version")?,
                content: r.get("content")?,
            },
            Kind::Placement => Fields::Placement {
                workspace: r.get("workspace")?,
                board: r.get("board")?,
                item: r.get("item")?,
                x: r.get("x")?,
                y: r.get("y")?,
                width: r.get("width")?,
                height: r.get("height")?,
                z: r.get("z")?,
            },
            Kind::Relationship => Fields::Relationship {
                workspace: r.get("workspace")?,
                source: r.get("source")?,
                target: r.get("target")?,
            },
            Kind::Asset => Fields::Asset {
                workspace: r.get("workspace")?,
                digest: r.get("digest")?,
                bytes: r.get("bytes")?,
                media_type: r.get("media_type")?,
            },
            Kind::AssetRef => Fields::AssetRef {
                workspace: r.get("workspace")?,
                item: r.get("item")?,
                asset: r.get("asset")?,
            },
        };
        Ok(Record {
            id: r.get("id")?,
            created_at: r.get("created_at")?,
            updated_at: r.get("updated_at")?,
            revision: r.get("revision")?,
            fields,
        })
    }
}

impl Collection {
    fn query(&self) -> (Kind, String) {
        use Collection::*;
        let (kind, column) = match self {
            Workspaces => (Kind::Workspace, None),
            Boards => (Kind::Board, Some("workspace")),
            Items => (Kind::Item, Some("workspace")),
            Placements => (Kind::Placement, Some("board")),
            ItemPlacements => (Kind::Placement, Some("item")),
            Outgoing => (Kind::Relationship, Some("source")),
            Incoming => (Kind::Relationship, Some("target")),
            Assets => (Kind::Asset, Some("workspace")),
            ItemRefs => (Kind::AssetRef, Some("item")),
            AssetUsage => (Kind::AssetRef, Some("asset")),
        };
        let filter = column.map_or_else(|| "?1 IS NULL".into(), |name| format!("{name}=?1"));
        (
            kind,
            format!(
                "{} WHERE {filter} AND id>?2 ORDER BY id LIMIT ?3",
                kind.select(false)
            ),
        )
    }
}

fn change(db: &Connection, change: &Change) -> Result<()> {
    change.validate()?;
    if let Change::Delete { kind, id, expected } = change {
        super::trash::record(db, *kind, id, *expected)?;
    }
    let count = match change {
        Change::Delete { kind, id, expected } => db
            .prepare_cached(&format!(
                "DELETE FROM {} WHERE id=?1 AND revision=?2",
                kind.table()
            ))?
            .execute(params![id, expected])?,
        Change::Put {
            id,
            expected,
            fields,
        } => {
            let kind = fields.kind();
            let table = kind.table();
            let columns = kind.columns();
            let values: &[&dyn ToSql] = match fields {
                Fields::Workspace { title } => &[title],
                Fields::Board { workspace, title } => &[workspace, title],
                Fields::Item {
                    workspace,
                    title,
                    format_version,
                    content,
                } => &[workspace, title, format_version, content],
                Fields::Placement {
                    workspace,
                    board,
                    item,
                    x,
                    y,
                    width,
                    height,
                    z,
                } => &[workspace, board, item, x, y, width, height, z],
                Fields::Relationship {
                    workspace,
                    source,
                    target,
                } => &[workspace, source, target],
                Fields::Asset {
                    workspace,
                    digest,
                    bytes,
                    media_type,
                } => &[workspace, digest, bytes, media_type],
                Fields::AssetRef {
                    workspace,
                    item,
                    asset,
                } => &[workspace, item, asset],
            };
            let placeholders = (0..values.len())
                .map(|i| format!("?{}", i + 3))
                .collect::<Vec<_>>()
                .join(",");
            let now = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
            let sql = if *expected == 0 {
                format!("INSERT INTO {table}(id,revision,created_at,updated_at,{columns}) VALUES (?1,?2+1,{now},{now},{placeholders})")
            } else {
                let ownership = if kind == Kind::Item {
                    " AND workspace=?3 AND NOT EXISTS(SELECT 1 FROM note_documents WHERE item=?1) AND NOT EXISTS(SELECT 1 FROM file_cards WHERE item=?1)"
                } else if kind == Kind::Asset {
                    " AND workspace=?3 AND NOT EXISTS(SELECT 1 FROM file_assets WHERE id=?1)"
                } else if kind == Kind::Workspace {
                    ""
                } else {
                    " AND workspace=?3"
                };
                format!("UPDATE {table} SET ({columns})=({placeholders}),revision=revision+1,updated_at={now} WHERE id=?1 AND revision=?2{ownership}")
            };
            let keys: [&dyn ToSql; 2] = [id, expected];
            let args = keys.iter().chain(values.iter()).copied();
            db.prepare_cached(&sql)?
                .execute(rusqlite::params_from_iter(args))?
        }
    };
    if count == 0 {
        return Err(Error::Conflict);
    }
    Ok(())
}

impl Store {
    pub fn get(&self, kind: Kind, id: &str) -> Result<Record> {
        ensure(valid_id(id))?;
        Ok(self
            .0
            .prepare_cached(&format!("{} WHERE id=?1", kind.select(true)))?
            .query_row([id], |r| kind.decode(r))?)
    }
    pub fn page(&self, p: &Page) -> Result<Vec<Record>> {
        p.validate()?;
        let (kind, sql) = p.collection.query();
        let mut stmt = self.0.prepare_cached(&sql)?;
        let rows = stmt.query_map(
            params![p.owner, p.after.as_deref().unwrap_or(""), p.limit],
            |r| kind.decode(r),
        )?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
    pub fn apply(&mut self, changes: &[Change]) -> Result<()> {
        ensure((1..=MAX_BATCH).contains(&changes.len()))?;
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        for entry in changes {
            {
                match entry {
                    Change::Put {
                        id,
                        fields: Fields::Placement { .. },
                        ..
                    }
                    | Change::Delete {
                        id,
                        kind: Kind::Placement,
                        ..
                    } => ensure(
                        !tx.prepare_cached(
                            "SELECT 1 FROM placements WHERE id=? AND art IS NOT NULL",
                        )?
                        .exists([id])?,
                    )?,
                    _ => (),
                }
            }
            change(&tx, entry)?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pages_seek_in_index_order() {
        use Collection::*;
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        for collection in [
            Workspaces,
            Boards,
            Items,
            Placements,
            ItemPlacements,
            Incoming,
            Outgoing,
            Assets,
            ItemRefs,
            AssetUsage,
        ] {
            let (_, sql) = collection.query();
            let plan: String = store
                .0
                .query_row(
                    &format!("EXPLAIN QUERY PLAN {sql}"),
                    params!["a", "b", 25],
                    |r| r.get(3),
                )
                .unwrap();
            assert!(plan.contains("SEARCH") && plan.contains("id>?"), "{plan}");
        }
    }
}
