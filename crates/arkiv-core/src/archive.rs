use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Key, Nonce,
};
use argon2::{Algorithm, Argon2, Params, Version};
use rand::{rngs::OsRng, RngCore};
use zeroize::Zeroizing;
use hex;

use crate::error::ArkivError;

/// Original format: chunks without an end-of-stream marker (read-only support).
pub const MAGIC_V1: &[u8; 6] = b"ARKIV1";
/// Current format: every chunk carries a "final" flag that is authenticated
/// (AAD) when encrypted, so truncated or extended archives are rejected.
pub const MAGIC: &[u8; 6] = b"ARKIV2";
pub const FLAG_ENCRYPTED: u8 = 0x01;
pub const CHUNK_SIZE: usize = 64 * 1024; // 64 KiB
pub const SALT_LEN: usize = 16;
pub const NONCE_PREFIX_LEN: usize = 8;
const MAX_CHUNK_PAYLOAD: usize = CHUNK_SIZE + 64;

/// Derives a 256-bit encryption key using Argon2id with m=64MB, t=3, p=4.
/// The resulting key is wrapped in a Zeroizing container.
pub fn derive_argon2_key(password: &str, salt: &[u8]) -> Result<Zeroizing<[u8; 32]>, ArkivError> {
    let params = Params::new(65536, 3, 4, Some(32))
        .map_err(|e| ArkivError::Other(format!("Argon2 params error: {:?}", e)))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);

    let mut key_bytes = [0u8; 32];
    argon2
        .hash_password_into(password.as_bytes(), salt, &mut key_bytes)
        .map_err(|e| ArkivError::Other(format!("Argon2 key derivation error: {:?}", e)))?;

    Ok(Zeroizing::new(key_bytes))
}

/// Constructs a 12-byte AEAD nonce from an 8-byte prefix and a 4-byte chunk index in little-endian.
pub fn make_nonce(nonce_prefix: &[u8; 8], chunk_index: u32) -> [u8; 12] {
    let mut nonce = [0u8; 12];
    nonce[..8].copy_from_slice(nonce_prefix);
    nonce[8..].copy_from_slice(&chunk_index.to_le_bytes());
    nonce
}

/// Chunked writer: splits the stream into 64 KiB blocks, encrypts each with
/// AES-256-GCM (if enabled) and writes `len:u32 | final:u8 | payload`.
pub struct ChunkedArchiveWriter<W: Write> {
    writer: W,
    cipher: Option<Aes256Gcm>,
    nonce_prefix: [u8; 8],
    chunk_index: u32,
    buffer: Vec<u8>,
}

impl<W: Write> ChunkedArchiveWriter<W> {
    pub fn new(writer: W, cipher: Option<Aes256Gcm>, nonce_prefix: [u8; 8]) -> Self {
        Self {
            writer,
            cipher,
            nonce_prefix,
            chunk_index: 0,
            buffer: Vec::with_capacity(CHUNK_SIZE),
        }
    }

    fn flush_chunk(&mut self, is_final: bool) -> Result<(), ArkivError> {
        let flag = [is_final as u8];
        let payload = if let Some(ref cipher) = self.cipher {
            let nonce_bytes = make_nonce(&self.nonce_prefix, self.chunk_index);
            let nonce = Nonce::from_slice(&nonce_bytes);
            cipher
                .encrypt(nonce, Payload { msg: &self.buffer, aad: &flag })
                .map_err(|e| ArkivError::Other(format!("Encryption error: {:?}", e)))?
        } else {
            self.buffer.clone()
        };

        let len = payload.len() as u32;
        self.writer.write_all(&len.to_le_bytes())?;
        self.writer.write_all(&flag)?;
        self.writer.write_all(&payload)?;
        self.chunk_index = self
            .chunk_index
            .checked_add(1)
            .ok_or_else(|| ArkivError::Other("Archive too large".into()))?;
        self.buffer.clear();
        Ok(())
    }

    /// Writes the final (authenticated end-of-stream) chunk.
    pub fn finish(mut self) -> Result<(), ArkivError> {
        self.flush_chunk(true)?;
        self.writer.flush()?;
        Ok(())
    }
}

