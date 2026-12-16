import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  formatSecretGroups,
  formatTotpCode,
  generateRecoveryCodes,
  generateSecretBase32,
  generateTotp,
  parseOtpauthUri,
  totpRemainingSeconds,
  verifyTotp,
} from "./totp";
import { encodeQr } from "./qr";

describe("RFC 6238 offline TOTP", () => {
  const rfcSecret = new TextEncoder().encode("12345678901234567890");

  it("matches official RFC 6238 Appendix B test vectors", () => {
    expect(generateTotp(rfcSecret, 59, 8, 30)).toBe("94287082");
    expect(generateTotp(rfcSecret, 1_111_111_109, 8, 30)).toBe("07081804");
    expect(generateTotp(rfcSecret, 1_111_111_111, 8, 30)).toBe("14050471");
    expect(generateTotp(rfcSecret, 1_234_567_890, 8, 30)).toBe("89005924");
    expect(generateTotp(rfcSecret, 2_000_000_000, 8, 30)).toBe("69279037");
    expect(generateTotp(rfcSecret, 20_000_000_000, 8, 30)).toBe("65353130");
    expect(generateTotp(rfcSecret, 59, 6, 30)).toBe("287082");
    expect(generateTotp(rfcSecret, 1_234_567_890, 6, 30)).toBe("005924");
  });

  it("encodes and decodes RFC 4648 Base32 tolerating whitespace, hyphens and case", () => {
    const b32 = base32Encode(rfcSecret);
    expect(b32).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(Array.from(base32Decode(b32))).toEqual(Array.from(rfcSecret));
    expect(Array.from(base32Decode("gezd-gnbv gy3t qojq gezdgnbvgy3tqojq==="))).toEqual(Array.from(rfcSecret));
    expect(() => base32Decode("INVALID!1089")).toThrow();
  });

  it("verifies codes within ±1 step clock skew and rejects expired or malformed codes", () => {
    const t = 1_700_000_000;
    const nowCode = generateTotp(rfcSecret, t, 6, 30);
    const prevCode = generateTotp(rfcSecret, t - 30, 6, 30);
    const nextCode = generateTotp(rfcSecret, t + 30, 6, 30);
    const oldCode = generateTotp(rfcSecret, t - 90, 6, 30);

    expect(verifyTotp(rfcSecret, nowCode, t)).toBe(true);
    expect(verifyTotp(rfcSecret, formatTotpCode(nowCode), t)).toBe(true);
    expect(verifyTotp(rfcSecret, prevCode, t)).toBe(true);
    expect(verifyTotp(rfcSecret, nextCode, t)).toBe(true);
    expect(verifyTotp(rfcSecret, oldCode, t)).toBe(false);
    expect(verifyTotp(rfcSecret, "12345", t)).toBe(false);
    expect(verifyTotp(rfcSecret, "abcdef", t)).toBe(false);
  });

  it("builds and parses otpauth://totp/ URIs and formats helpers", () => {
    const secret = generateSecretBase32();
    expect(secret.length).toBe(32); // 160 bits = 32 base32 chars
    const uri = buildOtpauthUri("Arkiv", "My Catalog", secret, 6, 30);
    const parsed = parseOtpauthUri(uri);
    expect(parsed.issuer).toBe("Arkiv");
    expect(parsed.account).toBe("My Catalog");
    expect(parsed.secret).toBe(secret);
    expect(parsed.digits).toBe(6);
    expect(parsed.period).toBe(30);
    expect(formatTotpCode("123456")).toBe("123 456");
    expect(formatSecretGroups("JBSWY3DPEHPK3PXP")).toBe("JBSW Y3DP EHPK 3PXP");
    expect(totpRemainingSeconds(25, 30)).toBe(5);
  });

  it("generates distinct recovery codes in XXXX-XXXX format", () => {
    const codes = generateRecoveryCodes(8);
    expect(codes).toHaveLength(8);
    for (const c of codes) {
      expect(c).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    }
    expect(new Set(codes).size).toBe(8);
  });
});

describe("Offline QR code encoder", () => {
  it("encodes short and long otpauth URIs with valid finder and timing patterns", () => {
    const shortQr = encodeQr("otpauth://totp/Arkiv:Catalog?secret=JBSWY3DPEHPK3PXP&issuer=Arkiv");
    expect(shortQr.size).toBeGreaterThanOrEqual(29);
    expect(shortQr.modules.length).toBe(shortQr.size * shortQr.size);

    // Top-left 7x7 finder outer ring must be dark, inner 3x3 center must be dark.
    for (let i = 0; i < 7; i++) {
      expect(shortQr.modules[0 * shortQr.size + i]).toBe(1);
      expect(shortQr.modules[6 * shortQr.size + i]).toBe(1);
      expect(shortQr.modules[i * shortQr.size + 0]).toBe(1);
      expect(shortQr.modules[i * shortQr.size + 6]).toBe(1);
    }
    expect(shortQr.modules[3 * shortQr.size + 3]).toBe(1);

    // Timing pattern alternates starting dark at (6, 8)
    expect(shortQr.modules[6 * shortQr.size + 8]).toBe(1);
    expect(shortQr.modules[6 * shortQr.size + 9]).toBe(0);

    // Longer URI (Version 7+) with version info blocks encodes cleanly too.
    const longUri = buildOtpauthUri(
      "Arkiv Portable Encrypted Vault",
      "user.with.long.email@organization.example.com",
      "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
      6,
      30,
    );
    const longQr = encodeQr(longUri);
    expect(longQr.size).toBeGreaterThanOrEqual(45);
  });
});
