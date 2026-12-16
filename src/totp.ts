/**
 * Pure TypeScript offline RFC 6238 TOTP implementation (SHA-1 / HMAC-SHA1 + RFC 4648 Base32).
 * Zero network calls, zero external dependencies, works identically in desktop Tauri,
 * browser preview, and Vitest.
 */

export const DEFAULT_TOTP_DIGITS = 6;
export const DEFAULT_TOTP_PERIOD = 30;
export const DEFAULT_TOTP_SKEW = 1;

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

// ==================== Pure-JS SHA-1 & HMAC-SHA1 (RFC 3174 / 2104) ====================
// Used strictly for RFC 6238 TOTP interoperability with standard authenticator apps.

function rotl(n: number, bits: number): number {
  return ((n << bits) | (n >>> (32 - bits))) >>> 0;
}

function sha1(data: Uint8Array): Uint8Array {
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const len = data.length;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const msg = new Uint8Array(paddedLen);
  msg.set(data);
  msg[len] = 0x80;

  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const view = new DataView(msg.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  const w = new Uint32Array(80);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i++) {
      w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = ((b & c) | (~b & d)) >>> 0;
        k = 0x5a827999;
      } else if (i < 40) {
        f = (b ^ c ^ d) >>> 0;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = ((b & c) | (b & d) | (c & d)) >>> 0;
        k = 0x8f1bbcdc;
      } else {
        f = (b ^ c ^ d) >>> 0;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  // Best-effort clear working buffers.
  w.fill(0);
  msg.fill(0);
  return out;
}

function hmacSha1(key: Uint8Array, message: Uint8Array): Uint8Array {
  const block = new Uint8Array(64);
  if (key.length > 64) {
    block.set(sha1(key));
  } else {
    block.set(key);
  }
  const ipad = new Uint8Array(64 + message.length);
  const opad = new Uint8Array(64 + 20);
  for (let i = 0; i < 64; i++) {
    ipad[i] = block[i] ^ 0x36;
    opad[i] = block[i] ^ 0x5c;
  }
  ipad.set(message, 64);
  const inner = sha1(ipad);
  opad.set(inner, 64);
  const mac = sha1(opad);
  block.fill(0);
  ipad.fill(0);
  opad.fill(0);
  inner.fill(0);
  return mac;
}

// ==================== Base32 (RFC 4648) ====================

export function base32Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < bytes.length; i++) {
    buffer = (buffer << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(buffer >>> bits) & 0x1f];
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(buffer << (5 - bits)) & 0x1f];
  }
  return out;
}

export function base32Decode(input: string): Uint8Array {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "-" || ch === "=") {
      continue;
    }
    const idx = BASE32_ALPHABET.indexOf(ch.toUpperCase());
    if (idx === -1) {
      throw new Error("Secret key contains invalid Base32 characters (use A-Z and 2-7).");
    }
    buffer = (buffer << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >>> bits) & 0xff);
    }
  }
  if (out.length === 0) {
    throw new Error("Secret key is empty.");
  }
  return new Uint8Array(out);
}

// ==================== RFC 6238 TOTP ====================

export function generateSecretBase32(): string {
  const raw = new Uint8Array(20);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(raw);
  } else {
    for (let i = 0; i < raw.length; i++) raw[i] = Math.floor(Math.random() * 256);
  }
  return base32Encode(raw);
}

export function generateHotp(secret: Uint8Array, counter: number, digits = DEFAULT_TOTP_DIGITS): string {
  const d = Math.max(6, Math.min(8, Math.floor(digits)));
  const msg = new Uint8Array(8);
  const view = new DataView(msg.buffer);
  view.setUint32(0, Math.floor(counter / 0x100000000), false);
  view.setUint32(4, counter >>> 0, false);

  const mac = hmacSha1(secret, msg);
  const offset = mac[19] & 0x0f;
  const binCode =
    ((mac[offset] & 0x7f) << 24) |
    ((mac[offset + 1] & 0xff) << 16) |
    ((mac[offset + 2] & 0xff) << 8) |
    (mac[offset + 3] & 0xff);
  const mod = 10 ** d;
  return String((binCode >>> 0) % mod).padStart(d, "0");
}

export function generateTotp(
  secret: string | Uint8Array,
  unixSecs = Math.floor(Date.now() / 1000),
  digits = DEFAULT_TOTP_DIGITS,
  period = DEFAULT_TOTP_PERIOD,
): string {
  const key = typeof secret === "string" ? base32Decode(secret) : secret;
  const p = Math.max(1, Math.floor(period));
  const step = Math.floor(unixSecs / p);
  return generateHotp(key, step, digits);
}

export function totpRemainingSeconds(
  unixSecs = Math.floor(Date.now() / 1000),
  period = DEFAULT_TOTP_PERIOD,
): number {
  const p = Math.max(1, Math.floor(period));
  return p - (unixSecs % p);
}

