//! Offline RFC 6238 TOTP (Time-based One-Time Password), single-use recovery
//! codes, brute-force rate limiting, and authenticated TOTP state storage.
//!
//! Everything here runs 100% offline with zero network calls and zero extra
//! external cryptography crates:
//! - SHA-1 (RFC 3174) and HMAC-SHA1 (RFC 2104) with zeroized key blocks
//! - Base32 (RFC 4648) encode/decode
//! - RFC 6238 TOTP generation and constant-time verification with ±1 step clock
//!   skew tolerance and replay protection (`last_used_step`)
//! - 8 single-use recovery codes stored only as salted BLAKE3 hashes
//! - Exponential backoff rate limiter against rapid unlock guessing
//! - Authenticated encryption (Argon2id + XChaCha20-Poly1305) for catalog 2FA

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::error::ArkivError;

pub const DEFAULT_DIGITS: u32 = 6;
pub const DEFAULT_PERIOD: u64 = 30;
pub const DEFAULT_SKEW: u64 = 1;
pub const RECOVERY_CODE_COUNT: usize = 8;

const CATALOG_TOTP_FORMAT: &str = "arkiv-catalog-totp";
const CATALOG_TOTP_VERSION: u32 = 1;
const CTX_CATALOG_TOTP: &str = "Arkiv catalog totp v1 key";
const CTX_RECOVERY_HASH: &str = "Arkiv totp recovery code v1";

// ==================== Constant-time comparison ====================

/// Constant-time equality over byte slices of equal or differing lengths.
pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Restrict file permissions to owner-only (`0600`) on Unix platforms.
pub fn restrict_file_permissions(_path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(_path, fs::Permissions::from_mode(0o600));
    }
}

// ==================== Pure-Rust SHA-1 & HMAC-SHA1 (RFC 3174 / 2104) ====================
// Used exclusively for standard RFC 6238 TOTP compatibility with authenticator apps
// (Aegis, 2FAS, Google Authenticator, KeePassXC, Bitwarden, Yubico Authenticator).
// File integrity hashing in Arkiv always uses BLAKE3.

fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x6745_2301;
    let mut h1: u32 = 0xEFCD_AB89;
    let mut h2: u32 = 0x98BA_DCFE;
    let mut h3: u32 = 0x1032_5476;
    let mut h4: u32 = 0xC3D2_E1F0;

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = Zeroizing::new(Vec::with_capacity(data.len() + 72));
    msg.extend_from_slice(data);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = Zeroizing::new([0u32; 80]);
    for chunk in msg.chunks_exact(64) {
        for (i, word) in chunk.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }

        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }

        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    let mut out = [0u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

fn hmac_sha1(key: &[u8], message: &[u8]) -> [u8; 20] {
    let mut k_block = Zeroizing::new([0u8; 64]);
    if key.len() > 64 {
        let hashed = sha1(key);
        k_block[..20].copy_from_slice(&hashed);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = Zeroizing::new(Vec::with_capacity(64 + message.len()));
    let mut opad = Zeroizing::new(Vec::with_capacity(64 + 20));
    for &b in k_block.iter() {
        ipad.push(b ^ 0x36);
        opad.push(b ^ 0x5C);
    }
    ipad.extend_from_slice(message);
    let inner = Zeroizing::new(sha1(&ipad));
    opad.extend_from_slice(&*inner);
    sha1(&opad)
}

// ==================== Base32 (RFC 4648) ====================

const BASE32_ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

pub fn base32_encode(data: &[u8]) -> String {
    if data.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity((data.len() * 8).div_ceil(5));
    let mut buffer: u32 = 0;
    let mut bits: u32 = 0;
    for &b in data {
        buffer = (buffer << 8) | (b as u32);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            let idx = ((buffer >> bits) & 0x1F) as usize;
            out.push(BASE32_ALPHABET[idx] as char);
        }
    }
    if bits > 0 {
        let idx = ((buffer << (5 - bits)) & 0x1F) as usize;
        out.push(BASE32_ALPHABET[idx] as char);
    }
    out
}

pub fn base32_decode(input: &str) -> Result<Zeroizing<Vec<u8>>, ArkivError> {
    let mut out = Zeroizing::new(Vec::with_capacity(input.len() * 5 / 8));
    let mut buffer: u32 = 0;
    let mut bits: u32 = 0;
    for ch in input.chars() {
        if ch.is_ascii_whitespace() || ch == '-' || ch == '=' {
            continue;
        }
        let val: u32 = match ch.to_ascii_uppercase() {
            'A'..='Z' => (ch.to_ascii_uppercase() as u8 - b'A') as u32,
            '2'..='7' => (ch as u8 - b'2' + 26) as u32,
            _ => {
                return Err(ArkivError::InvalidOperation(
                    "Secret key contains invalid Base32 characters (use A-Z and 2-7).".into(),
                ));
            }
        };
        buffer = (buffer << 5) | val;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xFF) as u8);
        }
    }
    if out.is_empty() {
        return Err(ArkivError::InvalidOperation("Secret key is empty.".into()));
    }
    Ok(out)
}

