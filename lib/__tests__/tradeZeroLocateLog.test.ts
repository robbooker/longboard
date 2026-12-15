import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  findTradeZeroLocateQuote,
  releaseTradeZeroLocateAccept,
  reserveTradeZeroLocateAccept,
  reserveTradeZeroLocateCancel,
  reserveTradeZeroLocateQuote,
  updateTradeZeroLocateLog,
} from "@/lib/tradeZeroLocateLog";

const USER_A = "11111111-1111-4111-8111-111111111111";

type FakeDbRow = Record<string, unknown> & { id: number };

function makeFakeSupabase(options: {
  rpcImpl?: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  failTable?: boolean;
  failSelect?: boolean;
} = {}) {
  let nextId = 1;
  const rows: FakeDbRow[] = [];

  const db = {
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      if (options.rpcImpl) return options.rpcImpl(fn, args);
      return { data: { ok: true, id: nextId++ }, error: null };
    }),
    from: vi.fn((table: string) => {
      expect(table).toBe("chat_tradezero_locate_log");
      return {
        insert(payload: Record<string, unknown>) {
          return {
            select(_cols: string) {
              return {
                async single() {
                  if (options.failTable) {
                    return { data: null, error: { code: "42P01", message: "relation does not exist" } };
                  }
                  // Model the shared decision index: (user_id, quote_req_id) where action in ('accept','cancel')
                  // and coalesce(result_status,'') <> 'not_sent' (it also implies the older accept-only index).
                  if (payload.action === "accept" || payload.action === "cancel") {
                    const dup = rows.find(
                      (r) =>
                        (r.action === "accept" || r.action === "cancel") &&
                        r.user_id === payload.user_id &&
                        r.quote_req_id === payload.quote_req_id &&
                        (r.result_status ?? "") !== "not_sent",
                    );
                    if (dup) {
                      return {
                        data: null,
                        error: { code: "23505", message: "duplicate key value violates unique constraint" },
                      };
                    }
                  }
                  const row: FakeDbRow = {
                    ...payload,
                    id: nextId++,
                    created_at: "2026-12-11T15:00:00.000Z",
                    updated_at: "2026-12-11T15:00:00.000Z",
                  };
                  rows.push(row);
                  return { data: { id: row.id }, error: null };
                },
              };
            },
          };
        },
        update(patch: Record<string, unknown>) {
          return {
            async eq(col: string, val: unknown) {
              if (options.failTable) {
                return { error: { code: "42P01", message: "relation does not exist" } };
              }
              const row = rows.find((r) => r[col] === val);
              if (row) Object.assign(row, patch);
              return { error: null };
            },
          };
        },
        select(_cols: string) {
          const filters: Array<[string, unknown]> = [];
          const inFilters: Array<[string, unknown[]]> = [];
          const runAll = async () => {
            if (options.failTable || options.failSelect) {
              return { data: null, error: { code: "42P01", message: "relation does not exist" } };
            }
            const matches = rows.filter(
              (r) => filters.every(([c, v]) => r[c] === v) && inFilters.every(([c, vals]) => vals.includes(r[c])),
            );
            return { data: matches, error: null };
          };
          const chain = {
            in(col: string, vals: unknown[]) {
              inFilters.push([col, vals]);
              return chain;
            },
            eq(col: string, val: unknown) {
              filters.push([col, val]);
              return chain;
            },
            async maybeSingle() {
              if (options.failTable) {
                return { data: null, error: { code: "42P01", message: "relation does not exist" } };
              }
              const match = rows.find((r) => filters.every(([c, v]) => r[c] === v)) ?? null;
              return { data: match, error: null };
            },
            then(
              onFulfilled?: (v: { data: FakeDbRow[] | null; error: unknown }) => unknown,
              onRejected?: (err: unknown) => unknown,
            ) {
              return runAll().then(onFulfilled, onRejected);
            },
          };
          return chain;
        },
      };
    }),
  };

  return { db: db as unknown as SupabaseClient, rawDb: db, rows };
}

