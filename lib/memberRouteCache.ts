import { isFresh, readShared, singleFlight, writeShared } from "@/lib/scanners/rvolSharedCache";

// Members-only routes cannot be held by the CDN (it would answer signed-out callers too), so
// the answers that used to be shared there are shared on the server instead: one stored copy
// per key for every member, rebuilt by the first reader once it is older than `maxAgeMs`.
// A copy lives at most 6 hours (the shared store's own limit).

/** `keep`: store the answer only when it returns true (for example, not a partial result). */
export async function sharedMemberAnswer<T>(key: string, maxAgeMs: number, build: () => Promise<T>, keep: (value: T) => boolean = () => true): Promise<T> {
  const storeKey = `member-route:${key}`;
  const entry = await readShared<T>(storeKey);
  if (entry && isFresh(entry, maxAgeMs)) return entry.value;
  return singleFlight(storeKey, async () => {
    const value = await build();
    if (keep(value)) await writeShared(storeKey, value);
    return value;
  });
}
