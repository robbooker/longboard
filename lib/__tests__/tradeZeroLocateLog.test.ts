import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  findTradeZeroLocateQuote,
  releaseTradeZeroLocateAccept,
  reserveTradeZeroLocateAccept,
  reserveTradeZeroLocateQuote,
  updateTradeZeroLocateLog,
} from "@/lib/tradeZeroLocateLog";

const USER_A = "11111111-1111-4111-8111-111111111111";

type FakeDbRow = Record<string, unknown> & { id: number };

function makeFakeSupabase(options: {
  rpcImpl?: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  failTable?: boolean;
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
                  // Model the partial unique index: (user_id, quote_req_id) where action='accept' and coalesce(result_status,'') <> 'not_sent'
                  if (payload.action === "accept") {
                    const dup = rows.find(
                      (r) =>
                        r.action === "accept" &&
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
          const chain = {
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
  });
});
