import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({
  getThumb: vi.fn(),
}));

import { getThumb } from "./api";
import {
  __resetThumbsForTests,
  getCachedThumb,
  requestThumbs,
  subscribeThumbs,
} from "./thumbLoader";

const mockedGetThumb = vi.mocked(getThumb);

describe("thumbLoader", () => {
  beforeEach(() => {
    __resetThumbsForTests();
    mockedGetThumb.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("deduplicates duplicate ids requested twice", async () => {
    mockedGetThumb.mockImplementation(async (id) => `data:image/png;base64,${id}`);

    requestThumbs([1, 2, 1]);
    requestThumbs([2, 1]);

    await vi.waitFor(() => {
      expect(getCachedThumb(1)).toBe("data:image/png;base64,1");
      expect(getCachedThumb(2)).toBe("data:image/png;base64,2");
    });

    expect(mockedGetThumb).toHaveBeenCalledTimes(2);
  });

  it("batches notifications when multiple thumbnails resolve together", async () => {
    const listener = vi.fn();
    subscribeThumbs(listener);

    mockedGetThumb.mockImplementation(async (id) => `thumb-${id}`);

    requestThumbs([10, 11, 12]);

    await vi.waitFor(() => {
      expect(getCachedThumb(10)).toBe("thumb-10");
      expect(getCachedThumb(11)).toBe("thumb-11");
      expect(getCachedThumb(12)).toBe("thumb-12");
      expect(listener).toHaveBeenCalled();
    });

    expect(listener.mock.calls.length).toBeLessThan(3);
  });

  it("caches rejected ids briefly and retries after 30s", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    mockedGetThumb.mockRejectedValueOnce(new Error("transient IO error"));

    requestThumbs([99]);

    await vi.waitFor(() => {
      expect(getCachedThumb(99)).toBeNull();
    });
    expect(mockedGetThumb).toHaveBeenCalledTimes(1);

    // Immediately requesting again does not refetch.
    requestThumbs([99]);
    expect(mockedGetThumb).toHaveBeenCalledTimes(1);

    // Advance 30s and retry succeeds.
    now += 30_000;
    mockedGetThumb.mockResolvedValueOnce("data:image/png;base64,ok");
    requestThumbs([99]);

    await vi.waitFor(() => {
      expect(getCachedThumb(99)).toBe("data:image/png;base64,ok");
    });
    expect(mockedGetThumb).toHaveBeenCalledTimes(2);
  });
});
