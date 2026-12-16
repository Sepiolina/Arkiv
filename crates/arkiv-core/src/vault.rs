//! Secure folders ("vaults"): a folder whose files are stored encrypted.
//!
//! # Layout
//!
//! ```text
//! My Vault/
//!   arkiv-vault.json          header: KDF settings + the wrapped master key
//!   data/
//!     .vault-header-backup.json   copy of the header (losing it loses everything)
//!     3f9c…e1.akv             one encrypted file each; names, folders, sizes
//!     …                       and dates are encrypted too
//! ```
//!
//! # Cryptography
//!
//! * The password (plus an optional key file) goes through **Argon2id**
//!   (256 MiB / 3 passes by default, 1 GiB / 4 passes on "Maximum"), then
//!   BLAKE3 key derivation mixes in the key file's hash. The result is the
//!   key-encryption key, which unwraps a random 256-bit **master key**. Changing
//!   the password only re-wraps the master key; no file is re-encrypted.
//! * Every file gets its own random 256-bit salt; its keys are derived from
//!   the master key and that salt with BLAKE3 (`derive_key`, distinct contexts
//!   for content and metadata).
//! * Content is split into 1 MiB chunks, each sealed with
//!   **XChaCha20-Poly1305**. The nonce holds the chunk number and a "last
//!   chunk" flag, so chunks cannot be reordered, dropped or truncated
//!   unnoticed. The "Cascade" suite first seals each chunk with
//!   **AES-256-GCM** under an independent key, so the data stays safe even if
//!   one of the two ciphers is ever broken.
//!
//! All keys are 256-bit symmetric keys. Grover's algorithm at best halves
//! their effective strength on a quantum computer (to 128 bits), which is
//! why 256-bit symmetric encryption is considered quantum-resistant; there is
//! no public-key step here for Shor's algorithm to attack.
//!
//! Unlocked master keys live only in memory (zeroized on lock) and are
//! dropped by [`lock_all`], which runs on "Prepare to unplug" and on exit.

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine;
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::error::ArkivError;

/// Header file at the top of every secure folder.
pub const VAULT_HEADER: &str = "arkiv-vault.json";
/// Extension of encrypted entries.
pub const ENTRY_EXT: &str = "akv";
const DATA_DIR: &str = "data";
const HEADER_BACKUP: &str = ".vault-header-backup.json";
const AUTH_ACCOUNTS_FILE: &str = ".vault-totp.akv";
const FORMAT: &str = "arkiv-vault";
const VERSION: u32 = 1;

const FILE_MAGIC: &[u8; 6] = b"AKVF1\0";
const TRAILER_MAGIC: &[u8; 4] = b"AKVT";
const CHUNK: usize = 1 << 20;
/// Poly1305 tag (+ GCM tag in cascade mode).
const MAX_OVERHEAD: usize = 32;
const PREFIX_LEN: usize = 6 + 1 + 32;
const MAX_META: u32 = 64 * 1024;
const MIN_PASSWORD_CHARS: usize = 8;

const CTX_KEK: &str = "Arkiv vault v1 key-encryption key";
const CTX_WRAP: &str = "Arkiv vault v1 master key wrap";
const CTX_FILE: &str = "Arkiv vault v1 file key";
const CTX_CONTENT: &str = "Arkiv vault v1 file content";
const CTX_META: &str = "Arkiv vault v1 file metadata";
const CTX_VAULT_TOTP: &str = "Arkiv vault v1 totp gate";
const CTX_VAULT_AUTH: &str = "Arkiv vault v1 totp authenticator";

// ==================== Settings ====================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CipherSuite {
    /// XChaCha20-Poly1305, 256-bit key.
    #[serde(rename = "xchacha20poly1305")]
    XChaCha20Poly1305,
    /// AES-256-GCM inside XChaCha20-Poly1305, independent 256-bit keys.
    #[serde(rename = "aes256gcm+xchacha20poly1305")]
    Cascade,
}

impl CipherSuite {
    fn byte(self) -> u8 {
        match self {
            CipherSuite::XChaCha20Poly1305 => 1,
            CipherSuite::Cascade => 2,
        }
    }
    fn from_byte(b: u8) -> Option<Self> {
        match b {
            1 => Some(CipherSuite::XChaCha20Poly1305),
            2 => Some(CipherSuite::Cascade),
            _ => None,
        }
    }
    pub fn id(self) -> &'static str {
        match self {
            CipherSuite::XChaCha20Poly1305 => "xchacha20poly1305",
            CipherSuite::Cascade => "aes256gcm+xchacha20poly1305",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            CipherSuite::XChaCha20Poly1305 => "XChaCha20-Poly1305 (256-bit)",
            CipherSuite::Cascade => "AES-256-GCM + XChaCha20-Poly1305 cascade",
        }
    }
    pub fn parse(s: &str) -> Result<Self, ArkivError> {
        match s {
            "xchacha20poly1305" | "standard" => Ok(CipherSuite::XChaCha20Poly1305),
            "aes256gcm+xchacha20poly1305" | "cascade" => Ok(CipherSuite::Cascade),
            other => Err(ArkivError::InvalidOperation(format!("Unknown cipher: {other}"))),
        }
    }
}

/// How hard the password is to guess by brute force.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KdfParams {
    pub m_kib: u32,
    pub t: u32,
    pub p: u32,
}

impl KdfParams {
    /// 256 MiB, 3 passes: about a second on a typical laptop.
    pub const STANDARD: KdfParams = KdfParams { m_kib: 256 * 1024, t: 3, p: 4 };
    /// 1 GiB, 4 passes: several seconds; needs 1 GiB of free memory to unlock.
    pub const MAXIMUM: KdfParams = KdfParams { m_kib: 1024 * 1024, t: 4, p: 4 };

    pub fn parse(s: &str) -> Result<Self, ArkivError> {
        match s {
            "standard" => Ok(Self::STANDARD),
            "maximum" => Ok(Self::MAXIMUM),
            other => Err(ArkivError::InvalidOperation(format!("Unknown strength: {other}"))),
        }
    }