impl<W: Write> Write for ChunkedArchiveWriter<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let mut written = 0;
        while written < buf.len() {
            // Only emit a full chunk once we know more data follows, so the
            // last chunk is always the one written by `finish`.
            if self.buffer.len() >= CHUNK_SIZE {
                self.flush_chunk(false)
                    .map_err(|e| io::Error::new(io::ErrorKind::Other, e.to_string()))?;
            }
            let to_copy = (CHUNK_SIZE - self.buffer.len()).min(buf.len() - written);
            self.buffer.extend_from_slice(&buf[written..written + to_copy]);
            written += to_copy;
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.writer.flush()
    }
}

/// Streaming reader for both archive versions. Decrypts chunk by chunk so
/// extraction never needs to hold the whole archive in memory.
struct ChunkedArchiveReader<R: Read> {
    reader: R,
    cipher: Option<Aes256Gcm>,
    nonce_prefix: [u8; 8],
    version: u8,
    chunk_index: u32,
    buf: Vec<u8>,
    pos: usize,
    done: bool,
}

impl<R: Read> ChunkedArchiveReader<R> {
    fn read_exact_or_eof(&mut self, out: &mut [u8]) -> io::Result<bool> {
        let mut filled = 0;
        while filled < out.len() {
            let n = self.reader.read(&mut out[filled..])?;
            if n == 0 {
                if filled == 0 {
                    return Ok(false);
                }
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "Archive is truncated"));
            }
            filled += n;
        }
        Ok(true)
    }

    fn next_chunk(&mut self) -> Result<(), ArkivError> {
        let mut len_buf = [0u8; 4];
        if !self.read_exact_or_eof(&mut len_buf)? {
            if self.version == 1 && self.chunk_index > 0 {
                self.done = true;
                return Ok(());
            }
            return Err(ArkivError::Other(
                "Archive is truncated or incomplete (missing end marker)".into(),
            ));
        }
        let mut flag = [0u8; 1];
        if self.version >= 2 {
            self.reader.read_exact(&mut flag)?;
        }
        let chunk_len = u32::from_le_bytes(len_buf) as usize;
        if chunk_len > MAX_CHUNK_PAYLOAD {
            return Err(ArkivError::Other("Corrupt archive: invalid chunk length".into()));
        }
        let mut payload = vec![0u8; chunk_len];
        self.reader.read_exact(&mut payload).map_err(|_| {
            ArkivError::Other("Archive is truncated (incomplete chunk)".into())
        })?;

        let plaintext = if let Some(ref cipher) = self.cipher {
            let nonce_bytes = make_nonce(&self.nonce_prefix, self.chunk_index);
            let nonce = Nonce::from_slice(&nonce_bytes);
            let res = if self.version >= 2 {
                cipher.decrypt(nonce, Payload { msg: &payload, aad: &flag })
            } else {
                cipher.decrypt(nonce, payload.as_slice())
            };
            res.map_err(|_| {
                if self.chunk_index == 0 {
                    ArkivError::WrongPassword
                } else {
                    ArkivError::Other("Corrupt chunk data or decryption failure".into())
                }
            })?
        } else {
            payload
        };

        self.chunk_index += 1;
        self.buf = plaintext;
        self.pos = 0;

        if self.version >= 2 && flag[0] == 1 {
            self.done = true;
            let mut extra = [0u8; 1];
            if self.reader.read(&mut extra)? != 0 {
                return Err(ArkivError::Other("Corrupt archive: data after end marker".into()));
            }
        }
        Ok(())
    }
}

impl<R: Read> Read for ChunkedArchiveReader<R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        loop {
            if self.pos < self.buf.len() {
                let n = (self.buf.len() - self.pos).min(out.len());
                out[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
                self.pos += n;
                return Ok(n);
            }
            if self.done {
                return Ok(0);
            }
            self.next_chunk()
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
        }
    }
}

