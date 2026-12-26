// A small in-memory share for an answer that is the same for every caller and worth keeping for a
// few seconds: one copy per key on this server instance.
//
// - A copy younger than `ttlMs` is handed back without loading again.
// - Callers that arrive while a load is running share that one load, as long as it started less
//   than `ttlMs` ago. A load that has run longer than that is left to finish for those already
//   waiting on it, and the next caller starts a new one: one stuck load never holds everyone up.
// - Age is counted from when the load STARTED, so "at most `ttlMs` old" is true of the data itself,
//   not only of the moment it arrived.
// - A load that fails is not kept: every caller waiting on it gets the error, the next one loads
//   again. `keep` can also turn away an answer that loaded but should not be kept (a partial one).
// - At most `maxEntries` copies: expired ones go first, then the oldest.
//
// It knows nothing about who is asking. A route that uses it for members' data must run its own
// access check on every request BEFORE reading from it.

export type ShortLivedShareOptions<T> = {
  /** How old a copy may be (counted from the start of its load) and still be handed back. */
  ttlMs: number;
  /** The most copies kept at once. */
  maxEntries: number;
  /** Keep the loaded answer only when this returns true. Default: always. */
  keep?: (value: T) => boolean;
};

export type ShortLivedShare<T> = {
  /** The fresh copy for this key, or the answer of one load shared by everyone who asks meanwhile. */
  get: (key: string, load: () => Promise<T>) => Promise<T>;
  /** The fresh copy for this key if there is one. Never loads. */
  peek: (key: string) => { value: T } | null;
  /** Stores a copy loaded elsewhere; `loadedAt` is when that load started. An older copy never replaces a newer one. */
  put: (key: string, value: T, loadedAt?: number) => void;
  /** Forgets everything, including loads still running (for tests). */
  clear: () => void;
};

type Entry<T> = { value: T; loadedAt: number };
type Flight<T> = { promise: Promise<T>; startedAt: number };

export function createShortLivedShare<T>(options: ShortLivedShareOptions<T>): ShortLivedShare<T> {
  const { ttlMs, maxEntries, keep = () => true } = options;
  const entries = new Map<string, Entry<T>>();
  const flights = new Map<string, Flight<T>>();
  // Bumped by clear(): a load that started before it must not store its answer afterwards.
  let generation = 0;

  const fresh = (entry: Entry<T> | undefined, now: number): entry is Entry<T> => !!entry && now - entry.loadedAt < ttlMs && now >= entry.loadedAt;

  function put(key: string, value: T, loadedAt = Date.now()) {
    const current = entries.get(key);
    if (current && current.loadedAt > loadedAt) return;
    // Delete first, so the key moves to the end: the map's order is then oldest stored first.
    entries.delete(key);
    const now = Date.now();
    for (const [otherKey, entry] of entries) if (!fresh(entry, now)) entries.delete(otherKey);
    while (entries.size >= maxEntries) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
    if (maxEntries > 0) entries.set(key, { value, loadedAt });
  }

  function peek(key: string) {
    const entry = entries.get(key);
    return fresh(entry, Date.now()) ? { value: entry.value } : null;
  }

  function get(key: string, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const entry = entries.get(key);
    if (fresh(entry, now)) return Promise.resolve(entry.value);
    const running = flights.get(key);
    if (running && now - running.startedAt < ttlMs && now >= running.startedAt) return running.promise;
    const startedIn = generation;
    let flight: Flight<T> | undefined;
    const run = async () => {
      try {
        // One tick later, so the load is on the books before it runs: even a load that throws at
        // once is taken off them again below, and its error is never handed to a later caller.
        await Promise.resolve();
        const value = await load();
        if (startedIn === generation && keep(value)) put(key, value, now);
        return value;
      } finally {
        if (flight && flights.get(key) === flight) flights.delete(key);
      }
    };
    flight = { promise: run(), startedAt: now };
    flights.set(key, flight);
    return flight.promise;
  }

  function clear() {
    generation += 1;
    entries.clear();
    flights.clear();
  }

  return { get, peek, put, clear };
}
