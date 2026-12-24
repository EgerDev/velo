/**
 * Share one expensive async value: concurrent callers get the same promise, a
 * success is held for `ttlMs`, and a failure is replayed for `failureMs`
 * instead of redoing the work for every caller while the cause persists.
 */
export function holdPromise<T>(
  create: () => Promise<T>,
  opts: { ttlMs: number; failureMs: number; now?: () => number },
): () => Promise<T> {
  const now = opts.now ?? Date.now;
  let held: { promise: Promise<T>; expires: number } | null = null;
  return () => {
    if (held && now() < held.expires) return held.promise;
    const entry = { promise: create(), expires: now() + opts.ttlMs };
    held = entry;
    entry.promise.catch(() => {
      entry.expires = now() + opts.failureMs;
    });
    return entry.promise;
  };
}
