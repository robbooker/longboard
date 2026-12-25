import { randomUUID } from "node:crypto";
import { readShared, singleFlight, writeShared } from "@/lib/scanners/rvolSharedCache";

// Members-only routes cannot be held by the CDN (it would answer signed-out callers too), so
// the answers that used to be shared there are shared on the server instead: one stored copy
// per key for every member, in the scanner's shared store (Vercel Runtime Cache).
//
// - Fresh copy (younger than `freshMs`): served as is.
// - Older copy, still within `staleMs` more, and the route gave a `defer`: served at once and
//   rebuilt afterwards, as the CDN's stale-while-revalidate did. One rebuild per key at a time:
//   requests on the same server share it, and a short claim in the store keeps other servers
//   from starting their own.
// - No copy, or one older than that: rebuilt before answering (requests on the same server share
//   the one rebuild).
//
// The store holds at most 2 MB per item, so an answer is stored as text in pieces well under
// that, with a small head entry that names them. A failed write is logged, never silent.

const PIECE_CHARS = 400_000; // at most 1.2 MB as UTF-8, under the store's 2 MB item limit
const MAX_PIECES = 24;
const DEFAULT_TTL_SECONDS = 6 * 60 * 60;
const CLAIM_MS = 2 * 60_000;

type Head = { id: string; pieces: number };
type Stored<T> = { value: T; computedAt: number };

export type SharedMemberAnswerOptions<T> = {
  /** How old a copy may be and still be served without a rebuild. */
  freshMs: number;
  /** How much older than that a copy may be served while it is rebuilt afterwards (needs `defer`). */
  staleMs?: number;
  /** Runs work after the response is sent (the route passes next/server's `after`). */
  defer?: (work: () => Promise<void>) => void;
  /** Store the answer only when this returns true (for example, not a partial result). */
  keep?: (value: T) => boolean;
  /** How long the stored copy is kept. Default: 6 hours, or long enough to cover freshMs + staleMs. */
  ttlSeconds?: number;
};

const storeKey = (key: string) => `member-route:${key}`;

async function readAnswer<T>(key: string): Promise<Stored<T> | null> {
  const head = await readShared<Head>(storeKey(key));
  if (!head || typeof head.value?.id !== "string" || !Number.isInteger(head.value.pieces)) return null;
  const { id, pieces } = head.value;
  if (pieces < 1 || pieces > MAX_PIECES) return null;
  const parts = await Promise.all(Array.from({ length: pieces }, (_, index) => readShared<string>(`${storeKey(key)}:${id}:${index}`)));
  if (parts.some((part) => !part || typeof part.value !== "string")) return null;
  try {
    return { value: JSON.parse(parts.map((part) => part!.value).join("")) as T, computedAt: head.computedAt };
  } catch {
    return null;
  }
}

async function writeAnswer<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
  const text = JSON.stringify(value);
  const pieces = Math.max(1, Math.ceil(text.length / PIECE_CHARS));
  if (pieces > MAX_PIECES) {
    console.error("member_route_cache_write_failed", key.split(":")[0], `answer too large to share (${text.length} characters)`);
    return;
  }
  const id = randomUUID();
  const computedAt = Date.now();
  // Pieces first, head last: a reader never sees a head whose pieces are not there yet.
  const written = await Promise.all(Array.from({ length: pieces }, (_, index) => writeShared(`${storeKey(key)}:${id}:${index}`, text.slice(index * PIECE_CHARS, (index + 1) * PIECE_CHARS), computedAt, ttlSeconds)));
  const stored = written.every(Boolean) && (await writeShared<Head>(storeKey(key), { id, pieces }, computedAt, ttlSeconds));
  if (!stored) console.error("member_route_cache_write_failed", key.split(":")[0], `${pieces} piece(s), ${text.length} characters`);
}

function rebuild<T>(key: string, build: () => Promise<T>, keep: (value: T) => boolean, ttlSeconds: number): Promise<T> {
  return singleFlight(storeKey(key), async () => {
    const value = await build();
    if (keep(value)) await writeAnswer(key, value, ttlSeconds);
    return value;
  });
}

/** Whether this server may start the background rebuild: false while another one's claim is recent. */
async function claimRebuild(key: string): Promise<boolean> {
  const claimKey = `${storeKey(key)}:rebuilding`;
  const claim = await readShared<string>(claimKey);
  if (claim && Date.now() - claim.computedAt < CLAIM_MS) return false;
  await writeShared(claimKey, randomUUID(), Date.now(), Math.ceil(CLAIM_MS / 1000));
  return true;
}

const rebuildingHere = new Set<string>();

export async function sharedMemberAnswer<T>(key: string, build: () => Promise<T>, options: SharedMemberAnswerOptions<T>): Promise<T> {
  const { freshMs, staleMs = 0, defer, keep = () => true } = options;
  const ttlSeconds = options.ttlSeconds ?? Math.max(DEFAULT_TTL_SECONDS, Math.ceil((freshMs + staleMs) / 1000));
  const entry = await readAnswer<T>(key);
  const age = entry ? Date.now() - entry.computedAt : Infinity;
  if (entry && age <= freshMs) return entry.value;
  if (entry && defer && age <= freshMs + staleMs) {
    if (!rebuildingHere.has(key)) {
      rebuildingHere.add(key);
      defer(async () => {
        try {
          if (await claimRebuild(key)) await rebuild(key, build, keep, ttlSeconds);
        } catch (error) {
          console.error("member_route_cache_rebuild_failed", key.split(":")[0], error instanceof Error ? error.message : error);
        } finally {
          rebuildingHere.delete(key);
        }
      });
    }
    return entry.value;
  }
  return rebuild(key, build, keep, ttlSeconds);
}
