import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogStatus } from "./types";

vi.mock("./api", () => ({
  getCatalogStatus: vi.fn(),
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

import { getCatalogStatus } from "./api";
import { __resetHealthForTests, checkHealthNow, useHealth } from "./health";
import { renderHook, act } from "@testing-library/react";

const mockStatus = vi.mocked(getCatalogStatus);

const baseStatus = (over: Partial<CatalogStatus> = {}): CatalogStatus => ({
  path: "/tmp/arkiv_catalog.db",
  exists: true,
  encrypted: false,
  locked: false,
  plaintextLeftovers: [],
  error: null,
  saveError: null,
  ...over,
});

describe("health monitor", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetHealthForTests();
    mockStatus.mockReset();
  });

  afterEach(() => {
    __resetHealthForTests();
    vi.useRealTimers();
  });

  it("reports ok when catalog status has no errors", async () => {
    mockStatus.mockResolvedValueOnce(baseStatus());
    const { result } = renderHook(() => useHealth());

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.status).toBe("ok");
    expect(result.current.catalogError).toBeNull();
    expect(result.current.saveError).toBeNull();
  });

  it("reports error when saveError is present", async () => {
    mockStatus.mockResolvedValueOnce(baseStatus({ saveError: "disk full" }));
    const { result } = renderHook(() => useHealth());

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.status).toBe("error");
    expect(result.current.saveError).toBe("disk full");
  });

  it("reports busy after two consecutive timeouts", async () => {
    mockStatus.mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(() => useHealth());

    // First check started on subscribe
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(result.current.failures).toBe(1);
    expect(result.current.status).toBe("unknown");

    // Second check times out -> busy
    const p2 = checkHealthNow();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
      await p2;
    });
    expect(result.current.failures).toBe(2);
    expect(result.current.status).toBe("busy");
  });
});