// ==================== RFC 6238 TOTP ====================

pub fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Generate a 160-bit cryptographically random TOTP secret encoded in Base32.
pub fn generate_secret_base32() -> Zeroizing<String> {
    let mut raw = Zeroizing::new([0u8; 20]);
    rand::rngs::OsRng.fill_bytes(&mut *raw);
    Zeroizing::new(base32_encode(&*raw))
}

/// Compute an HOTP code for `counter` (RFC 4226).
pub fn generate_hotp(secret: &[u8], counter: u64, digits: u32) -> String {
    let digits = digits.clamp(6, 8);
    let mac = hmac_sha1(secret, &counter.to_be_bytes());
    let offset = (mac[19] & 0x0F) as usize;
    let bin_code: u32 = (((mac[offset] & 0x7F) as u32) << 24)
        | ((mac[offset + 1] as u32) << 16)
        | ((mac[offset + 2] as u32) << 8)
        | (mac[offset + 3] as u32);
    let modulus = 10u32.pow(digits);
    let code = bin_code % modulus;
    format!("{:0width$}", code, width = digits as usize)
}

/// Compute a TOTP code at `unix_secs` (RFC 6238).
pub fn generate_totp(secret: &[u8], unix_secs: u64, digits: u32, period: u64) -> String {
    let period = period.max(1);
    generate_hotp(secret, unix_secs / period, digits)
}

/// Normalize a user-typed code by removing whitespace and hyphens.
pub fn clean_code(input: &str) -> String {
    input
        .chars()
        .filter(|c| !c.is_ascii_whitespace() && *c != '-')
        .collect()
}

/// Verify a TOTP code with ±`skew` time steps and replay protection.
/// Returns `Some(matched_step)` on success.
pub fn verify_totp_at(
    secret: &[u8],
    code: &str,
    unix_secs: u64,
    digits: u32,
    period: u64,
    skew: u64,
    last_used_step: Option<u64>,
) -> Option<u64> {
    let digits = digits.clamp(6, 8);
    let period = period.max(1);
    let clean = clean_code(code);
    if clean.len() != digits as usize || !clean.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let current_step = unix_secs / period;
    let start = current_step.saturating_sub(skew);
    let end = current_step.saturating_add(skew);
    let mut matched: Option<u64> = None;
    for step in start..=end {
        let expected = generate_hotp(secret, step, digits);
        if ct_eq(expected.as_bytes(), clean.as_bytes()) {
            matched = Some(step);
        }
    }
    let step = matched?;
    if let Some(last) = last_used_step {
        if step <= last {
            return None; // Replay rejected
        }
    }
    Some(step)
}

// ==================== otpauth:// URI ====================

fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn build_otpauth_uri(issuer: &str, account: &str, secret_b32: &str, digits: u32, period: u64) -> String {
    let label = if issuer.is_empty() {
        percent_encode(account)
    } else {
        format!("{}:{}", percent_encode(issuer), percent_encode(account))
    };
    let mut uri = format!(
        "otpauth://totp/{}?secret={}&digits={}&period={}",
        label,
        secret_b32.trim().to_ascii_uppercase(),
        digits.clamp(6, 8),
        period.max(1)
    );
    if !issuer.is_empty() {
        uri.push_str(&format!("&issuer={}", percent_encode(issuer)));
    }
    uri
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParsedTotpUri {
    pub issuer: String,
    pub account: String,
    pub secret: String,
    pub digits: u32,
    pub period: u64,
}

pub fn parse_otpauth_uri(uri: &str) -> Result<ParsedTotpUri, ArkivError> {
    let trimmed = uri.trim();
    let rest = trimmed
        .strip_prefix("otpauth://totp/")
        .or_else(|| trimmed.strip_prefix("OTPAUTH://TOTP/"))
        .ok_or_else(|| {
            ArkivError::InvalidOperation("Only otpauth://totp/ links are supported.".into())
        })?;
    let (raw_label, raw_query) = rest.split_once('?').ok_or_else(|| {
        ArkivError::InvalidOperation("The otpauth link is missing its secret parameter.".into())
    })?;

    let decoded_label = percent_decode(raw_label);
    let (mut issuer, account) = match decoded_label.split_once(':') {
        Some((iss, acc)) => (iss.trim().to_string(), acc.trim().to_string()),
        None => (String::new(), decoded_label.trim().to_string()),
    };

    let mut secret: Option<String> = None;
    let mut digits: u32 = DEFAULT_DIGITS;
    let mut period: u64 = DEFAULT_PERIOD;

    for pair in raw_query.split('&') {
        let Some((k, v)) = pair.split_once('=') else { continue };
        let key = k.to_ascii_lowercase();
        let val = percent_decode(v);
        match key.as_str() {
            "secret" => secret = Some(val.trim().to_ascii_uppercase()),
            "issuer" if !val.trim().is_empty() => issuer = val.trim().to_string(),
            "digits" => {
                if let Ok(d) = val.parse::<u32>() {
                    if d == 6 || d == 8 {
                        digits = d;
                    }
                }
            }
            "period" => {
                if let Ok(p) = val.parse::<u64>() {
                    if (15..=120).contains(&p) {
                        period = p;
                    }
                }
            }
            "algorithm" => {
                let alg = val.trim().to_ascii_uppercase();
                if !alg.is_empty() && alg != "SHA1" && alg != "SHA-1" {
                    return Err(ArkivError::InvalidOperation(format!(
                        "Unsupported TOTP algorithm \"{val}\". Standard SHA-1 TOTP is supported."
                    )));
                }
            }
            _ => {}
        }
    }

    let secret = secret.ok_or_else(|| {
        ArkivError::InvalidOperation("The otpauth link does not include a secret.".into())
    })?;
    // Validate that the secret decodes cleanly as Base32.
    let _ = base32_decode(&secret)?;

    Ok(ParsedTotpUri {
        issuer: if issuer.is_empty() { "Account".into() } else { issuer },
        account: if account.is_empty() { "Default".into() } else { account },
        secret,
        digits,
        period,
    })
}

// ==================== Recovery codes ====================

const RECOVERY_ALPHABET: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

pub fn generate_recovery_codes(count: usize) -> Vec<String> {
    let mut out = Vec::with_capacity(count);
    let mut rnd = [0u8; 8];
    for _ in 0..count {
        rand::rngs::OsRng.fill_bytes(&mut rnd);
        let mut s = String::with_capacity(9);
        for (i, &b) in rnd.iter().enumerate() {
            if i == 4 {
                s.push('-');
            }
            s.push(RECOVERY_ALPHABET[(b & 0x1F) as usize] as char);
        }
        out.push(s);
    }
    out
}

pub fn normalize_recovery_code(code: &str) -> String {
    code.chars()
        .filter(|c| !c.is_ascii_whitespace() && *c != '-')
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

pub fn hash_recovery_code(salt: &[u8; 16], code: &str) -> String {
    let norm = normalize_recovery_code(code);
    let mut material = Zeroizing::new(Vec::with_capacity(16 + norm.len()));
    material.extend_from_slice(salt);
    material.extend_from_slice(norm.as_bytes());
    hex::encode(blake3::derive_key(CTX_RECOVERY_HASH, &material))
}

pub fn build_recovery_bundle(count: usize) -> (Vec<String>, [u8; 16], Vec<String>) {
    let mut salt = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    let codes = generate_recovery_codes(count);
    let hashes = codes.iter().map(|c| hash_recovery_code(&salt, c)).collect();
    (codes, salt, hashes)
}

/// Checks `candidate` against all remaining recovery code hashes in constant time.
/// Removes the matched hash (single-use) and returns `true` on success.
pub fn consume_recovery_code(salt: &[u8; 16], hashes: &mut Vec<String>, candidate: &str) -> bool {
    let norm = normalize_recovery_code(candidate);
    if norm.len() < 6 {
        return false;
    }
    let cand_hash = hash_recovery_code(salt, &norm);
    let mut matched_idx: Option<usize> = None;
    for (i, h) in hashes.iter().enumerate() {
        if ct_eq(h.as_bytes(), cand_hash.as_bytes()) {
            matched_idx = Some(i);
        }
    }
    if let Some(idx) = matched_idx {
        hashes.remove(idx);
        true
    } else {
        false
    }
}

// ==================== Shared TOTP state & public DTOs ====================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TotpSecretState {
    pub secret_b32: String,
    pub digits: u32,
    pub period: u64,
    /// Hex-encoded 16-byte salt for recovery code hashing.
    pub recovery_salt: String,
    pub recovery_hashes: Vec<String>,
    /// Last accepted TOTP time step (replay protection).
    #[serde(default)]
    pub last_used_step: Option<u64>,
}

impl TotpSecretState {
    pub fn new_with_recovery(secret_b32: String, digits: u32, period: u64) -> (Self, Vec<String>) {
        let (codes, salt, hashes) = build_recovery_bundle(RECOVERY_CODE_COUNT);
        let state = Self {
            secret_b32,
            digits: digits.clamp(6, 8),
            period: period.max(15),
            recovery_salt: hex::encode(salt),
            recovery_hashes: hashes,
            last_used_step: None,
        };
        (state, codes)
    }

    pub fn regenerate_recovery(&mut self) -> Vec<String> {
        let (codes, salt, hashes) = build_recovery_bundle(RECOVERY_CODE_COUNT);
        self.recovery_salt = hex::encode(salt);
        self.recovery_hashes = hashes;
        codes
    }

    /// Verify either a live TOTP code (with replay protection) or a single-use
    /// recovery code. Mutates `self` (updates `last_used_step` or consumes the
    /// recovery code) when returning `Ok(used_recovery)`.
    pub fn verify_and_update(&mut self, code: &str, unix_secs: u64) -> Result<bool, ArkivError> {
        let secret = base32_decode(&self.secret_b32)?;
        if let Some(step) = verify_totp_at(
            &secret,
            code,
            unix_secs,
            self.digits,
            self.period,
            DEFAULT_SKEW,
            self.last_used_step,
        ) {
            self.last_used_step = Some(step);
            return Ok(false);
        }
        // Fallback: check single-use recovery codes.
        if let Ok(salt_bytes) = hex::decode(&self.recovery_salt) {
            if salt_bytes.len() == 16 {
                let mut salt = [0u8; 16];
                salt.copy_from_slice(&salt_bytes);
                if consume_recovery_code(&salt, &mut self.recovery_hashes, code) {
                    return Ok(true);
                }
            }
        }
        Err(ArkivError::InvalidOperation(
            "Invalid verification code. Check your authenticator app's clock or use a recovery code.".into(),
        ))
    }

    pub fn remaining_recovery_codes(&self) -> usize {
        self.recovery_hashes.len()
    }
}

/// Returned when beginning offline TOTP setup.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TotpSetup {
    pub secret: String,
    pub uri: String,
    pub issuer: String,
    pub account: String,
    pub digits: u32,
    pub period: u64,
}