    fn check(&self) -> Result<(), ArkivError> {
        // A tampered header must not be able to make unlocking allocate
        // absurd amounts of memory or spin forever.
        if self.m_kib < 8 * 1024 && !cfg!(test) {
            return Err(corrupt("key derivation settings are too weak"));
        }
        if self.m_kib > 4 * 1024 * 1024 || self.t == 0 || self.t > 64 || self.p == 0 || self.p > 64 {
            return Err(corrupt("key derivation settings are out of range"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct KdfHeader {
    alg: String,
    m_kib: u32,
    t: u32,
    p: u32,
    salt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct VaultTotpHeader {
    /// base64(nonce 24 || sealed TotpSecretState under master key)
    sealed: String,
    #[serde(default)]
    recovery_remaining: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct VaultHeader {
    format: String,
    version: u32,
    id: String,
    label: String,
    suite: CipherSuite,
    kdf: KdfHeader,
    keyfile: bool,
    /// base64(nonce 24 || sealed master key)
    wrapped_key: String,
    created: i64,
    /// Optional offline TOTP 2-step verification (bound into AAD so it cannot be stripped).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    totp: Option<VaultTotpHeader>,
}

impl VaultHeader {
    /// Everything that decides how the key is derived and used is bound to
    /// the wrapped key, so a header cannot be edited into a weaker one.
    fn aad(&self) -> Vec<u8> {
        let base = format!(
            "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
            FORMAT,
            self.version,
            self.id,
            self.suite.id(),
            self.kdf.alg,
            self.kdf.m_kib,
            self.kdf.t,
            self.kdf.p,
            self.kdf.salt,
            self.keyfile
        );
        if self.totp.is_some() {
            format!("{base}|totp=1").into_bytes()
        } else {
            base.into_bytes()
        }
    }
    fn params(&self) -> KdfParams {
        KdfParams { m_kib: self.kdf.m_kib, t: self.kdf.t, p: self.kdf.p }
    }
}

// ==================== Public types ====================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    pub path: String,
    pub id: String,
    pub label: String,
    pub suite: String,
    pub suite_label: String,
    pub kdf_memory_mib: u32,
    pub kdf_passes: u32,
    pub uses_keyfile: bool,
    #[serde(default)]
    pub uses_totp: bool,
    #[serde(default)]
    pub recovery_codes_remaining: usize,
    #[serde(default)]
    pub lockout_remaining_secs: u64,
    pub unlocked: bool,
    /// Number of encrypted files (counted without decrypting anything).
    pub entries: usize,
    pub created: i64,
    /// False when the folder is not reachable (drive not connected).
    pub available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VaultEntry {
    pub id: String,
    pub name: String,
    /// Folder inside the vault, "" for the top level, "/" separated.
    pub folder: String,
    pub size: u64,
    pub modified: i64,
    pub added: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AddReport {
    pub added: Vec<VaultEntry>,
    pub failed: Vec<(String, String)>,
    pub originals_removed: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VaultCheck {
    pub checked: usize,
    pub damaged: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct EntryMeta {
    name: String,
    folder: String,
    size: u64,
    modified: i64,
    added: i64,
    blake3: String,
}

// ==================== Helpers ====================

fn corrupt(what: &str) -> ArkivError {
    ArkivError::Other(format!("This secure folder looks damaged: {what}."))
}

fn wrong_key() -> ArkivError {
    ArkivError::Other("Wrong password or key file.".into())
}

fn locked() -> ArkivError {
    ArkivError::Other("This secure folder is locked. Unlock it first.".into())
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn b64() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::STANDARD
}

fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    rand::rngs::OsRng.fill_bytes(&mut b);
    b
}

fn derive(context: &str, material: &[u8]) -> Zeroizing<[u8; 32]> {
    Zeroizing::new(blake3::derive_key(context, material))
}

/// One or two AEAD layers, depending on the suite.
struct Sealer {
    outer: XChaCha20Poly1305,
    inner: Option<Aes256Gcm>,
}

impl Sealer {
    fn new(suite: CipherSuite, root: &[u8; 32], context: &str) -> Self {
        let kx = derive(&format!("{context} / xchacha20poly1305"), root);
        let outer = XChaCha20Poly1305::new_from_slice(&kx[..]).expect("32-byte key");
        let inner = match suite {
            CipherSuite::XChaCha20Poly1305 => None,
            CipherSuite::Cascade => {
                let ka = derive(&format!("{context} / aes256gcm"), root);
                Some(Aes256Gcm::new_from_slice(&ka[..]).expect("32-byte key"))
            }
        };
        Sealer { outer, inner }
    }

    fn seal(&self, nonce: &[u8; 24], aad: &[u8], pt: &[u8]) -> Result<Vec<u8>, ArkivError> {
        let fail = |_| ArkivError::Other("Encryption failed".into());
        match &self.inner {
            Some(a) => {
                let mid = a.encrypt(Nonce::from_slice(&nonce[..12]), Payload { msg: pt, aad }).map_err(fail)?;
                self.outer.encrypt(XNonce::from_slice(nonce), Payload { msg: &mid, aad }).map_err(fail)
            }
            None => self.outer.encrypt(XNonce::from_slice(nonce), Payload { msg: pt, aad }).map_err(fail),
        }
    }

    fn open(&self, nonce: &[u8; 24], aad: &[u8], ct: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
        let mid = self.outer.decrypt(XNonce::from_slice(nonce), Payload { msg: ct, aad }).ok()?;
        match &self.inner {
            Some(a) => a.decrypt(Nonce::from_slice(&nonce[..12]), Payload { msg: &mid, aad }).ok().map(Zeroizing::new),
            None => Some(Zeroizing::new(mid)),
        }
    }
}

fn chunk_nonce(index: u64, last: bool) -> [u8; 24] {
    let mut n = [0u8; 24];
    n[..8].copy_from_slice(&index.to_le_bytes());
    n[8] = last as u8;
    n
}

fn hash_keyfile(path: &Path) -> Result<[u8; 32], ArkivError> {
    let mut f = File::open(path)
        .map_err(|e| ArkivError::Other(format!("Cannot read the key file {}: {e}", path.display())))?;
    let mut h = blake3::Hasher::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        h.update(&buf[..n]);
    }
    if total == 0 {
        return Err(ArkivError::InvalidOperation("The key file is empty.".into()));
    }
    Ok(*h.finalize().as_bytes())
}

fn key_encryption_key(
    password: &str,
    keyfile: Option<&Path>,
    params: KdfParams,
    salt: &[u8],
) -> Result<Zeroizing<[u8; 32]>, ArkivError> {
    params.check()?;
    let p = Params::new(params.m_kib, params.t, params.p, Some(32))
        .map_err(|e| ArkivError::Other(format!("Key derivation settings: {e:?}")))?;
    let mut pw = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, p)
        .hash_password_into(password.as_bytes(), salt, &mut *pw)
        .map_err(|e| ArkivError::Other(format!("Key derivation failed: {e:?}")))?;
    let mut material = Zeroizing::new(Vec::with_capacity(65));
    material.extend_from_slice(&*pw);
    match keyfile {
        Some(k) => {
            material.push(1);
            material.extend_from_slice(&hash_keyfile(k)?);
        }
        None => material.push(0),
    }
    Ok(derive(CTX_KEK, &material))
}

fn file_root(master: &[u8; 32], salt: &[u8; 32]) -> Zeroizing<[u8; 32]> {
    let mut m = Zeroizing::new([0u8; 64]);
    m[..32].copy_from_slice(master);
    m[32..].copy_from_slice(salt);
    derive(CTX_FILE, &*m)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), ArkivError> {
    let tmp = path.with_extension("tmp");
    {
        let mut f = File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    crate::totp::restrict_file_permissions(&tmp);
    fs::rename(&tmp, path)?;
    crate::totp::restrict_file_permissions(path);
    Ok(())
}

fn data_dir(dir: &Path) -> PathBuf {
    dir.join(DATA_DIR)
}

fn entry_path(dir: &Path, id: &str) -> Result<PathBuf, ArkivError> {
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ArkivError::InvalidOperation(format!("Not a secure folder entry: {id}")));
    }
    Ok(data_dir(dir).join(format!("{id}.{ENTRY_EXT}")))
}

fn clean_folder(folder: &str) -> Result<String, ArkivError> {
    let parts: Vec<&str> = folder
        .split(['/', '\\'])
        .map(str::trim)
        .filter(|p| !p.is_empty() && *p != ".")
        .collect();
    if parts.iter().any(|p| *p == "..") {
        return Err(ArkivError::InvalidOperation("Folder names cannot contain \"..\".".into()));
    }
    Ok(parts.join("/"))
}

fn clean_name(name: &str) -> Result<String, ArkivError> {
    let n = name.trim();
    if n.is_empty() || n == "." || n == ".." || n.contains(['/', '\\', '\0']) {
        return Err(ArkivError::InvalidOperation(format!("Not a valid file name: {name:?}")));
    }
    Ok(n.to_string())
}

// ==================== Header ====================

/// True when `dir` holds a secure folder.
pub fn is_vault(dir: &Path) -> bool {
    dir.join(VAULT_HEADER).is_file()
}

fn read_header(dir: &Path) -> Result<VaultHeader, ArkivError> {
    let parse = |p: &Path| -> Option<VaultHeader> {
        let h: VaultHeader = serde_json::from_slice(&fs::read(p).ok()?).ok()?;
        (h.format == FORMAT).then_some(h)
    };
    if let Some(h) = parse(&dir.join(VAULT_HEADER)) {
        if h.version > VERSION {
            return Err(ArkivError::Other(
                "This secure folder was made by a newer Arkiv. Update Arkiv to open it.".into(),
            ));
        }
        return Ok(h);
    }
    // The header holds the wrapped key, so fall back to the copy in data/.
    if let Some(h) = parse(&data_dir(dir).join(HEADER_BACKUP)) {
        let _ = write_atomic(&dir.join(VAULT_HEADER), &serde_json::to_vec_pretty(&h).unwrap_or_default());
        return Ok(h);
    }
    if dir.join(VAULT_HEADER).exists() {
        Err(corrupt("its header cannot be read"))
    } else {
        Err(ArkivError::NotFound(format!("No secure folder at {}", dir.display())))
    }
}

fn write_header(dir: &Path, h: &VaultHeader) -> Result<(), ArkivError> {
    let bytes = serde_json::to_vec_pretty(h).map_err(|e| ArkivError::Other(e.to_string()))?;
    fs::create_dir_all(data_dir(dir))?;
    write_atomic(&data_dir(dir).join(HEADER_BACKUP), &bytes)?;
    write_atomic(&dir.join(VAULT_HEADER), &bytes)
}

fn wrap(h: &mut VaultHeader, kek: &[u8; 32], master: &[u8; 32]) -> Result<(), ArkivError> {
    let nonce: [u8; 24] = random();
    let ct = Sealer::new(h.suite, kek, CTX_WRAP).seal(&nonce, &h.aad(), master)?;
    let mut blob = nonce.to_vec();
    blob.extend_from_slice(&ct);
    h.wrapped_key = b64().encode(blob);
    Ok(())
}

fn unwrap(h: &VaultHeader, kek: &[u8; 32]) -> Result<Zeroizing<[u8; 32]>, ArkivError> {
    let blob = b64().decode(&h.wrapped_key).map_err(|_| corrupt("the wrapped key is not readable"))?;
    if blob.len() < 24 {
        return Err(corrupt("the wrapped key is too short"));
    }
    let nonce: [u8; 24] = blob[..24].try_into().unwrap();
    let pt = Sealer::new(h.suite, kek, CTX_WRAP).open(&nonce, &h.aad(), &blob[24..]).ok_or_else(wrong_key)?;
    if pt.len() != 32 {
        return Err(corrupt("the master key has the wrong size"));
    }
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&pt);
    Ok(key)
}

fn unlock_header(h: &VaultHeader, password: &str, keyfile: Option<&Path>) -> Result<Zeroizing<[u8; 32]>, ArkivError> {
    if h.keyfile && keyfile.is_none() {
        return Err(ArkivError::InvalidOperation("This secure folder also needs its key file.".into()));
    }
    let salt = b64().decode(&h.kdf.salt).map_err(|_| corrupt("the salt is not readable"))?;
    if h.kdf.alg != "argon2id" {
        return Err(corrupt("unknown key derivation"));
    }
    let kek = key_encryption_key(password, if h.keyfile { keyfile } else { None }, h.params(), &salt)?;
    unwrap(h, &kek)
}

// ==================== Sessions ====================

struct Session {
    master: Zeroizing<[u8; 32]>,
}

fn sessions() -> &'static Mutex<HashMap<String, Session>> {
    static S: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_unlocked(id: &str) -> bool {
    sessions().lock().map(|s| s.contains_key(id)).unwrap_or(false)
}

/// Header and master key of an unlocked vault.
fn open_session(dir: &Path) -> Result<(VaultHeader, Zeroizing<[u8; 32]>), ArkivError> {
    let h = read_header(dir)?;
    let s = sessions().lock().map_err(|_| ArkivError::Other("vault lock poisoned".into()))?;
    let master = s.get(&h.id).ok_or_else(locked)?.master.clone();
    Ok((h, master))
}

/// Forget the keys of every unlocked secure folder.
pub fn lock_all() {
    if let Ok(mut s) = sessions().lock() {
        s.clear();
    }
}

pub fn lock_vault(dir: &Path) -> Result<(), ArkivError> {
    let h = read_header(dir)?;
    if let Ok(mut s) = sessions().lock() {
        s.remove(&h.id);
    }
    Ok(())
}

// ==================== Vault lifecycle ====================

fn count_entries(dir: &Path) -> usize {
    fs::read_dir(data_dir(dir))
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| {
                    let p = e.path();
                    p.file_name().and_then(|n| n.to_str()) != Some(AUTH_ACCOUNTS_FILE)
                        && p.extension().is_some_and(|x| x == ENTRY_EXT)
                })
                .count()
        })
        .unwrap_or(0)
}

fn rate_scope(id: &str) -> String {
    format!("vault:{id}")
}

fn seal_vault_totp(
    h: &VaultHeader,
    master: &[u8; 32],
    state: &crate::totp::TotpSecretState,
) -> Result<VaultTotpHeader, ArkivError> {
    let nonce: [u8; 24] = random();
    let json = Zeroizing::new(serde_json::to_vec(state).map_err(|e| ArkivError::Other(e.to_string()))?);
    let ct = Sealer::new(h.suite, master, CTX_VAULT_TOTP).seal(&nonce, h.id.as_bytes(), &json)?;
    let mut blob = nonce.to_vec();
    blob.extend_from_slice(&ct);
    Ok(VaultTotpHeader {
        sealed: b64().encode(blob),
        recovery_remaining: state.remaining_recovery_codes(),
    })
}

fn open_vault_totp(
    h: &VaultHeader,
    master: &[u8; 32],
    th: &VaultTotpHeader,
) -> Result<crate::totp::TotpSecretState, ArkivError> {
    let blob = b64()
        .decode(&th.sealed)
        .map_err(|_| corrupt("the 2-step verification data is not readable"))?;
    if blob.len() < 24 {
        return Err(corrupt("the 2-step verification data is too short"));
    }
    let nonce: [u8; 24] = blob[..24].try_into().unwrap();
    let pt = Sealer::new(h.suite, master, CTX_VAULT_TOTP)
        .open(&nonce, h.id.as_bytes(), &blob[24..])
        .ok_or_else(|| corrupt("2-step verification data failed authentication"))?;
    serde_json::from_slice(&pt).map_err(|_| corrupt("2-step verification data is damaged"))
}

fn info_from(dir: &Path, h: &VaultHeader) -> VaultInfo {
    VaultInfo {
        path: dir.to_string_lossy().into_owned(),
        id: h.id.clone(),
        label: h.label.clone(),
        suite: h.suite.id().into(),
        suite_label: h.suite.label().into(),
        kdf_memory_mib: h.kdf.m_kib / 1024,
        kdf_passes: h.kdf.t,
        uses_keyfile: h.keyfile,
        uses_totp: h.totp.is_some(),
        recovery_codes_remaining: h.totp.as_ref().map(|t| t.recovery_remaining).unwrap_or(0),
        lockout_remaining_secs: crate::totp::lockout_remaining_secs(&rate_scope(&h.id)),
        unlocked: is_unlocked(&h.id),
        entries: count_entries(dir),
        created: h.created,
        available: true,
    }
}

/// Describe a secure folder without unlocking it.
pub fn vault_info(dir: &Path) -> Result<VaultInfo, ArkivError> {
    Ok(info_from(dir, &read_header(dir)?))
}

pub fn check_password(password: &str, keyfile: Option<&Path>) -> Result<(), ArkivError> {
    if keyfile.is_none() && password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(ArkivError::InvalidOperation(format!(
            "Use a password of at least {MIN_PASSWORD_CHARS} characters (or add a key file)."
        )));
    }
    if password.is_empty() {
        return Err(ArkivError::InvalidOperation("Enter a password.".into()));
    }
    Ok(())
}

/// Create a secure folder in `dir` (which must be missing or empty) and
/// leave it unlocked.
pub fn create_vault(
    dir: &Path,
    label: &str,
    password: &str,
    keyfile: Option<&Path>,
    suite: CipherSuite,
    params: KdfParams,
) -> Result<VaultInfo, ArkivError> {
    check_password(password, keyfile)?;
    if dir.exists() {
        if is_vault(dir) {
            return Err(ArkivError::InvalidOperation("This folder is already a secure folder.".into()));
        }
        if fs::read_dir(dir)?.next().is_some() {
            return Err(ArkivError::InvalidOperation(
                "Pick an empty folder (or a new one) for the secure folder. To protect existing files, add them after creating it.".into(),
            ));
        }
    }
    fs::create_dir_all(data_dir(dir))?;

    let salt: [u8; 32] = random();
    let master = Zeroizing::new(random::<32>());
    let label = if label.trim().is_empty() {
        dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Secure folder".into())
    } else {
        label.trim().to_string()
    };
    let mut h = VaultHeader {
        format: FORMAT.into(),
        version: VERSION,
        id: hex::encode(random::<16>()),
        label,
        suite,
        kdf: KdfHeader {
            alg: "argon2id".into(),
            m_kib: params.m_kib,
            t: params.t,
            p: params.p,
            salt: b64().encode(salt),
        },
        keyfile: keyfile.is_some(),
        wrapped_key: String::new(),
        created: now(),
        totp: None,
    };
    let kek = key_encryption_key(password, keyfile, params, &salt)?;
    wrap(&mut h, &kek, &master)?;
    // Prove the header opens before anything is stored in it.
    if *unwrap(&h, &kek)? != *master {
        return Err(ArkivError::Other("Key check failed while creating the secure folder.".into()));
    }
    write_header(dir, &h)?;
    sessions().lock().map_err(|_| ArkivError::Other("vault lock poisoned".into()))?.insert(h.id.clone(), Session { master });
    remember_vault(dir);
    Ok(info_from(dir, &h))
}

pub fn unlock_vault(dir: &Path, password: &str, keyfile: Option<&Path>) -> Result<VaultInfo, ArkivError> {
    unlock_vault_with_totp(dir, password, keyfile, None)
}

pub fn unlock_vault_with_totp(
    dir: &Path,
    password: &str,
    keyfile: Option<&Path>,
    totp_code: Option<&str>,
) -> Result<VaultInfo, ArkivError> {
    let mut h = read_header(dir)?;
    let scope = rate_scope(&h.id);
    crate::totp::check_rate_limit(&scope)?;

    let master = match unlock_header(&h, password, keyfile) {
        Ok(m) => m,
        Err(e) => {
            let wait = crate::totp::record_unlock_failure(&scope);
            if wait > 0 {
                return Err(ArkivError::Other(format!(
                    "{e} Too many failed attempts — try again in {wait}s."
                )));
            }
            return Err(e);
        }
    };

    if let Some(ref th) = h.totp {
        let code = totp_code.map(str::trim).unwrap_or("");
        if code.is_empty() {
            return Err(ArkivError::InvalidOperation(
                "This secure folder requires a 6-digit authenticator code (or a recovery code).".into(),
            ));
        }
        let mut state = open_vault_totp(&h, &master, th)?;
        if let Err(e) = state.verify_and_update(code, crate::totp::now_secs()) {
            let wait = crate::totp::record_unlock_failure(&scope);
            if wait > 0 {
                return Err(ArkivError::Other(format!(
                    "{e} Too many failed attempts — try again in {wait}s."
                )));
            }
            return Err(e);
        }
        // Persist replay protection & consumed recovery code; AAD stays unchanged (`|totp=1`).
        h.totp = Some(seal_vault_totp(&h, &master, &state)?);
        let _ = write_header(dir, &h);
    }

    crate::totp::record_unlock_success(&scope);
    sessions()
        .lock()
        .map_err(|_| ArkivError::Other("vault lock poisoned".into()))?
        .insert(h.id.clone(), Session { master });
    remember_vault(dir);
    Ok(info_from(dir, &h))
}

/// Begin setting up offline TOTP 2-step verification for an unlocked secure folder.
pub fn begin_vault_totp(dir: &Path) -> Result<crate::totp::TotpSetup, ArkivError> {
    let (h, _) = open_session(dir)?;
    Ok(crate::totp::begin_setup("Arkiv", &h.label))
}

/// Enable offline TOTP 2-step verification on a secure folder. Re-wraps the
/// master key so removing `"totp"` from the header breaks decryption.
pub fn enable_vault_totp(
    dir: &Path,
    password: &str,
    keyfile: Option<&Path>,
    secret_b32: &str,
    code: &str,
) -> Result<crate::totp::TotpRecoveryResult, ArkivError> {
    let mut h = read_header(dir)?;
    let master = unlock_header(&h, password, keyfile)?;

    let raw_secret = crate::totp::base32_decode(secret_b32)?;
    let step = crate::totp::verify_totp_at(
        &raw_secret,
        code,
        crate::totp::now_secs(),
        crate::totp::DEFAULT_DIGITS,
        crate::totp::DEFAULT_PERIOD,
        crate::totp::DEFAULT_SKEW,
        None,
    )
    .ok_or_else(|| {
        ArkivError::InvalidOperation(
            "That code did not match. Check the 6-digit code in your authenticator app.".into(),
        )
    })?;

    let (mut state, recovery_codes) = crate::totp::TotpSecretState::new_with_recovery(
        secret_b32.trim().to_ascii_uppercase(),
        crate::totp::DEFAULT_DIGITS,
        crate::totp::DEFAULT_PERIOD,
    );
    state.last_used_step = Some(step);

    // Re-wrap master key with the updated AAD (`|totp=1`) using the existing KDF salt.
    let salt = b64()
        .decode(&h.kdf.salt)
        .map_err(|_| corrupt("the salt is not readable"))?;
    let kek = key_encryption_key(password, if h.keyfile { keyfile } else { None }, h.params(), &salt)?;
    h.totp = Some(seal_vault_totp(&h, &master, &state)?);
    wrap(&mut h, &kek, &master)?;
    if *unwrap(&h, &kek)? != *master {
        return Err(ArkivError::Other("Key check failed while enabling 2-step verification.".into()));
    }
    write_header(dir, &h)?;
    Ok(crate::totp::TotpRecoveryResult { recovery_codes })
}

/// Disable offline TOTP 2-step verification on a secure folder.
pub fn disable_vault_totp(
    dir: &Path,
    password: &str,
    keyfile: Option<&Path>,
    code: &str,
) -> Result<(), ArkivError> {
    let mut h = read_header(dir)?;
    let master = unlock_header(&h, password, keyfile)?;
    let Some(ref th) = h.totp else { return Ok(()) };
    let mut state = open_vault_totp(&h, &master, th)?;
    state.verify_and_update(code, crate::totp::now_secs())?;

    let salt = b64()
        .decode(&h.kdf.salt)
        .map_err(|_| corrupt("the salt is not readable"))?;
    let kek = key_encryption_key(password, if h.keyfile { keyfile } else { None }, h.params(), &salt)?;
    h.totp = None;
    wrap(&mut h, &kek, &master)?;
    if *unwrap(&h, &kek)? != *master {
        return Err(ArkivError::Other("Key check failed while disabling 2-step verification.".into()));
    }
    write_header(dir, &h)
}

/// Regenerate single-use recovery codes for an unlocked secure folder with TOTP enabled.
pub fn regenerate_vault_recovery_codes(
    dir: &Path,
    code: &str,
) -> Result<crate::totp::TotpRecoveryResult, ArkivError> {
    let (mut h, master) = open_session(dir)?;
    let Some(ref th) = h.totp else {
        return Err(ArkivError::InvalidOperation(
            "2-step verification is not enabled on this secure folder.".into(),
        ));
    };
    let mut state = open_vault_totp(&h, &master, th)?;
    state.verify_and_update(code, crate::totp::now_secs())?;
    let recovery_codes = state.regenerate_recovery();
    h.totp = Some(seal_vault_totp(&h, &master, &state)?);
    write_header(dir, &h)?;
    Ok(crate::totp::TotpRecoveryResult { recovery_codes })
}

/// Re-wrap the master key under a new password and/or key file. Files are
/// not touched, so this is instant whatever the vault's size.
pub fn change_vault_password(
    dir: &Path,
    password: &str,
    keyfile: Option<&Path>,
    new_password: &str,
    new_keyfile: Option<&Path>,
    new_params: Option<KdfParams>,
) -> Result<(), ArkivError> {
    check_password(new_password, new_keyfile)?;
    let mut h = read_header(dir)?;
    let master = unlock_header(&h, password, keyfile)?;
    let params = new_params.unwrap_or_else(|| h.params());
    let salt: [u8; 32] = random();
    h.kdf = KdfHeader { alg: "argon2id".into(), m_kib: params.m_kib, t: params.t, p: params.p, salt: b64().encode(salt) };
    h.keyfile = new_keyfile.is_some();
    let kek = key_encryption_key(new_password, new_keyfile, params, &salt)?;
    wrap(&mut h, &kek, &master)?;
    if *unwrap(&h, &kek)? != *master {
        return Err(ArkivError::Other("Key check failed; the password was not changed.".into()));
    }
    write_header(dir, &h)
}

pub fn rename_vault(dir: &Path, label: &str) -> Result<VaultInfo, ArkivError> {
    let mut h = read_header(dir)?;
    if label.trim().is_empty() {
        return Err(ArkivError::InvalidOperation("Enter a name.".into()));
    }
    h.label = label.trim().into();
    write_header(dir, &h)?;
    Ok(info_from(dir, &h))
}

/// Write 64 random bytes to `path` for use as a key file.
pub fn generate_keyfile(path: &Path) -> Result<(), ArkivError> {
    if path.exists() {
        return Err(ArkivError::InvalidOperation("A file with that name already exists.".into()));
    }
    let mut f = OpenOptions::new().write(true).create_new(true).open(path)?;
    f.write_all(&random::<64>())?;
    f.sync_all()?;
    crate::totp::restrict_file_permissions(path);
    Ok(())
}

// ==================== Entry format ====================
//
// [magic 6][suite 1][salt 32]
// chunks: [len u32 LE][sealed chunk] … the last one carries the "last" flag
// trailer: [meta nonce 24][sealed metadata][meta len u32 LE]["AKVT"]
//
// Renaming or moving appends a new trailer; readers use the trailer at the
// end and stop reading content at the chunk flagged "last".

struct EntryKeys {
    content: Sealer,
    meta: Sealer,
    prefix: [u8; PREFIX_LEN],
}

fn entry_keys(suite: CipherSuite, master: &[u8; 32], salt: &[u8; 32]) -> EntryKeys {
    let root = file_root(master, salt);
    let mut prefix = [0u8; PREFIX_LEN];
    prefix[..6].copy_from_slice(FILE_MAGIC);
    prefix[6] = suite.byte();
    prefix[7..].copy_from_slice(salt);
    EntryKeys { content: Sealer::new(suite, &root, CTX_CONTENT), meta: Sealer::new(suite, &root, CTX_META), prefix }
}

fn write_trailer<W: Write>(w: &mut W, keys: &EntryKeys, meta: &EntryMeta) -> Result<(), ArkivError> {
    let json = Zeroizing::new(serde_json::to_vec(meta).map_err(|e| ArkivError::Other(e.to_string()))?);
    let nonce: [u8; 24] = random();
    let ct = keys.meta.seal(&nonce, &keys.prefix, &json)?;
    w.write_all(&nonce)?;
    w.write_all(&ct)?;
    w.write_all(&(ct.len() as u32).to_le_bytes())?;
    w.write_all(TRAILER_MAGIC)?;
    Ok(())
}

/// Encrypt `src` into `out`. Returns the metadata written (with the BLAKE3
/// of what was read, for verification).
fn encrypt_into(
    suite: CipherSuite,
    master: &[u8; 32],
    src: &Path,
    out: &Path,
    name: &str,
    folder: &str,
) -> Result<EntryMeta, ArkivError> {
    let md = fs::metadata(src)?;
    let modified = md.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0);
    let salt: [u8; 32] = random();
    let keys = entry_keys(suite, master, &salt);

