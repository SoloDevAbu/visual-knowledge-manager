use super::super::{advanced, annotations, edits::Edit, graph::Style, notes};
use super::*;
use crate::{
    bookmarks::{self, html::Metadata},
    domain::{valid_revision, Fields},
    search,
    templates::Layout,
};
use rusqlite::{Connection, TransactionBehavior};

fn wire_style(style: &str) -> Result<String> {
    let s: Style = parse(style.as_bytes())?;
    ensure(
        s.route < 3
            && s.color < 6
            && (1..=6).contains(&s.width)
            && s.dash < 3
            && s.label.len() <= 128
            && !s.label.contains(char::is_control),
    )?;
    Ok(json!(s).to_string())
}

struct Context<'a> {
    tx: &'a Connection,
    workspace: &'a str,
    salt: &'a [u8; 32],
    manifest: &'a Manifest,
    template_body: String,
}
impl Context<'_> {
    // The private random salt keeps cross-table keys consistent without a
    // workspace-sized in-memory map. Even broken references get a fresh ID.
    fn remap(&self, key: &str) -> Result<String> {
        ensure(valid_id(key))?;
        if key == self.manifest.workspace {
            return Ok(self.workspace.into());
        }
        let mut h = Sha256::new();
        h.update(self.salt);
        h.update(key.as_bytes());
        Ok(hex(&h.finalize()[..16]))
    }
    fn rewrite(&self, v: &mut Value, depth: u8) -> Result<()> {
        ensure(depth <= 16)?;
        if v["type"] == "reference" {
            let id = self.remap(v["attrs"]["item"].as_str().ok_or(Error::Invalid)?)?;
            v["attrs"]["item"] = Value::String(id);
        }
        if let Some(a) = v.get_mut("content").and_then(Value::as_array_mut) {
            for c in a {
                self.rewrite(c, depth + 1)?;
            }
        }
        Ok(())
    }
    fn template(&self, id: &str, name: &str, version: u8, raw: &str) -> Result<()> {
        let mut layout: Layout = parse(raw.as_bytes())?;
        ensure(
            (1..=128).contains(&layout.cards.len())
                && layout.items.len() <= layout.cards.len()
                && layout.links.len() <= 256
                && layout.wires.len() <= 256,
        )?;
        let key = |v: &str| self.remap(v);
        let mut items = std::collections::BTreeMap::new();
        for (old, mut item) in layout.items {
            ensure(
                title_ok(&item.title)
                    && item.text.len() <= 65536
                    && (usize::from(item.note.is_some())
                        + usize::from(item.asset.is_some())
                        + usize::from(item.bookmark.is_some()))
                        <= 1,
            )?;
            if let Some((v, raw, plain)) = &mut item.note {
                ensure(matches!(*v, 2 | 3) && raw.len() <= 163840)?;
                let mut doc: Value = parse(raw.as_bytes())?;
                self.rewrite(&mut doc, 0)?;
                (*raw, *plain) = notes::encode(self.tx, self.workspace, &doc, &item.text)?;
            }
            if let Some(asset) = &mut item.asset {
                *asset = key(asset)?;
                ensure(
                    self.tx
                        .prepare_cached("SELECT 1 FROM file_assets WHERE workspace=? AND id=?")?
                        .exists([self.workspace, asset.as_str()])?,
                )?;
            }
            if let Some(b) = &mut item.bookmark {
                let url = bookmarks::parse(&b.original)?;
                b.normalized = url.as_str().to_owned();
                b.domain = url.host_str().ok_or(Error::Invalid)?.to_owned();
                ensure(
                    b.custom_title.as_deref().is_none_or(title_ok)
                        && b.description.as_ref().is_none_or(|d| d.len() <= 1024)
                        && item.text.len() <= 1024,
                )?;
            }
            items.insert(key(&old)?, item);
        }
        layout.items = items;
        let mut used = std::collections::HashSet::new();
        for card in &mut layout.cards {
            card.id = key(&card.id)?;
            card.item = key(&card.item)?;
            used.insert(card.item.clone());
            if let Some(token) = &mut card.cluster {
                *token = key(token)?;
            }
            if let Some(art) = &mut card.art {
                ensure(version == 2 && json!(&art).to_string().len() <= 32768)?;
                if let Some(org) = &mut art.org {
                    for token in org.path.iter_mut().chain(org.inner.iter_mut()) {
                        *token = key(token)?;
                    }
                }
            }
        }
        ensure(used.len() == layout.items.len())?;
        let mut edges = std::collections::HashSet::new();
        for (edge, a, b, _) in &mut layout.links {
            *edge = key(edge)?;
            ensure(edges.insert(edge.clone()))?;
            *a = key(a)?;
            *b = key(b)?;
        }
        for (edge, a, b, raw) in &mut layout.wires {
            *edge = key(edge)?;
            *a = key(a)?;
            *b = key(b)?;
            *raw = wire_style(raw)?;
        }
        let preview = layout.preview();
        let body = serde_json::to_string(&layout).map_err(|_| Error::Invalid)?;
        ensure(body.len() <= TEMPLATE_BYTES && preview.len() <= 16384)?;
        // Exercise the exact template placement, group and edge checks in a
        // savepoint. A failure aborts the outer workspace restore transaction.
        self.tx.execute_batch("SAVEPOINT verify_template")?;
        layout.apply(self.tx, self.workspace, None, name)?;
        self.tx
            .execute_batch("ROLLBACK TO verify_template; RELEASE verify_template")?;
        self.tx.prepare_cached("INSERT INTO board_templates(id,workspace,name,preview,body,version) VALUES(?,?,?,?,?,?)")?
          .execute(params![key(id)?,self.workspace,name,preview,body,version])?;
        Ok(())
    }
    fn insert(&mut self, row: Row) -> Result<()> {
        use Row::*;
        let tx = self.tx;
        let w = self.workspace;
        let key = |s: &str| self.remap(s);
        let optional = |s: Option<String>| s.as_deref().map(key).transpose();
        let catalog = |v: Value| {
            search::apply_change(
                tx,
                w,
                serde_json::from_value(v).map_err(|_| Error::Invalid)?,
            )
        };
        match row {
            Workspace(c, u, i, n) => {
                ensure(i < 6 && n < 6 && valid_revision(c) && valid_revision(u))?;
                tx.execute("INSERT INTO workspaces(id,title,created_at,updated_at,revision,icon,color) VALUES(?,?,?,?,1,?,?)",params![w,self.manifest.title,c,u,i,n])?;
            }
            Container(id, kind, parent, title, icon, color, pos, c, u) => {
                ensure(
                    title_ok(&title)
                        && icon < 6
                        && color < 6
                        && valid_revision(pos)
                        && valid_revision(c)
                        && valid_revision(u),
                )?;
                let parent = optional(parent)?;
                if let Some(p) = &parent {
                    ensure(tx.prepare_cached("SELECT 1 FROM containers WHERE id=? AND workspace=? AND kind!='collection'")?.exists([p,w])?)?;
                }
                tx.prepare_cached("INSERT INTO containers(id,workspace,kind,parent,title,icon,color,position,created_at,updated_at,revision)
                    VALUES(?,?,?,?,?,?,?,?,?,?,1)")?.execute(params![key(&id)?,w,kind,parent,title,icon,color,pos,c,u])?;
            }
            Board(id, title, c, u, parent, icon, color, favorite, pos) => {
                ensure(
                    title_ok(&title)
                        && icon < 6
                        && color < 6
                        && favorite <= 1
                        && valid_revision(pos)
                        && valid_revision(c)
                        && valid_revision(u),
                )?;
                tx.prepare_cached("INSERT INTO boards(id,workspace,title,created_at,updated_at,revision,parent,icon,color,favorite,position)
                    VALUES(?,?,?,?,?,1,?,?,?,?,?)")?.execute(params![key(&id)?,w,title,c,u,optional(parent)?,icon,color,favorite,pos])?;
            }
            Camera(board, x, y, zoom, grid) => {
                ensure(
                    grid <= 1
                        && x.abs() <= 3e12
                        && y.abs() <= 3e12
                        && (1e-10..=64.).contains(&zoom),
                )?;
                ensure(tx.prepare_cached("UPDATE board_views SET x=?,y=?,zoom=?,grid=?,revision=1 WHERE workspace=? AND board=? AND revision=0")?.execute(params![x,y,zoom,grid,w,key(&board)?])?==1)?;
            }
            Member(collection, board) => {
                ensure(tx.prepare_cached("INSERT INTO collection_boards SELECT workspace,id,? FROM containers WHERE workspace=? AND id=? AND kind='collection'")?.execute(params![key(&board)?,w,key(&collection)?])?==1)?;
            }
            Item(id, title, body, c, u) => {
                ensure(
                    title_ok(&title)
                        && body.len() <= 65536
                        && valid_revision(c)
                        && valid_revision(u),
                )?;
                tx.prepare_cached("INSERT INTO items(id,workspace,title,format_version,content,created_at,updated_at,revision) VALUES(?,?,?,1,?,?,?,1)")?.execute(params![key(&id)?,w,title,body,c,u])?;
            }
            Document(item, version, raw) => {
                ensure((2..=3).contains(&version) && raw.len() <= 163840)?;
                let item = key(&item)?;
                let mut doc: Value = parse(raw.as_bytes())?;
                self.rewrite(&mut doc, 0)?;
                let preview: String = tx
                    .prepare_cached("SELECT content FROM items WHERE workspace=? AND id=?")?
                    .query_row([w, &item], |r| r.get(0))?;
                let (canonical, plain) = notes::encode(tx, w, &doc, &preview)?;
                tx.prepare_cached("INSERT INTO note_documents VALUES(?,?,?,?)")?
                    .execute(params![item, version, canonical, plain])?;
            }
            Asset(id, digest, bytes, media, c, u, name, hash, linked) => {
                ensure(valid_revision(c) && valid_revision(u))?;
                let id = key(&id)?;
                let missing = linked && !self.manifest.embed;
                let digest = if let Some(h) = &hash {
                    ensure(digest.is_empty())?;
                    if missing||tx.prepare_cached("SELECT 1 FROM file_assets WHERE workspace=? AND hash=? AND source IS NULL")?.exists([w,h])?{
                        format!("link:{id}")
                    }else{format!("sha256:{h}")}
                } else {
                    Fields::Asset {
                        workspace: w.into(),
                        digest: digest.clone(),
                        bytes: bytes as i64,
                        media_type: media.clone(),
                    }
                    .validate()?;
                    digest
                };
                tx.prepare_cached("INSERT INTO assets(id,workspace,digest,bytes,media_type,created_at,updated_at,revision) VALUES(?,?,?,?,?,?,?,1)")?.execute(params![id,w,digest,bytes,media,c,u])?;
                if let Some(name) = name {
                    tx.prepare_cached("INSERT INTO file_assets(id,workspace,name,hash,source,status) VALUES(?,?,?,?,?,?)")?.execute(params![id,w,name,hash,missing.then_some(""),if missing{"missing"}else{"available"}])?;
                }
            }
            Reference(id, item, asset, c, u) => {
                ensure(valid_revision(c) && valid_revision(u))?;
                tx.prepare_cached("INSERT INTO asset_refs(id,workspace,item,asset,created_at,updated_at,revision) VALUES(?,?,?,?,?,?,1)")?.execute(params![key(&id)?,w,key(&item)?,key(&asset)?,c,u])?;
            }
            Card(item, r) => {
                ensure(tx.prepare_cached("INSERT INTO file_cards SELECT a.item,a.id FROM asset_refs a JOIN file_assets f ON f.id=a.asset WHERE a.workspace=? AND a.item=? AND a.id=?")?.execute(params![w,key(&item)?,key(&r)?])?==1)?;
            }
            Bookmark(
                item,
                url,
                title,
                description,
                metadata,
                favorite,
                created,
                accessed,
                fetched,
            ) => {
                let item = key(&item)?;
                let normal = bookmarks::parse(&url)?;
                let domain = normal.host_str().ok_or(Error::Invalid)?;
                ensure(
                    title.as_deref().is_none_or(title_ok)
                        && description.as_ref().is_none_or(|v| v.len() <= 1024)
                        && domain.len() <= 256
                        && favorite <= 1
                        && valid_revision(created)
                        && valid_revision(accessed)
                        && fetched.is_none_or(valid_revision),
                )?;
                let metadata = metadata
                    .map(|s| -> Result<String> {
                        ensure(s.len() < 32768)?;
                        let mut m: Metadata = parse(s.as_bytes())?;
                        ensure(
                            m.title.len() <= 256
                                && m.description.len() <= 1024
                                && m.site.len() <= 256,
                        )?;
                        if let Some(u) = &m.canonical {
                            bookmarks::parse(u)?;
                        }
                        // No remote resources or paths to machine-local caches.
                        m.image = None;
                        m.icon = None;
                        Ok(json!(m).to_string())
                    })
                    .transpose()?;
                let projected:String=tx.prepare_cached("SELECT title FROM items WHERE id=? AND workspace=? AND length(CAST(content AS BLOB))<=1024")?.query_row([&item,w],|r|r.get(0))?;
                tx.prepare_cached("INSERT INTO bookmarks(item,workspace,original,normalized,domain,title,custom_title,custom_description,metadata,favorite,created,accessed,fetched,status)
                  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")?.execute(params![item,w,url,normal.as_str(),domain,projected,title,description,metadata,favorite,created,accessed,fetched,if metadata.is_some(){"cached"}else{"offline"}])?;
                tx.prepare_cached("INSERT INTO bookmark_search(rowid,value) VALUES(?,?)")?
                    .execute(params![
                        tx.last_insert_rowid(),
                        format!("{projected}\n{domain}\n{url}")
                    ])?;
            }
            Placement(
                id,
                board,
                item,
                x,
                y,
                width,
                height,
                z,
                c,
                u,
                style,
                color,
                cluster,
                art,
            ) => {
                ensure(valid_revision(c) && valid_revision(u))?;
                ensure(art.as_ref().is_none_or(|s| s.len() <= 32768))?;
                let mut art: advanced::Art = art
                    .map(|s| {
                        let value: Value = parse(s.as_bytes())?;
                        ensure(value.as_object().is_some_and(|o| {
                            o.keys().all(|k| matches!(k.as_str(), "org" | "vector"))
                        }))?;
                        serde_json::from_value(value).map_err(|_| Error::Invalid)
                    })
                    .transpose()?
                    .unwrap_or_default();
                if let Some(g) = art.org.as_mut() {
                    for p in &mut g.path {
                        *p = key(p)?
                    }
                    g.inner = optional(g.inner.take())?;
                }
                let e = Edit {
                    id: key(&id)?,
                    item: key(&item)?,
                    x,
                    y,
                    width,
                    height,
                    z,
                    style,
                    color,
                    cluster: optional(cluster)?,
                    revision: 0,
                    vector: art.vector,
                    org: art.org,
                    stationary: false,
                    remove: false,
                    card: None,
                    copy_of: None,
                    whole_group: None,
                    restore: None,
                    item_revision: None,
                };
                e.validate()?;
                advanced::validate(&e)?;
                let data = (e.vector.is_some() || e.org.is_some())
                    .then(|| json!({"vector":e.vector,"org":e.org}).to_string());
                tx.prepare_cached("INSERT INTO placements(id,workspace,board,item,x,y,width,height,z,created_at,updated_at,revision,style,color,cluster,art)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)")?.execute(params![e.id,w,key(&board)?,e.item,x,y,width,height,z,c,u,style,color,e.cluster,data])?;
            }
            Relation(id, a, b, c, u, visual) => {
                ensure(visual <= 1 && valid_revision(c) && valid_revision(u))?;
                let id = key(&id)?;
                tx.prepare_cached("INSERT INTO relationships(id,workspace,source,target,created_at,updated_at,revision) VALUES(?,?,?,?,?,?,1)")?.execute(params![id,w,key(&a)?,key(&b)?,c,u])?;
                if visual != 0 {
                    tx.prepare_cached("INSERT INTO visual_origins VALUES(?)")?
                        .execute([id])?;
                }
            }
            Wire(id, board, edge, a, b, style) => {
                let style = wire_style(&style)?;
                tx.prepare_cached("INSERT INTO connectors(id,board,edge,a,b,style,revision) VALUES(?,?,?,?,?,?,1)")?.execute(params![key(&id)?,key(&board)?,key(&edge)?,key(&a)?,key(&b)?,style])?;
            }
            Annotation(asset, hash, page, id, raw) => {
                ensure(hash_ok(&hash) && page <= 5000 && raw.len() <= 65536)?;
                let mark: annotations::Mark = parse(raw.as_bytes())?;
                mark.check()?;
                let asset = key(&asset)?;
                tx.prepare_cached("INSERT INTO annotation_pages(workspace,asset,digest,page,revision) VALUES(?,?,?,?,1) ON CONFLICT DO NOTHING")?.execute(params![w,asset,hash,page])?;
                ensure(tx.prepare_cached("INSERT INTO annotation_marks SELECT number,?,? FROM annotation_pages WHERE workspace=? AND asset=? AND digest=? AND page=?")?.execute(params![key(&id)?,json!(mark).to_string(),w,asset,hash,page])?==1)?;
            }
            Tag(id, name, color) => {
                catalog(json!({"op":"tag","id":key(&id)?,"name":name,"color":color}))?
            }
            Assign(scope, id, tag) => catalog(
                json!({"op":"assign","items":[{"scope":scope,"id":key(&id)?}],"tag":key(&tag)?,"remove":false}),
            )?,
            Field(scope, id, name, kind, value) => catalog(
                json!({"op":"field","item":{"scope":scope,"id":key(&id)?},"name":name,"kind":kind,"value":value}),
            )?,
            Capture(item, kind, state) => {
                // Retry tickets are specific to the old installation.
                tx.prepare_cached("INSERT INTO capture_entries(workspace,item,kind,state,receipt) VALUES(?,?,?,?,randomblob(32))")?
                    .execute(params![w,key(&item)?,kind,state])?;
            }
            Template(id, name, version, _, last, fragment) => {
                self.template_body.push_str(&fragment);
                if last == 1 {
                    self.template(&id, &name, version, &self.template_body)?;
                    self.template_body.clear();
                }
            }
            Saved(id, name, smart, raw) => {
                ensure(smart <= 1 && self.manifest.board.is_none())?;
                let mut q: search::Query = parse(raw.as_bytes())?;
                q.board = optional(q.board)?;
                for rule in &mut q.rules {
                    if rule.field == "tag" {
                        rule.value = key(&rule.value)?
                    }
                }
                catalog(
                    json!({"op":"save","id":key(&id)?,"name":name,"smart":smart==1,"query":q}),
                )?;
            }
        }
        Ok(())
    }
}

pub(super) fn apply(
    db: &mut Store,
    inv: &Inventory,
    stage: &mut stage::Stage,
    cancel: &AtomicBool,
) -> Result<()> {
    let tx =
        db.0.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let id = stage.id.clone();
    let salt = stage.salt;
    let mut context = Context {
        template_body: String::new(),
        tx: &tx,
        workspace: &id,
        salt: &salt,
        manifest: &inv.manifest,
    };
    let mut input = stage.reader()?;
    let mut b = Vec::new();
    for _ in 0..inv.records {
        check(cancel)?;
        let mut bytes = [0; 4];
        input.read_exact(&mut bytes)?;
        let len = u32::from_le_bytes(bytes) as usize;
        ensure(len <= MAX_RECORD)?;
        b.resize(len, 0);
        input.read_exact(&mut b)?;
        context.insert(parse(&b)?)?;
    }
    drop(input);
    if inv.captures > 0 {
        ensure(
            !tx.prepare(
                "SELECT 1 FROM capture_entries c WHERE c.workspace=? AND (
           (c.kind='bookmark') != EXISTS(SELECT 1 FROM bookmarks WHERE item=c.item) OR
           (c.kind='file') != EXISTS(SELECT 1 FROM file_cards WHERE item=c.item)) LIMIT 1",
            )?
            .exists([&id])?,
        )?;
    }
    ensure(!tx.prepare("WITH RECURSIVE tree(id,depth) AS (
      SELECT id,1 FROM containers WHERE workspace=?1 AND parent IS NULL UNION ALL
      SELECT c.id,t.depth+1 FROM containers c JOIN tree t ON t.id=c.parent WHERE c.workspace=?1 AND t.depth<=64)
      SELECT 1 FROM tree WHERE depth>64 LIMIT 1")?.exists([&id])?)?;
    ensure(!tx.prepare("SELECT 1 FROM annotation_pages p JOIN annotation_marks m ON p.number=m.layer WHERE p.workspace=?
      GROUP BY p.number HAVING count(*)>2500 OR sum(length(CAST(mark AS BLOB)))>4194304 LIMIT 1")?.exists([&id])?)?;
    let mut groups = tx.prepare(
        "SELECT DISTINCT board,cluster FROM placements WHERE workspace=? AND cluster IS NOT NULL",
    )?;
    let mut rows = groups.query([&id])?;
    while let Some(group) = rows.next()? {
        check(cancel)?;
        advanced::check(
            &tx,
            &group.get::<_, String>(0)?,
            [group.get(1)?].into_iter().collect(),
        )?;
    }
    drop(rows);
    drop(groups);
    if !inv.blobs.is_empty() {
        tx.execute(
            "INSERT INTO file_totals VALUES(?,?)",
            params![id, inv.binary],
        )?;
    }
    stage.sync()?;
    check(cancel)?;
    tx.commit()?;
    stage.commit();
    Ok(())
}