fn write_header(
    file: &mut File,
    password: Option<&str>,
) -> Result<(Option<Aes256Gcm>, [u8; NONCE_PREFIX_LEN]), ArkivError> {
    file.write_all(MAGIC)?;

    let pwd = password.filter(|p| !p.is_empty());
    let flags = if pwd.is_some() { FLAG_ENCRYPTED } else { 0x00 };
    file.write_all(&[flags])?;

    let mut salt = [0u8; SALT_LEN];
    let mut nonce_prefix = [0u8; NONCE_PREFIX_LEN];
    if pwd.is_some() {
        OsRng.fill_bytes(&mut salt);
        OsRng.fill_bytes(&mut nonce_prefix);
    }
    file.write_all(&salt)?;
    file.write_all(&nonce_prefix)?;

    let cipher = match pwd {
        Some(p) => {
            let key = derive_argon2_key(p, &salt)?;
            Some(Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&*key)))
        }
        None => None,
    };
    Ok((cipher, nonce_prefix))
}

/// Writes an archive whose tar content is produced by `fill`.
fn write_archive<F>(out_file: &Path, password: Option<&str>, fill: F) -> Result<(), ArkivError>
where
    F: FnOnce(&mut tar::Builder<&mut zstd::stream::write::Encoder<'static, ChunkedArchiveWriter<File>>>) -> io::Result<()>,
{
    if let Some(parent) = out_file.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }

    // Write to a temp file first so a failed run never leaves a broken archive behind.
    let tmp_out = out_file.with_extension("arkiv-partial");
    let result = (|| -> Result<(), ArkivError> {
        let mut file = File::create(&tmp_out)?;
        let (cipher, nonce_prefix) = write_header(&mut file, password)?;
        let chunked_writer = ChunkedArchiveWriter::new(file, cipher, nonce_prefix);
        let mut zstd_encoder = zstd::stream::write::Encoder::new(chunked_writer, 10)?;
        zstd_encoder.include_checksum(true)?;
        {
            let mut tar_builder = tar::Builder::new(&mut zstd_encoder);
            tar_builder.follow_symlinks(false);
            fill(&mut tar_builder)?;
            tar_builder.finish()?;
        }
        let chunked_writer = zstd_encoder.finish()?;
        chunked_writer.finish()?;
        Ok(())
    })();

    match result {
        Ok(()) => {
            if out_file.exists() {
                fs::remove_file(out_file)?;
            }
            fs::rename(&tmp_out, out_file)?;
            Ok(())
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp_out);
            Err(e)
        }
    }
}

/// Creates an encrypted or unencrypted ARKIV archive from a source directory (or single file).
/// Pipeline: tar -> zstd level 10 -> AES-256-GCM.
pub fn create_archive_from_dir<P: AsRef<Path>, Q: AsRef<Path>>(
    src_dir: P,
    out_file: Q,
    password: Option<&str>,
) -> Result<(), ArkivError> {
    let src_dir = src_dir.as_ref().to_path_buf();
    let out_file = out_file.as_ref();
    if !src_dir.exists() {
        return Err(ArkivError::NotFound(src_dir.display().to_string()));
    }
    write_archive(out_file, password, move |tar_builder| {
        if src_dir.is_dir() {
            tar_builder.append_dir_all(".", &src_dir)
        } else {
            let filename = src_dir
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "file".to_string());
            tar_builder.append_path_with_name(&src_dir, filename)
        }
    })
}

/// Creates an archive from an explicit list of `(path on disk, name inside archive)` entries.
pub fn create_archive_from_files(
    entries: &[(PathBuf, String)],
    out_file: &Path,
    password: Option<&str>,
) -> Result<(), ArkivError> {
    if entries.is_empty() {
        return Err(ArkivError::InvalidOperation("No files to archive".into()));
    }
    for (p, _) in entries {
        if !p.is_file() {
            return Err(ArkivError::NotFound(p.display().to_string()));
        }
    }
    let owned: Vec<(PathBuf, String)> = entries.to_vec();
    write_archive(out_file, password, move |tar_builder| {
        for (path, name) in &owned {
            tar_builder.append_path_with_name(path, name)?;
        }
        Ok(())
    })
}

fn unique_target(dir: &Path, name: &std::ffi::OsStr) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let p = Path::new(name);
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    for i in 1..10_000 {
        let c = dir.join(format!("{} ({}){}", stem, i, ext));
        if !c.exists() {
            return c;
        }
    }
    dir.join(format!("{}-{}", stem, std::process::id()))
}