pub fn begin_setup(issuer: &str, account: &str) -> TotpSetup {
    let secret = generate_secret_base32();
    let uri = build_otpauth_uri(issuer, account, &secret, DEFAULT_DIGITS, DEFAULT_PERIOD);
    TotpSetup {
        secret: secret.to_string(),
        uri,
        issuer: issuer.to_string(),
        account: account.to_string(),
        digits: DEFAULT_DIGITS,
        period: DEFAULT_PERIOD,
    }
}

/// Returned once when TOTP is enabled or recovery codes are regenerated.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TotpRecoveryResult {
    pub recovery_codes: Vec<String>,
}

/// An offline TOTP authenticator account stored encrypted inside a Secure Folder.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultTotpAccount {
    pub id: String,
    pub issuer: String,
    pub account: String,
    pub secret: String,
    pub digits: u32,
    pub period: u64,
    pub added: i64,
}

// ==================== Brute-force rate limiter ====================

#[derive(Debug, Default)]
struct AttemptState {
    failures: u32,
    locked_until: Option<Instant>,
}

static RATE_LIMITER: OnceLock<Mutex<HashMap<String, AttemptState>>> = OnceLock::new();

fn limiter() -> &'static Mutex<HashMap<String, AttemptState>> {
    RATE_LIMITER.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cooldown_secs_for(failures: u32) -> u64 {
    match failures {
        0..=2 => 0,
        3 => 2,
        4 => 5,
        5 => 15,
        6 => 30,
        _ => 60,
    }
}

