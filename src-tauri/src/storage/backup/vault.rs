use super::*;
const MAGIC: &[u8] = b"VKM local snapshots 1\n";
pub struct Vault {
    pub(super) base: PathBuf,
    blobs: PathBuf,
    records: PathBuf,
    _lock: File,
    profile: PathBuf,
}

fn directory(root: &Path) -> Result<()> {
    ensure(root.is_absolute())?;
    for part in root.ancestors() {
        #[cfg(target_os = "macos")]
        if part == Path::new("/var") || part == Path::new("/tmp") {
            continue;
        }
        #[cfg(windows)]
        if part.parent().is_none() {
            continue;
        }
        ensure(files::regular(part)?.is_dir())?;
    }
    Ok(())
}
impl Vault {
    pub fn safety(root: &Path) -> Result<Self> {
        Self::at(&root.join("recovery-safety"), root)
    }
    /// The native picker grants a parent directory, never individual object names.
    pub fn open(parent: &Path, root: &Path) -> Result<Self> {
        directory(parent)?;
        #[cfg(windows)]
        ensure(
            matches!(parent.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_))),
        )?;
        let path = parent.join("VKM Backups");
        let profile = root.canonicalize()?;
        ensure(!parent.canonicalize()?.starts_with(&profile))?;
        if path.try_exists()? {
            ensure(!profile.starts_with(path.canonicalize()?))?;
        }
        Self::at(&path, root)
    }
    fn at(base: &Path, root: &Path) -> Result<Self> {
        files::directory(base)?;
        directory(base)?;
        let mark = base.join("format");
        if !mark.try_exists()? {
            ensure(base.read_dir()?.next().is_none())?;
            publish(&mark, MAGIC)?;
        }
        // Windows range locks also deny reads through a second handle.
        // Check contention first and validate the exact file held for the job.
        let lock = files::open(&mark)?;
        lock.try_lock().map_err(|_| Error::Busy)?;
        let mut marker = Vec::new();
        (&lock)
            .take(MAGIC.len() as u64 + 1)
            .read_to_end(&mut marker)?;
        ensure(marker == MAGIC)?;
        let blobs = base.join("objects");
        let records = base.join("snapshots");
        for p in [&blobs, &records] {
            files::directory(p)?;
        }
        for dir in [&blobs, &records, base] {
            for item in dir.read_dir()? {
                let item = item?;
                if item.file_name().to_string_lossy().starts_with(".pending-")
                    && item.file_type()?.is_file()
                {
                    fs::remove_file(item.path())?;
                }
            }
        }
        Ok(Self {
            base: base.to_owned(),
            blobs,
            records,
            _lock: lock,
            profile: root.to_owned(),
        })
    }
    fn manifest(&self, id: &str) -> Result<Manifest> {
        ensure(hash_ok(id))?;
        let bytes = read(&self.records.join(id), MAX_MANIFEST)?;
        if digest(&bytes) != id {
            return Err(Error::Damaged);
        }
        let m: Manifest = serde_json::from_slice(&bytes).map_err(|_| Error::Damaged)?;
        m.validate()?;
        Ok(m)
    }
    fn ids(&self) -> Result<Vec<String>> {
        let mut ids = Vec::new();
        for entry in self.records.read_dir()? {
            let id = entry?.file_name().to_string_lossy().into_owned();
            ensure(hash_ok(&id) && ids.len() < MAX_SNAPSHOTS)?;
            ids.push(id)
        }
        Ok(ids)
    }
    pub fn list(&self, offset: usize) -> Result<Value> {
        let mut rows = vec![];
        for id in self.ids()? {
            rows.push(match self.manifest(&id) {
                Ok(m) => m.summary(&id),
                Err(_) => json!({"id":id,"damaged":true,"time":0}),
            })
        }
        rows.sort_by_key(|v| std::cmp::Reverse(v["time"].as_u64()));
        let mut used = 0u64;
        for dir in [&self.records, &self.blobs] {
            for entry in dir.read_dir()? {
                let p = entry?.path();
                let meta = files::regular(&p)?;
                ensure(meta.is_file())?;
                used = used.checked_add(meta.len()).ok_or(Error::Damaged)?;
            }
        }
        let count = rows.len();
        Ok(
            json!({"count":count,"used":used,"more":count>offset.saturating_add(20),"rows":rows.into_iter().skip(offset).take(20).collect::<Vec<_>>()}),
        )
    }
    fn store(&self, a: &Asset, source: &mut File, task: &Task<'_>) -> Result<()> {
        let path = self.blobs.join(&a.hash);
        if path.try_exists()? {
            // Verify both the current source and the retained copy. Never adopt a
            // corrupted existing object or substitute a stale linked file.
            copy(source, a.size, &a.hash, &mut std::io::sink(), task)?;
            return copy(
                &mut files::open(&path)?,
                a.size,
                &a.hash,
                &mut std::io::sink(),
                task,
            );
        }
        let mut tmp = tempfile::Builder::new()
            .prefix(".pending-")
            .tempfile_in(&self.blobs)?;
        copy(source, a.size, &a.hash, &mut tmp, task)?;
        tmp.as_file().sync_all()?;
        tmp.persist_noclobber(path)
            .map_err(|e| Error::from(e.error))?;
        Ok(())
    }
    pub fn create(
        &self,
        root: &Path,
        automatic: bool,
        include: bool,
        task: &Task<'_>,
    ) -> Result<Value> {
        task.check()?;
        ensure(self.ids()?.len() < MAX_SNAPSHOTS)?;
        let mut tmp = tempfile::Builder::new()
            .prefix(".pending-")
            .tempfile_in(&self.base)?;
        let db = database::online(root, tmp.path(), task)?;
        let rows = database::inventory(&db)?;
        let (workspaces, boards, items) = database::counts(&db)?;
        crate::search::maintain(&db, false)?;
        drop(db);
        let size = tmp.as_file().metadata()?.len();
        ensure(size > 0 && size <= MAX_DB)?;
        let mut m = Manifest {
            version: 1,
            schema: VERSION,
            time: now(),
            automatic,
            include,
            size,
            chunks: vec![],
            assets: vec![],
            workspaces,
            boards,
            items,
            missing: 0,
        };
        let mut buf = vec![0; CHUNK as usize];
        let mut left = size;
        while left > 0 {
            task.progress("Store pages", size - left, size)?;
            let part = &mut buf[..left.min(CHUNK) as usize];
            tmp.read_exact(part)?;
            let hash = digest(part);
            let dest = self.blobs.join(&hash);
            if dest.try_exists()? {
                if read(&dest, CHUNK)? != part {
                    return Err(Error::Damaged);
                }
            } else {
                publish(&dest, part)?;
            }
            m.chunks.push(hash);
            left -= part.len() as u64;
        }
        drop(tmp);
        let mut seen = BTreeSet::new();
        let total = rows.len() as u64;
        for (i, (a, source)) in rows.into_iter().enumerate() {
            task.progress("Verify assets", i as u64, total)?;
            if a.linked && !include {
                if files::external(root, Path::new(source.as_deref().ok_or(Error::Damaged)?))
                    .is_err()
                {
                    m.missing += 1
                }
            } else if a.linked || seen.insert((a.workspace.clone(), a.hash.clone(), a.size)) {
                self.store(&a, &mut database::source_file(root, &a, &source)?, task)?;
            }
            m.assets.push(a);
        }
        m.validate()?;
        let data = serde_json::to_vec(&m).map_err(|_| Error::Invalid)?;
        ensure(data.len() as u64 <= MAX_MANIFEST)?;
        let id = digest(&data);
        sync(&self.blobs)?;
        task.progress("Publish", total, total)?;
        publish(&self.records.join(&id), &data)?;
        Ok(m.summary(&id))
    }
    pub fn prune(&self, keep: usize, task: &Task<'_>) -> Result<()> {
        ensure((1..=365).contains(&keep))?;
        let mut autos = vec![];
        let mut refs = BTreeSet::new();
        // First pass must succeed for every manifest. Unknown versions or damaged
        // records fail closed, even if the damaged snapshot would have expired.
        for id in self.ids()? {
            task.check()?;
            let m = self.manifest(&id)?;
            if m.automatic {
                autos.push((m.time, id))
            }
        }
        autos.sort_unstable_by(|a, b| b.cmp(a));
        let expired: BTreeSet<_> = autos.into_iter().skip(keep).map(|v| v.1).collect();
        for id in self.ids()? {
            if expired.contains(&id) {
                continue;
            }
            let m = self.manifest(&id)?;
            refs.extend(m.objects().map(|a| a.hash.clone()));
            refs.extend(m.chunks);
        }
        if !expired.is_empty() {
            // Never expire a previous generation if the retained inventory
            // is incomplete. Recheck unique retained objects before deletion.
            for hash in &refs {
                task.check()?;
                let mut file = files::open(&self.blobs.join(hash))?;
                let size = file.metadata()?.len();
                ensure(size <= MAX_BYTES)?;
                copy(&mut file, size, hash, &mut std::io::sink(), task)?;
            }
        }
        for id in expired {
            task.check()?;
            fs::remove_file(self.records.join(id))?;
        }
        sync(&self.records)?;
        for entry in self.blobs.read_dir()? {
            task.check()?;
            let entry = entry?;
            let h = entry.file_name().to_string_lossy().into_owned();
            if entry.file_type()?.is_file() && hash_ok(&h) && !refs.contains(&h) {
                fs::remove_file(entry.path())?;
            }
        }
        sync(&self.blobs)
    }
    fn unpack(&self, m: &Manifest, dir: &Path, materialize: bool, task: &Task<'_>) -> Result<()> {
        let path = dir.join(FILE);
        let mut db = File::create_new(&path)?;
        let mut left = m.size;
        for chunk in &m.chunks {
            task.progress("Verify pages", m.size - left, m.size)?;
            let n = left.min(CHUNK);
            copy(
                &mut files::open(&self.blobs.join(chunk))?,
                n,
                chunk,
                &mut db,
                task,
            )?;
            left -= n;
        }
        db.sync_all()?;
        drop(db);
        let objects = dir.join("objects");
        files::directory(&objects)?;
        let mut seen = BTreeSet::new();
        for (i, a) in m.objects().enumerate() {
            task.progress("Restore assets", i as u64, m.assets.len() as u64)?;
            if !seen.insert((&a.workspace, &a.hash, a.size)) {
                continue;
            }
            let mut f = files::open(&self.blobs.join(&a.hash))?;
            if materialize {
                let owner = objects.join(&a.workspace);
                files::directory(&owner)?;
                let mut out = File::create_new(owner.join(&a.hash))?;
                copy(&mut f, a.size, &a.hash, &mut out, task)?;
                out.sync_all()?;
                sync(&owner)?;
            } else {
                copy(&mut f, a.size, &a.hash, &mut std::io::sink(), task)?;
            }
        }
        sync(&objects)?;
        task.progress("Check database", 0, 1)?;
        database::restored(&path, m)?;
        task.check()
    }
    pub fn inspect(&self, id: &str, offset: usize, task: &Task<'_>) -> Result<Value> {
        let m = self.manifest(id)?;
        let tmp = activate::staging(&self.profile)?;
        self.unpack(&m, tmp.path(), false, task)?;
        let db = connect(&tmp.path().join(FILE), false)?;
        let mut stmt =
            db.prepare("SELECT id,title FROM workspaces ORDER BY title,id LIMIT 21 OFFSET ?")?;
        let mut rows = stmt
            .query_map([offset], |r| {
                Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?}))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let more = rows.len() > 20;
        rows.truncate(20);
        Ok(json!({"summary":m.summary(id),"rows":rows,"more":more}))
    }
    pub fn separate(
        &self,
        id: &str,
        workspace: &str,
        root: &Path,
        task: &Task<'_>,
    ) -> Result<portable::Prepared> {
        ensure(valid_id(workspace))?;
        let m = self.manifest(id)?;
        let tmp = activate::staging(root)?;
        self.unpack(&m, tmp.path(), true, task)?;
        let mut db = Store::reader(tmp.path())?;
        let mut file = tempfile::tempfile_in(tmp.path())?;
        let summary = portable::export(
            &mut db,
            tmp.path(),
            workspace,
            None,
            false,
            &mut file,
            task.stop,
            &|n, t| (task.report)("Repackage", n, t),
        )?;
        file.rewind()?;
        portable::stage(
            root,
            &mut file,
            summary["checksum"].as_str().ok_or(Error::Damaged)?,
            task.stop,
            &|n, t| (task.report)("Stage workspace", n, t),
        )
    }
    pub fn stage(&self, id: &str, root: &Path, task: &Task<'_>) -> Result<()> {
        let m = self.manifest(id)?;
        let tmp = activate::staging(root)?;
        self.unpack(&m, tmp.path(), true, task)?;
        activate::arm(root, tmp, task)
    }
}
