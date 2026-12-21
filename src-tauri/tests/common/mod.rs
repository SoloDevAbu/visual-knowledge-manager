use visual_knowledge_manager::domain::{Change, Fields};

pub fn id(n: usize) -> String {
    format!("{n:032x}")
}
pub fn put(n: usize, fields: Fields) -> Change {
    Change::Put {
        id: id(n),
        expected: 0,
        fields,
    }
}
pub fn workspace(n: usize) -> Change {
    put(
        n,
        Fields::Workspace {
            title: format!("Workspace {n}"),
        },
    )
}
pub fn board(n: usize) -> Change {
    put(
        n,
        Fields::Board {
            workspace: id(1),
            title: format!("Board {n}"),
        },
    )
}
pub fn item(n: usize) -> Change {
    put(
        n,
        Fields::Item {
            workspace: id(1),
            title: format!("Item {n}"),
            format_version: 1,
            content: Some("x".repeat(256)),
        },
    )
}
pub fn placement(n: usize, board: usize, item: usize) -> Change {
    put(
        n,
        Fields::Placement {
            workspace: id(1),
            board: id(board),
            item: id(item),
            x: (n % 100) as f64,
            y: (n / 100) as f64,
            width: 50.,
            height: 40.,
            z: 1,
        },
    )
}
pub fn edge(n: usize, source: usize, target: usize) -> Change {
    put(
        n,
        Fields::Relationship {
            workspace: id(1),
            source: id(source),
            target: id(target),
        },
    )
}
