use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};

pub const MAX_PAGE: u16 = 100;
pub const MAX_BATCH: usize = 100;
pub const MAX_REQUEST: usize = 256 * 1024;
pub const MAX_RESPONSE: usize = 512 * 1024;
pub const MAX_INTEGER: i64 = 9_007_199_254_740_991;

pub fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
pub(crate) fn title_ok(title: &str) -> bool {
    !title.trim().is_empty() && title.len() <= 256 && !title.contains(char::is_control)
}
pub fn ensure(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(Error::Invalid)
    }
}
pub fn valid_revision(value: i64) -> bool {
    (0..MAX_INTEGER).contains(&value)
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Workspace,
    Board,
    Item,
    Placement,
    Relationship,
    Asset,
    AssetRef,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Fields {
    Workspace {
        title: String,
    },
    Board {
        workspace: String,
        title: String,
    },
    Item {
        workspace: String,
        title: String,
        format_version: u16,
        content: Option<String>,
    },
    Placement {
        workspace: String,
        board: String,
        item: String,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        z: i32,
    },
    Relationship {
        workspace: String,
        source: String,
        target: String,
    },
    Asset {
        workspace: String,
        digest: String,
        bytes: i64,
        media_type: String,
    },
    AssetRef {
        workspace: String,
        item: String,
        asset: String,
    },
}

impl Fields {
    pub fn kind(&self) -> Kind {
        match self {
            Self::Workspace { .. } => Kind::Workspace,
            Self::Board { .. } => Kind::Board,
            Self::Item { .. } => Kind::Item,
            Self::Placement { .. } => Kind::Placement,
            Self::Relationship { .. } => Kind::Relationship,
            Self::Asset { .. } => Kind::Asset,
            Self::AssetRef { .. } => Kind::AssetRef,
        }
    }
    pub fn validate(&self) -> Result<()> {
        use Fields::*;
        ensure(match self {
            Workspace { title } => title_ok(title),
            Board { workspace, title } => valid_id(workspace) && title_ok(title),
            Item {
                workspace,
                title,
                format_version,
                content,
            } => {
                valid_id(workspace)
                    && title_ok(title)
                    && *format_version == 1
                    && content.as_ref().is_some_and(|s| s.len() <= 65536)
            }
            Placement {
                workspace,
                board,
                item,
                x,
                y,
                width,
                height,
                ..
            } => {
                valid_id(workspace)
                    && valid_id(board)
                    && valid_id(item)
                    && [x, y, width, height].iter().all(|v| v.abs() <= 1e12)
                    && *width > 0.
                    && *height > 0.
            }
            Relationship {
                workspace,
                source,
                target,
            } => valid_id(workspace) && valid_id(source) && valid_id(target) && source != target,
            Asset {
                workspace,
                digest,
                bytes,
                media_type,
            } => {
                valid_id(workspace)
                    && digest.len() == 64
                    && digest
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                    && (0..=MAX_INTEGER).contains(bytes)
                    && media_type.len() <= 128
                    && media_type
                        .split_once('/')
                        .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty() && !b.contains('/'))
                    && media_type
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"/.+-_".contains(&b))
            }
            AssetRef {
                workspace,
                item,
                asset,
            } => valid_id(workspace) && valid_id(item) && valid_id(asset),
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    Put {
        id: String,
        expected: i64,
        fields: Fields,
    },
    Delete {
        id: String,
        expected: i64,
        kind: Kind,
    },
}
impl Change {
    pub fn validate(&self) -> Result<()> {
        match self {
            Self::Put {
                id,
                expected,
                fields,
            } => {
                ensure(valid_id(id) && valid_revision(*expected))?;
                fields.validate()
            }
            Self::Delete { id, expected, .. } => {
                ensure(valid_id(id) && valid_revision(*expected) && *expected > 0)
            }
        }
    }
}
#[derive(Debug, Serialize)]
pub struct Record {
    pub id: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub revision: i64,
    pub fields: Fields,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Collection {
    Workspaces,
    Boards,
    Items,
    Placements,
    ItemPlacements,
    Outgoing,
    Incoming,
    Assets,
    ItemRefs,
    AssetUsage,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Page {
    pub collection: Collection,
    pub owner: Option<String>,
    pub after: Option<String>,
    pub limit: u16,
}
impl Page {
    pub fn validate(&self) -> Result<()> {
        ensure(
            (1..=MAX_PAGE).contains(&self.limit)
                && self.after.as_deref().is_none_or(valid_id)
                && match self.collection {
                    Collection::Workspaces => self.owner.is_none(),
                    _ => self.owner.as_deref().is_some_and(valid_id),
                },
        )
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Theme {
    #[default]
    Light,
    Dark,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Preferences {
    pub theme: Theme,
    #[serde(default)]
    pub layout: Layout,
    pub workspace: Option<String>,
    pub board: Option<String>,
    pub revision: i64,
}
impl Preferences {
    pub fn validate(&self) -> Result<()> {
        ensure(
            valid_revision(self.revision)
                && self.layout.appearance.as_ref().is_none_or(|a| {
                    a.accent < 4 && a.paper < 3 && a.card < 6 && a.wire < 6 && a.route < 3
                })
                && (200..=400).contains(&self.layout.width)
                && matches!(
                    self.layout.sort.as_str(),
                    "manual" | "name" | "created" | "modified"
                )
                && self.workspace.as_deref().is_none_or(valid_id)
                && self
                    .board
                    .as_deref()
                    .is_none_or(|b| valid_id(b) && self.workspace.is_some()),
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Appearance {
    pub system: bool,
    pub compact: bool,
    pub large: bool,
    pub reduced: bool,
    pub grid: bool,
    pub right: bool,
    pub accent: u8,
    pub paper: u8,
    pub card: u8,
    pub wire: u8,
    pub route: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub appearance: Option<Appearance>,
    pub width: u16,
    pub collapsed: bool,
    pub list: bool,
    pub sort: String,
}
impl Default for Layout {
    fn default() -> Self {
        Self {
            appearance: None,
            width: 244,
            collapsed: false,
            list: false,
            sort: "manual".into(),
        }
    }
}
