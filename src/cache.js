// Remembers answers for a while, so many screens cause only one request to
// Irish Rail. Requests for the same thing at the same moment share one call.

export function createCache({ clock = Date.now, limit = 2000 } = {}) {
  const entries = new Map();
  return async function cached(key, lifetimeMs, load) {
    const found = entries.get(key);
    if (found && clock() < found.expires) return found.promise;
    const entry = { expires: Infinity };
    entry.promise = Promise.resolve().then(load).then((value) => {
      const at = clock();
      entry.expires = at + lifetimeMs;
      return { value, at };
    });
    entries.delete(key);
    entries.set(key, entry);
    if (entries.size > limit) entries.delete(entries.keys().next().value);
    // A failure must not be remembered, or one bad minute becomes many.
    entry.promise.catch(() => { if (entries.get(key) === entry) entries.delete(key); });
    return entry.promise;
  };
}

/** Runs `work` over a list, only a few at a time, to be polite to the feed. */
export async function inBatches(items, size, work) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return results;
}
