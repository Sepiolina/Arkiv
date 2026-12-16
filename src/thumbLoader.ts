import { getThumb } from "./api";

/**
 * Shared thumbnail loader.
 *
 * - Bounded LRU cache (MAX_CACHE entries) prevents unbounded memory growth when
 *   browsing large photo archives across sessions.
 * - O(1) queue deduplication and LIFO priority so fast scrolling decodes what
 *   the user is looking at right now.
 * - At most MAX_CONCURRENT requests run at the same time.
 */
const MAX_CONCURRENT = 4;
const MAX_QUEUE = 200;
const MAX_CACHE = 500;

const cache = new Map<number, string | null>();
const inFlight = new Set<number>();
const queued = new Set<number>();
const queue: number[] = [];
let active = 0;
const listeners = new Set<() => void>();

const notify = () => listeners.forEach((l) => l());

const putCache = (id: number, value: string | null) => {
  if (cache.has(id)) cache.delete(id);
  cache.set(id, value);
  while (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
};

const pump = () => {
  while (active < MAX_CONCURRENT && queue.length > 0) {
    const id = queue.pop()!; // LIFO: what the user is looking at now
    queued.delete(id);
    if (cache.has(id) || inFlight.has(id)) continue;
    inFlight.add(id);
    active++;
    getThumb(id)
      .then((url) => putCache(id, url ?? null))
      .catch(() => putCache(id, null))
      .finally(() => {
        inFlight.delete(id);
        active--;
        notify();
        pump();
      });
  }
};

/** Ask for thumbnails of these file ids (typically the visible ones). */
export const requestThumbs = (ids: number[]) => {
  let added = false;
  for (const id of ids) {
    if (cache.has(id) || inFlight.has(id)) continue;
    if (queued.has(id)) {
      const idx = queue.lastIndexOf(id);
      if (idx !== -1) queue.splice(idx, 1);
    } else {
      queued.add(id);
    }
    queue.push(id);
    added = true;
  }
  while (queue.length > MAX_QUEUE) {
    const dropped = queue.shift();
    if (dropped !== undefined) queued.delete(dropped);
  }
  if (added) pump();
};

export const getCachedThumb = (id: number): string | null | undefined => {
  const v = cache.get(id);
  if (v !== undefined) {
    // Refresh LRU recency in O(1).
    cache.delete(id);
    cache.set(id, v);
  }
  return v;
};

export const subscribeThumbs = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** Forget a cached thumbnail (e.g. after the file changed). */
export const invalidateThumb = (id: number) => {
  cache.delete(id);
};