/// Extracts an ARKIV archive into `dest_dir`.
///
/// Content is unpacked into a hidden temporary folder first and only moved into
/// place after the whole archive decrypted and decompressed successfully.
/// Existing content in `dest_dir` is never deleted or overwritten: conflicting
/// names get a " (n)" suffix.
pub fn extract_archive<P: AsRef<Path>, Q: AsRef<Path>>(
    archive_path: P,
    dest_dir: Q,
    password: Option<&str>,
) -> Result<(), ArkivError> {
    let archive_path = archive_path.as_ref();
    let dest_dir = dest_dir.as_ref();

    let mut file = File::open(archive_path)?;

    let mut magic = [0u8; 6];
    file.read_exact(&mut magic)
        .map_err(|_| ArkivError::Other("Not an Arkiv archive (file too short)".into()))?;
    let version = if &magic == MAGIC {
        2
    } else if &magic == MAGIC_V1 {
        1
    } else {
        return Err(ArkivError::Other("Not an Arkiv archive (invalid header)".into()));
    };

    let mut flags_buf = [0u8; 1];
    file.read_exact(&mut flags_buf)?;
    let is_encrypted = (flags_buf[0] & FLAG_ENCRYPTED) != 0;

    let mut salt = [0u8; SALT_LEN];
    let mut nonce_prefix = [0u8; NONCE_PREFIX_LEN];
    file.read_exact(&mut salt)?;
    file.read_exact(&mut nonce_prefix)?;

    let cipher = if is_encrypted {
        let pwd = match password {
            Some(p) if !p.is_empty() => p,
            _ => return Err(ArkivError::WrongPassword),
        };
        let key = derive_argon2_key(pwd, &salt)?;
        Some(Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&*key)))
    } else {
        None
    };

    let mut reader = ChunkedArchiveReader {
        reader: io::BufReader::new(file),
        cipher,
        nonce_prefix,
        version,
        chunk_index: 0,
        buf: Vec::new(),
        pos: 0,
        done: false,
    };
    // Decrypt the first chunk eagerly so a wrong password is reported as such.
    reader.next_chunk()?;

    let parent = dest_dir
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    fs::create_dir_all(&parent)?;
    let dest_name = dest_dir
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "extracted".into());
    let mut rnd = [0u8; 4];
    OsRng.fill_bytes(&mut rnd);
    let tmp_dest = parent.join(format!(".{}.arkiv-tmp-{}", dest_name, hex::encode(rnd)));
    fs::create_dir_all(&tmp_dest)?;

    let unpack_result = (|| -> Result<(), ArkivError> {
        let zstd_decoder = zstd::stream::read::Decoder::new(reader)?;
        let mut tar_archive = tar::Archive::new(zstd_decoder);
        tar_archive.set_overwrite(false);
        // `unpack` refuses absolute paths and `..` components (no path traversal).
        tar_archive.unpack(&tmp_dest).map_err(|e| {
            let msg = e.to_string();
            if msg.contains("WrongPassword") || msg.contains("Incorrect archive") {
                ArkivError::WrongPassword
            } else {
                ArkivError::Other(format!("Archive is corrupt or incomplete: {}", msg))
            }
        })?;
        Ok(())
    })();

    if let Err(e) = unpack_result {
        let _ = fs::remove_dir_all(&tmp_dest);
        return Err(e);
    }

    let finish = (|| -> Result<(), ArkivError> {
        if !dest_dir.exists() {
            fs::rename(&tmp_dest, dest_dir)?;
            return Ok(());
        }
        if !dest_dir.is_dir() {
            return Err(ArkivError::InvalidOperation(format!(
                "Destination '{}' exists and is not a folder",
                dest_dir.display()
            )));
        }
        for entry in fs::read_dir(&tmp_dest)? {
            let entry = entry?;
            let target = unique_target(dest_dir, &entry.file_name());
            fs::rename(entry.path(), target)?;
        }
        fs::remove_dir_all(&tmp_dest)?;
        Ok(())
    })();

    if finish.is_err() {
        let _ = fs::remove_dir_all(&tmp_dest);
    }
    finish
}

