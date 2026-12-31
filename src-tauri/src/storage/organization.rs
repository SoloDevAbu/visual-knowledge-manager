//! Navigation reads never materialize board content. SQL identifiers and order
//! expressions below are closed sets, independent of user input.
use super::{preferences, Store};
use crate::{
    domain::{ensure, title_ok, valid_id, valid_revision, Preferences, MAX_PAGE},
    error::{Error, Result},
};
use rusqlite::{params, Connection, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Workspace,
    Board,
    Folder,
    Project,
    Collection,
}
use Kind::*;
impl Kind {
    fn table(self) -> &'static str {
        match self {
            Workspace => "workspaces",
            Board => "boards",
            _ => "containers",
        }
    }
    fn label(self) -> &'static str {
        match self {
            Workspace => "workspace",
            Board => "board",
            Project => "project",
            Folder => "folder",
            Collection => "collection",
        }
    }
    fn columns(self) -> &'static str {
        match self {
        Workspace=>"id,id,'workspace',NULL,title,icon,color,revision,created_at,updated_at,0,0,NULL",
        Board=>"id,workspace,'board',parent,title,icon,color,revision,created_at,updated_at,position,favorite,opened",
        _=>"id,workspace,kind,parent,title,icon,color,revision,created_at,updated_at,position,0,NULL"
    }
    }
}
#[derive(Debug, Serialize)]
pub struct Node {
    pub id: String,
    pub workspace: String,
    pub kind: Kind,
    pub parent: Option<String>,
    pub title: String,
    pub icon: u8,
    pub color: u8,
    pub revision: i64,
    pub created: i64,
    pub modified: i64,
    pub position: i64,
    pub favorite: bool,
    pub opened: Option<i64>,
}
fn row(r: &Row) -> rusqlite::Result<Node> {
    let kind = match r.get::<_, String>(2)?.as_str() {
        "workspace" => Workspace,
        "project" => Project,
        "folder" => Folder,
        "collection" => Collection,
        _ => Board,
    };
    Ok(Node {
        id: r.get(0)?,
        workspace: r.get(1)?,
        kind,
        parent: r.get(3)?,
        title: r.get(4)?,
        icon: r.get(5)?,
        color: r.get(6)?,
        revision: r.get(7)?,
        created: r.get(8)?,
        modified: r.get(9)?,
        position: r.get(10)?,
        favorite: r.get(11)?,
        opened: r.get(12)?,
    })
}
fn lookup(db: &Connection, kind: Kind, w: &str, id: &str) -> Result<Node> {
    ensure(valid_id(w) && valid_id(id))?;
    let result = db
        .prepare_cached(&format!(
            "SELECT {} FROM {} WHERE id=?1",
            kind.columns(),
            kind.table()
        ))?
        .query_row([id], row)?;
    ensure(result.workspace == w && result.kind == kind)?;
    Ok(result)
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Browse {
    pub scope: String,
    pub workspace: Option<String>,
    pub parent: Option<String>,
    pub sort: Option<String>,
    pub filter: Option<String>,
    pub after: Option<String>,
    pub limit: u16,
}
impl Store {
    pub fn browse(&self, q: &Browse) -> Result<Vec<Node>> {
        let w = &q.workspace;
        let parent = &q.parent;
        let filter = q.filter.as_deref().unwrap_or_default();
        ensure(
            (1..=MAX_PAGE).contains(&q.limit)
                && q.after.as_deref().is_none_or(valid_id)
                && parent.as_deref().is_none_or(valid_id)
                && filter.len() <= 256,
        )?;
        let (kind, condition) = match q.scope.as_str() {
            "workspaces" => (Workspace, "1"),
            "branches" => (Folder, "parent IS ?2 AND kind!='collection'"),
            "collections" => (Collection, "kind='collection'"),
            "children" => (Board, "parent IS ?2"),
            "all" => (Board, "1"),
            "favorites" => (Board, "favorite=1"),
            "recent" => (Board, "opened IS NOT NULL"),
            "members" if parent.is_some() => (
                Board,
                "EXISTS (SELECT 1 FROM collection_boards WHERE collection=?2 AND board=boards.id AND workspace=?1)",
            ),
            _ => return Err(Error::Invalid),
        };
        let owner = if kind == Workspace {
            ensure(w.is_none())?;
            "1"
        } else {
            ensure(w.as_deref().is_some_and(valid_id))?;
            "workspace=?1"
        };
        let sort = match kind {
            Workspace => "name",
            Board if q.scope == "recent" => "opened",
            Board => q.sort.as_deref().unwrap_or("manual"),
            _ => "manual",
        };
        let (key, desc) = match sort {
            "name" => ("title COLLATE NOCASE", false),
            "manual" => ("position", false),
            "modified" => ("updated_at", true),
            "created" => ("created_at", true),
            "opened" if q.scope == "recent" => ("opened", true),
            _ => return Err(Error::Invalid),
        };
        let order = if desc { "DESC" } else { "ASC" };
        let (table, cols) = (kind.table(), kind.columns());
        let cursor = if q.after.is_some() {
            let op = if desc { "<" } else { ">" };
            format!("AND ({key},id) {op} (SELECT {key},id FROM {table} WHERE id=?3 AND {owner})")
        } else {
            String::new()
        };
        let search = if filter.is_empty() {
            ""
        } else {
            "AND title LIKE ?4 ESCAPE '!'"
        };
        let prefix = format!(
            "{}%",
            filter
                .replace('!', "!!")
                .replace('%', "!%")
                .replace('_', "!_")
        );
        let sql=format!("SELECT {cols} FROM {table} WHERE {owner} AND {condition} {search} {cursor} ORDER BY {key} {order},id {order} LIMIT ?5");
        let mut stmt = self.0.prepare_cached(&sql)?;
        let rows = stmt.query_map(params![w, parent, q.after, prefix, q.limit], row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn trail(&self, workspace: &str, kind: Kind, id: &str) -> Result<Vec<Node>> {
        let tx = self.0.unchecked_transaction()?;
        let mut path = vec![lookup(&tx, Workspace, workspace, workspace)?];
        if kind == Workspace {
            ensure(id == workspace)?;
            return Ok(path);
        }
        let node = lookup(&tx, kind, workspace, id)?;
        if let Some(parent) = &node.parent {
            let mut stmt=tx.prepare_cached(&format!("WITH RECURSIVE chain AS (
              SELECT *,1 AS depth FROM containers WHERE id=?1 AND workspace=?2
              UNION ALL SELECT c.*,chain.depth+1 FROM containers c JOIN chain ON c.id=chain.parent WHERE c.workspace=?2 AND chain.depth<65
            ) SELECT {} FROM chain ORDER BY depth DESC",Folder.columns()))?;
            let parents = stmt
                .query_map([parent, workspace], row)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            ensure((1..=64).contains(&parents.len()))?;
            path.extend(parents);
        }
        path.push(node);
        Ok(path)
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mutation {
    pub workspace: String,
    pub kind: Kind,
    pub id: String,
    pub expected: i64,
    pub action: Action,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Create {
        title: String,
        icon: u8,
        color: u8,
        parent: Option<String>,
    },
    Edit {
        title: String,
        icon: u8,
        color: u8,
    },
    Move {
        parent: Option<String>,
    },
    Reorder {
        up: bool,
    },
    Duplicate {
        copy: String,
        title: String,
    },
    Favorite {
        value: bool,
    },
    Member {
        collection: String,
        add: bool,
    },
    Delete {},
}
fn destination(db: &Connection, m: &Mutation, parent: &Option<String>) -> Result<i64> {
    if let Some(p) = parent {
        ensure(matches!(m.kind, Folder | Board) && valid_id(p))?;
        let (depth,invalid):(i64,bool)=db.query_row("WITH RECURSIVE chain(id,parent,n) AS (
           SELECT id,parent,1 FROM containers WHERE id=?1 AND workspace=?2 AND kind!='collection'
           UNION ALL SELECT c.id,c.parent,n+1 FROM containers c JOIN chain ON c.id=chain.parent WHERE n<65
        ) SELECT coalesce(max(n),0),coalesce(max(id=?3),0) FROM chain",params![p,m.workspace,m.id],|r|Ok((r.get(0)?,r.get(1)?)))?;
        ensure(depth > 0 && !invalid)?;
        let height: i64 = if m.kind == Folder {
            db.query_row("WITH RECURSIVE tree(id,n) AS (VALUES(?1,1) UNION ALL SELECT c.id,n+1 FROM containers c JOIN tree ON tree.id=c.parent WHERE c.workspace=?2 AND n<65) SELECT max(n) FROM tree",params![m.id,m.workspace],|r|r.get(0))?
        } else {
            0
        };
        ensure(depth + height <= 64)?;
    }
    let table = m.kind.table();
    Ok(db.query_row(
        &format!(
            "SELECT coalesce(max(position),0)+1 FROM {table} WHERE workspace=?1 AND parent IS ?2"
        ),
        params![m.workspace, parent],
        |r| r.get(0),
    )?)
}

impl Store {
    pub fn organize(&mut self, m: &Mutation) -> Result<Preferences> {
        use Action::*;
        let (kind, w, id) = (m.kind, &m.workspace, &m.id);
        ensure(
            valid_id(w)
                && valid_id(id)
                && valid_revision(m.expected)
                && (kind != Workspace || id == w),
        )?;
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now: i64 = tx.query_row(
            "SELECT CAST(unixepoch('subsec')*1000 AS INTEGER)",
            [],
            |r| r.get(0),
        )?;
        let table = kind.table();
        let touch = "revision=revision+1,updated_at=?2";
        if let Create {
            title, icon, color, ..
        }
        | Edit { title, icon, color } = &m.action
        {
            ensure(title_ok(title) && *icon < 6 && *color < 6)?;
        }
        if let Create {
            title,
            icon,
            color,
            parent,
        } = &m.action
        {
            ensure(m.expected == 0)?;
            if kind == Workspace {
                ensure(parent.is_none())?;
                tx.execute("INSERT INTO workspaces(id,title,icon,color,revision,created_at,updated_at) VALUES(?1,?2,?3,?4,1,?5,?5)",params![id,title,icon,color,now])?;
            } else {
                let position = destination(&tx, m, parent)?;
                let (extra, value) = if kind == Board {
                    ("", "")
                } else {
                    (",kind", ",?9")
                };
                let mut stmt=tx.prepare_cached(&format!("INSERT INTO {table}(id,workspace,parent,title,icon,color,position,revision,created_at,updated_at{extra}) VALUES(?1,?2,?3,?4,?5,?6,?7,1,?8,?8{value})"))?;
                let args = params![
                    id,
                    w,
                    parent,
                    title,
                    icon,
                    color,
                    position,
                    now,
                    kind.label()
                ];
                let count = stmt.parameter_count();
                stmt.execute(&args[..count])?;
            }
        } else {
            let old = lookup(&tx, kind, w, id)?;
            if old.revision != m.expected {
                return Err(Error::Conflict);
            }
            match &m.action {
                Edit { title, icon, color } => {
                    tx.execute(
                        &format!(
                            "UPDATE {table} SET title=?3,icon=?4,color=?5,{touch} WHERE id=?1"
                        ),
                        params![id, now, title, icon, color],
                    )?;
                }
                Move { parent } if matches!(kind, Folder | Board) => {
                    let position = destination(&tx, m, parent)?;
                    tx.execute(
                        &format!("UPDATE {table} SET parent=?3,position=?4,{touch} WHERE id=?1"),
                        params![id, now, parent, position],
                    )?;
                }
                Reorder { up } if kind != Workspace => {
                    let (op, order) = if *up { ("<", "DESC") } else { (">", "ASC") };
                    let group = match kind {
                        Board => "1",
                        Collection => "kind='collection'",
                        _ => "kind!='collection'",
                    };
                    let (other,pos):(String,i64)=tx.query_row(&format!("SELECT id,position FROM {table} WHERE workspace=?1 AND parent IS ?2 AND {group} AND position {op} ?3 ORDER BY position {order} LIMIT 1"),params![w,old.parent,old.position],|r|Ok((r.get(0)?,r.get(1)?)))?;
                    tx.execute(&format!("UPDATE {table} SET position=CASE id WHEN ?1 THEN ?3 ELSE ?4 END,{touch} WHERE id IN (?1,?5)"),params![id,now,pos,old.position,other])?;
                }
                Favorite { value } if kind == Board => {
                    tx.execute(
                        &format!("UPDATE boards SET favorite=?3,{touch} WHERE id=?1"),
                        params![id, now, value],
                    )?;
                }
                Member { collection, add } if kind == Board => {
                    lookup(&tx, Collection, w, collection)?;
                    let sql = if *add {
                        "INSERT INTO collection_boards(workspace,collection,board) VALUES(?1,?2,?3)"
                    } else {
                        "DELETE FROM collection_boards WHERE workspace=?1 AND collection=?2 AND board=?3"
                    };
                    if tx.execute(sql, params![w, collection, id])? == 0 {
                        return Err(Error::Conflict);
                    }
                    tx.execute("UPDATE boards SET revision=revision+1 WHERE id=?1", [id])?;
                }
                Duplicate { copy, title } if kind == Board => {
                    ensure(valid_id(copy) && title_ok(title))?;
                    ensure(
                        !tx.prepare_cached(
                            "SELECT 1 FROM placements WHERE board=?1 LIMIT 1 OFFSET 100000",
                        )?
                        .exists([id])?,
                    )?;
                    // Transaction-local old-to-new keys avoid matching by geometry or item.
                    tx.execute_batch("CREATE TEMP TABLE copied(old TEXT PRIMARY KEY, fresh TEXT NOT NULL) WITHOUT ROWID;")?;
                    tx.execute("INSERT INTO copied SELECT id,lower(hex(randomblob(16))) FROM placements WHERE board=?1",[id])?;
                    tx.execute("INSERT INTO boards(id,title,workspace,parent,icon,color,created_at,updated_at,revision)
                   SELECT ?2,?3,workspace,parent,icon,color,?4,?4,1 FROM boards WHERE id=?1",params![id,copy,title,now])?;
                    tx.execute("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,style,color,cluster,created_at,updated_at,revision)
                   SELECT (SELECT fresh FROM copied WHERE old=placements.id),workspace,?2,item,x,y,width,height,z,style,color,cluster,?3,?3,1 FROM placements WHERE board=?1",params![id,copy,now])?;
                    tx.execute("INSERT INTO connectors(id,board,edge,a,b,style,revision)
                      SELECT lower(hex(randomblob(16))),?2,c.edge,x.fresh,y.fresh,c.style,1 FROM connectors c JOIN copied x ON x.old=c.a JOIN copied y ON y.old=c.b JOIN wire_bounds wb ON wb.seq=c.seq WHERE c.board=?1",params![id,copy])?;
                    {
                        super::advanced::duplicate(&tx, copy)?;
                    }
                    tx.execute_batch("DROP TABLE temp.copied;")?;
                }
                Delete {} => {
                    super::trash::capture(&tx, w, id, kind.label())?;
                    match kind {
                        Workspace => {
                            tx.execute("UPDATE preferences SET workspace=NULL,board=NULL,revision=revision+1,updated_at=?2 WHERE workspace=?1 AND key='theme'",params![id,now])?;
                        }
                        Board => {
                            tx.execute("UPDATE preferences SET board=NULL,revision=revision+1,updated_at=?2 WHERE board=?1 AND key='theme'",params![id,now])?;
                            tx.execute("INSERT INTO history_pause VALUES(1)", [])?;
                            tx.execute("DELETE FROM placements WHERE board=?1", [id])?;
                            tx.execute("DELETE FROM history_pause WHERE mode=1", [])?;
                            tx.execute("DELETE FROM collection_boards WHERE board=?1", [id])?;
                        }
                        Collection => {
                            tx.execute("DELETE FROM collection_boards WHERE collection=?1", [id])?;
                        }
                        _ => (),
                    }
                    tx.execute(&format!("DELETE FROM {table} WHERE id=?1"), [id])?;
                }
                _ => return Err(Error::Invalid),
            }
        }
        let prefs = preferences::read(&tx)?;
        tx.commit()?;
        Ok(prefs)
    }
}
