import { describe, expect, it } from "vitest";
import { getCatalogStatus, lockCatalog, setCatalogPassphrase, unlockCatalog } from "./api";

describe("catalog API in the browser preview", () => {
  it("reports an unlocked, unencrypted preview catalog", async () => {
    const s = await getCatalogStatus();
    expect(s).toMatchObject({ locked: false, encrypted: false, browserPreview: true });
  });

  it("lock/unlock are harmless no-ops", async () => {
    await expect(unlockCatalog("x")).resolves.toBeUndefined();
    await expect(lockCatalog()).resolves.toBeUndefined();
  });

  it("refuses to pretend it encrypted anything", async () => {
    await expect(setCatalogPassphrase(null, "long-enough-1")).rejects.toThrow(/desktop app/);
  });
});