    let mut input = BufReader::with_capacity(CHUNK, File::open(src)?);
    let mut w = BufWriter::with_capacity(CHUNK + 64, File::create(out)?);
    w.write_all(&keys.prefix)?;

    let mut hasher = blake3::Hasher::new();
    let mut size = 0u64;
    let mut cur = Zeroizing::new(vec![0u8; CHUNK]);
    let mut next = Zeroizing::new(vec![0u8; CHUNK]);
    let mut cur_len = read_full(&mut input, &mut cur)?;
    let mut index = 0u64;
    loop {
        let next_len = if cur_len == CHUNK { read_full(&mut input, &mut next)? } else { 0 };
        let last = next_len == 0;
        let pt = &cur[..cur_len];
        hasher.update(pt);
        size += cur_len as u64;
        let ct = keys.content.seal(&chunk_nonce(index, last), &keys.prefix, pt)?;
        w.write_all(&(ct.len() as u32).to_le_bytes())?;
        w.write_all(&ct)?;
        if last {
            break;
        }
        std::mem::swap(&mut cur, &mut next);
        cur_len = next_len;
        index += 1;
    }
    let meta = EntryMeta {
        name: name.into(),
        folder: folder.into(),
        size,
        modified,
        added: now(),
        blake3: hasher.finalize().to_hex().to_string(),
    };
    write_trailer(&mut w, &keys, &meta)?;
    let f = w.into_inner().map_err(|e| e.into_error())?;
    f.sync_all()?;
    Ok(meta)
}

