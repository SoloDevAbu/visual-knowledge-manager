//! Bounded, private, disposable editor checkpoints. No caller-supplied paths.
use super::{directory, open, regular};
use crate::{
    domain::{ensure, valid_id, valid_revision, MAX_REQUEST},
    error::{Error, Result},
    storage::notes,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Note {
    workspace: String,
    board: String,
    item: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, tag = "kind", rename_all = "camelCase")]
enum Draft {
    Rich {
        title: String,
        revision: i64,
        document: Value,
        text: String,
    },
    Capture {
        id: String,
        mode: String,
        title: String,
        body: String,
    },
}

impl Draft {
    fn validate(&self, note: bool) -> Result<()> {
        match self {
            Self::Rich {
                title,
                revision,
                document,
                text,
            } => {
                ensure(
                    note && title.len() <= 256
                        && valid_revision(*revision)
                        && text.chars().count() <= 320,
                )?;
                notes::validate_draft(document)
            }
            Self::Capture {
                id,
                mode,
                title,
                body,
            } => ensure(
                !note
                    && valid_id(id)
                    && matches!(mode.as_str(), "note" | "text" | "bookmark")
                    && title.len() <= 256
                    && body.len() <= 65536,
            ),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "op", rename_all = "camelCase")]
enum Op {
    Read {
        target: Option<Note>,
    },
    Write {
        target: Option<Note>,
        expected: Option<[u8; 32]>,
        draft: Draft,
    },
    Clear {
        target: Option<Note>,
        expected: [u8; 32],
    },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    format: u8,
    target: Option<Note>,
    draft: Draft,
}

fn read(path: &Path, target: &Option<Note>) -> Result<Option<([u8; 32], Draft)>> {
    let file = match open(path) {
        Err(Error::Missing) => return Ok(None),
        other => other?,
    };
    let mut data = Vec::new();
    file.take(MAX_REQUEST as u64 + 1).read_to_end(&mut data)?;
    ensure(data.len() <= MAX_REQUEST)?;
    let saved: Saved = serde_json::from_slice(&data).map_err(|_| Error::Damaged)?;
    if saved.format != 1 || &saved.target != target {
        return Err(Error::Damaged);
    }
    saved
        .draft
        .validate(target.is_some())
        .map_err(|_| Error::Damaged)?;
    Ok(Some((<[u8; 32]>::from(Sha256::digest(&data)), saved.draft)))
}

pub fn request(root: &Path, label: &str, raw: &str) -> Result<Value> {
    ensure(raw.len() <= MAX_REQUEST)?;
    let op: Op = serde_json::from_str(raw).map_err(|_| Error::Invalid)?;
    let target = match &op {
        Op::Read { target } | Op::Write { target, .. } | Op::Clear { target, .. } => target,
    };
    let name = match (label, target) {
        ("main", Some(t)) => {
            ensure(
                valid_id(&t.workspace)
                    && valid_id(&t.board)
                    && t.item.as_deref().is_none_or(valid_id),
            )?;
            format!(
                "note-{}-{}-{}.json",
                t.workspace,
                t.board,
                t.item.as_deref().unwrap_or("new")
            )
        }
        ("capture", None) => String::from("capture.json"),
        _ => return Err(Error::Denied),
    };
    ensure(regular(root)?.is_dir())?;
    let dir = root.join("drafts");
    directory(&dir)?;
    // Keep the read/compare/replace section exclusive even across app instances.
    let lock = dir.join(".lock");
    if !lock.try_exists()? {
        match NamedTempFile::new_in(&dir)?.persist_noclobber(&lock) {
            Err(e) if e.error.kind() != std::io::ErrorKind::AlreadyExists => {
                return Err(e.error.into())
            }
            _ => {}
        }
    }
    let guard = open(&lock)?;
    guard.try_lock().map_err(|_| Error::Busy)?;
    let path = dir.join(name);
    let previous = read(&path, target)?;
    let token = previous.as_ref().map(|(t, _)| t);
    let result = match op {
        Op::Read { .. } => {
            return Ok(match previous {
                Some((token, draft)) => json!({"token":token,"draft":draft}),
                None => Value::Null,
            })
        }
        Op::Clear { expected, .. } => {
            if token != Some(&expected) {
                return Err(Error::Conflict);
            }
            fs::remove_file(path)?;
            Value::Null
        }
        Op::Write {
            target,
            expected,
            draft,
        } => {
            if token != expected.as_ref() {
                return Err(Error::Conflict);
            }
            draft.validate(target.is_some())?;
            if token.is_none() {
                // No automatic eviction of someone else's unacknowledged draft.
                ensure(fs::read_dir(&dir)?.take(66).count() < 66)?;
            }
            let data = serde_json::to_vec(&Saved {
                format: 1,
                target,
                draft,
            })
            .map_err(|_| Error::Invalid)?;
            ensure(data.len() <= MAX_REQUEST)?;
            let mut temp = NamedTempFile::new_in(&dir)?;
            temp.write_all(&data)?;
            temp.as_file().sync_all()?;
            temp.persist(path).map_err(|e| Error::from(e.error))?;
            json!(<[u8; 32]>::from(Sha256::digest(&data)))
        }
    };
    #[cfg(unix)]
    fs::File::open(dir)?.sync_all()?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn capture() -> Value {
        json!({"op":"write","target":null,"expected":null,
        "draft":{"id":"f".repeat(32),"kind":"capture","mode":"note","title":"Unfinished","body":"Local only"}})
    }
    fn note() -> Value {
        json!({"op":"write","target":{"workspace":"a".repeat(32),"board":"b".repeat(32),"item":null},"expected":null,
           "draft":{"kind":"rich","title":"Example","revision":0,"text":"Local only",
           "document":{"type":"doc","content":[{"type":"paragraph","attrs":{"align":"left"},"content":[{"type":"text","text":"Local only"}]}]}}})
    }
    #[test]
    fn checkpoints_survive_restart_and_reject_stale_clears() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let run = |raw: Value| request(dir.path(), "main", &raw.to_string());
        let mut save = note();
        let read = json!({"op":"read","target":save["target"]});
        assert_eq!(run(read.clone())?, Value::Null);
        let token = run(save.clone())?;
        assert_eq!(run(read.clone())?["draft"], save["draft"]);
        save["expected"] = token.clone();
        save["draft"]["title"] = json!("Updated");
        let next = run(save)?;
        assert_eq!(
            run(json!({"op":"clear","target":read["target"],"expected":token})),
            Err(Error::Conflict)
        );
        assert_eq!(run(read.clone())?["draft"]["title"], "Updated");
        run(json!({"op":"clear","target":read["target"],"expected":next}))?;
        assert_eq!(run(read)?, Value::Null);
        Ok(())
    }
    #[test]
    fn validate_scope_size_and_content() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let run = |label: &str, raw: Value| request(dir.path(), label, &raw.to_string());
        assert_eq!(run("capture", note()), Err(Error::Denied));
        assert_eq!(run("main", capture()), Err(Error::Denied));
        assert_eq!(run("other", capture()), Err(Error::Denied));
        let mut wrong = capture();
        wrong["draft"]["token"] = json!("forged");
        assert_eq!(run("capture", wrong), Err(Error::Invalid));
        let mut large = capture();
        large["draft"]["body"] = json!("a".repeat(65537));
        assert_eq!(run("capture", large), Err(Error::Invalid));
        let mut invalid = note();
        invalid["target"]["item"] = json!("../bad");
        assert_eq!(run("main", invalid), Err(Error::Invalid));
        let mut bad = note();
        bad["draft"]["document"]["content"][0]["type"] = json!("iframe");
        assert_eq!(run("main", bad), Err(Error::Invalid));
        run("capture", capture())?;
        let read = run("capture", json!({"op":"read","target":null}))?;
        assert_eq!(read["draft"], capture()["draft"]);
        let path = dir.path().join("drafts/capture.json");
        fs::write(&path, "corrupt")?;
        assert_eq!(run("capture", capture()), Err(Error::Damaged));
        assert_eq!(fs::read_to_string(path)?, "corrupt");
        Ok(())
    }
    #[cfg(unix)]
    #[test]
    fn reject_symlinked_folder() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let other = tempfile::tempdir()?;
        std::os::unix::fs::symlink(other.path(), dir.path().join("drafts"))?;
        assert_eq!(
            request(dir.path(), "capture", &capture().to_string()),
            Err(Error::Invalid)
        );
        assert_eq!(fs::read_dir(other.path())?.count(), 0);
        Ok(())
    }
}
