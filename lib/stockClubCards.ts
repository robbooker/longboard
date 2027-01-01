import type { Postcard } from "@/lib/club/postcards/cards";
// The Booker Stock Club card's reads (GET /api/chat/club/pick), shared between members on one
// server instance. Nothing here is about a member: a saved pick, a stock's country and inst own,
// and a day's stored borrow quotes are the same for everyone who may open the room, and the route
// checks who is asking on every request before it calls this. A read that fails is never kept.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { GainersBorrow } from "@/lib/chatGainersBorrow";
import { borrowForDay } from "@/lib/chatGainersBorrowDb";
import type { ClubPick } from "@/lib/stockClub";
import { readFacts, type ClubFactsRow } from "@/lib/stockClubServer";

/**
 * A saved pick never changes (the table allows insert and select only), so it is kept this long.
 * If chat_club_picks ever gets an update or a delete (a "remove alert" feature, for one), this
 * must be cleared on that change or made much shorter: until then a kept pick would still be served.
 */
export const CARD_PICK_KEEP_MS = 10 * 60_000;
/**
 * Country, inst own and borrow are filled in by the lookup program a few minutes after a post, so
 * one read is shared for a few seconds only: a burst of members opening the room (or all getting
 * a new post at once) is one read, and nobody sees a value older than this.
 */
export const CARD_FRESH_SHARE_MS = 5_000;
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
    async read(keys: string[], load: (missing: string[]) => Promise<Map<string, V>>, now = Date.now()): Promise<Map<string, V>> {
      const out = new Map<string, V>();
      const waits: Promise<void>[] = [];
      const missing: string[] = [];
      for (const key of new Set(keys)) {
        const hit = kept.get(key);
        if (hit && now - hit.at < keepMs) out.set(key, hit.value);
        else if (flying.has(key)) waits.push(flying.get(key)!.then((value) => void (value !== undefined && out.set(key, value))));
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
          const one = batch.then((found) => found.get(key)).finally(() => flying.get(key) === one && flying.delete(key));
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

const postcards = sharedReads<Postcard>(CARD_PICK_KEEP_MS);
const picks = sharedReads<ClubPick>(CARD_PICK_KEEP_MS);
const facts = sharedReads<ClubFactsRow>(CARD_FRESH_SHARE_MS);
const borrows = sharedReads<Map<string, GainersBorrow>>(CARD_FRESH_SHARE_MS);
export function forgetClubCardsForTests() {
  postcards.forget();
  picks.forget();
  facts.forget();
  borrows.forget();
}

async function loadPicks(db: SupabaseClient, ids: string[]) {
  const { data, error } = await db.from("chat_club_picks").select("message_id, data").in("message_id", ids);
  if (error) throw new Error("club_unavailable");
  return new Map(((data ?? []) as { message_id: string; data: ClubPick }[]).map((row) => [row.message_id, row.data]));
}

type Step = <T>(name: string, run: () => PromiseLike<T>) => PromiseLike<T>;
const plain: Step = (_name, run) => run();

/**
 * The cards for these club posts, by message id: each saved pick with the country, inst own and
 * borrow as they are now (the saved ones when the fresh read fails, as before). A post without a
 * saved pick is left out. Throws when the picks can't be read.
 */
export async function readClubCards(db: SupabaseClient, messageIds: string[], step: Step = plain, now = Date.now()): Promise<Map<string, ClubPick>> {
  const saved = await step("picks", () => picks.read(messageIds, (ids) => loadPicks(db, ids), now));
  if (!saved.size) return saved;
  const all = [...saved.values()];
  const [fresh, quotes] = await Promise.all([
    step("facts", () => facts.read(all.map((pick) => pick.ticker), (tickers) => readFacts(db, tickers), now).catch(() => null)),
    step("borrow", () =>
      borrows
        .read(
          all.map((pick) => pick.day),
          async (days) => {
            const read = await Promise.all(days.map(async (day) => [day, await borrowForDay(db, day)] as const));
            // A day that couldn't be read is left out, so it is not kept and is read again next time.
            return new Map(read.flatMap(([day, quotes]) => (quotes ? [[day, quotes] as const] : [])));
          },
          now,
        )
        .catch(() => null),
    ),
  ]);
  return new Map(
    [...saved].map(([id, pick]) => {
      const row = fresh?.get(pick.ticker);
      const inst = row?.inst_own_pct;
      return [
        id,
        {
          ...pick,
          country: row?.country ?? pick.country,
          instOwnPct: inst === null || inst === undefined || inst === "" ? pick.instOwnPct : Number(inst),
          borrow: quotes?.get(pick.day)?.get(pick.ticker) ?? pick.borrow,
        },
      ];
    }),
  );
}

// Only IDs with no pick can be postcards. Saved values never receive live quote or fact overrides.
export function readPostcards(db: SupabaseClient, ids: string[]) {
  return postcards.read(ids, async (missing) => {
    const { data, error } = await db.from("chat_club_postcards").select("message_id, data").in("message_id", missing);
    if (error) throw new Error("club_unavailable");
    return new Map((data ?? []).map(row => [row.message_id, row.data as Postcard]));
  });
}