fn read_full<R: Read>(r: &mut R, buf: &mut [u8]) -> io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match r.read(&mut buf[n..])? {
            0 => break,
            k => n += k,
        }
    }
    Ok(n)
}

fn read_prefix(f: &mut File) -> Result<(CipherSuite, [u8; 32], [u8; PREFIX_LEN]), ArkivError> {
    let mut prefix = [0u8; PREFIX_LEN];
    f.seek(SeekFrom::Start(0))?;
    f.read_exact(&mut prefix).map_err(|_| corrupt("an entry is truncated"))?;
    if &prefix[..6] != FILE_MAGIC {
        return Err(corrupt("an entry has the wrong format"));
    }
    let suite = CipherSuite::from_byte(prefix[6]).ok_or_else(|| corrupt("an entry uses an unknown cipher"))?;
    let salt: [u8; 32] = prefix[7..].try_into().unwrap();
    Ok((suite, salt, prefix))
}

fn read_meta(path: &Path, master: &[u8; 32]) -> Result<(EntryMeta, EntryKeys), ArkivError> {
    let mut f = File::open(path)?;
    let (suite, salt, _) = read_prefix(&mut f)?;
    let keys = entry_keys(suite, master, &salt);
    let len = f.metadata()?.len();
    if len < (PREFIX_LEN + 8 + 24) as u64 {
        return Err(corrupt("an entry is truncated"));
    }
    let mut tail = [0u8; 8];
    f.seek(SeekFrom::End(-8))?;
    f.read_exact(&mut tail)?;
    if &tail[4..] != TRAILER_MAGIC {
        return Err(corrupt("an entry is truncated"));
    }
    let meta_len = u32::from_le_bytes(tail[..4].try_into().unwrap());
    if meta_len > MAX_META || (meta_len as u64 + 32 + PREFIX_LEN as u64) > len {
        return Err(corrupt("an entry's details are damaged"));
    }
    f.seek(SeekFrom::End(-(8 + 24 + meta_len as i64)))?;
    let mut nonce = [0u8; 24];
    f.read_exact(&mut nonce)?;
    let mut ct = vec![0u8; meta_len as usize];
    f.read_exact(&mut ct)?;
    let json = keys.meta.open(&nonce, &keys.prefix, &ct).ok_or_else(|| corrupt("an entry's details fail authentication"))?;
    let meta: EntryMeta = serde_json::from_slice(&json).map_err(|_| corrupt("an entry's details are damaged"))?;
    Ok((meta, keys))
}