/// Remaining cooldown seconds for `scope` (0 if allowed immediately).
pub fn lockout_remaining_secs(scope: &str) -> u64 {
    let guard = limiter().lock().unwrap_or_else(|e| e.into_inner());
    let Some(st) = guard.get(scope) else { return 0 };
    let Some(until) = st.locked_until else { return 0 };
    let now = Instant::now();
    if until > now {
        until.duration_since(now).as_secs().max(1)
    } else {
        0
    }
}

/// Returns `Err` with a friendly message if `scope` is currently rate-limited.
pub fn check_rate_limit(scope: &str) -> Result<(), ArkivError> {
    let secs = lockout_remaining_secs(scope);
    if secs > 0 {
        return Err(ArkivError::InvalidOperation(format!(
            "Too many failed attempts. Try again in {} second{}.",
            secs,
            if secs == 1 { "" } else { "s" }
        )));
    }
    Ok(())
}

/// Record a failed unlock attempt; returns the new cooldown duration in seconds.
pub fn record_unlock_failure(scope: &str) -> u64 {
    let mut guard = limiter().lock().unwrap_or_else(|e| e.into_inner());
    let entry = guard.entry(scope.to_string()).or_default();
    entry.failures = entry.failures.saturating_add(1);
    let secs = cooldown_secs_for(entry.failures);
    if secs > 0 {
        entry.locked_until = Some(Instant::now() + Duration::from_secs(secs));
    }
    secs
}

/// Clear any recorded failures for `scope` after a successful unlock.
pub fn record_unlock_success(scope: &str) {
    let mut guard = limiter().lock().unwrap_or_else(|e| e.into_inner());
    guard.remove(scope);
}

#[cfg(test)]
pub fn reset_rate_limiter_for_tests() {
    let mut guard = limiter().lock().unwrap_or_else(|e| e.into_inner());
    guard.clear();
}

