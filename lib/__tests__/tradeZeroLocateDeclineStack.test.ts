// Whole-stack proof for declining a TradeZero locate offer, with nothing mocked between the server
// code and "TradeZero":
//
//   cancelTradeZeroLocate / acceptTradeZeroLocate (lib/tradeZeroLocates.ts)
//     -> the real log store functions (lib/tradeZeroLocateLog.ts) on a real Postgres (PGlite) built
//        from the two real migrations, so the shared accept/cancel unique index is the real one
//     -> the real signed relay client (lib/tradeZeroRelay.ts)
//     -> the real relay server (relay/tradezero/server.mjs) with its guard
//     -> a fake TradeZero HTTP server that records every request it receives.
//
// Nothing here can reach the real TradeZero: the relay is given the fake's loopback address.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createRelayServer } from "../../relay/tradezero/server.mjs";
import { parseSealKey, sealTokens } from "../../relay/tradezero/seal.mjs";
import {
  findTradeZeroLocateQuote,
  releaseTradeZeroLocateAccept,
  reserveTradeZeroLocateAccept,
  reserveTradeZeroLocateCancel,
  reserveTradeZeroLocateQuote,
  updateTradeZeroLocateLog,
  type TradeZeroLocateLogStore,
} from "@/lib/tradeZeroLocateLog";
import {
  LOCATE_ALREADY_DECLINED_MESSAGE,
  LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE,
  LOCATE_CANCEL_REFUSED_MESSAGE,
  LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
  acceptTradeZeroLocate,
  cancelTradeZeroLocate,
  clearLocateHistoryCache,
} from "@/lib/tradeZeroLocates";
import type { TradeZeroConnection } from "@/lib/tradeZeroStore";
import type { SealTracker } from "@/lib/tradeZeroTradeServer";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "2TZ35309";
const GEN = "gen-stack-1";
const SHARED_KEY = "stack-test-relay-shared-key";
const SEAL_KEY_B64 = Buffer.alloc(32, 0x42).toString("base64");
const TABLE = "chat_tradezero_locate_log";

type DbError = { code: string; message: string };

/** The few PostgREST calls lib/tradeZeroLocateLog.ts makes, run as real SQL on PGlite. */
function makePgSupabase(pg: PGlite): SupabaseClient {
  const fail = (e: unknown): DbError => {
    const err = e as { code?: string; message?: string };
    return { code: String(err.code ?? "XX000"), message: String(err.message ?? e) };
  };
  const client = {
    from(table: string) {
      if (table !== TABLE) throw new Error(`unexpected table ${table}`);
      return {
        insert(payload: Record<string, unknown>) {
          return {
            select(cols: string) {
              return {
                async single() {
                  const keys = Object.keys(payload);
                  const sql = `insert into public.${TABLE} (${keys.join(", ")}) values (${keys
                    .map((_, i) => `$${i + 1}`)
                    .join(", ")}) returning ${cols}`;
                  try {
                    const res = await pg.query(sql, keys.map((k) => payload[k]));
                    return { data: res.rows[0] ?? null, error: null };
                  } catch (e) {
                    return { data: null, error: fail(e) };
                  }
                },
              };
            },
          };
        },
        select(cols: string) {
          const where: string[] = [];
          const args: unknown[] = [];
          const run = async () => {
            try {
              const res = await pg.query(
                `select ${cols} from public.${TABLE}${where.length ? ` where ${where.join(" and ")}` : ""} order by id`,
                args,
              );
              return { data: res.rows as Record<string, unknown>[], error: null };
            } catch (e) {
              return { data: null, error: fail(e) };
            }
          };
          const chain = {
            eq(col: string, val: unknown) {
              args.push(val);
              where.push(`${col} = $${args.length}`);
              return chain;
            },
            in(col: string, vals: unknown[]) {
              args.push(vals);
              where.push(`${col} = any($${args.length}::text[])`);
              return chain;
            },
            async maybeSingle() {
              const out = await run();
              if (out.error) return { data: null, error: out.error };
              return { data: out.data?.[0] ?? null, error: null };
            },
            then(onFulfilled: (v: Awaited<ReturnType<typeof run>>) => unknown, onRejected?: (e: unknown) => unknown) {
              return run().then(onFulfilled, onRejected);
            },
          };
          return chain;
        },
        update(patch: Record<string, unknown>) {
          return {
            async eq(col: string, val: unknown) {
              const keys = Object.keys(patch);
              try {
                await pg.query(
                  `update public.${TABLE} set ${keys.map((k, i) => `${k} = $${i + 1}`).join(", ")} where ${col} = $${keys.length + 1}`,
                  [...keys.map((k) => patch[k]), val],
                );
                return { error: null };
              } catch (e) {
                return { error: fail(e) };
              }
            },
          };
        },
      };
    },
  };
  return client as unknown as SupabaseClient;
}

