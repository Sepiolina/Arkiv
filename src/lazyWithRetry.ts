import React, { useState } from "react";

export async function retry<T>(fn: () => Promise<T>, retries = 2, delayMs = 400): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

/**
 * A page loaded when first needed. After `preload()` it draws at once: plain
 * `React.lazy` always shows its placeholder for a moment, even when the code is there.
 */
export function lazyWithRetry<M, P extends object>(factory: () => Promise<M>, pick: (module: M) => React.FC<P>) {
  let ready: React.FC<P> | null = null;
  const load = () =>
    retry(factory).then((m) => {
      ready = pick(m);
      return { default: ready };
    });
  const Lazy = React.lazy(load) as unknown as React.FC<P>;
  const Page: React.FC<P> & { preload: () => Promise<unknown> } = (props) => {
    // Chosen once: changing it later would start the page over.
    const [C] = useState<React.FC<P>>(() => ready ?? Lazy);
    return React.createElement(C, props);
  };
  Page.preload = load;
  return Page;
}
