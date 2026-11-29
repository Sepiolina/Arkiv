import { getThumb } from "./api";

/**
 * Shared thumbnail loader.
 *
 * - Results are cached for the whole session (also across page switches).
 * - Each file is requested at most once, even if many components ask for it.
 * - At most MAX_CONCURRENT requests run at the same time, newest requests
 *   first, so scrolling quickly doesn't queue up thousands of decodes.
 */
const MAX_CONCURRENT = 4;
const MAX_QUEUE = 200;

const cache = new Map<number, string | null>();
const inFlight = new Set<number>();
let queue: number[] = [];
let active = 0;
const listeners = new Set<() => void>();

const notify = () => listeners.forEach((l) => l());

const pump = () => {
  while (active < MAX_CONCURRENT && queue.length > 0) {
    const id = queue.pop()!; // LIFO: what the user is looking at now
    if (cache.has(id) || inFlight.has(id)) continue;
    inFlight.add(id);
    active++;
    getThumb(id)
      .then((url) => cache.set(id, url ?? null))
      .catch(() => cache.set(id, null))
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
    queue = queue.filter((q) => q !== id);
    queue.push(id);
    added = true;
  }
  if (queue.length > MAX_QUEUE) queue = queue.slice(queue.length - MAX_QUEUE);
  if (added) pump();
};

export const getCachedThumb = (id: number): string | null | undefined => cache.get(id);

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
