import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelClipboardClear,
  copySensitive,
  estimatePasswordBits,
  generatePassphrase,
  getCatalogAutoLockMinutes,
  getCatalogLockOnHide,
  passwordStrength,
  setCatalogAutoLockMinutes,
  setCatalogLockOnHide,
} from "./security";

describe("security helpers", () => {
  afterEach(() => {
    cancelClipboardClear();
    vi.useRealTimers();
    localStorage.clear();
  });

  it("generates strong 5-word passphrases with numeric suffix", () => {
    const p1 = generatePassphrase(5);
    const p2 = generatePassphrase(5);
    expect(p1).toMatch(/^[a-z]+(-[a-z]+){4}-\d{2}$/);
    expect(p1).not.toBe(p2);
    expect(passwordStrength(estimatePasswordBits(p1)).label).toBe("Excellent");
  });

  it("auto-clears copied sensitive text from the clipboard after the timeout", async () => {
    vi.useFakeTimers();
    let clip = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn(async (s: string) => {
          clip = s;
        }),
        readText: vi.fn(async () => clip),
      },
    });

    const ok = await copySensitive("123456", 5000);
    expect(ok).toBe(true);
    expect(clip).toBe("123456");

    await vi.advanceTimersByTimeAsync(5000);
    expect(clip).toBe("");
  });

  it("persists catalog auto-lock preferences", () => {
    expect(getCatalogAutoLockMinutes()).toBe(15);
    setCatalogAutoLockMinutes(30);
    expect(getCatalogAutoLockMinutes()).toBe(30);

    expect(getCatalogLockOnHide()).toBe(false);
    setCatalogLockOnHide(true);
    expect(getCatalogLockOnHide()).toBe(true);
  });
});