// ==================== Encrypted Catalog TOTP File ====================
// Stored alongside `arkiv_catalog.db` as `arkiv_catalog.totp`.
// Sealed with Argon2id + XChaCha20-Poly1305 using the catalog passphrase.

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CatalogTotpEnvelope {
    format: String,
    version: u32,
    m_kib: u32,
    t: u32,
    p: u32,
    salt: String,
    nonce: String,
    ciphertext: String,
    recovery_remaining: usize,
}

impl CatalogTotpEnvelope {
    fn aad(&self) -> Vec<u8> {
        format!(
            "{}|{}|{}|{}|{}|{}",
            self.format, self.version, self.m_kib, self.t, self.p, self.salt
        )
        .into_bytes()
    }
}

pub fn catalog_totp_path(catalog_db_path: &Path) -> PathBuf {
    catalog_db_path.with_extension("totp")
}

pub fn has_catalog_totp(catalog_db_path: &Path) -> bool {
    catalog_totp_path(catalog_db_path).is_file()
}

pub fn catalog_totp_recovery_remaining(catalog_db_path: &Path) -> usize {
    let path = catalog_totp_path(catalog_db_path);
    fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<CatalogTotpEnvelope>(&b).ok())
        .map(|e| e.recovery_remaining)
        .unwrap_or(0)
}

fn derive_catalog_totp_key(
    passphrase: &str,
    salt: &[u8],
    m_kib: u32,
    t: u32,
    p: u32,
) -> Result<Zeroizing<[u8; 32]>, ArkivError> {
    if m_kib > 512 * 1024 || t == 0 || t > 32 || p == 0 || p > 16 {
        return Err(ArkivError::Other("Invalid 2FA key derivation parameters.".into()));
    }
    let params = Params::new(m_kib, t, p, Some(32))
        .map_err(|e| ArkivError::Other(format!("2FA KDF params: {e:?}")))?;
    let mut raw = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(passphrase.as_bytes(), salt, &mut *raw)
        .map_err(|e| ArkivError::Other(format!("2FA KDF failed: {e:?}")))?;
    Ok(Zeroizing::new(blake3::derive_key(CTX_CATALOG_TOTP, &*raw)))
}

pub fn save_catalog_totp(
    catalog_db_path: &Path,
    passphrase: &str,
    state: &TotpSecretState,
) -> Result<(), ArkivError> {
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut salt = [0u8; 32];
    let mut nonce = [0u8; 24];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    rand::rngs::OsRng.fill_bytes(&mut nonce);

    // Light fast KDF in tests, strong memory-hard Argon2id (64 MiB, 3 passes) in production.
    let (m_kib, t, p) = if cfg!(test) {
        (8 * 1024, 1, 1)
    } else {
        (64 * 1024, 3, 4)
    };

    let key = derive_catalog_totp_key(passphrase, &salt, m_kib, t, p)?;
    let cipher = XChaCha20Poly1305::new_from_slice(&key[..]).expect("32-byte key");

    let mut env = CatalogTotpEnvelope {
        format: CATALOG_TOTP_FORMAT.into(),
        version: CATALOG_TOTP_VERSION,
        m_kib,
        t,
        p,
        salt: b64.encode(salt),
        nonce: b64.encode(nonce),
        ciphertext: String::new(),
        recovery_remaining: state.remaining_recovery_codes(),
    };
    let plaintext = Zeroizing::new(
        serde_json::to_vec(state).map_err(|e| ArkivError::Other(e.to_string()))?,
    );
    let ct = cipher
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: &plaintext, aad: &env.aad() })
        .map_err(|_| ArkivError::Other("Failed to encrypt 2FA settings.".into()))?;
    env.ciphertext = b64.encode(ct);

    let path = catalog_totp_path(catalog_db_path);
    let tmp = path.with_extension("totp.tmp");
    let bytes = serde_json::to_vec_pretty(&env).map_err(|e| ArkivError::Other(e.to_string()))?;
    {
        let mut f = File::create(&tmp)?;
        f.write_all(&bytes)?;
        f.sync_all()?;
    }
    restrict_file_permissions(&tmp);
    fs::rename(&tmp, &path)?;
    restrict_file_permissions(&path);
    Ok(())
}

