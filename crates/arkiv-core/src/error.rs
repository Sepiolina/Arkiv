use std::io;

#[derive(Debug)]
pub enum ArkivError {
    Io(io::Error),
    NotFound(String),
    Database(String),
    WrongPassword,
    /// Wrong passphrase for the encrypted catalog.
    WrongPassphrase,
    /// The catalog is encrypted and has not been unlocked yet.
    CatalogLocked,
    InvalidOperation(String),
    Other(String),
}

impl std::fmt::Display for ArkivError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ArkivError::Io(e) => write!(f, "IO error: {}", e),
            ArkivError::NotFound(msg) => write!(f, "Not found: {}", msg),
            ArkivError::Database(msg) => write!(f, "Database error: {}", msg),
            ArkivError::WrongPassword => write!(f, "Incorrect archive decryption password"),
            ArkivError::WrongPassphrase => write!(f, "Incorrect passphrase"),
            ArkivError::CatalogLocked => write!(f, "The catalog is locked. Enter the passphrase to unlock it."),
            ArkivError::InvalidOperation(msg) => write!(f, "Invalid operation: {}", msg),
            ArkivError::Other(msg) => write!(f, "{}", msg),
        }
    }
}

impl std::error::Error for ArkivError {}

impl From<io::Error> for ArkivError {
    fn from(err: io::Error) -> Self {
        ArkivError::Io(err)
    }
}

impl From<rusqlite::Error> for ArkivError {
    fn from(err: rusqlite::Error) -> Self {
        ArkivError::Database(err.to_string())
    }
}

/// Extract a readable message from a panic payload.
pub fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "unknown error".to_string()
    }
}

/// Run `f` and turn any panic into a user-friendly error message instead of
/// crashing the process.
pub fn catch_panic<T>(what: &str, f: impl FnOnce() -> T) -> Result<T, String> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).map_err(|payload| {
        let msg = panic_message(payload.as_ref());
        format!("Arkiv hit an internal error while {what}: {msg}. Details are in arkiv-errors.log.")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catch_panic_passes_ok_value() {
        assert_eq!(catch_panic("testing", || 42), Ok(42));
    }

    #[test]
    fn catch_panic_converts_panic_to_err() {
        let err = catch_panic("scanning", || -> () { panic!("boom") }).unwrap_err();
        assert!(err.contains("scanning"), "got: {err}");
        assert!(err.contains("boom"), "got: {err}");
    }
}
