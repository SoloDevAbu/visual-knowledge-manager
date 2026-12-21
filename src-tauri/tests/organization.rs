mod common;
use common::*;
use rusqlite::Connection;
use visual_knowledge_manager::{
    domain::{Kind as Record, Preferences},
    error::Error,
    storage::{
        organization::{Action, Action::*, Browse, Kind, Kind::*, Mutation},
        Store, FILE,
    },
};

fn op(kind: Kind, n: usize, expected: i64, action: Action) -> Mutation {
    Mutation {
        workspace: id(1),
        kind,
        id: id(n),
        expected,
        action,
    }
}
fn create(kind: Kind, n: usize, parent: Option<usize>) -> Mutation {
    op(
        kind,
        n,
        0,
        Create {
            parent: parent.map(id),
            icon: 2,
            color: 3,
            title: format!("Node {n}"),
        },
    )
}
fn query(scope: &str) -> Browse {
    Browse {
        workspace: Some(id(1)),
        scope: scope.into(),
        parent: None,
        sort: None,
        filter: None,
        after: None,
        limit: 100,
    }
}
#[test]
fn hierarchy_isolation_reorder_conflict_and_safe_delete() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    for (kind, n, p) in [
        (Workspace, 1, None),
        (Project, 2, None),
        (Folder, 3, Some(2)),
        (Folder, 4, Some(3)),
        (Board, 5, Some(4)),
        (Board, 6, Some(4)),
        (Collection, 7, None),
    ] {
        db.organize(&create(kind, n, p)).unwrap();
    }
    db.apply(&[workspace(8)]).unwrap();
    let mut foreign = create(Folder, 9, Some(2));
    foreign.workspace = id(8);
    assert_eq!(db.organize(&foreign), Err(Error::Invalid));
    assert_eq!(
        db.organize(&op(
            Folder,
            3,
            1,
            Move {
                parent: Some(id(4))
            }
        )),
        Err(Error::Invalid)
    );
    assert_eq!(
        db.organize(&op(
            Board,
            5,
            1,
            Move {
                parent: Some(id(7))
            }
        )),
        Err(Error::Invalid)
    );
    for (kind, n) in [(Project, 2), (Folder, 4), (Workspace, 1)] {
        assert_eq!(
            db.organize(&op(kind, n, 1, Delete {})),
            Err(Error::Referenced)
        )
    }
    let reorder = op(Board, 6, 1, Reorder { up: true });
    db.organize(&reorder).unwrap();
    assert_eq!(db.organize(&reorder), Err(Error::Conflict));
    let mut children = query("children");
    children.parent = Some(id(4));
    assert_eq!(db.browse(&children).unwrap()[0].id, id(6));
    assert_eq!(db.trail(&id(1), Board, &id(6)).unwrap().len(), 5);
    db.organize(&op(Board, 6, 2, Move { parent: None }))
        .unwrap();
    assert_eq!(db.browse(&children).unwrap().len(), 1);
    db.organize(&op(Folder, 4, 1, Move { parent: None }))
        .unwrap();
    assert_eq!(db.trail(&id(1), Board, &id(5)).unwrap().len(), 3);
    for (kind, n, rev) in [
        (Board, 5, 2),
        (Board, 6, 3),
        (Folder, 4, 2),
        (Folder, 3, 1),
        (Collection, 7, 1),
        (Project, 2, 1),
        (Workspace, 1, 1),
    ] {
        db.organize(&op(
            kind,
            n,
            rev,
            Edit {
                title: "Edited".into(),
                icon: 1,
                color: 5,
            },
        ))
        .unwrap();
        let path = db.trail(&id(1), kind, &id(n)).unwrap();
        assert_eq!(path.last().unwrap().title, "Edited");
        db.organize(&op(kind, n, rev + 1, Delete {})).unwrap();
    }
}
#[test]
fn references_copy_rollback_and_selection_survive_restart() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[workspace(1), board(2), item(3), item(4), edge(5, 3, 4)])
        .unwrap();
    for i in 0..2 {
        db.apply(
            &(0..100)
                .map(|n| placement(100 + i * 100 + n, 2, 3))
                .collect::<Vec<_>>(),
        )
        .unwrap();
    }
    db.organize(&create(Collection, 6, None)).unwrap();
    let member = |rev, add| {
        op(
            Board,
            2,
            rev,
            Member {
                collection: id(6),
                add,
            },
        )
    };
    db.organize(&member(1, true)).unwrap();
    assert_eq!(db.organize(&member(2, true)), Err(Error::Conflict));
    let mut members = query("members");
    members.parent = Some(id(6));
    assert_eq!(db.browse(&members).unwrap().len(), 1);
    db.organize(&member(2, false)).unwrap();
    assert!(db.browse(&members).unwrap().is_empty());
    db.organize(&member(3, true)).unwrap();
    db.organize(&op(Collection, 6, 1, Delete {})).unwrap();
    db.organize(&op(Board, 2, 4, Favorite { value: true }))
        .unwrap();
    assert_eq!(db.browse(&query("favorites")).unwrap().len(), 1);
    let conn = Connection::open(dir.path().join(FILE)).unwrap();
    let copy = op(
        Board,
        2,
        5,
        Duplicate {
            copy: id(7),
            title: "Copy".into(),
        },
    );
    conn.execute_batch("CREATE TRIGGER fail_copy BEFORE INSERT ON placements BEGIN SELECT RAISE(ABORT,'failure'); END").unwrap();
    assert!(db.organize(&copy).is_err());
    assert!(db.get(Record::Board, &id(7)).is_err());
    conn.execute_batch("DROP TRIGGER fail_copy").unwrap();
    db.organize(&copy).unwrap();
    assert_eq!(conn.query_row("SELECT count(*) FROM placements a JOIN placements b ON a.item=b.item AND a.z=b.z WHERE a.board=?1 AND b.board=?2 AND a.id<>b.id AND a.x=b.x AND a.y=b.y AND a.width=b.width AND a.height=b.height",[id(2),id(7)],|r|r.get::<_,usize>(0)).unwrap(),200);
    let mut p = Preferences {
        workspace: Some(id(1)),
        board: Some(id(2)),
        ..Default::default()
    };
    p.layout.width = 334;
    p.layout.list = true;
    p.layout.collapsed = true;
    p.layout.sort = "created".into();
    let saved = db.save(&p).unwrap();
    drop(db);
    let mut db = Store::open(dir.path()).unwrap();
    assert_eq!(db.preferences().unwrap(), saved);
    assert_eq!(db.browse(&query("recent")).unwrap()[0].id, id(2));
    assert_eq!(
        db.organize(&op(Workspace, 1, 1, Delete {})),
        Err(Error::Referenced)
    );
    assert_eq!(db.preferences().unwrap(), saved);
    let cleared = db.organize(&op(Board, 2, 5, Delete {})).unwrap();
    assert!(cleared.board.is_none());
    assert_eq!(cleared.workspace, Some(id(1)));
    assert_eq!(cleared.revision, saved.revision + 1);
    assert!(db.get(Record::Item, &id(3)).is_ok());
    assert!(db.get(Record::Relationship, &id(5)).is_ok());
    assert!(db.get(Record::Board, &id(7)).is_ok());
}
#[test]
fn stable_cursor_with_ties_literal_prefix_and_limits() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    db.apply(&[workspace(1)]).unwrap();
    for n in 2..35 {
        let mut m = create(Board, n, None);
        if let Create { title, .. } = &mut m.action {
            *title = if n % 2 == 0 { "TEST_1" } else { "TestA1" }.into()
        }
        db.organize(&m).unwrap();
    }
    for sort in ["name", "modified", "created", "manual"] {
        let mut q = query("children");
        q.filter = Some("test_".into());
        q.sort = Some(sort.into());
        q.limit = 4;
        let mut ids = vec![];
        for _ in 0..6 {
            let page = db.browse(&q).unwrap();
            if page.is_empty() {
                break;
            }
            q.after = Some(page.last().unwrap().id.clone());
            ids.extend(page.into_iter().map(|n| n.id));
        }
        ids.sort();
        assert_eq!(ids, (2..35).step_by(2).map(id).collect::<Vec<_>>());
    }
    let mut q = query("branches");
    q.limit = 101;
    assert!(db.browse(&q).is_err());
}