/// High-level function called by the Tauri `create_archive` command.
///
/// Archives exactly the catalog files identified by `file_ids`. A relative
/// `out_path` is placed next to the selected files.
pub fn create_new_archive(
    file_ids: &[i64],
    out_path: &str,
    password: Option<&str>,
) -> Result<String, ArkivError> {
    let rows = crate::store::with_store(|s| {
        file_ids
            .iter()
            .filter_map(|id| s.files.iter().find(|f| f.id == *id).cloned())
            .collect::<Vec<_>>()
    });
    if rows.is_empty() {
        return Err(ArkivError::InvalidOperation(
            "Select at least one indexed file to archive".into(),
        ));
    }

    let paths: Vec<PathBuf> = rows.iter().map(|r| PathBuf::from(&r.abs_path)).collect();
    let common = common_parent(&paths).unwrap_or_else(|| {
        paths[0].parent().map(Path::to_path_buf).unwrap_or_default()
    });

    let mut entries = Vec::with_capacity(paths.len());
    let mut used = std::collections::HashSet::new();
    for p in &paths {
        let mut name = p
            .strip_prefix(&common)
            .map(|r| r.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| p.file_name().unwrap_or_default().to_string_lossy().to_string());
        if name.is_empty() {
            name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
        }
        let mut candidate = name.clone();
        let mut n = 1;
        while !used.insert(candidate.clone()) {
            candidate = format!("{} ({})", name, n);
            n += 1;
        }
        entries.push((p.clone(), candidate));
    }

    let trimmed = out_path.trim();
    let mut out = if trimmed.is_empty() {
        common.join("archive.arkiv")
    } else {
        let p = PathBuf::from(trimmed);
        if p.is_absolute() { p } else { common.join(p) }
    };
    if out.extension().is_none() {
        out.set_extension("arkiv");
    }

    create_archive_from_files(&entries, &out, password)?;
    Ok(out.to_string_lossy().to_string())
}

fn common_parent(paths: &[PathBuf]) -> Option<PathBuf> {
    let mut iter = paths.iter();
    let mut common: PathBuf = iter.next()?.parent()?.to_path_buf();
    for p in iter {
        while !p.starts_with(&common) {
            if !common.pop() {
                return None;
            }
        }
    }
    Some(common)
}