type TzRequest = { method: string; url: string; body: string; contentType: string | undefined };

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

describe("declining a locate offer through the real server code, database, relay and a fake TradeZero", () => {
  let pg: PGlite;
  let db: SupabaseClient;
  let logStore: TradeZeroLocateLogStore;
  let fakeTz: Server;
  let relay: Server;
  let relayUrl = "";
  let sealed = "";

  // Fake TradeZero state.
  let tzRequests: TzRequest[] = [];
  /** quoteReqID (base or .SU) -> locate status code (65 Offered, 52 Canceled, 50 Filled, 67 Expired). */
  let tzQuotes = new Map<string, number>();
  let cancelMode: "ok" | "http500" | "http400" | "ack_but_ignore" = "ok";
  let writeDelayMs = 0;

  const tzWrites = (quoteReqId: string) =>
    tzRequests.filter(
      (r) =>
        (r.method === "DELETE" && r.url.includes("/locates/cancel/") && r.url.endsWith(`/quoteReqID/${quoteReqId}`)) ||
        (r.method === "POST" && r.url === "/v1/api/accounts/locates/accept" && r.body.includes(`"${quoteReqId}`)),
    );
  const tzCancels = () => tzRequests.filter((r) => r.method === "DELETE");
  const tzAccepts = () => tzRequests.filter((r) => r.method === "POST" && r.url === "/v1/api/accounts/locates/accept");
  const baseOf = (id: string) => id.replace(/\.SU$/, "");

  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec("create role anon; create role authenticated; create role service_role;");
    const root = join(__dirname, "..", "..", "supabase", "migrations");
    await pg.exec(readFileSync(join(root, "20261224120000_chat_tradezero_locate_log.sql"), "utf8"));
    await pg.exec(readFileSync(join(root, "20270103120000_chat_tradezero_locate_cancel.sql"), "utf8"));
    db = makePgSupabase(pg);
    const quiet = () => {};
    logStore = {
      reserveQuote: (entry) => reserveTradeZeroLocateQuote(entry, db, quiet),
      findQuote: (params) => findTradeZeroLocateQuote(params, db, quiet),
      reserveAccept: (entry) => reserveTradeZeroLocateAccept(entry, db, quiet),
      releaseAccept: (id, patch) => releaseTradeZeroLocateAccept(id, patch, db, quiet),
      reserveCancel: (entry) => reserveTradeZeroLocateCancel(entry, db, quiet),
      updateLog: (id, patch) => updateTradeZeroLocateLog(id, patch, db, quiet),
    };

    fakeTz = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const entry: TzRequest = {
        method: req.method ?? "",
        url: req.url ?? "",
        body: Buffer.concat(chunks).toString("utf8"),
        contentType: req.headers["content-type"],
      };
      tzRequests.push(entry);
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (entry.method === "GET" && entry.url === `/v1/api/accounts/${ACCOUNT}/locates/history`) {
        return json(
          200,
          [...tzQuotes.entries()].map(([quoteReqID, locateStatus]) => ({
            accountId: ACCOUNT,
            quoteReqID,
            symbol: "ABCD",
            locateStatus,
            locatePrice: 0.04,
            locateType: quoteReqID.endsWith(".SU") ? 4 : 3,
            quantity: 200,
            ...(locateStatus === 52 ? { text: "Quote canceled." } : {}),
          })),
        );
      }
      if (entry.method === "POST" && entry.url === "/v1/api/accounts/locates/accept") {
        if (writeDelayMs) await new Promise((r) => setTimeout(r, writeDelayMs));
        const id = String((JSON.parse(entry.body) as { quoteReqID?: string }).quoteReqID ?? "");
        if (tzQuotes.get(id) === 65) {
          tzQuotes.set(id, 50);
          // Accepting one half of a pair cancels the other half.
          for (const other of tzQuotes.keys()) {
            if (other !== id && baseOf(other) === baseOf(id) && tzQuotes.get(other) === 65) tzQuotes.set(other, 52);
          }
        }
        return json(200, { locateAcceptSent: "true" });
      }
      const cancelMatch = /^\/v1\/api\/accounts\/locates\/cancel\/accounts\/([^/]+)\/quoteReqID\/([^/]+)$/.exec(entry.url);
      if (entry.method === "DELETE" && cancelMatch) {
        if (writeDelayMs) await new Promise((r) => setTimeout(r, writeDelayMs));
        if (cancelMode === "http500") return json(500, { error: "boom" });
        if (cancelMode === "http400") return json(400, { message: "Cancel not allowed right now" });
        if (cancelMode === "ok") {
          // Like TradeZero: cancelling either id of a pair cancels both; terminal rows do not change.
          for (const [id, status] of tzQuotes) {
            if (baseOf(id) === baseOf(cancelMatch[2]) && status === 65) tzQuotes.set(id, 52);
          }
        }
        // The acknowledgement says nothing about whether the quote existed or changed.
        return json(200, { locateCancelSent: "true" });
      }
      return json(404, { error: "not_found" });
    });
    const fakeTzBase = await listen(fakeTz);

    relay = createRelayServer({
      clientSecret: "stack-test-client-secret",
      sharedKey: SHARED_KEY,
      sealKeyBase64: SEAL_KEY_B64,
      tzApiBase: fakeTzBase,
      liveTrading: "on",
      timeoutMs: 2_000,
      log: () => true,
    }) as Server;
    relayUrl = await listen(relay);
    sealed = sealTokens(parseSealKey(SEAL_KEY_B64), {
      v: 1,
      env: "live",
      access: "access-live-stack",
      refresh: "refresh-live-stack",
      accessExpiresAt: Date.now() + 3_600_000,
    });
  }, 60_000);

  afterAll(async () => {
    await close(relay);
    await close(fakeTz);
    await pg.close();
  });

  beforeEach(() => {
    tzRequests = [];
    tzQuotes = new Map();
    cancelMode = "ok";
    writeDelayMs = 0;
    clearLocateHistoryCache();
  });

  const conn = (userId = USER_A): TradeZeroConnection & { accountId: string } => ({
    userId,
    env: "live",
    sealed,
    accessExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    status: "connected",
    generation: GEN,
    createdAt: "2026-12-11T14:00:00.000Z",
    updatedAt: "2026-12-11T14:00:00.000Z",
    accountId: ACCOUNT,
  });
  const tracker = (): SealTracker => {
    let current = sealed;
    return {
      currentSealed: () => current,
      persistFromResult: async (res) => {
        if (res.sealed) current = res.sealed;
      },
      markReconnect: async () => {},
    };
  };
  const deps = () => ({
    config: { relayUrl, sharedKey: SHARED_KEY, redirectUri: "http://127.0.0.1/none" },
    logStore,
    confirmIntervalMs: 25,
    confirmBudgetMs: 600,
  });

  /** A quote this member requested (log row) that TradeZero is offering (fake history). */
  async function seedOfferedQuote(quoteReqId: string, opts: { userId?: string; pair?: boolean } = {}) {
    await pg.query(
      `insert into public.${TABLE} (user_id, account_id, generation, action, quote_req_id, symbol, quantity, result_status)
       values ($1, $2, $3, 'quote', $4, 'ABCD', 200, 'offered')`,
      [opts.userId ?? USER_A, ACCOUNT, GEN, quoteReqId],
    );
    tzQuotes.set(quoteReqId, 65);
    if (opts.pair) tzQuotes.set(`${quoteReqId}.SU`, 65);
  }
  const decline = (quoteReqId: string, userId = USER_A) =>
    cancelTradeZeroLocate({
      connection: conn(userId),
      claimedAccountId: ACCOUNT,
      claimedGeneration: GEN,
      quoteReqId,
      sealTracker: tracker(),
      deps: deps(),
    });
  const accept = (quoteReqId: string, acceptId = quoteReqId) =>
    acceptTradeZeroLocate({
      connection: conn(),
      claimedAccountId: ACCOUNT,
      claimedGeneration: GEN,
      quoteReqId,
      acceptId,
      shownPrice: 0.04,
      sealTracker: tracker(),
      deps: deps(),
    });
  const logRows = async (quoteReqId: string) =>
    (
      await pg.query(
        `select action, result_status from public.${TABLE} where quote_req_id = $1 and action <> 'quote' order by id`,
        [quoteReqId],
      )
    ).rows as Array<{ action: string; result_status: string }>;

  it("Decline on a live pair sends exactly one DELETE (documented path, no body) and reports Canceled from history", async () => {
    await seedOfferedQuote("rbl-s1", { pair: true });
    const res = await decline("rbl-s1");
    expect(res).toMatchObject({ ok: true, httpStatus: 200, status: "canceled", quoteReqId: "rbl-s1" });
    if (res.ok) expect(res.offers.map((o) => o.status)).toEqual(["canceled", "canceled"]);

    expect(tzCancels()).toHaveLength(1);
    expect(tzCancels()[0]).toMatchObject({
      method: "DELETE",
      url: `/v1/api/accounts/locates/cancel/accounts/${ACCOUNT}/quoteReqID/rbl-s1`,
      body: "",
    });
    expect(tzCancels()[0].contentType).toBeUndefined();
    expect(tzAccepts()).toHaveLength(0);
    expect(await logRows("rbl-s1")).toEqual([{ action: "cancel", result_status: "canceled" }]);
  });

  it("Accept after Decline never reaches TradeZero, for either half of the pair", async () => {
    await seedOfferedQuote("rbl-s2", { pair: true });
    expect(await decline("rbl-s2")).toMatchObject({ ok: true, status: "canceled" });
    const before = tzRequests.length;
    for (const acceptId of ["rbl-s2", "rbl-s2.SU"]) {
      expect(await accept("rbl-s2", acceptId)).toEqual({
        ok: false,
        httpStatus: 409,
        outcome: "not_sent",
        error: "already_declined",
        message: LOCATE_ALREADY_DECLINED_MESSAGE,
      });
    }
    // Refused by the database before any relay call: not even a history read.
    expect(tzRequests.length).toBe(before);
    expect(tzAccepts()).toHaveLength(0);
    expect(await logRows("rbl-s2")).toEqual([{ action: "cancel", result_status: "canceled" }]);
  });

  it("Accept and Decline fired together: TradeZero receives exactly one of them, every time", async () => {
    writeDelayMs = 15;
    for (let i = 0; i < 12; i += 1) {
      clearLocateHistoryCache();
      const id = `rbl-race-${i}`;
      await seedOfferedQuote(id);
      const [a, d] = i % 2 === 0 ? await Promise.all([accept(id), decline(id)]) : (await Promise.all([decline(id), accept(id)])).reverse();
      const writes = tzWrites(id);
      expect(writes, `${id}: one write to TradeZero`).toHaveLength(1);
      const sentAccept = writes[0].method === "POST";
      // The one that was sent succeeded; the other was refused without being sent.
      expect(a.ok, `${id}: accept ok`).toBe(sentAccept);
      expect(d.ok, `${id}: decline ok`).toBe(!sentAccept);
      if (!a.ok) expect(a.error).toBe("already_declined");
      if (!d.ok) expect(["accept_attempted", "already_accepted"]).toContain(d.error);
      expect(tzQuotes.get(id)).toBe(sentAccept ? 50 : 52);
      const rows = await logRows(id);
      expect(rows.filter((r) => r.result_status !== "not_sent"), `${id}: one decision row`).toHaveLength(1);
    }
  });

  it("Decline after Accept was sent is never sent, and a Filled accept is reported plainly", async () => {
    await seedOfferedQuote("rbl-s4");
    expect(await accept("rbl-s4")).toMatchObject({ ok: true, status: "accepted" });
    const res = await decline("rbl-s4");
    expect(res).toEqual({
      ok: false,
      httpStatus: 409,
      outcome: "not_sent",
      error: "already_accepted",
      message: LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE,
    });
    expect(tzCancels()).toHaveLength(0);
    expect(tzAccepts()).toHaveLength(1);
  });

  it("Decline when TradeZero already shows Filled (accepted outside this app): sent once, never reported as declined", async () => {
    await seedOfferedQuote("rbl-s5", { pair: true });
    tzQuotes.set("rbl-s5", 50);
    tzQuotes.set("rbl-s5.SU", 52);
    const res = await decline("rbl-s5");
    expect(res).toMatchObject({
      ok: false,
      httpStatus: 409,
      outcome: "already_accepted",
      error: "already_accepted",
      offerStatus: "filled",
      message: LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE,
    });
    expect(tzCancels()).toHaveLength(1);
    expect(tzQuotes.get("rbl-s5")).toBe(50);
    expect(await logRows("rbl-s5")).toEqual([{ action: "cancel", result_status: "filled" }]);
  });

  it("Decline after the offer expired reports Expired, not Declined", async () => {
    await seedOfferedQuote("rbl-s6");
    tzQuotes.set("rbl-s6", 67);
    expect(await decline("rbl-s6")).toMatchObject({ ok: true, status: "expired" });
    expect(tzQuotes.get("rbl-s6")).toBe(67);
  });

  it("the acknowledgement alone is never the outcome, and a failed decline still blocks a later Accept", async () => {
    // TradeZero acknowledges the cancel but history keeps showing Offered.
    await seedOfferedQuote("rbl-s7");
    cancelMode = "ack_but_ignore";
    expect(await decline("rbl-s7")).toMatchObject({
      ok: false,
      httpStatus: 504,
      outcome: "not_confirmed",
      message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
      canAccept: false,
    });
    expect(tzCancels()).toHaveLength(1);

    // TradeZero answers 500: outcome unknown, so it is checked in history and reported as not declined.
    await seedOfferedQuote("rbl-s8");
    cancelMode = "http500";
    expect(await decline("rbl-s8")).toMatchObject({
      ok: false,
      httpStatus: 504,
      outcome: "not_confirmed",
      message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
      canAccept: false,
    });
    // Never retried automatically.
    expect(tzCancels().filter((r) => r.url.endsWith("/rbl-s8"))).toHaveLength(1);

    // A decline that reached TradeZero keeps the quote's decision slot: Accept is refused, unsent.
    for (const id of ["rbl-s7", "rbl-s8"]) {
      expect(await accept(id)).toMatchObject({ ok: false, httpStatus: 409, error: "already_declined" });
    }
    expect(tzAccepts()).toHaveLength(0);

    // A repeat that TradeZero now refuses outright still cannot release the slot the first decline holds.
    cancelMode = "http400";
    expect(await decline("rbl-s7")).toMatchObject({
      ok: false,
      httpStatus: 400,
      outcome: "rejected",
      canAccept: false,
      message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
    });
    expect(await accept("rbl-s7")).toMatchObject({ ok: false, error: "already_declined" });
    expect(tzAccepts()).toHaveLength(0);
    expect(tzCancels().filter((r) => r.url.endsWith("/rbl-s7"))).toHaveLength(2);

    // Declining again is allowed and goes out again (no limit); this time it works.
    cancelMode = "ok";
    clearLocateHistoryCache();
    expect(await decline("rbl-s7")).toMatchObject({ ok: true, status: "canceled" });
    expect(tzCancels().filter((r) => r.url.endsWith("/rbl-s7"))).toHaveLength(3);
    expect(await logRows("rbl-s7")).toEqual([{ action: "cancel", result_status: "canceled" }]);
  });

  it("a definite 4xx refusal from TradeZero releases the decision slot, so Accept still works", async () => {
    await seedOfferedQuote("rbl-s10");
    cancelMode = "http400";
    expect(await decline("rbl-s10")).toMatchObject({
      ok: false,
      httpStatus: 400,
      outcome: "rejected",
      error: "bad_request",
      canAccept: true,
      message: LOCATE_CANCEL_REFUSED_MESSAGE,
    });
    expect(tzCancels()).toHaveLength(1);
    expect(tzQuotes.get("rbl-s10")).toBe(65);
    expect(await logRows("rbl-s10")).toEqual([{ action: "cancel", result_status: "not_sent" }]);

    // Accept goes through exactly once, and the offer can no longer be declined afterwards.
    expect(await accept("rbl-s10")).toMatchObject({ ok: true, status: "accepted" });
    expect(tzAccepts()).toHaveLength(1);
    expect(tzQuotes.get("rbl-s10")).toBe(50);
    cancelMode = "ok";
    expect(await decline("rbl-s10")).toMatchObject({ ok: false, error: "already_accepted" });
    expect(tzCancels()).toHaveLength(1);
  });

  it("another member's quote answers exactly like a quote that does not exist, and nothing is sent", async () => {
    await seedOfferedQuote("rbl-s9", { userId: USER_B });
    const other = await decline("rbl-s9");
    const missing = await decline("rbl-does-not-exist");
    expect(other).toEqual({
      ok: false,
      httpStatus: 404,
      outcome: "not_sent",
      error: "quote_not_found",
      message: "Locate quote not found for this account.",
    });
    expect(missing).toEqual(other);
    expect(tzRequests).toHaveLength(0);
    expect(tzQuotes.get("rbl-s9")).toBe(65);
    expect(await logRows("rbl-s9")).toEqual([]);

    // Ids that could bend the TradeZero path are refused before anything else.
    for (const bad of ["../orders", "a/b", "a%2Fb", "rbl-s9.SU", "rbl-s9..", "", "a b", "x".repeat(41)]) {
      expect(await decline(bad)).toMatchObject({ ok: false, httpStatus: 400, error: "invalid_quote_req_id" });
    }
    expect(tzRequests).toHaveLength(0);
  });
});