describe("lib/tradeZeroLocateLog against fake Supabase client", () => {
  it("maps reserveTradeZeroLocateQuote RPC results (ok, too_fast, symbol_cooldown, error)", async () => {
    const rpcResponses = [
      { data: { ok: true, id: 42 }, error: null },
      { data: { ok: false, reason: "too_fast", wait_seconds: 1 }, error: null },
      { data: { ok: false, reason: "symbol_cooldown", wait_seconds: 27 }, error: null },
      { data: null, error: { message: "rpc failed" } },
    ];
    let i = 0;
    const { db, rawDb } = makeFakeSupabase({
      rpcImpl: async () => rpcResponses[i++],
    });

    const base = {
      userId: USER_A,
      accountId: "2TZ35309",
      generation: "gen-1",
      quoteReqId: "rbl-q1",
      symbol: "ABCD",
      quantity: 500,
    };

    expect(await reserveTradeZeroLocateQuote(base, db, () => {})).toEqual({ status: "reserved", id: 42 });
    expect(rawDb.rpc).toHaveBeenCalledWith("chat_tradezero_locate_reserve_quote", {
      p_user_id: USER_A,
      p_account_id: "2TZ35309",
      p_generation: "gen-1",
      p_symbol: "ABCD",
      p_quantity: 500,
      p_quote_req_id: "rbl-q1",
    });

    expect(await reserveTradeZeroLocateQuote(base, db, () => {})).toEqual({
      status: "cooldown",
      reason: "too_fast",
      waitSeconds: 1,
    });
    expect(await reserveTradeZeroLocateQuote(base, db, () => {})).toEqual({
      status: "cooldown",
      reason: "symbol_cooldown",
      waitSeconds: 27,
    });
    expect(await reserveTradeZeroLocateQuote(base, db, () => {})).toEqual({ status: "unavailable" });
  });

  it("handles accept unique violation (23505) -> already_attempted, and releaseAccept frees the quote id for retry", async () => {
    const { db, rows } = makeFakeSupabase();
    const entry = {
      userId: USER_A,
      accountId: "2TZ35309",
      generation: "gen-1",
      quoteReqId: "rbl-pair",
      acceptReqId: "rbl-pair.SU",
      symbol: "ABCD",
      quantity: 200,
      shownPrice: 0.035,
    };

    const first = await reserveTradeZeroLocateAccept(entry, db, () => {});
    expect(first).toEqual({ status: "reserved", id: 1 });

    // Second insert for same base quoteReqId hits 23505 -> already_attempted
    const dup = await reserveTradeZeroLocateAccept({ ...entry, acceptReqId: "rbl-pair" }, db, () => {});
    expect(dup).toEqual({ status: "already_attempted" });

    // Releasing the first row as not_sent frees the partial unique index so a retry succeeds
    const released = await releaseTradeZeroLocateAccept(1, { resultText: "Not sent. Try again.", httpStatus: 503 }, db, () => {});
    expect(released).toBe("saved");
    expect(rows[0].result_status).toBe("not_sent");

    const retry = await reserveTradeZeroLocateAccept(entry, db, () => {});
    expect(retry).toEqual({ status: "reserved", id: 2 });

    // Consuming with a real outcome (e.g. price_changed) keeps it blocked
    await updateTradeZeroLocateLog(2, { resultStatus: "price_changed", httpStatus: 409 }, db, () => {});
    const afterConsumed = await reserveTradeZeroLocateAccept(entry, db, () => {});
    expect(afterConsumed).toEqual({ status: "already_attempted" });
  });

  it("fails closed (unavailable) when DB is null or the table is unavailable for quote, accept, and find", async () => {
    const quoteEntry = {
      userId: USER_A,
      accountId: "2TZ35309",
      generation: "gen-1",
      quoteReqId: "rbl-x",
      symbol: "ABCD",
      quantity: 100,
    };
    const acceptEntry = {
      userId: USER_A,
      accountId: "2TZ35309",
      generation: "gen-1",
      quoteReqId: "rbl-x",
      acceptReqId: "rbl-x",
      symbol: "ABCD",
      quantity: 100,
      shownPrice: 0.05,
    };

    // Null DB client
    expect(await reserveTradeZeroLocateQuote(quoteEntry, null, () => {})).toEqual({ status: "unavailable" });
    expect(await reserveTradeZeroLocateAccept(acceptEntry, null, () => {})).toEqual({ status: "unavailable" });
    expect(
      await findTradeZeroLocateQuote({ userId: USER_A, accountId: "2TZ35309", quoteReqId: "rbl-x" }, null, () => {}),
    ).toEqual({ status: "unavailable" });

    // Missing table error
    const { db: brokenDb } = makeFakeSupabase({
      failTable: true,
      rpcImpl: async () => ({ data: null, error: { code: "42883", message: "function does not exist" } }),
    });
    expect(await reserveTradeZeroLocateQuote(quoteEntry, brokenDb, () => {})).toEqual({ status: "unavailable" });
    expect(await reserveTradeZeroLocateAccept(acceptEntry, brokenDb, () => {})).toEqual({ status: "unavailable" });
    expect(
      await findTradeZeroLocateQuote({ userId: USER_A, accountId: "2TZ35309", quoteReqId: "rbl-x" }, brokenDb, () => {}),
    ).toEqual({ status: "unavailable" });
    const cancelEntry = {
      userId: USER_A,
      accountId: "2TZ35309",
      generation: "gen-1",
      quoteReqId: "rbl-x",
      symbol: "ABCD",
      quantity: 100,
    };
    expect(await reserveTradeZeroLocateCancel(cancelEntry, null, () => {})).toEqual({ status: "unavailable" });
    expect(await reserveTradeZeroLocateCancel(cancelEntry, brokenDb, () => {})).toEqual({ status: "unavailable" });
  });

  it("shares one decision slot per quote between accept and cancel rows, released only by not_sent", async () => {
    const { db, rows } = makeFakeSupabase();
    const cancelEntry = {
      userId: USER_A,
      accountId: "2TZ35309",
      generation: "gen-1",
      quoteReqId: "rbl-cancel-1",
      symbol: "ABCD",
      quantity: 300,
    };
    const acceptEntry = {
      userId: USER_A,
      accountId: "2TZ35309",
      generation: "gen-1",
      quoteReqId: "rbl-cancel-1",
      acceptReqId: "rbl-cancel-1",
      symbol: "ABCD",
      quantity: 300,
      shownPrice: 0.04,
    };

    // First decline takes the slot with its own action='cancel' row.
    expect(await reserveTradeZeroLocateCancel(cancelEntry, db, () => {})).toEqual({ status: "reserved", id: 1, repeat: false });
    expect(rows[0]).toMatchObject({
      action: "cancel",
      quote_req_id: "rbl-cancel-1",
      accept_req_id: null,
      result_status: "sending",
    });

    // While that decline is still being sent: a second decline is "in progress", an accept is "already declined".
    expect(await reserveTradeZeroLocateCancel(cancelEntry, db, () => {})).toEqual({ status: "in_progress" });
    expect(await reserveTradeZeroLocateAccept(acceptEntry, db, () => {})).toEqual({ status: "already_declined" });
    expect(rows).toHaveLength(1);

    // Finished decline keeps the slot: accept stays refused, a repeat decline reuses the same row.
    await updateTradeZeroLocateLog(1, { resultStatus: "canceled", resultText: "Quote canceled.", httpStatus: 200 }, db, () => {});
    expect(await reserveTradeZeroLocateAccept(acceptEntry, db, () => {})).toEqual({ status: "already_declined" });
    expect(await reserveTradeZeroLocateCancel(cancelEntry, db, () => {})).toEqual({ status: "reserved", id: 1, repeat: true });
    expect(rows).toHaveLength(1);

    // A decline that provably never reached TradeZero (not_sent) frees the slot for an accept.
    await updateTradeZeroLocateLog(1, { resultStatus: "not_sent", httpStatus: 503 }, db, () => {});
    expect(await reserveTradeZeroLocateAccept(acceptEntry, db, () => {})).toEqual({ status: "reserved", id: 2 });

    // Accept attempt holds the slot: decline is refused and reports the accept's status; no cancel row is added.
    expect(await reserveTradeZeroLocateCancel(cancelEntry, db, () => {})).toEqual({
      status: "accept_attempted",
      acceptStatus: "sending",
    });
    expect(await reserveTradeZeroLocateAccept(acceptEntry, db, () => {})).toEqual({ status: "already_attempted" });
    await updateTradeZeroLocateLog(2, { resultStatus: "filled", httpStatus: 200 }, db, () => {});
    expect(await reserveTradeZeroLocateCancel(cancelEntry, db, () => {})).toEqual({
      status: "accept_attempted",
      acceptStatus: "filled",
    });
    expect(rows.filter((r) => r.action === "cancel" && r.result_status !== "not_sent")).toHaveLength(0);

    // An accept released as not_sent frees the slot for a decline.
    await releaseTradeZeroLocateAccept(2, { resultText: "Not sent. Try again.", httpStatus: 503 }, db, () => {});
    expect(await reserveTradeZeroLocateCancel(cancelEntry, db, () => {})).toEqual({ status: "reserved", id: 3, repeat: false });

    // Another member's rows never collide with or reveal this member's slot.
    expect(
      await reserveTradeZeroLocateCancel({ ...cancelEntry, userId: "22222222-2222-4222-8222-222222222222" }, db, () => {}),
    ).toEqual({ status: "reserved", id: 4, repeat: false });
  });

  it("fails closed when the slot holder cannot be read after a refused decline insert", async () => {
    const { db } = makeFakeSupabase({ failSelect: true });
    const entry = {
      userId: USER_A,
      accountId: "2TZ35309",
      generation: "gen-1",
      quoteReqId: "rbl-cancel-2",
      symbol: "ABCD",
      quantity: 300,
    };
    expect(await reserveTradeZeroLocateCancel(entry, db, () => {})).toEqual({ status: "reserved", id: 1, repeat: false });
    expect(await reserveTradeZeroLocateCancel(entry, db, () => {})).toEqual({ status: "unavailable" });
    // The accept was refused by the database either way; an unreadable holder falls back to "already attempted".
    expect(
      await reserveTradeZeroLocateAccept(
        { ...entry, acceptReqId: "rbl-cancel-2", shownPrice: 0.04 },
        db,
        () => {},
      ),
    ).toEqual({ status: "already_attempted" });
  });
});
