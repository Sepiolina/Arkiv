import { getThumb } from "./api";

/**
 * Shared thumbnail loader.
 *
 * - Bounded LRU cache (MAX_CACHE entries) prevents unbounded memory growth when
 *   browsing large photo archives across sessions.
 * - O(1) queue deduplication and LIFO priority so fast scrolling decodes what
 *   the user is looking at right now.
 * - At most MAX_CONCURRENT requests run at the same time.
 * - Coalesces listener notifications to at most one per frame.
 * - Retries failed thumbnails after RETRY_MS so transient errors recover.
 */
const MAX_CONCURRENT = 4;
// More than the gallery shows at once on a very large screen.
const MAX_QUEUE = 600;
const MAX_CACHE = 1200;
const RETRY_MS = 30_000;

const cache = new Map<number, string | null>();
const failedAt = new Map<number, number>();
const inFlight = new Set<number>();
const queued = new Set<number>();
const queue: number[] = [];
let active = 0;
let notifyPending = false;
const listeners = new Set<() => void>();
/** Asked for while the drive was away: only a kept picture could be found. */
const askedAway = new Set<number>();

const notify = () => {
  notifyPending = false;
  listeners.forEach((l) => l());
};

const scheduleNotify = () => {
  if (notifyPending) return;
  notifyPending = true;
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(notify);
  } else {
    setTimeout(notify, 16);
  }
};

const putCache = (id: number, value: string | null) => {
  if (cache.has(id)) cache.delete(id);
  cache.set(id, value);
  while (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
    failedAt.delete(oldest);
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
      .then((url) => {
        failedAt.delete(id);
        putCache(id, url ?? null);
      })
      .catch(() => {
        putCache(id, null);
        failedAt.set(id, Date.now());
      })
      .finally(() => {
        inFlight.delete(id);
        active--;
        scheduleNotify();
        pump();
      });
  }
};

/** Ask for thumbnails of these file ids (typically the visible ones). */
export const requestThumbs = (ids: number[], away = false) => {
  let added = false;
  const now = Date.now();
  for (const id of ids) {
    if (away) askedAway.add(id);
    else if (askedAway.delete(id) && cache.get(id) === null) cache.delete(id); // the drive is back
    if (inFlight.has(id)) continue;
    if (cache.has(id)) {
      const failed = failedAt.get(id);
      if (failed !== undefined && now - failed >= RETRY_MS) {
        cache.delete(id);
        failedAt.delete(id);
      } else {
        continue;
      }
    }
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

/** Same, without marking it as used: safe while drawing. */
export const peekThumb = (id: number): string | null | undefined => cache.get(id);

export const subscribeThumbs = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** Forget a cached thumbnail (e.g. after the file changed). */
export const invalidateThumb = (id: number) => {
  cache.delete(id);
  failedAt.delete(id);
  scheduleNotify();
};

/** Reset loader state (tests only). */
export const __resetThumbsForTests = () => {
  cache.clear();
  failedAt.clear();
  askedAway.clear();
  inFlight.clear();
  queued.clear();
  queue.length = 0;
  listeners.clear();
  active = 0;
  notifyPending = false;
};
