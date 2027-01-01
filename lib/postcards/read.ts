import type { SupabaseClient } from "@supabase/supabase-js";
const KEEP_MAX = 500;

/**
 * Reads by key, shared: a value read in the last `keepMs` is reused, keys being read right now are
 * waited for instead of read again, and the rest go to `load` in one call. `load` answers with the
 * keys it found; a key it didn't find is not kept (it is read again next time). When `load` fails
 * the read fails for everyone waiting on it, and nothing is kept.
 */
export function sharedReads<V>(keepMs: number, max = KEEP_MAX) {
  const kept = new Map<string, { at: number; value: V }>();
  const flying = new Map<string, Promise<V | undefined>>();
  return {
    forget() {
      kept.clear();
      flying.clear();
    },
    async read(
      keys: string[],
      load: (missing: string[]) => Promise<Map<string, V>>,
      now = Date.now(),
    ): Promise<Map<string, V>> {
      const out = new Map<string, V>();
      const waits: Promise<void>[] = [];
      const missing: string[] = [];
      for (const key of new Set(keys)) {
        const hit = kept.get(key);
        if (hit && now - hit.at < keepMs) out.set(key, hit.value);
        else if (flying.has(key))
          waits.push(flying.get(key)!.then((value) => void (value !== undefined && out.set(key, value))));
        else missing.push(key);
      }
      if (missing.length) {
        const batch = Promise.resolve()
          .then(() => load(missing))
          .then((found) => {
            for (const [key, value] of found) {
              kept.delete(key);
              kept.set(key, { at: now, value });
            }
            for (const key of kept.keys()) {
              if (kept.size <= max) break;
              kept.delete(key);
            }
            return found;
          });
        for (const key of missing) {
          const one = batch
            .then((found) => found.get(key))
            .finally(() => flying.get(key) === one && flying.delete(key));
          // The batch's failure is reported through `waits` below; this copy must not go unhandled.
          one.catch(() => undefined);
          flying.set(key, one);
          waits.push(one.then((value) => void (value !== undefined && out.set(key, value))));
        }
      }
      await Promise.all(waits);
      return out;
    },
  };
}

export function postcardReader<T>(table: string, keepMs = 600000) {
  const cache = sharedReads<T>(keepMs);
  return {
    forget: cache.forget,
    read(db: SupabaseClient, ids: string[]) {
      return cache.read(ids, async (missing) => {
        const { data, error } = await db.from(table).select("message_id, data").in("message_id", missing);
        if (error) throw new Error("postcards_unavailable");
        return new Map((data ?? []).map((row) => [row.message_id, row.data as T]));
      });
    },
  };
}