/// High-level function called by the Tauri `extract_archive` command.
pub fn extract_existing_archive(
    path: &str,
    dest: &str,
    password: Option<&str>,
) -> Result<String, ArkivError> {
    let src = Path::new(path.trim());
    if !src.is_file() {
        return Err(ArkivError::NotFound(format!("Archive not found: {}", path)));
    }
    let dest_trimmed = dest.trim();
    let dest_path = if dest_trimmed.is_empty() {
        let stem = src.file_stem().unwrap_or_default().to_string_lossy().to_string();
        src.parent().unwrap_or(Path::new(".")).join(stem)
    } else {
        PathBuf::from(dest_trimmed)
    };
    extract_archive(src, &dest_path, password)?;
    Ok(dest_path.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_round_trip_byte_identical() {
        let temp = TempDir::new().unwrap();
        let src = temp.path().join("src");
        let dest = temp.path().join("dest");
        let archive_path = temp.path().join("test.arkiv");

        fs::create_dir_all(src.join("subdir")).unwrap();
        let file1_content = b"Hello world from arkiv-core archive test 1!";
        let file2_content = b"Binary data: \x00\x01\x02\xFF\xFE\xFD with more bytes to test chunking and zstd compression.";
        fs::write(src.join("file1.txt"), file1_content).unwrap();
        fs::write(src.join("subdir").join("file2.bin"), file2_content).unwrap();

        let password = "SuperSecretPassword123!";
        create_archive_from_dir(&src, &archive_path, Some(password)).unwrap();

        extract_archive(&archive_path, &dest, Some(password)).unwrap();

        let extracted1 = fs::read(dest.join("file1.txt")).unwrap();
        let extracted2 = fs::read(dest.join("subdir").join("file2.bin")).unwrap();

        assert_eq!(extracted1, file1_content);
        assert_eq!(extracted2, file2_content);
    }

    #[test]
    fn test_wrong_password_returns_wrong_password() {
        let temp = TempDir::new().unwrap();
        let src = temp.path().join("src");
        let dest = temp.path().join("dest");
        let archive_path = temp.path().join("test.arkiv");

        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("file.txt"), b"Some secure data").unwrap();

        create_archive_from_dir(&src, &archive_path, Some("CorrectPassword")).unwrap();

        let err = extract_archive(&archive_path, &dest, Some("WrongPassword")).unwrap_err();
        match err {
            ArkivError::WrongPassword => (),
            other => panic!("Expected ArkivError::WrongPassword, got: {:?}", other),
        }
    }

    #[test]
    fn test_corrupt_archive_fails_extraction() {
        let temp = TempDir::new().unwrap();
        let src = temp.path().join("src");
        let dest = temp.path().join("dest");
        let archive_path = temp.path().join("test.arkiv");

        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("file.txt"), b"Some critical uncorrupt data").unwrap();

        create_archive_from_dir(&src, &archive_path, Some("TestPassword")).unwrap();

        // Flip one byte in the archive data (past the 31-byte header)
        let mut archive_bytes = fs::read(&archive_path).unwrap();
        assert!(archive_bytes.len() > 40);
        let flip_index = archive_bytes.len() - 5;
        archive_bytes[flip_index] ^= 0xFF;
        fs::write(&archive_path, &archive_bytes).unwrap();

        let res = extract_archive(&archive_path, &dest, Some("TestPassword"));
        assert!(res.is_err(), "Extraction must fail on corrupted archive");
        assert!(!dest.exists(), "Destination folder must not exist when extraction fails");
    }

    #[test]
    fn test_truncated_archive_is_rejected() {
        let temp = TempDir::new().unwrap();
        let src = temp.path().join("src");
        fs::create_dir_all(&src).unwrap();
        // Enough incompressible-ish data for several chunks
        let mut big = Vec::new();
        let mut x: u32 = 12345;
        for _ in 0..400_000 {
            x = x.wrapping_mul(1103515245).wrapping_add(12345);
            big.push((x >> 16) as u8);
        }
        fs::write(src.join("big.bin"), &big).unwrap();
        let archive_path = temp.path().join("t.arkiv");
        create_archive_from_dir(&src, &archive_path, Some("pw")).unwrap();

        // Drop the last chunk entirely (simulates an interrupted copy)
        let bytes = fs::read(&archive_path).unwrap();
        let header = 6 + 1 + SALT_LEN + NONCE_PREFIX_LEN;
        let mut offset = header;
        let mut last_start = header;
        while offset < bytes.len() {
            last_start = offset;
            let len = u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap()) as usize;
            offset += 4 + 1 + len;
        }
        fs::write(&archive_path, &bytes[..last_start]).unwrap();

        let dest = temp.path().join("out");
        assert!(extract_archive(&archive_path, &dest, Some("pw")).is_err());
        assert!(!dest.exists());
    }

    #[test]
    fn test_extract_into_existing_folder_keeps_existing_files() {
        let temp = TempDir::new().unwrap();
        let src = temp.path().join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("a.txt"), b"from archive").unwrap();
        let archive_path = temp.path().join("t.arkiv");
        create_archive_from_dir(&src, &archive_path, None).unwrap();

        let dest = temp.path().join("dest");
        fs::create_dir_all(&dest).unwrap();
        fs::write(dest.join("keep.txt"), b"precious").unwrap();
        fs::write(dest.join("a.txt"), b"existing a").unwrap();

        extract_archive(&archive_path, &dest, None).unwrap();
        assert_eq!(fs::read(dest.join("keep.txt")).unwrap(), b"precious");
        assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"existing a");
        assert_eq!(fs::read(dest.join("a (1).txt")).unwrap(), b"from archive");
    }

    #[test]
    fn test_create_from_file_list() {
        let temp = TempDir::new().unwrap();
        fs::create_dir_all(temp.path().join("d")).unwrap();
        fs::write(temp.path().join("one.txt"), b"1").unwrap();
        fs::write(temp.path().join("d/two.txt"), b"2").unwrap();
        let out = temp.path().join("sel.arkiv");
        create_archive_from_files(
            &[
                (temp.path().join("one.txt"), "one.txt".into()),
                (temp.path().join("d/two.txt"), "d/two.txt".into()),
            ],
            &out,
            None,
        )
        .unwrap();
        let dest = temp.path().join("x");
        extract_archive(&out, &dest, None).unwrap();
        assert_eq!(fs::read(dest.join("one.txt")).unwrap(), b"1");
        assert_eq!(fs::read(dest.join("d/two.txt")).unwrap(), b"2");
    }
}