pub fn load_catalog_totp(
    catalog_db_path: &Path,
    passphrase: &str,
) -> Result<TotpSecretState, ArkivError> {
    let b64 = base64::engine::general_purpose::STANDARD;
    let path = catalog_totp_path(catalog_db_path);
    let bytes = fs::read(&path).map_err(|_| {
        ArkivError::Other("2-step verification settings file could not be read.".into())
    })?;
    let env: CatalogTotpEnvelope = serde_json::from_slice(&bytes)
        .map_err(|_| ArkivError::Other("2-step verification settings file is damaged.".into()))?;
    if env.format != CATALOG_TOTP_FORMAT || env.version > CATALOG_TOTP_VERSION {
        return Err(ArkivError::Other("Unsupported 2-step verification file version.".into()));
    }
    let salt = b64
        .decode(&env.salt)
        .map_err(|_| ArkivError::Other("Damaged 2FA salt.".into()))?;
    let nonce_vec = b64
        .decode(&env.nonce)
        .map_err(|_| ArkivError::Other("Damaged 2FA nonce.".into()))?;
    if nonce_vec.len() != 24 {
        return Err(ArkivError::Other("Damaged 2FA nonce size.".into()));
    }
    let ct = b64
        .decode(&env.ciphertext)
        .map_err(|_| ArkivError::Other("Damaged 2FA payload.".into()))?;
    let key = derive_catalog_totp_key(passphrase, &salt, env.m_kib, env.t, env.p)?;
    let cipher = XChaCha20Poly1305::new_from_slice(&key[..]).expect("32-byte key");
    let pt = Zeroizing::new(
        cipher
            .decrypt(XNonce::from_slice(&nonce_vec), Payload { msg: &ct, aad: &env.aad() })
            .map_err(|_| ArkivError::WrongPassphrase)?,
    );
    serde_json::from_slice(&pt)
        .map_err(|_| ArkivError::Other("2-step verification data is corrupted.".into()))
}

