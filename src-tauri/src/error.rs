use rusqlite::{Error as SqlError, ErrorCode};
use serde::Serialize;

/// Only these categories cross the webview boundary. Never include SQL, values or paths.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Error {
    Invalid,
    Missing,
    Conflict,
    Referenced,
    Busy,
    Permission,
    Disk,
    Damaged,
    Newer,
    Migration,
    Backup,
    Cancelled,
    Worker,
    Denied,
}
pub type Result<T> = std::result::Result<T, Error>;

impl From<SqlError> for Error {
    fn from(err: SqlError) -> Error {
        use ErrorCode::*;
        match err {
            SqlError::QueryReturnedNoRows => Error::Missing,
            SqlError::SqliteFailure(e, _) => match e.code {
                DatabaseBusy | DatabaseLocked => Error::Busy,
                ReadOnly | PermissionDenied | CannotOpen => Error::Permission,
                DiskFull | SystemIoFailure => Error::Disk,
                OperationInterrupted => Error::Cancelled,
                ConstraintViolation
                    if e.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY =>
                {
                    Error::Referenced
                }
                ConstraintViolation => Error::Conflict,
                _ => Error::Damaged,
            },
            _ => Error::Damaged,
        }
    }
}
impl From<std::io::Error> for Error {
    fn from(err: std::io::Error) -> Error {
        match err.kind() {
            std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem => {
                Error::Permission
            }
            std::io::ErrorKind::AlreadyExists => Error::Busy,
            _ => Error::Disk,
        }
    }
}

#[test]
fn distinguishes_read_only_directories_from_full_disks() {
    use std::io::{Error as IoError, ErrorKind};
    for cause in [ErrorKind::ReadOnlyFilesystem, ErrorKind::PermissionDenied] {
        assert_eq!(Error::from(IoError::from(cause)), Error::Permission);
    }
    assert_eq!(
        Error::from(IoError::from(ErrorKind::StorageFull)),
        Error::Disk
    );
}
