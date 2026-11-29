import { useCallback, useEffect, useReducer } from 'react';

/**
 * Loader hook for the admin v2 data layer, with a small shared cache.
 *
 *   const { data, loading, error, refetch } = useData(fetcher, ...args)
 *
 * - `fetcher` must be a stable function reference (module-level).
 * - Results are cached per fetcher + args and shared between components, so
 *   two widgets using the same query make one request.
 * - Stale-while-revalidate: when data is refetched, the old data stays on
 *   screen (`loading` is only true when there is nothing to show yet).
 * - Register real queries with defineQuery(fn, { tags, ttlMs }) and call
 *   invalidate(...tags) after a mutation to refresh every screen using them.
 * - Fetchers that were never registered behave like before (refetched on
 *   every mount), which keeps the mock pages unchanged.
 */

const meta = new WeakMap(); // fetcher -> { tags: string[], ttlMs: number }
const cache = new Map(); // fetcher -> Map<key, entry>

export function defineQuery(fn, { tags = [], ttlMs = 30_000 } = {}) {
  meta.set(fn, { tags, ttlMs });
  return fn;
}

function entryFor(fetcher, key) {
  let byKey = cache.get(fetcher);
  if (!byKey) {
    byKey = new Map();
    cache.set(fetcher, byKey);
  }
  let entry = byKey.get(key);
  if (!entry) {
    entry = { data: undefined, error: null, promise: null, fetchedAt: 0, stale: true, subs: new Set() };
    byKey.set(key, entry);
  }
  return entry;
}

const notify = (entry) => entry.subs.forEach((fn) => fn());

function load(fetcher, key, entry) {
  if (entry.promise) return entry.promise;
  entry.promise = Promise.resolve()
    .then(() => fetcher(...JSON.parse(key)))
    .then(
      (data) => {
        entry.data = data;
        entry.error = null;
      },
      (error) => {
        entry.error = error;
        console.warn('[admin-v2] data load failed:', error);
      },
    )
    .finally(() => {
      entry.promise = null;
      entry.fetchedAt = Date.now();
      entry.stale = false;
      notify(entry);
    });
  notify(entry);
  return entry.promise;
}

function isStale(fetcher, entry) {
  if (entry.stale) return true;
  const m = meta.get(fetcher);
  if (!m) return true; // unregistered (mock) fetchers: refetch on every mount
  return Date.now() - entry.fetchedAt > m.ttlMs;
}

/** Mark every cached query with one of these tags stale and refetch the ones on screen. */
export function invalidate(...tags) {
  cache.forEach((byKey, fetcher) => {
    const m = meta.get(fetcher);
    if (!m || !m.tags.some((t) => tags.includes(t))) return;
    byKey.forEach((entry, key) => {
      entry.stale = true;
      if (entry.subs.size) load(fetcher, key, entry);
    });
  });
}

/** Run a fetcher outside React and share the cache (e.g. CSV export, palette). */
export function fetchCached(fetcher, ...args) {
  const key = JSON.stringify(args);
  const entry = entryFor(fetcher, key);
  if (entry.data !== undefined && !isStale(fetcher, entry)) return Promise.resolve(entry.data);
  return load(fetcher, key, entry).then(() => {
    if (entry.error) throw entry.error;
    return entry.data;
  });
}

export function useData(fetcher, ...args) {
  const key = JSON.stringify(args);
  const [, rerender] = useReducer((n) => n + 1, 0);

  useEffect(() => {
    const entry = entryFor(fetcher, key);
    entry.subs.add(rerender);
    if (!entry.promise && isStale(fetcher, entry)) load(fetcher, key, entry);
    return () => {
      entry.subs.delete(rerender);
    };
  }, [fetcher, key]);

  const refetch = useCallback(() => {
    const entry = entryFor(fetcher, key);
    entry.stale = true;
    return load(fetcher, key, entry);
  }, [fetcher, key]);

  const entry = entryFor(fetcher, key);
  const hasData = entry.data !== undefined;
  return {
    data: hasData ? entry.data : null,
    loading: !hasData && !entry.error,
    error: hasData ? null : entry.error,
    refetch,
  };
}
