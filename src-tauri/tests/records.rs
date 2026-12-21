mod common;
use common::*;
use visual_knowledge_manager::{domain::*, error::Error, storage::Store};

#[test]
fn records_round_trip_and_ownership_is_enforced() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    let changes = vec![
        workspace(1),
        board(2),
        board(3),
        item(4),
        item(5),
        placement(6, 2, 4),
        placement(7, 3, 4),
        edge(8, 4, 5),
        put(
            9,
            Fields::Asset {
                workspace: id(1),
                digest: "a".repeat(64),
                bytes: 42,
                media_type: "image/png".into(),
            },
        ),
        put(
            10,
            Fields::AssetRef {
                workspace: id(1),
                item: id(4),
                asset: id(9),
            },
        ),
    ];
    db.apply(&changes).unwrap();
    db.apply(&[workspace(11)]).unwrap();
    assert_eq!(
        db.apply(&[put(
            12,
            Fields::Relationship {
                workspace: id(11),
                source: id(5),
                target: id(4)
            }
        )]),
        Err(Error::Referenced)
    );
    assert_eq!(
        db.apply(&[Change::Delete {
            kind: Kind::Item,
            id: id(4),
            expected: 1
        }]),
        Err(Error::Referenced)
    );
    for change in &changes {
        let Change::Put { id, fields, .. } = change else {
            unreachable!()
        };
        let kind = fields.kind();
        let row = db.get(kind, id).unwrap();
        assert_eq!(&row.fields, fields);
        assert_eq!(row.revision, 1);
        assert!(row.created_at > 0);
        db.apply(&[Change::Put {
            id: id.clone(),
            expected: 1,
            fields: fields.clone(),
        }])
        .unwrap();
        let updated = db.get(kind, id).unwrap();
        assert_eq!(updated.revision, 2);
        assert!(updated.updated_at >= row.created_at);
    }
    for change in changes.into_iter().rev() {
        let Change::Put { id, fields, .. } = change else {
            unreachable!()
        };
        let kind = fields.kind();
        db.apply(&[Change::Delete {
            id: id.clone(),
            kind,
            expected: 2,
        }])
        .unwrap();
        assert!(matches!(db.get(kind, &id), Err(Error::Missing)));
    }
}

#[test]
fn rollback_invalid_inputs_and_cursor_boundaries() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    let mut invalid = placement(2, 3, 4);
    if let Change::Put {
        fields: Fields::Placement { width, .. },
        ..
    } = &mut invalid
    {
        *width = f64::NAN;
    }
    assert_eq!(db.apply(&[workspace(1), invalid]), Err(Error::Invalid));
    assert!(matches!(
        db.get(Kind::Workspace, &id(1)),
        Err(Error::Missing)
    ));
    assert_eq!(
        db.apply(&[workspace(1), board(2), item(3), item(3)]),
        Err(Error::Conflict)
    );
    db.apply(&[workspace(1), item(5), item(3), item(4)])
        .unwrap();
    let mut p = Page {
        collection: Collection::Items,
        owner: Some(id(1)),
        limit: 2,
        after: None,
    };
    let rows = db.page(&p).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].id, id(3));
    assert_eq!(rows[1].id, id(4));
    p.after = Some(rows[1].id.clone());
    db.apply(&[Change::Delete {
        kind: Kind::Item,
        id: id(4),
        expected: 1,
    }])
    .unwrap();
    let tail = db.page(&p).unwrap();
    assert_eq!(tail.len(), 1);
    assert_eq!(tail[0].id, id(5));
    p.after = Some(id(5));
    assert!(db.page(&p).unwrap().is_empty());
    p.limit = 101;
    assert!(matches!(db.page(&p), Err(Error::Invalid)));
}

#[test]
fn selection_and_theme_survive_restart_without_stale_updates() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[workspace(1), board(2), workspace(3)]).unwrap();
    let mut p = Preferences {
        theme: Theme::Dark,
        layout: Default::default(),
        workspace: Some(id(1)),
        board: Some(id(2)),
        revision: 0,
    };
    p = db.save(&p).unwrap();
    assert_eq!(p.revision, 1);
    assert_eq!(
        db.save(&Preferences {
            workspace: Some(id(3)),
            ..p.clone()
        }),
        Err(Error::Referenced)
    );
    drop(db);
    let mut db = Store::open(dir.path()).unwrap();
    assert_eq!(db.preferences().unwrap(), p);
    let saved = db
        .save(&Preferences {
            theme: Theme::Light,
            ..p.clone()
        })
        .unwrap();
    assert_eq!(db.save(&p), Err(Error::Conflict));
    assert_eq!(db.preferences().unwrap(), saved);
    let cleared = db.reset_preferences(saved.revision).unwrap();
    assert_eq!(
        cleared,
        Preferences {
            revision: 3,
            ..Preferences::default()
        }
    );
    assert_eq!(db.save(&saved), Err(Error::Conflict));
}