/** Formats "123456" as "123 456" and "12345678" as "1234 5678" for readability. */
export function formatTotpCode(code: string): string {
  const clean = code.replace(/\s+/g, "");
  if (clean.length === 6) return `${clean.slice(0, 3)} ${clean.slice(3)}`;
  if (clean.length === 8) return `${clean.slice(0, 4)} ${clean.slice(4)}`;
  return clean;
}

/** Formats a Base32 secret in readable 4-character groups ("JBSW Y3DP ..."). */
export function formatSecretGroups(secret: string): string {
  const clean = secret.replace(/[\s-]+/g, "").toUpperCase();
  return clean.replace(/(.{4})(?=.)/g, "$1 ");
}

export function verifyTotp(
  secret: string | Uint8Array,
  code: string,
  unixSecs = Math.floor(Date.now() / 1000),
  digits = DEFAULT_TOTP_DIGITS,
  period = DEFAULT_TOTP_PERIOD,
  skew = DEFAULT_TOTP_SKEW,
): boolean {
  const clean = code.replace(/[\s-]+/g, "");
  if (!/^\d+$/.test(clean) || clean.length !== digits) return false;
  const key = typeof secret === "string" ? base32Decode(secret) : secret;
  const p = Math.max(1, Math.floor(period));
  const step = Math.floor(unixSecs / p);
  let matched = false;
  for (let s = Math.max(0, step - skew); s <= step + skew; s++) {
    const expected = generateHotp(key, s, digits);
    let diff = 0;
    for (let i = 0; i < expected.length; i++) {
      diff |= expected.charCodeAt(i) ^ clean.charCodeAt(i);
    }
    if (diff === 0) matched = true;
  }
  return matched;
}

// ==================== otpauth:// URI ====================

export interface ParsedTotpUri {
  issuer: string;
  account: string;
  secret: string;
  digits: number;
  period: number;
}

export function buildOtpauthUri(
  issuer: string,
  account: string,
  secret: string,
  digits = DEFAULT_TOTP_DIGITS,
  period = DEFAULT_TOTP_PERIOD,
): string {
  const enc = encodeURIComponent;
  const label = issuer ? `${enc(issuer)}:${enc(account)}` : enc(account);
  const cleanSecret = secret.replace(/[\s=-]+/g, "").toUpperCase();
  let uri = `otpauth://totp/${label}?secret=${cleanSecret}&digits=${digits}&period=${period}`;
  if (issuer) uri += `&issuer=${enc(issuer)}`;
  return uri;
}

export function parseOtpauthUri(uri: string): ParsedTotpUri {
  const trimmed = uri.trim();
  const match = /^otpauth:\/\/totp\/([^?]+)\?(.+)$/i.exec(trimmed);
  if (!match) {
    throw new Error("Enter a valid otpauth://totp/ link.");
  }
  const rawLabel = decodeURIComponent(match[1]);
  const colonIdx = rawLabel.indexOf(":");
  let issuer = colonIdx >= 0 ? rawLabel.slice(0, colonIdx).trim() : "";
  const account = (colonIdx >= 0 ? rawLabel.slice(colonIdx + 1) : rawLabel).trim();

  const params = new URLSearchParams(match[2]);
  const secret = (params.get("secret") || "").replace(/[\s=-]+/g, "").toUpperCase();
  if (!secret) throw new Error("The otpauth link is missing its secret parameter.");
  base32Decode(secret); // validate

  const paramIssuer = params.get("issuer")?.trim();
  if (paramIssuer) issuer = paramIssuer;

  const alg = (params.get("algorithm") || "").trim().toUpperCase();
  if (alg && alg !== "SHA1" && alg !== "SHA-1") {
    throw new Error(`Unsupported TOTP algorithm "${alg}". Standard SHA-1 TOTP is supported.`);
  }

  const parsedDigits = Number(params.get("digits") || DEFAULT_TOTP_DIGITS);
  const digits = parsedDigits === 8 ? 8 : 6;
  const parsedPeriod = Number(params.get("period") || DEFAULT_TOTP_PERIOD);
  const period = Number.isFinite(parsedPeriod) && parsedPeriod >= 15 && parsedPeriod <= 120 ? Math.floor(parsedPeriod) : DEFAULT_TOTP_PERIOD;

  return {
    issuer: issuer || "Account",
    account: account || "Default",
    secret,
    digits,
    period,
  };
}

const RECOVERY_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export function generateRecoveryCodes(count = 8): string[] {
  const out: string[] = [];
  const buf = new Uint8Array(8);
  for (let i = 0; i < count; i++) {
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      crypto.getRandomValues(buf);
    } else {
      for (let j = 0; j < 8; j++) buf[j] = Math.floor(Math.random() * 256);
    }
    let code = "";
    for (let j = 0; j < 8; j++) {
      if (j === 4) code += "-";
      code += RECOVERY_ALPHABET[buf[j] & 0x1f];
    }
    out.push(code);
  }
  return out;
}
