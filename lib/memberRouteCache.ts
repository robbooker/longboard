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
const TTL_MARGIN_SECONDS = 5 * 60;
const CLAIM_MS = 2 * 60_000;

// The store hashes keys to 32 bits, so every stored value names the key (and copy) it belongs to
// and a reader checks it: another key's data is never returned, only treated as missing.
type Head = { key: string; id: string; pieces: number };
type Piece = { key: string; id: string; index: number; text: string };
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
  /** How long the stored copy is kept. Default: as long as it can be served (freshMs + staleMs), plus 5 minutes. */
  ttlSeconds?: number;
};

const storeKey = (key: string) => `member-route:${key}`;
const pieceKey = (key: string, id: string, index: number) => `${storeKey(key)}:${id}:${index}`;

/** One retry: a read that failed once (the store answers "nothing" for a failure too) need not force a rebuild. */
async function readTwice<V>(key: string) {
  return (await readShared<V>(key)) ?? (await readShared<V>(key));
}

/** The stored copy's text, or null when any of it is missing or belongs to something else. */
async function readText(key: string): Promise<{ text: string; id: string; computedAt: number } | null> {
  const head = await readTwice<Head>(storeKey(key));
  const info = head?.value;
  if (!head || !info || info.key !== key || typeof info.id !== "string" || !Number.isInteger(info.pieces)) return null;
  if (info.pieces < 1 || info.pieces > MAX_PIECES) return null;
  const parts = await Promise.all(Array.from({ length: info.pieces }, (_, index) => readTwice<Piece>(pieceKey(key, info.id, index))));
  let text = "";
  for (const [index, part] of parts.entries()) {
    const piece = part?.value;
    if (!piece || piece.key !== key || piece.id !== info.id || piece.index !== index || typeof piece.text !== "string") return null;
    text += piece.text;
  }
  return { text, id: info.id, computedAt: head.computedAt };
}

async function readAnswer<T>(key: string): Promise<Stored<T> | null> {
  const stored = await readText(key);
  if (!stored) return null;
  try {
    return { value: JSON.parse(stored.text) as T, computedAt: stored.computedAt };
  } catch {
    return null;
  }
}

/** Cuts text into pieces, never between the two halves of one character (a surrogate pair). */
function cut(text: string): string[] {
  const pieces: string[] = [];
  for (let start = 0; start < text.length; ) {
    let end = Math.min(text.length, start + PIECE_CHARS);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    pieces.push(text.slice(start, end));
    start = end;
  }
  return pieces.length ? pieces : [""];
}

async function writeAnswer<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
  const text = JSON.stringify(value);
  const pieces = cut(text);
  if (pieces.length > MAX_PIECES) {
    console.error("member_route_cache_write_failed", key.split(":")[0], `answer too large to share (${text.length} characters)`);
    return;
  }
  const id = randomUUID();
  const computedAt = Date.now();
  // Pieces first, head last: a reader never sees a head whose pieces are not there yet.
  const written = await Promise.all(pieces.map((piece, index) => writeShared<Piece>(pieceKey(key, id, index), { key, id, index, text: piece }, computedAt, ttlSeconds)));
  const accepted = written.every(Boolean) && (await writeShared<Head>(storeKey(key), { key, id, pieces: pieces.length }, computedAt, ttlSeconds));
  // The store can drop a write without saying so, so read the copy back (once per rebuild, never on a member's read).
  const stored = accepted ? await readText(key) : null;
  if (!stored || stored.id !== id || stored.text !== text) {
    console.error("member_route_cache_write_failed", key.split(":")[0], `${pieces.length} piece(s), ${text.length} characters`);
  }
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
  const ttlSeconds = options.ttlSeconds ?? Math.ceil((freshMs + staleMs) / 1000) + TTL_MARGIN_SECONDS;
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