pub fn remove_catalog_totp(catalog_db_path: &Path) {
    let path = catalog_totp_path(catalog_db_path);
    if path.exists() {
        crate::persist::shred(&path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc6238_sha1_test_vectors() {
        // Official RFC 6238 Appendix B test secret: ASCII "12345678901234567890"
        let secret = b"12345678901234567890";
        assert_eq!(generate_totp(secret, 59, 8, 30), "94287082");
        assert_eq!(generate_totp(secret, 1_111_111_109, 8, 30), "07081804");
        assert_eq!(generate_totp(secret, 1_111_111_111, 8, 30), "14050471");
        assert_eq!(generate_totp(secret, 1_234_567_890, 8, 30), "89005924");
        assert_eq!(generate_totp(secret, 2_000_000_000, 8, 30), "69279037");
        assert_eq!(generate_totp(secret, 20_000_000_000, 8, 30), "65353130");
        // 6-digit truncation matches last 6 digits of 8-digit vectors.
        assert_eq!(generate_totp(secret, 59, 6, 30), "287082");
        assert_eq!(generate_totp(secret, 1_234_567_890, 6, 30), "005924");
    }

    #[test]
    fn base32_roundtrip_and_formatting_tolerance() {
        let raw = b"12345678901234567890";
        let enc = base32_encode(raw);
        assert_eq!(enc, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
        assert_eq!(&*base32_decode(&enc).unwrap(), raw);
        // Lowercase, spaces, hyphens, padding all tolerated.
        assert_eq!(&*base32_decode("gezd-gnbv gy3t qojq gezdgnbvgy3tqojq===").unwrap(), raw);
        assert!(base32_decode("INVALID!1089").is_err());
    }

    #[test]
    fn verify_skew_and_replay_protection() {
        let secret = b"12345678901234567890";
        let t = 1_700_000_000u64;
        let code_now = generate_totp(secret, t, 6, 30);
        let code_prev = generate_totp(secret, t - 30, 6, 30);
        let code_next = generate_totp(secret, t + 30, 6, 30);
        let code_old = generate_totp(secret, t - 90, 6, 30);

        let step = verify_totp_at(secret, &code_now, t, 6, 30, 1, None).unwrap();
        assert_eq!(step, t / 30);
        // Replay in the same step is rejected.
        assert!(verify_totp_at(secret, &code_now, t, 6, 30, 1, Some(step)).is_none());
        // Previous step accepted without prior step, rejected if step already used.
        assert!(verify_totp_at(secret, &code_prev, t, 6, 30, 1, None).is_some());
        assert!(verify_totp_at(secret, &code_prev, t, 6, 30, 1, Some(step)).is_none());
        // Next step accepted even after current step was used.
        assert_eq!(verify_totp_at(secret, &code_next, t, 6, 30, 1, Some(step)), Some(step + 1));
        // Outside skew window rejected.
        assert!(verify_totp_at(secret, &code_old, t, 6, 30, 1, None).is_none());
    }

    #[test]
    fn recovery_codes_are_single_use() {
        let secret = base32_encode(b"12345678901234567890");
        let (mut state, codes) = TotpSecretState::new_with_recovery(secret, 6, 30);
        assert_eq!(codes.len(), RECOVERY_CODE_COUNT);
        assert_eq!(state.remaining_recovery_codes(), RECOVERY_CODE_COUNT);

        // Lowercase and without hyphen works once.
        let c0 = codes[0].to_lowercase().replace('-', "");
        assert_eq!(state.verify_and_update(&c0, 1_700_000_000).unwrap(), true);
        assert_eq!(state.remaining_recovery_codes(), RECOVERY_CODE_COUNT - 1);
        // Reusing the same recovery code fails.
        assert!(state.verify_and_update(&codes[0], 1_700_000_000).is_err());
    }

    #[test]
    fn otpauth_uri_build_and_parse() {
        let secret = "JBSWY3DPEHPK3PXP";
        let uri = build_otpauth_uri("Arkiv", "My Catalog", secret, 6, 30);
        assert!(uri.starts_with("otpauth://totp/Arkiv:My%20Catalog?"));
        let parsed = parse_otpauth_uri(&uri).unwrap();
        assert_eq!(parsed.issuer, "Arkiv");
        assert_eq!(parsed.account, "My Catalog");
        assert_eq!(parsed.secret, secret);
        assert_eq!(parsed.digits, 6);
        assert_eq!(parsed.period, 30);
    }

    #[test]
    fn catalog_totp_file_roundtrip_and_tamper_detection() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("arkiv_catalog.db");
        let (state, _codes) = TotpSecretState::new_with_recovery("JBSWY3DPEHPK3PXP".into(), 6, 30);
        save_catalog_totp(&db, "correct horse battery staple", &state).unwrap();
        assert!(has_catalog_totp(&db));
        assert_eq!(catalog_totp_recovery_remaining(&db), RECOVERY_CODE_COUNT);

        let loaded = load_catalog_totp(&db, "correct horse battery staple").unwrap();
        assert_eq!(loaded.secret_b32, state.secret_b32);
        // Wrong passphrase rejected.
        assert!(load_catalog_totp(&db, "wrong passphrase").is_err());
        // Tampering with the envelope breaks AEAD.
        let tp = catalog_totp_path(&db);
        let raw = fs::read_to_string(&tp).unwrap().replace("\"t\": 1", "\"t\": 2");
        fs::write(&tp, raw).unwrap();
        assert!(load_catalog_totp(&db, "correct horse battery staple").is_err());
    }
}