/// Decrypt the content of an entry into `w`, up to `limit` bytes when set.
/// Every chunk is authenticated before it is written out.
fn decrypt_into<W: Write>(path: &Path, master: &[u8; 32], w: &mut W, limit: Option<u64>) -> Result<EntryMeta, ArkivError> {
    let (meta, keys) = read_meta(path, master)?;
    let mut f = BufReader::with_capacity(CHUNK + 64, File::open(path)?);
    f.seek(SeekFrom::Start(PREFIX_LEN as u64))?;
    let mut hasher = blake3::Hasher::new();
    let mut written = 0u64;
    let mut index = 0u64;
    let mut buf = Zeroizing::new(vec![0u8; CHUNK + MAX_OVERHEAD]);
    loop {
        let mut lb = [0u8; 4];
        f.read_exact(&mut lb).map_err(|_| corrupt("an entry is truncated"))?;
        let n = u32::from_le_bytes(lb) as usize;
        if n > CHUNK + MAX_OVERHEAD || n < 16 {
            return Err(corrupt("an entry has a damaged chunk"));
        }
        f.read_exact(&mut buf[..n]).map_err(|_| corrupt("an entry is truncated"))?;
        // Try "more follows" first; only the final chunk opens as "last".
        let (pt, last) = match keys.content.open(&chunk_nonce(index, false), &keys.prefix, &buf[..n]) {
            Some(pt) => (pt, false),
            None => match keys.content.open(&chunk_nonce(index, true), &keys.prefix, &buf[..n]) {
                Some(pt) => (pt, true),
                None => return Err(corrupt(&format!("\"{}\" fails authentication (changed or damaged)", meta.name))),
            },
        };
        hasher.update(&pt);
        if let Some(lim) = limit {
            let room = lim.saturating_sub(written) as usize;
            let take = room.min(pt.len());
            w.write_all(&pt[..take])?;
            written += take as u64;
            if written >= lim {
                return Ok(meta);
            }
        } else {
            w.write_all(&pt)?;
            written += pt.len() as u64;
        }
        if last {
            break;
        }
        index += 1;
    }
    if written != meta.size
        || !crate::totp::ct_eq(hasher.finalize().to_hex().as_bytes(), meta.blake3.as_bytes())
    {
        return Err(corrupt(&format!("\"{}\" does not match its recorded checksum", meta.name)));
    }
    Ok(meta)
}

fn entry_from(id: &str, m: &EntryMeta) -> VaultEntry {
    VaultEntry {
        id: id.into(),
        name: m.name.clone(),
        folder: m.folder.clone(),
        size: m.size,
        modified: m.modified,
        added: m.added,
    }
}

fn entry_ids(dir: &Path) -> Result<Vec<String>, ArkivError> {
    let mut ids = Vec::new();
    let rd = match fs::read_dir(data_dir(dir)) {
        Ok(rd) => rd,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(ids),
        Err(e) => return Err(e.into()),
    };
    for e in rd.filter_map(|e| e.ok()) {
        let p = e.path();
        if p.file_name().and_then(|n| n.to_str()) == Some(AUTH_ACCOUNTS_FILE) {
            continue;
        }
        if p.extension().is_some_and(|x| x == ENTRY_EXT) {
            if let Some(stem) = p.file_stem() {
                ids.push(stem.to_string_lossy().into_owned());
            }
        }
    }
    ids.sort();
    Ok(ids)
}

// ==================== Encrypted offline TOTP Authenticator ====================

fn auth_accounts_path(dir: &Path) -> PathBuf {
    data_dir(dir).join(AUTH_ACCOUNTS_FILE)
}

fn read_auth_accounts(
    dir: &Path,
    h: &VaultHeader,
    master: &[u8; 32],
) -> Result<Vec<crate::totp::VaultTotpAccount>, ArkivError> {
    let p = auth_accounts_path(dir);
    if !p.is_file() {
        return Ok(Vec::new());
    }
    let blob = fs::read(&p)?;
    if blob.len() < 24 {
        return Err(corrupt("the authenticator store is truncated"));
    }
    let nonce: [u8; 24] = blob[..24].try_into().unwrap();
    let pt = Sealer::new(h.suite, master, CTX_VAULT_AUTH)
        .open(&nonce, h.id.as_bytes(), &blob[24..])
        .ok_or_else(|| corrupt("the authenticator store failed authentication"))?;
    serde_json::from_slice(&pt).map_err(|_| corrupt("the authenticator store is damaged"))
}

fn write_auth_accounts(
    dir: &Path,
    h: &VaultHeader,
    master: &[u8; 32],
    accounts: &[crate::totp::VaultTotpAccount],
) -> Result<(), ArkivError> {
    let json = Zeroizing::new(serde_json::to_vec(accounts).map_err(|e| ArkivError::Other(e.to_string()))?);
    let nonce: [u8; 24] = random();
    let ct = Sealer::new(h.suite, master, CTX_VAULT_AUTH).seal(&nonce, h.id.as_bytes(), &json)?;
    let mut blob = Vec::with_capacity(24 + ct.len());
    blob.extend_from_slice(&nonce);
    blob.extend_from_slice(&ct);
    write_atomic(&auth_accounts_path(dir), &blob)
}

/// List all offline TOTP authenticator accounts stored encrypted inside an unlocked secure folder.
pub fn list_vault_totp_accounts(dir: &Path) -> Result<Vec<crate::totp::VaultTotpAccount>, ArkivError> {
    let (h, master) = open_session(dir)?;
    read_auth_accounts(dir, &h, &master)
}

/// Add an offline TOTP authenticator account (manual secret or parsed URI) to an unlocked secure folder.
pub fn add_vault_totp_account(
    dir: &Path,
    issuer: &str,
    account: &str,
    secret: &str,
    digits: u32,
    period: u64,
) -> Result<crate::totp::VaultTotpAccount, ArkivError> {
    let (h, master) = open_session(dir)?;
    let clean_secret = secret
        .chars()
        .filter(|c| !c.is_ascii_whitespace() && *c != '-' && *c != '=')
        .map(|c| c.to_ascii_uppercase())
        .collect::<String>();
    // Validate Base32 before saving.
    let _ = crate::totp::base32_decode(&clean_secret)?;
    let issuer = issuer.trim();
    let account = account.trim();
    if issuer.is_empty() && account.is_empty() {
        return Err(ArkivError::InvalidOperation("Enter a service name or account label.".into()));
    }
    let mut list = read_auth_accounts(dir, &h, &master)?;
    let item = crate::totp::VaultTotpAccount {
        id: hex::encode(random::<12>()),
        issuer: if issuer.is_empty() { "Account".into() } else { issuer.into() },
        account: account.into(),
        secret: clean_secret,
        digits: if digits == 8 { 8 } else { 6 },
        period: period.clamp(15, 120),
        added: now(),
    };
    list.push(item.clone());
    list.sort_by_cached_key(|a| (a.issuer.to_lowercase(), a.account.to_lowercase()));
    write_auth_accounts(dir, &h, &master, &list)?;
    Ok(item)
}

/// Import an `otpauth://totp/...` URI into an unlocked secure folder's authenticator.
pub fn import_vault_totp_uri(dir: &Path, uri: &str) -> Result<crate::totp::VaultTotpAccount, ArkivError> {
    let parsed = crate::totp::parse_otpauth_uri(uri)?;
    add_vault_totp_account(
        dir,
        &parsed.issuer,
        &parsed.account,
        &parsed.secret,
        parsed.digits,
        parsed.period,
    )
}

/// Delete an offline TOTP authenticator account from an unlocked secure folder.
pub fn delete_vault_totp_account(dir: &Path, id: &str) -> Result<bool, ArkivError> {
    let (h, master) = open_session(dir)?;
    let mut list = read_auth_accounts(dir, &h, &master)?;
    let before = list.len();
    list.retain(|a| a.id != id);
    let removed = list.len() != before;
    if removed {
        write_auth_accounts(dir, &h, &master, &list)?;
    }
    Ok(removed)
}

// ==================== Entry operations ====================

fn worker_count(items: usize) -> usize {
    if items < 16 {
        return 1;
    }
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2)
        .clamp(1, 8)
        .min(items)
}

