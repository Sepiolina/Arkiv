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
