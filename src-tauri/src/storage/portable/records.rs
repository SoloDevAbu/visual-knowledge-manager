//! Version 1 allowlist. No schema, search cache, absolute paths, settings,
//! transient handles or SQL from the package enter a database.
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Row {
    Workspace(i64, i64, u8, u8),
    Container(
        String,
        String,
        Option<String>,
        String,
        u8,
        u8,
        i64,
        i64,
        i64,
    ),
    Board(String, String, i64, i64, Option<String>, u8, u8, u8, i64),
    Camera(String, f64, f64, f64, u8),
    Member(String, String),
    Item(String, String, String, i64, i64),
    Document(String, u8, String),
    Asset(
        String,
        String,
        u64,
        String,
        i64,
        i64,
        Option<String>,
        Option<String>,
        bool,
    ),
    Reference(String, String, String, i64, i64),
    Card(String, String),
    Bookmark(
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        u8,
        i64,
        i64,
        Option<i64>,
    ),
    Placement(
        String,
        String,
        String,
        f64,
        f64,
        f64,
        f64,
        i32,
        i64,
        i64,
        u8,
        u8,
        Option<String>,
        Option<String>,
    ),
    Relation(String, String, String, i64, i64, u8),
    Wire(String, String, String, String, String, String),
    Annotation(String, String, u32, String, String),
    Tag(String, String, Option<String>),
    Assign(String, String, String),
    Field(String, String, String, String, String),
    Capture(String, String, String),
    Template(String, String, u8, u8, u8, String),
    Saved(String, String, u8, String),
}

// ?1 is the owning workspace, ?2 the optional board. Scope the objects that
// can expose content, even if an independent lookup also uses a globally unique ID.
const SCOPE:&str="WITH RECURSIVE
 included_items(id) AS (SELECT item FROM placements WHERE board=?2 AND workspace=?1),
 included_assets(id) AS (SELECT asset FROM asset_refs WHERE workspace=?1 AND item IN included_items),
 lineage(id) AS (
   SELECT parent FROM boards WHERE workspace=?1 AND id=?2 UNION
   SELECT parent FROM containers c JOIN lineage l ON c.id=l.id WHERE workspace=?1),
 included_containers(id) AS (
   SELECT id FROM lineage UNION SELECT collection FROM collection_boards WHERE workspace=?1 AND board=?2),
 included_docs(seq) AS (
   SELECT seq FROM search_docs WHERE w=?1 AND (?2 IS NULL OR scope='workspace' OR
      (scope='container' AND id IN included_containers) OR (scope='board' AND id=?2) OR
      (scope='asset' AND id IN included_assets) OR (scope='item' AND id IN included_items))) ";

pub(super) fn select() -> impl Iterator<Item = String> {
    SELECT.iter().map(|query| format!("{SCOPE}{query}"))
}
const SELECT:&[&str]=&[
    "SELECT json_object('workspace',json_array(created_at,updated_at,icon,color)) FROM workspaces WHERE id=?1",
    ", ordered(id,depth) AS (
        SELECT id,0 FROM containers WHERE workspace=?1 AND parent IS NULL UNION ALL
        SELECT c.id,d.depth+1 FROM containers c JOIN ordered d ON c.parent=d.id WHERE c.workspace=?1 AND depth<64)
      SELECT json_object('container',json_array(c.id,kind,parent,title,icon,color,position,created_at,updated_at))
      FROM ordered o JOIN containers c ON c.id=o.id WHERE (?2 IS NULL OR c.id IN included_containers) ORDER BY depth",
    "SELECT json_object('board',json_array(id,title,created_at,updated_at,parent,icon,color,favorite,position))
      FROM boards WHERE workspace=?1 AND (?2 IS NULL OR id=?2)",
    "SELECT json_object('camera',json_array(board,x,y,zoom,grid)) FROM board_views WHERE workspace=?1 AND (?2 IS NULL OR board=?2)",
    "SELECT json_object('member',json_array(collection,board)) FROM collection_boards WHERE workspace=?1 AND (?2 IS NULL OR board=?2)",
    "SELECT json_object('item',json_array(id,title,content,created_at,updated_at)) FROM items WHERE workspace=?1 AND (?2 IS NULL OR id IN included_items)",
    "SELECT json_object('document',json_array(item,d.format_version,document)) FROM note_documents d JOIN items i ON i.id=d.item WHERE i.workspace=?1 AND (?2 IS NULL OR item IN included_items)",
    "SELECT json_object('asset',json_array(a.id,CASE WHEN f.id IS NULL THEN digest ELSE '' END,bytes,media_type,created_at,updated_at,name,hash,
        json(CASE WHEN source IS NOT NULL THEN 'true' ELSE 'false' END)))
      FROM assets a LEFT JOIN file_assets f ON a.id=f.id WHERE a.workspace=?1 AND (?2 IS NULL OR a.id IN included_assets)",
    "SELECT json_object('reference',json_array(id,item,asset,created_at,updated_at)) FROM asset_refs WHERE workspace=?1 AND (?2 IS NULL OR item IN included_items)",
    "SELECT json_object('card',json_array(c.item,c.ref)) FROM file_cards c JOIN items i ON c.item=i.id WHERE i.workspace=?1 AND (?2 IS NULL OR c.item IN included_items)",
    "SELECT json_object('bookmark',json_array(item,original,custom_title,custom_description,metadata,favorite,created,accessed,fetched))
      FROM bookmarks WHERE workspace=?1 AND (?2 IS NULL OR item IN included_items)",
    "SELECT json_object('placement',json_array(id,board,item,x,y,width,height,z,created_at,updated_at,style,color,cluster,art))
      FROM placements WHERE workspace=?1 AND (?2 IS NULL OR board=?2)",
    "SELECT json_object('relation',json_array(id,source,target,created_at,updated_at,EXISTS(SELECT 1 FROM visual_origins WHERE edge=id)))
      FROM relationships WHERE workspace=?1 AND (?2 IS NULL OR (source IN included_items AND target IN included_items))",
    "SELECT json_object('wire',json_array(c.id,c.board,c.edge,c.a,c.b,c.style)) FROM connectors c JOIN boards b ON c.board=b.id JOIN wire_bounds wb ON c.seq=wb.seq
      WHERE b.workspace=?1 AND (?2 IS NULL OR c.board=?2)",
    "SELECT json_object('annotation',json_array(asset,digest,page,id,mark)) FROM annotation_pages p JOIN annotation_marks m ON p.number=m.layer
      WHERE workspace=?1 AND (?2 IS NULL OR asset IN included_assets)",
    "SELECT json_object('tag',json_array(id,name,color)) FROM search_tags WHERE w=?1 AND (?2 IS NULL OR id IN (SELECT tag FROM search_links WHERE w=?1 AND seq IN included_docs))",
    "SELECT json_object('assign',json_array(d.scope,d.id,l.tag)) FROM search_links l JOIN search_docs d USING(w,seq) WHERE d.w=?1 AND d.seq IN included_docs",
    "SELECT json_object('field',json_array(d.scope,d.id,f.name,f.kind,f.value)) FROM search_fields f JOIN search_docs d USING(w,seq) WHERE d.w=?1 AND d.seq IN included_docs",
    "SELECT json_object('capture',json_array(item,kind,state)) FROM capture_entries WHERE workspace=?1 AND ?2 IS NULL ORDER BY seq",
    "SELECT json_object('saved',json_array(id,name,smart,query)) FROM search_saved WHERE w=?1 AND ?2 IS NULL",
];