/// List every file in an unlocked secure folder (decrypts only the small
/// metadata block of each, in parallel for larger vaults). Damaged entries are
/// listed by id with an empty name so they can be found and removed.
pub fn list_vault(dir: &Path) -> Result<Vec<VaultEntry>, ArkivError> {
    let (_, master) = open_session(dir)?;
    let ids = entry_ids(dir)?;
    let workers = worker_count(ids.len());
    let mut out = if workers <= 1 {
        let mut v = Vec::with_capacity(ids.len());
        for id in ids {
            let p = entry_path(dir, &id)?;
            match read_meta(&p, &master) {
                Ok((m, _)) => v.push(entry_from(&id, &m)),
                Err(_) => v.push(VaultEntry {
                    id,
                    name: String::new(),
                    folder: String::new(),
                    size: fs::metadata(&p).map(|m| m.len()).unwrap_or(0),
                    modified: 0,
                    added: 0,
                }),
            }
        }
        v
    } else {
        let chunk_size = ids.len().div_ceil(workers);
        let master_ref: &[u8; 32] = &master;
        let parts: Result<Vec<Vec<VaultEntry>>, ArkivError> = std::thread::scope(|s| {
            let handles: Vec<_> = ids
                .chunks(chunk_size)
                .map(|chunk| {
                    s.spawn(move || -> Result<Vec<VaultEntry>, ArkivError> {
                        let mut local = Vec::with_capacity(chunk.len());
                        for id in chunk {
                            let p = entry_path(dir, id)?;
                            match read_meta(&p, master_ref) {
                                Ok((m, _)) => local.push(entry_from(id, &m)),
                                Err(_) => local.push(VaultEntry {
                                    id: id.clone(),
                                    name: String::new(),
                                    folder: String::new(),
                                    size: fs::metadata(&p).map(|m| m.len()).unwrap_or(0),
                                    modified: 0,
                                    added: 0,
                                }),
                            }
                        }
                        Ok(local)
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|h| h.join().map_err(|_| ArkivError::Other("vault list worker panicked".into()))?)
                .collect()
        });
        let mut combined = Vec::with_capacity(ids.len());
        for part in parts? {
            combined.extend(part);
        }
        combined
    };
    out.sort_by_cached_key(|e| (e.folder.clone(), e.name.to_lowercase()));
    Ok(out)
}

/// Shred the original (overwrite, rename, delete). On SSDs and USB flash
/// drives wear levelling may keep old copies in spare blocks; see `shred`.
fn remove_original(p: &Path) -> io::Result<()> {
    crate::shred::shred_file(p, crate::shred::ShredMethod::Quick).map(|_| ())
}

/// Encrypt files (and folders, recursively) into the secure folder under
/// `folder`. Each file is read back and checked before its original is
/// removed (when `remove_originals` is set). `progress(done, total, name)`.
pub fn add_to_vault(
    dir: &Path,
    sources: &[PathBuf],
    folder: &str,
    remove_originals: bool,
    progress: &mut dyn FnMut(usize, usize, &str),
) -> Result<AddReport, ArkivError> {
    let (h, master) = open_session(dir)?;
    let base = clean_folder(folder)?;
    let vault_key = crate::walk::path_key(&crate::walk::canonical(dir));

    // (source file, folder inside the vault)
    let mut jobs: Vec<(PathBuf, String)> = Vec::new();
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut report = AddReport::default();
    for src in sources {
        let key = crate::walk::path_key(&crate::walk::canonical(src));
        if crate::walk::is_within(&key, &vault_key) || crate::walk::is_within(&vault_key, &key) {
            report.failed.push((src.display().to_string(), "It is inside (or contains) the secure folder.".into()));
            continue;
        }
        if src.is_dir() {
            let top = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            for e in walkdir::WalkDir::new(src).follow_links(false).into_iter().filter_map(|e| e.ok()) {
                if e.file_type().is_dir() {
                    dirs.push(e.path().to_path_buf());
                    continue;
                }
                if !e.file_type().is_file() {
                    continue;
                }
                let rel_parent = e.path().parent().and_then(|p| p.strip_prefix(src).ok()).map(|p| p.to_string_lossy().replace('\\', "/")).unwrap_or_default();
                let f = [base.as_str(), top.as_str(), rel_parent.as_str()].iter().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join("/");
                jobs.push((e.path().to_path_buf(), clean_folder(&f)?));
            }
        } else if src.is_file() {
            jobs.push((src.clone(), base.clone()));
        } else {
            report.failed.push((src.display().to_string(), "Not found.".into()));
        }
    }

    let total = jobs.len();
    for (i, (src, f)) in jobs.iter().enumerate() {
        let name = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        progress(i, total, &name);
        let id = hex::encode(random::<16>());
        let out = entry_path(dir, &id)?;
        let part = out.with_extension("part");
        let result = (|| -> Result<EntryMeta, ArkivError> {
            let meta = encrypt_into(h.suite, &master, src, &part, &name, f)?;
            // Read it back before trusting it with the only copy.
            decrypt_into(&part, &master, &mut io::sink(), None)?;
            fs::rename(&part, &out)?;
            Ok(meta)
        })();
        match result {
            Ok(meta) => {
                if remove_originals {
                    match remove_original(src) {
                        Ok(()) => report.originals_removed += 1,
                        Err(e) => report.failed.push((src.display().to_string(), format!("Encrypted, but the original could not be removed: {e}"))),
                    }
                }
                report.added.push(entry_from(&id, &meta));
            }
            Err(e) => {
                let _ = fs::remove_file(&part);
                report.failed.push((src.display().to_string(), e.to_string()));
            }
        }
    }
    progress(total, total, "");
    if remove_originals {
        // Remove folders that are now empty, deepest first.
        dirs.sort_by_key(|d| std::cmp::Reverse(d.components().count()));
        for d in dirs {
            let _ = fs::remove_dir(&d);
        }
    }
    Ok(report)
}

fn unique_target(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| name.into());
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (2..)
        .map(|n| dir.join(format!("{stem} ({n}){ext}")))
        .find(|c| !c.exists())
        .expect("unbounded")
}

/// Decrypt entries into `dest`. Existing files are never overwritten (a
/// " (2)" suffix is added). With `keep_folders` the vault's folders are
/// recreated under `dest`. Returns the written paths.
pub fn export_from_vault(dir: &Path, ids: &[String], dest: &Path, keep_folders: bool) -> Result<Vec<String>, ArkivError> {
    let (_, master) = open_session(dir)?;
    let mut written = Vec::new();
    for id in ids {
        let src = entry_path(dir, id)?;
        let (meta, _) = read_meta(&src, &master)?;
        let name = clean_name(&meta.name)?;
        let target_dir = if keep_folders && !meta.folder.is_empty() {
            dest.join(clean_folder(&meta.folder)?.replace('/', std::path::MAIN_SEPARATOR_STR))
        } else {
            dest.to_path_buf()
        };
        fs::create_dir_all(&target_dir)?;
        let target = unique_target(&target_dir, &name);
        let part = target_dir.join(format!(".{name}.arkiv-part"));
        let result = (|| -> Result<(), ArkivError> {
            let f = File::create(&part)?;
            let mut w = BufWriter::with_capacity(CHUNK, f);
            decrypt_into(&src, &master, &mut w, None)?;
            let f = w.into_inner().map_err(|e| e.into_error())?;
            if meta.modified > 0 {
                let _ = f.set_modified(UNIX_EPOCH + std::time::Duration::from_secs(meta.modified as u64));
            }
            f.sync_all()?;
            drop(f);
            fs::rename(&part, &target)?;
            Ok(())
        })();
        if let Err(e) = result {
            let _ = fs::remove_file(&part);
            return Err(e);
        }
        written.push(target.to_string_lossy().into_owned());
    }
    Ok(written)
}

/// Decrypt the first `max_bytes` of an entry into memory, for a preview.
pub fn read_vault_entry(dir: &Path, id: &str, max_bytes: u64) -> Result<(VaultEntry, Zeroizing<Vec<u8>>), ArkivError> {
    let (_, master) = open_session(dir)?;
    let mut buf = Zeroizing::new(Vec::new());
    let meta = decrypt_into(&entry_path(dir, id)?, &master, &mut *buf, Some(max_bytes))?;
    Ok((entry_from(id, &meta), buf))
}

pub fn delete_from_vault(dir: &Path, ids: &[String]) -> Result<usize, ArkivError> {
    open_session(dir)?;
    let mut n = 0;
    for id in ids {
        let p = entry_path(dir, id)?;
        match fs::remove_file(&p) {
            Ok(()) => n += 1,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(n)
}

/// Change an entry's name and/or folder (only its encrypted details are
/// rewritten; the content is untouched).
fn update_meta(dir: &Path, id: &str, f: impl FnOnce(&mut EntryMeta) -> Result<(), ArkivError>) -> Result<VaultEntry, ArkivError> {
    let (_, master) = open_session(dir)?;
    let p = entry_path(dir, id)?;
    let (mut meta, keys) = read_meta(&p, &master)?;
    f(&mut meta)?;
    let mut file = OpenOptions::new().append(true).open(&p)?;
    let mut buf = Vec::new();
    write_trailer(&mut buf, &keys, &meta)?;
    file.write_all(&buf)?;
    file.sync_all()?;
    Ok(entry_from(id, &meta))
}

pub fn rename_in_vault(dir: &Path, id: &str, name: &str) -> Result<VaultEntry, ArkivError> {
    let name = clean_name(name)?;
    update_meta(dir, id, |m| {
        m.name = name;
        Ok(())
    })
}

pub fn move_in_vault(dir: &Path, ids: &[String], folder: &str) -> Result<Vec<VaultEntry>, ArkivError> {
    let folder = clean_folder(folder)?;
    ids.iter()
        .map(|id| {
            let f = folder.clone();
            update_meta(dir, id, move |m| {
                m.folder = f;
                Ok(())
            })
        })
        .collect()
}

/// Decrypt and authenticate every entry without writing anything out (parallel
/// across CPU cores for multi-entry vaults).
pub fn check_vault(dir: &Path) -> Result<VaultCheck, ArkivError> {
    let (_, master) = open_session(dir)?;
    let ids = entry_ids(dir)?;
    let mut report = VaultCheck { checked: ids.len(), damaged: Vec::new() };
    if ids.is_empty() {
        return Ok(report);
    }
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2)
        .clamp(1, 8)
        .min(ids.len());
    if workers <= 1 {
        for id in &ids {
            let p = entry_path(dir, id)?;
            if let Err(e) = decrypt_into(&p, &master, &mut io::sink(), None) {
                let name = read_meta(&p, &master).map(|(m, _)| m.name).unwrap_or_else(|_| id.clone());
                report.damaged.push(format!("{name}: {e}"));
            }
        }
    } else {
        let chunk_size = ids.len().div_ceil(workers);
        let master_ref: &[u8; 32] = &master;
        let parts: Result<Vec<Vec<String>>, ArkivError> = std::thread::scope(|s| {
            let handles: Vec<_> = ids
                .chunks(chunk_size)
                .map(|chunk| {
                    s.spawn(move || -> Result<Vec<String>, ArkivError> {
                        let mut bad = Vec::new();
                        for id in chunk {
                            let p = entry_path(dir, id)?;
                            if let Err(e) = decrypt_into(&p, master_ref, &mut io::sink(), None) {
                                let name = read_meta(&p, master_ref)
                                    .map(|(m, _)| m.name)
                                    .unwrap_or_else(|_| id.clone());
                                bad.push(format!("{name}: {e}"));
                            }
                        }
                        Ok(bad)
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|h| h.join().map_err(|_| ArkivError::Other("vault check worker panicked".into()))?)
                .collect()
        });
        for bad in parts? {
            report.damaged.extend(bad);
        }
    }
    Ok(report)
}

// ==================== Remembered vaults ====================
//
// Kept in the data folder. A vault inside the app's own folder is stored
// relative to it, so it is found again when a USB stick gets a new letter.

const APP_PREFIX: &str = "@app/";

fn list_file() -> PathBuf {
    crate::config::determine_data_dir().join("vaults.json")
}

fn to_stored(dir: &Path) -> String {
    let home = crate::config::get_app_home_dir();
    let canon = crate::walk::canonical(dir);
    let home_c = crate::walk::canonical(&home);
    match canon.strip_prefix(&home_c) {
        Ok(rel) if !rel.as_os_str().is_empty() => format!("{APP_PREFIX}{}", rel.to_string_lossy().replace('\\', "/")),
        _ => canon.to_string_lossy().into_owned(),
    }
}

fn from_stored(s: &str) -> PathBuf {
    match s.strip_prefix(APP_PREFIX) {
        Some(rel) => crate::config::get_app_home_dir().join(rel),
        None => PathBuf::from(s),
    }
}

fn read_list() -> Vec<String> {
    fs::read(list_file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write_list(list: &[String]) {
    let p = list_file();
    if let Some(parent) = p.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(b) = serde_json::to_vec_pretty(list) {
        let _ = write_atomic(&p, &b);
    }
}

pub fn remember_vault(dir: &Path) {
    if cfg!(test) {
        return;
    }
    let s = to_stored(dir);
    let mut list = read_list();
    if !list.contains(&s) {
        list.push(s);
        write_list(&list);
    }
}

/// Take a secure folder off the list (its files stay where they are).
pub fn forget_vault(dir: &Path) {
    let target = crate::walk::path_key(&crate::walk::canonical(dir));
    let list: Vec<String> = read_list()
        .into_iter()
        .filter(|s| crate::walk::path_key(&crate::walk::canonical(&from_stored(s))) != target)
        .collect();
    write_list(&list);
    let _ = lock_vault(dir);
}

/// Every remembered secure folder, including ones on drives that are not
/// connected right now (`available: false`).
pub fn known_vaults() -> Vec<VaultInfo> {
    read_list()
        .into_iter()
        .map(|s| {
            let dir = from_stored(&s);
            vault_info(&dir).unwrap_or_else(|_| VaultInfo {
                path: dir.to_string_lossy().into_owned(),
                id: String::new(),
                label: dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(s.clone()),
                suite: String::new(),
                suite_label: String::new(),
                kdf_memory_mib: 0,
                kdf_passes: 0,
                uses_keyfile: false,
                uses_totp: false,
                recovery_codes_remaining: 0,
                lockout_remaining_secs: 0,
                unlocked: false,
                entries: 0,
                created: 0,
                available: false,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const FAST: KdfParams = KdfParams { m_kib: 64, t: 1, p: 1 };

    fn make(dir: &Path, suite: CipherSuite) -> VaultInfo {
        let info = create_vault(dir, "Test", "correct horse battery", None, suite, FAST).unwrap();
        assert!(info.unlocked);
        info
    }

    fn noop() -> impl FnMut(usize, usize, &str) {
        |_, _, _| {}
    }

    #[test]
    fn round_trip_both_suites_and_many_sizes() {
        for suite in [CipherSuite::XChaCha20Poly1305, CipherSuite::Cascade] {
            let t = tempdir().unwrap();
            let v = t.path().join("vault");
            make(&v, suite);
            let src = t.path().join("src");
            fs::create_dir_all(&src).unwrap();
            let sizes = [0usize, 1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK + 17];
            let mut paths = Vec::new();
            for (i, n) in sizes.iter().enumerate() {
                let data: Vec<u8> = (0..*n).map(|k| (k * 31 + i) as u8).collect();
                let p = src.join(format!("f{i}.bin"));
                fs::write(&p, &data).unwrap();
                paths.push(p);
            }
            let r = add_to_vault(&v, &paths, "", false, &mut noop()).unwrap();
            assert_eq!(r.added.len(), sizes.len(), "{:?}", r.failed);
            // Names never appear in the stored files.
            for e in fs::read_dir(data_dir(&v)).unwrap() {
                let b = fs::read(e.unwrap().path()).unwrap();
                assert!(!b.windows(6).any(|w| w == b"f1.bin"));
            }
            let out = t.path().join("out");
            let ids: Vec<String> = r.added.iter().map(|e| e.id.clone()).collect();
            export_from_vault(&v, &ids, &out, false).unwrap();
            for p in &paths {
                assert_eq!(fs::read(p).unwrap(), fs::read(out.join(p.file_name().unwrap())).unwrap());
            }
            assert!(check_vault(&v).unwrap().damaged.is_empty());
        }
    }

    #[test]
    fn wrong_password_and_lock() {
        let t = tempdir().unwrap();
        let v = t.path().join("vault");
        make(&v, CipherSuite::XChaCha20Poly1305);
        lock_vault(&v).unwrap();
        assert!(list_vault(&v).unwrap_err().to_string().contains("locked"));
        assert!(unlock_vault(&v, "wrong password!", None).unwrap_err().to_string().contains("Wrong password"));
        unlock_vault(&v, "correct horse battery", None).unwrap();
        assert!(list_vault(&v).unwrap().is_empty());
    }

    #[test]
    fn keyfile_is_required_and_password_change_keeps_files() {
        let t = tempdir().unwrap();
        let v = t.path().join("vault");
        let kf = t.path().join("key.bin");
        generate_keyfile(&kf).unwrap();
        create_vault(&v, "", "short", Some(&kf), CipherSuite::Cascade, FAST).unwrap();
        let f = t.path().join("a.txt");
        fs::write(&f, b"secret").unwrap();
        add_to_vault(&v, &[f.clone()], "docs", false, &mut noop()).unwrap();
        lock_vault(&v).unwrap();
        assert!(unlock_vault(&v, "short", None).is_err());
        let other = t.path().join("other.bin");
        generate_keyfile(&other).unwrap();
        assert!(unlock_vault(&v, "short", Some(&other)).is_err());
        unlock_vault(&v, "short", Some(&kf)).unwrap();

        change_vault_password(&v, "short", Some(&kf), "a much longer password", None, None).unwrap();
        lock_vault(&v).unwrap();
        assert!(unlock_vault(&v, "short", Some(&kf)).is_err());
        unlock_vault(&v, "a much longer password", None).unwrap();
        let list = list_vault(&v).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].folder, "docs");
        let (_, bytes) = read_vault_entry(&v, &list[0].id, 1024).unwrap();
        assert_eq!(&bytes[..], b"secret");
    }

    #[test]
    fn short_password_without_keyfile_is_refused() {
        let t = tempdir().unwrap();
        assert!(create_vault(&t.path().join("v"), "", "short", None, CipherSuite::XChaCha20Poly1305, FAST).is_err());
    }

    #[test]
    fn tampering_is_detected() {
        let t = tempdir().unwrap();
        let v = t.path().join("vault");
        make(&v, CipherSuite::XChaCha20Poly1305);
        let f = t.path().join("big.bin");
        fs::write(&f, vec![7u8; 2 * CHUNK + 5]).unwrap();
        let r = add_to_vault(&v, &[f], "", false, &mut noop()).unwrap();
        let p = entry_path(&v, &r.added[0].id).unwrap();
        let mut bytes = fs::read(&p).unwrap();
        bytes[PREFIX_LEN + 4 + 100] ^= 1;
        fs::write(&p, &bytes).unwrap();
        let out = t.path().join("out");
        assert!(export_from_vault(&v, &[r.added[0].id.clone()], &out, false).is_err());
        // No partial plaintext is left behind.
        assert_eq!(fs::read_dir(&out).unwrap().count(), 0);
        assert_eq!(check_vault(&v).unwrap().damaged.len(), 1);
    }

    #[test]
    fn dropping_the_last_chunk_is_detected() {
        let t = tempdir().unwrap();
        let v = t.path().join("vault");
        make(&v, CipherSuite::XChaCha20Poly1305);
        let f = t.path().join("big.bin");
        fs::write(&f, vec![1u8; 2 * CHUNK]).unwrap();
        let r = add_to_vault(&v, &[f], "", false, &mut noop()).unwrap();
        let p = entry_path(&v, &r.added[0].id).unwrap();
        let bytes = fs::read(&p).unwrap();
        // Keep prefix + first chunk + the original trailer.
        let first = PREFIX_LEN + 4 + u32::from_le_bytes(bytes[PREFIX_LEN..PREFIX_LEN + 4].try_into().unwrap()) as usize;
        let meta_len = u32::from_le_bytes(bytes[bytes.len() - 8..bytes.len() - 4].try_into().unwrap()) as usize;
        let trailer = &bytes[bytes.len() - (8 + 24 + meta_len)..];
        let mut cut = bytes[..first].to_vec();
        cut.extend_from_slice(trailer);
        fs::write(&p, &cut).unwrap();
        assert_eq!(check_vault(&v).unwrap().damaged.len(), 1);
    }

    #[test]
    fn header_cannot_be_weakened() {
        let t = tempdir().unwrap();
        let v = t.path().join("vault");
        make(&v, CipherSuite::Cascade);
        lock_vault(&v).unwrap();
        let mut h = read_header(&v).unwrap();
        h.suite = CipherSuite::XChaCha20Poly1305;
        write_header(&v, &h).unwrap();
        assert!(unlock_vault(&v, "correct horse battery", None).is_err());
    }

    #[test]
    fn header_backup_restores_a_lost_header() {
        let t = tempdir().unwrap();
        let v = t.path().join("vault");
        make(&v, CipherSuite::XChaCha20Poly1305);
        lock_vault(&v).unwrap();
        fs::remove_file(v.join(VAULT_HEADER)).unwrap();
        unlock_vault(&v, "correct horse battery", None).unwrap();
        assert!(v.join(VAULT_HEADER).is_file());
    }

    #[test]
    fn folders_rename_move_delete_and_remove_originals() {
        let t = tempdir().unwrap();
        let v = t.path().join("vault");
        make(&v, CipherSuite::XChaCha20Poly1305);
        let src = t.path().join("Photos");
        fs::create_dir_all(src.join("2024")).unwrap();
        fs::write(src.join("a.jpg"), b"a").unwrap();
        fs::write(src.join("2024").join("b.jpg"), b"b").unwrap();
        let r = add_to_vault(&v, &[src.clone()], "Private", true, &mut noop()).unwrap();
        assert_eq!(r.added.len(), 2, "{:?}", r.failed);
        assert_eq!(r.originals_removed, 2);
        assert!(!src.exists(), "emptied source folders are removed");
        let mut folders: Vec<String> = list_vault(&v).unwrap().into_iter().map(|e| e.folder).collect();
        folders.sort();
        assert_eq!(folders, vec!["Private/Photos", "Private/Photos/2024"]);

        let id = r.added[0].id.clone();
        rename_in_vault(&v, &id, "renamed.jpg").unwrap();
        move_in_vault(&v, &[id.clone()], "Elsewhere").unwrap();
        let e = list_vault(&v).unwrap().into_iter().find(|e| e.id == id).unwrap();
        assert_eq!((e.name.as_str(), e.folder.as_str()), ("renamed.jpg", "Elsewhere"));
        // Content still verifies after appending new details.
        assert!(check_vault(&v).unwrap().damaged.is_empty());
        let out = t.path().join("out");
        export_from_vault(&v, &[id.clone()], &out, true).unwrap();
        assert!(out.join("Elsewhere").join("renamed.jpg").is_file());
        // Exporting again never overwrites.
        export_from_vault(&v, &[id.clone()], &out, true).unwrap();
        assert!(out.join("Elsewhere").join("renamed (2).jpg").is_file());

        assert_eq!(delete_from_vault(&v, &[id]).unwrap(), 1);
        assert_eq!(list_vault(&v).unwrap().len(), 1);
        assert!(rename_in_vault(&v, &r.added[1].id, "../x").is_err());
        assert!(move_in_vault(&v, &[r.added[1].id.clone()], "a/../../b").is_err());
    }

    #[test]
    fn cannot_add_the_vault_into_itself_or_create_over_files() {
        let t = tempdir().unwrap();
        let v = t.path().join("vault");
        make(&v, CipherSuite::XChaCha20Poly1305);
        let r = add_to_vault(&v, &[t.path().to_path_buf()], "", false, &mut noop()).unwrap();
        assert!(r.added.is_empty() && r.failed.len() == 1);
        let busy = t.path().join("busy");
        fs::create_dir_all(&busy).unwrap();
        fs::write(busy.join("x"), b"x").unwrap();
        assert!(create_vault(&busy, "", "correct horse battery", None, CipherSuite::XChaCha20Poly1305, FAST).is_err());
    }

    #[test]
    fn tampered_kdf_settings_are_rejected_before_allocating() {
        let t = tempdir().unwrap();
        let v = t.path().join("vault");
        make(&v, CipherSuite::XChaCha20Poly1305);
        lock_vault(&v).unwrap();
        let mut h = read_header(&v).unwrap();
        h.kdf.m_kib = u32::MAX;
        write_header(&v, &h).unwrap();
        assert!(unlock_vault(&v, "correct horse battery", None).unwrap_err().to_string().contains("damaged"));
    }

    #[test]
    fn vault_totp_2fa_aad_binding_recovery_and_authenticator() {
        crate::totp::reset_rate_limiter_for_tests();
        let t = tempdir().unwrap();
        let v = t.path().join("vault");
        make(&v, CipherSuite::XChaCha20Poly1305);

        let setup = begin_vault_totp(&v).unwrap();
        let secret_bytes = crate::totp::base32_decode(&setup.secret).unwrap();
        let code = crate::totp::generate_totp(&secret_bytes, crate::totp::now_secs(), 6, 30);
        let res = enable_vault_totp(&v, "correct horse battery", None, &setup.secret, &code).unwrap();
        assert_eq!(res.recovery_codes.len(), crate::totp::RECOVERY_CODE_COUNT);
        assert!(vault_info(&v).unwrap().uses_totp);

        // Locking requires a code (and rejects missing or wrong codes).
        lock_vault(&v).unwrap();
        assert!(unlock_vault(&v, "correct horse battery", None).is_err());
        assert!(unlock_vault_with_totp(&v, "correct horse battery", None, Some("000000")).is_err());

        // Stripping the `totp` block from arkiv-vault.json breaks AAD authentication!
        let orig_header = fs::read(v.join(VAULT_HEADER)).unwrap();
        let mut tampered = read_header(&v).unwrap();
        tampered.totp = None;
        write_header(&v, &tampered).unwrap();
        assert!(unlock_vault(&v, "correct horse battery", None).is_err());
        // Restore valid header and backup.
        fs::write(v.join(VAULT_HEADER), &orig_header).unwrap();
        fs::write(data_dir(&v).join(HEADER_BACKUP), &orig_header).unwrap();

        // Recovery code unlocks once and decrements remaining count.
        let info = unlock_vault_with_totp(&v, "correct horse battery", None, Some(&res.recovery_codes[0])).unwrap();
        assert!(info.unlocked);
        assert_eq!(info.recovery_codes_remaining, crate::totp::RECOVERY_CODE_COUNT - 1);

        // Built-in encrypted offline TOTP Authenticator inside the vault.
        let acc = import_vault_totp_uri(&v, "otpauth://totp/GitHub:alice?secret=JBSWY3DPEHPK3PXP&issuer=GitHub").unwrap();
        assert_eq!(acc.issuer, "GitHub");
        assert_eq!(acc.account, "alice");
        assert_eq!(list_vault_totp_accounts(&v).unwrap().len(), 1);
        // Authenticator file is NOT counted as a regular file entry.
        assert_eq!(list_vault(&v).unwrap().len(), 0);
        assert!(delete_vault_totp_account(&v, &acc.id).unwrap());
        assert!(list_vault_totp_accounts(&v).unwrap().is_empty());

        // Disable TOTP using another recovery code.
        disable_vault_totp(&v, "correct horse battery", None, &res.recovery_codes[1]).unwrap();
        assert!(!vault_info(&v).unwrap().uses_totp);
        lock_vault(&v).unwrap();
        unlock_vault(&v, "correct horse battery", None).unwrap();
    }
}

#[cfg(test)]
mod timing {
    use super::*;
    /// `cargo test --release --lib vault::timing -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_settings_timing() {
        for (name, p) in [("standard", KdfParams::STANDARD), ("maximum", KdfParams::MAXIMUM)] {
            let t0 = std::time::Instant::now();
            key_encryption_key("correct horse battery", None, p, &[0u8; 32]).unwrap();
            println!("{name}: {:?}", t0.elapsed());
        }
        let t = tempfile::tempdir().unwrap();
        let v = t.path().join("v");
        create_vault(&v, "", "correct horse battery", None, CipherSuite::Cascade, KdfParams { m_kib: 64, t: 1, p: 1 }).unwrap();
        let f = t.path().join("big.bin");
        fs::write(&f, vec![3u8; 256 << 20]).unwrap();
        let t0 = std::time::Instant::now();
        add_to_vault(&v, &[f], "", false, &mut |_, _, _| {}).unwrap();
        println!("cascade add 256 MiB (encrypt + verify): {:?}", t0.elapsed());
    }
}
