import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ReleaseLocateAcceptPatch,
  ReserveLocateAcceptEntry,
  ReserveLocateQuoteEntry,
  TradeZeroLocateLogRow,
  TradeZeroLocateLogStore,
  UpdateLocateLogPatch,
} from "@/lib/tradeZeroLocateLog";
import {
  LIVE_ACCOUNT_REQUIRED_MESSAGE,
  LOCATE_NOT_CONFIRMED_MESSAGE,
  LOCATE_NOT_SENT_MESSAGE,
  LOCATE_QUOTE_REQ_ID_RE,
  acceptTradeZeroLocate,
  clearLocateHistoryCache,
  computeLocateTotalCost,
  decimalsEqual,
  generateQuoteReqId,
  locateHistoryCacheSize,
  mapLocateHistoryForQuote,
  pollTradeZeroLocateOffers,
  quoteTradeZeroLocate,
  readTradeZeroLocateInventoryView,
  validateLocateAcceptInput,
  validateLocateQuoteInput,
} from "@/lib/tradeZeroLocates";
import type { TradeZeroConnection } from "@/lib/tradeZeroStore";
import { ACCOUNT_MISMATCH_MESSAGE, createTradeZeroSealTracker } from "@/lib/tradeZeroTradeServer";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const GEN_1 = "gen-1111-aaaa";

function makeConn(overrides: Partial<TradeZeroConnection> = {}): TradeZeroConnection & { accountId: string } {
  const { accountId, ...rest } = overrides;
  return {
    userId: USER_A,
    env: "live",
    sealed: "sealed-v1",
    accessExpiresAt: new Date(Date.now() + 600_000).toISOString(),
    status: "connected",
    generation: GEN_1,
    createdAt: "2026-12-11T14:00:00.000Z",
    updatedAt: "2026-12-11T14:00:00.000Z",
    ...rest,
    accountId: accountId ?? "2TZ35309",
  };
}

/**
 * Models the atomic DB behavior of `chat_tradezero_locate_reserve_quote`, the quote/accept partial
 * unique indexes (excluding `not_sent` on accept), and the DB clock (`nowRef.ms`).
 */
function makeFakeLogStore(nowRef: { ms: number }) {
  let nextId = 1;
  const rows: TradeZeroLocateLogRow[] = [];
  let unavailable = false;

  const store: TradeZeroLocateLogStore = {
    async reserveQuote(entry: ReserveLocateQuoteEntry) {
      if (unavailable) return { status: "unavailable" };
      // Synchronous check + insert models pg_advisory_xact_lock atomicity across concurrent promises.
      const nowMs = nowRef.ms;
      const symQuotes = rows
        .filter(
          (r) =>
            r.action === "quote" &&
            r.userId === entry.userId &&
            r.accountId === entry.accountId &&
            r.symbol === entry.symbol &&
            r.createdAt,
        )
        .map((r) => Date.parse(r.createdAt!));
      if (symQuotes.length > 0) {
        const elapsedSec = (nowMs - Math.max(...symQuotes)) / 1000;
        if (elapsedSec < 30) {
          return { status: "cooldown", reason: "symbol_cooldown", waitSeconds: Math.max(1, Math.ceil(30 - elapsedSec)) };
        }
      }

      const userQuotes = rows
        .filter((r) => r.action === "quote" && r.userId === entry.userId && r.createdAt)
        .map((r) => Date.parse(r.createdAt!));
      if (userQuotes.length > 0) {
        const elapsedSec = (nowMs - Math.max(...userQuotes)) / 1000;
        if (elapsedSec < 1) {
          return { status: "cooldown", reason: "too_fast", waitSeconds: Math.max(1, Math.ceil(1 - elapsedSec)) };
        }
      }

      const id = nextId++;
      const iso = new Date(nowMs).toISOString();
      rows.push({
        id,
        userId: entry.userId,
        accountId: entry.accountId,
        generation: entry.generation,
        action: "quote",
        quoteReqId: entry.quoteReqId,
        acceptReqId: null,
        symbol: entry.symbol,
        quantity: entry.quantity,
        shownPrice: null,
        locateType: null,
        resultStatus: "sending",
        resultText: null,
        httpStatus: null,
        createdAt: iso,
        updatedAt: iso,
      });
      return { status: "reserved", id };
    },
    async findQuote({ userId, accountId, quoteReqId }) {
      if (unavailable) return { status: "unavailable" };
      const row = rows.find(
        (r) =>
          r.action === "quote" &&
          r.userId === userId &&
          r.accountId === accountId &&
          r.quoteReqId === quoteReqId,
      );
      return row ? { status: "found", row } : { status: "none" };
    },
    async reserveAccept(entry: ReserveLocateAcceptEntry) {
      if (unavailable) return { status: "unavailable" };
      // Models partial unique index: (user_id, quote_req_id) where action='accept' and coalesce(result_status,'') <> 'not_sent'.
      if (
        rows.some(
          (r) =>
            r.action === "accept" &&
            r.userId === entry.userId &&
            r.quoteReqId === entry.quoteReqId &&
            (r.resultStatus ?? "") !== "not_sent",
        )
      ) {
        return { status: "already_attempted" };
      }
      const id = nextId++;
      const iso = new Date(nowRef.ms).toISOString();
      rows.push({
        id,
        userId: entry.userId,
        accountId: entry.accountId,
        generation: entry.generation,
        action: "accept",
        quoteReqId: entry.quoteReqId,
        acceptReqId: entry.acceptReqId,
        symbol: entry.symbol,
        quantity: entry.quantity,
        shownPrice: entry.shownPrice,
        locateType: entry.locateType ?? null,
        resultStatus: "sending",
        resultText: entry.resultText ?? null,
        httpStatus: null,
        createdAt: iso,
        updatedAt: iso,
      });
      return { status: "reserved", id };
    },
    async releaseAccept(id: number, patch: ReleaseLocateAcceptPatch = {}) {
      if (unavailable) return "unavailable";
      const row = rows.find((r) => r.id === id);
      if (!row) return "unavailable";
      row.resultStatus = "not_sent";
      row.resultText = patch.resultText ?? LOCATE_NOT_SENT_MESSAGE;
      if (patch.httpStatus !== undefined) row.httpStatus = patch.httpStatus;
      row.updatedAt = new Date(nowRef.ms).toISOString();
      return "saved";
    },
    async updateLog(id: number, patch: UpdateLocateLogPatch) {
      if (unavailable) return "unavailable";
      const row = rows.find((r) => r.id === id);
      if (!row) return "unavailable";
      row.resultStatus = patch.resultStatus;
      if (patch.resultText !== undefined) row.resultText = patch.resultText;
      if (patch.httpStatus !== undefined) row.httpStatus = patch.httpStatus;
      if (patch.locateType !== undefined) row.locateType = patch.locateType;
      row.updatedAt = new Date(nowRef.ms).toISOString();
      return "saved";
    },
  };

  function seedQuote(overrides: Partial<TradeZeroLocateLogRow> & { quoteReqId: string }) {
    const id = nextId++;
    const iso = new Date(nowRef.ms).toISOString();
    rows.push({
      id,
      userId: USER_A,
      accountId: "2TZ35309",
      generation: GEN_1,
      action: "quote",
      acceptReqId: null,
      symbol: "ABCD",
      quantity: 100,
      shownPrice: null,
      locateType: null,
      resultStatus: "quoted",
      resultText: null,
      httpStatus: 200,
      createdAt: iso,
      updatedAt: iso,
      ...overrides,
    });
    return id;
  }

  return {
    store,
    rows,
    seedQuote,
    setUnavailable(flag: boolean) {
      unavailable = flag;
    },
  };
}

function makeTracker(conn: TradeZeroConnection) {
  const updates: Array<Record<string, unknown>> = [];
  const updateConnection = vi.fn(async (_userId: string, _gen: string, patch: Record<string, unknown>) => {
    updates.push(patch);
    return "saved" as const;
  });
  const tracker = createTradeZeroSealTracker(conn, {
    updateConnection: updateConnection as never,
    log: () => {},
  });
  return { tracker, updates, updateConnection };
}

beforeEach(() => {
  clearLocateHistoryCache();
});

describe("lib/tradeZeroLocates validation, ID generation, and decimal math", () => {
  it("generates random quoteReqIds matching the relay pattern with no dot", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const id = generateQuoteReqId();
      expect(LOCATE_QUOTE_REQ_ID_RE.test(id)).toBe(true);
      expect(id.includes(".")).toBe(false);
      seen.add(id);
    }
    expect(seen.size).toBe(50);
  });

  it("validates quote and accept inputs including strict decimal shownPrice (rejects hex and exponent form)", () => {
    expect(validateLocateQuoteInput({ symbol: " brk.b ", quantity: 100 })).toEqual({
      ok: true,
      symbol: "BRK.B",
      quantity: 100,
    });
    expect(validateLocateQuoteInput({ symbol: "ABCD", quantity: 10_000_000_000 })).toEqual({
      ok: true,
      symbol: "ABCD",
      quantity: 10_000_000_000,
    });

    for (const badQty of [0, 50, 150, 100.5, "100", -100, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(validateLocateQuoteInput({ symbol: "ABCD", quantity: badQty }).ok).toBe(false);
    }
    for (const badSym of ["", "ABCDEFGHIJKLM", "AA/PL", ".", "..", 123]) {
      expect(validateLocateQuoteInput({ symbol: badSym, quantity: 100 }).ok).toBe(false);
    }

    expect(validateLocateAcceptInput({ quoteReqId: "rbl-1", acceptId: "rbl-1", shownPrice: 0.035 }).ok).toBe(true);
    expect(validateLocateAcceptInput({ quoteReqId: "rbl-1", acceptId: "rbl-1.SU", shownPrice: "0.0350" }).ok).toBe(true);
    expect(validateLocateAcceptInput({ quoteReqId: "rbl-1", acceptId: "rbl-1", shownPrice: "12" }).ok).toBe(true);

    // Strict decimal pattern rejects hex, exponents, signs, leading dot, non-positive
    for (const badPrice of ["0x10", "1e-2", "1E2", "+0.05", "-0.05", ".5", "0", "0.00", "", 0, -1, 1e21, 1e-7]) {
      expect(
        validateLocateAcceptInput({ quoteReqId: "rbl-1", acceptId: "rbl-1", shownPrice: badPrice }).ok,
        `shownPrice=${String(badPrice)}`,
      ).toBe(false);
    }
  });

  it("compares prices as exact decimals and computes exact totalCost", () => {
    expect(decimalsEqual(0.035, "0.0350")).toBe(true);
    expect(decimalsEqual(0.035, 0.0351)).toBe(false);
    expect(computeLocateTotalCost(0.014, 300)).toBe(4.2);
    expect(computeLocateTotalCost(0.035, 500)).toBe(17.5);
  });
});

describe("lib/tradeZeroLocates offer mapping, duplicate-row resolution, and sibling grace window", () => {
  it("picks the most recent row when history contains multiple rows for the same id (by timestamp, else last)", () => {
    // With timestamps out of order -> newest timestamp wins
    const byTime = mapLocateHistoryForQuote(
      [
        {
          quoteReqID: "q-dup",
          locateStatus: 65,
          locatePrice: 0.09,
          locateType: 1,
          quantity: 100,
          updatedAt: "2026-12-11T15:00:05.000Z",
        },
        {
          quoteReqID: "q-dup",
          locateStatus: 54,
          locatePrice: 0,
          locateType: 1,
          quantity: 100,
          updatedAt: "2026-12-11T15:00:01.000Z",
        },
      ],
      "q-dup",
    );
    expect(byTime.offers).toHaveLength(1);
    expect(byTime.offers[0].status).toBe("offered");
    expect(byTime.offers[0].pricePerShare).toBe(0.09);

    // Without timestamps -> last row in list wins
    const byOrder = mapLocateHistoryForQuote(
      [
        { quoteReqID: "q-dup2", locateStatus: 54, locatePrice: 0, locateType: 1, quantity: 100 },
        { quoteReqID: "q-dup2", locateStatus: 65, locatePrice: 0.04, locateType: 1, quantity: 100 },
        { quoteReqID: "q-dup2", locateStatus: 50, locatePrice: 0.04, locateType: 1, quantity: 100 },
      ],
      "q-dup2",
    );
    expect(byOrder.offers).toHaveLength(1);
    expect(byOrder.offers[0].status).toBe("filled");
    expect(byOrder.state).toBe("filled");
  });

  it("keeps keepPolling: true for a lone Rejected or Expired row until a .SU sibling appears or 6s elapse since quote", () => {
    const createdAt = 1_750_000_000_000;

    // 2s after quote, lone Rejected row -> still keepPolling: true (sibling .SU may appear)
    const loneRejEarly = mapLocateHistoryForQuote(
      [{ quoteReqID: "q-sib", locateStatus: 56, locatePrice: 0, locateType: 3, text: "No pre-borrow" }],
      "q-sib",
      { quoteCreatedAtMs: createdAt, nowMs: createdAt + 2_000 },
    );
    expect(loneRejEarly.state).toBe("rejected");
    expect(loneRejEarly.keepPolling).toBe(true);

    // 2s after quote, lone Expired row -> still keepPolling: true
    const loneExpEarly = mapLocateHistoryForQuote(
      [{ quoteReqID: "q-sib", locateStatus: 67, locatePrice: 0.04, locateType: 3 }],
      "q-sib",
      { quoteCreatedAtMs: createdAt, nowMs: createdAt + 2_000 },
    );
    expect(loneExpEarly.state).toBe("expired");
    expect(loneExpEarly.keepPolling).toBe(true);

    // 2s after quote, sibling .SU ALSO appeared as Rejected -> keepPolling: false immediately
    const bothRejEarly = mapLocateHistoryForQuote(
      [
        { quoteReqID: "q-sib", locateStatus: 56, locatePrice: 0, locateType: 3, text: "No pre-borrow" },
        { quoteReqID: "q-sib.SU", locateStatus: 56, locatePrice: 0, locateType: 4, text: "No single-use" },
      ],
      "q-sib",
      { quoteCreatedAtMs: createdAt, nowMs: createdAt + 2_000 },
    );
    expect(bothRejEarly.state).toBe("rejected");
    expect(bothRejEarly.keepPolling).toBe(false);

    // 6s after quote, still lone Rejected -> keepPolling: false
    const loneRejLate = mapLocateHistoryForQuote(
      [{ quoteReqID: "q-sib", locateStatus: 56, locatePrice: 0, locateType: 3, text: "No pre-borrow" }],
      "q-sib",
      { quoteCreatedAtMs: createdAt, nowMs: createdAt + 6_000 },
    );
    expect(loneRejLate.state).toBe("rejected");
    expect(loneRejLate.keepPolling).toBe(false);
  });

  it("maps single, two-row threshold arrival, partial rejection, and unknown status/type codes", () => {
    const partialRej = mapLocateHistoryForQuote(
      [
        { quoteReqID: "q-3", locateStatus: 56, locatePrice: 0, locateType: 3, reason: "No pre-borrow pool" },
        { quoteReqID: "q-3.SU", locateStatus: 65, locatePrice: 0.05, locateType: 4, quantity: 100 },
      ],
      "q-3",
    );
    expect(partialRej.state).toBe("offered");
    expect(partialRej.offers[0].text).toBe("No pre-borrow pool");
    expect(partialRej.offers[1].kind).toBe("SingleUse");

    const unk = mapLocateHistoryForQuote(
      [{ quoteReqID: "q-6", locateStatus: 99, locatePrice: 0.04, locateType: 7, quantity: 100 }],
      "q-6",
    );
    expect(unk.state).toBe("unknown");
    expect(unk.offers[0].status).toBe("unknown");
    expect(unk.offers[0].rawStatus).toBe(99);
    expect(unk.offers[0].kind).toBe("unknown");
    expect(unk.offers[0].rawLocateType).toBe(7);
  });
});

describe("lib/tradeZeroLocates quote(), atomic cooldowns, and not_sent vs rejected outcomes", () => {
  it("runs atomic reserveQuote BEFORE any TradeZero call: two concurrent quote() calls for the same symbol send exactly once", async () => {
    const nowRef = { ms: 1_750_000_000_000 };
    const fakeLog = makeFakeLogStore(nowRef);
    const conn = makeConn();
    const readAccountDetail = vi.fn(async () => ({
      ok: true as const,
      status: 200,
      data: { account: "2TZ35309", accountType: "Live" },
    }));
    const readEasyToBorrow = vi.fn(async () => ({
      ok: true as const,
      status: 200,
      data: { isEasyToBorrow: false },
    }));
    const requestQuote = vi.fn(async () => ({ ok: true as const, status: 200, data: { locateQuoteSent: "true" } }));

    let seq = 0;
    const { tracker: t1 } = makeTracker(conn);
    const { tracker: t2 } = makeTracker(conn);

    const [r1, r2] = await Promise.all([
      quoteTradeZeroLocate({
        connection: conn,
        claimedAccountId: "2TZ35309",
        claimedGeneration: GEN_1,
        symbol: "ABCD",
        quantity: 100,
        sealTracker: t1,
        deps: {
          logStore: fakeLog.store,
          generateId: () => `rbl-c${++seq}`,
          readAccountDetail,
          readEasyToBorrow,
          requestQuote,
        },
      }),
      quoteTradeZeroLocate({
        connection: conn,
        claimedAccountId: "2TZ35309",
        claimedGeneration: GEN_1,
        symbol: "ABCD",
        quantity: 100,
        sealTracker: t2,
        deps: {
          logStore: fakeLog.store,
          generateId: () => `rbl-c${++seq}`,
          readAccountDetail,
          readEasyToBorrow,
          requestQuote,
        },
      }),
    ]);

    const okCount = [r1, r2].filter((r) => r.ok).length;
    const cooldownCount = [r1, r2].filter((r) => !r.ok && r.error === "symbol_cooldown").length;
    expect(okCount).toBe(1);
    expect(cooldownCount).toBe(1);
    expect(readAccountDetail).toHaveBeenCalledTimes(1);
    expect(readEasyToBorrow).toHaveBeenCalledTimes(1);
    expect(requestQuote).toHaveBeenCalledTimes(1);
  });

  it("enforces 1s too_fast and 30s symbol_cooldown via DB store, updates reserved row on ETB and Paper, and lets unreadable accountType proceed", async () => {
    const nowRef = { ms: 1_750_000_000_000 };
    const fakeLog = makeFakeLogStore(nowRef);
    const conn = makeConn();
    const { tracker } = makeTracker(conn);

    // ETB short-circuit updates reserved row to 'etb' and sends no quote
    const reqQuote = vi.fn(async () => ({ ok: true as const, status: 200, data: { locateQuoteSent: "true" } }));
    const rEtb = await quoteTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      symbol: "AAPL",
      quantity: 100,
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        generateId: () => "rbl-etb",
        readAccountDetail: vi.fn(async () => ({
          ok: true as const,
          status: 200,
          data: { account: "2TZ35309", accountType: "Live" },
        })),
        readEasyToBorrow: vi.fn(async () => ({ ok: true as const, status: 200, data: { isEasyToBorrow: true } })),
        requestQuote: reqQuote,
      },
    });
    expect(rEtb).toEqual({ ok: true, httpStatus: 200, kind: "etb", symbol: "AAPL" });
    expect(reqQuote).not.toHaveBeenCalled();
    expect(fakeLog.rows[0].resultStatus).toBe("etb");

    // 400 ms later, different symbol -> too_fast
    nowRef.ms += 400;
    const rFast = await quoteTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      symbol: "MSFT",
      quantity: 100,
      sealTracker: tracker,
      deps: { logStore: fakeLog.store, requestQuote: reqQuote },
    });
    expect(rFast).toMatchObject({ ok: false, httpStatus: 429, outcome: "not_sent", error: "too_fast", retryAfterSeconds: 1 });

    // 2s later, Paper account -> live_account_required, row updated to 'live_account_required', 0 ETB/quote calls
    nowRef.ms += 2_000;
    const readEtb = vi.fn(async () => ({ ok: true as const, status: 200, data: { isEasyToBorrow: false } }));
    const rPaper = await quoteTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      symbol: "ABCD",
      quantity: 100,
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        generateId: () => "rbl-paper",
        readAccountDetail: vi.fn(async () => ({
          ok: true as const,
          status: 200,
          data: { account: "2TZ35309", accountType: "Paper" },
        })),
        readEasyToBorrow: readEtb,
        requestQuote: reqQuote,
      },
    });
    expect(rPaper).toMatchObject({
      ok: false,
      httpStatus: 400,
      outcome: "not_sent",
      error: "live_account_required",
      message: LIVE_ACCOUNT_REQUIRED_MESSAGE,
    });
    expect(readEtb).not.toHaveBeenCalled();
    expect(fakeLog.rows.find((r) => r.quoteReqId === "rbl-paper")?.resultStatus).toBe("live_account_required");

    // 2s later, unreadable accountType -> NOT blocked
    nowRef.ms += 2_000;
    const rUnreadable = await quoteTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      symbol: "WXYZ",
      quantity: 100,
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        generateId: () => "rbl-unr",
        readAccountDetail: vi.fn(async () => ({
          ok: false as const,
          reconnect: false as const,
          retry: true,
          status: 503,
          error: "tradezero_unavailable",
        })),
        readEasyToBorrow: readEtb,
        requestQuote: reqQuote,
      },
    });
    expect(rUnreadable).toMatchObject({ ok: true, kind: "quoted", quoteReqId: "rbl-unr" });
    expect(reqQuote).toHaveBeenCalledTimes(1);
  });

  it("distinguishes not_sent (never says 'rejected'), rejected (TradeZero text), and uncertain on quote()", async () => {
    const nowRef = { ms: 1_750_000_000_000 };
    const fakeLog = makeFakeLogStore(nowRef);
    const conn = makeConn();
    const readAccountDetail = vi.fn(async () => ({
      ok: true as const,
      status: 200,
      data: { account: "2TZ35309", accountType: "Live" },
    }));
    const readEasyToBorrow = vi.fn(async () => ({
      ok: true as const,
      status: 200,
      data: { isEasyToBorrow: false },
    }));

    // (1) Relay 503 retry -> not_sent, message never contains "rejected", rotated seal persisted
    const { tracker: t1, updates: u1 } = makeTracker(conn);
    const r503 = await quoteTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      symbol: "SYM1",
      quantity: 100,
      sealTracker: t1,
      deps: {
        logStore: fakeLog.store,
        readAccountDetail,
        readEasyToBorrow,
        requestQuote: vi.fn(async () => ({
          ok: false as const,
          retry: true,
          status: 503,
          error: "tradezero_unavailable",
          sealed: "sealed-err-rot",
        })),
      },
    });
    expect(r503).toMatchObject({ ok: false, outcome: "not_sent", message: LOCATE_NOT_SENT_MESSAGE });
    if (!r503.ok) expect(r503.message.toLowerCase()).not.toContain("rejected");
    expect(u1).toContainEqual(expect.objectContaining({ sealed: "sealed-err-rot" }));

    // (2) 401 refresh path -> not_sent, never says "rejected"
    nowRef.ms += 2_000;
    const { tracker: t2 } = makeTracker(conn);
    const r401 = await quoteTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      symbol: "SYM2",
      quantity: 100,
      sealTracker: t2,
      deps: {
        logStore: fakeLog.store,
        readAccountDetail,
        readEasyToBorrow,
        requestQuote: vi.fn(async () => ({
          ok: false as const,
          retry: false,
          status: 401,
          error: "unauthorized",
          sealed: "sealed-401-rot",
        })),
      },
    });
    expect(r401).toMatchObject({ ok: false, outcome: "not_sent", message: LOCATE_NOT_SENT_MESSAGE });
    if (!r401.ok) expect(r401.message.toLowerCase()).not.toContain("rejected");

    // (3) TradeZero 400 refusal -> outcome: "rejected" with TradeZero's exact text
    nowRef.ms += 2_000;
    const { tracker: t3 } = makeTracker(conn);
    const rRej = await quoteTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      symbol: "SYM3",
      quantity: 100,
      sealTracker: t3,
      deps: {
        logStore: fakeLog.store,
        readAccountDetail,
        readEasyToBorrow,
        requestQuote: vi.fn(async () => ({
          ok: false as const,
          retry: false,
          status: 400,
          error: "bad_request",
          text: "Symbol SYM3 is not shortable today",
        })),
      },
    });
    expect(rRej).toMatchObject({
      ok: false,
      httpStatus: 400,
      outcome: "rejected",
      message: "Symbol SYM3 is not shortable today",
    });

    // (4) Uncertain quote -> returns quoteReqId + uncertain: true + outcome: "uncertain"
    nowRef.ms += 2_000;
    const { tracker: t4 } = makeTracker(conn);
    const rUnc = await quoteTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      symbol: "SYM4",
      quantity: 100,
      sealTracker: t4,
      deps: {
        logStore: fakeLog.store,
        generateId: () => "rbl-unc",
        readAccountDetail,
        readEasyToBorrow,
        requestQuote: vi.fn(async () => ({
          ok: false as const,
          uncertain: true as const,
          quoteReqID: "rbl-unc",
          status: 0 as const,
        })),
      },
    });
    expect(rUnc).toMatchObject({ ok: true, kind: "quoted", quoteReqId: "rbl-unc", uncertain: true, outcome: "uncertain" });
  });
});

describe("lib/tradeZeroLocates accept() confirmation, coalescing, hardening, and concurrency", () => {
  it("runs offers() every 2s alongside accept() with 429 on first confirmation read then Filled -> accepted, never >2 history calls in any 1s window", async () => {
    const nowRef = { ms: 1_750_000_000_000 };
    const fakeLog = makeFakeLogStore(nowRef);
    const conn = makeConn();
    fakeLog.seedQuote({ quoteReqId: "rbl-live", quantity: 500 });

    const historyCallTimes: number[] = [];
    let confirmReadsSeen = 0;
    let acceptSentAt = Number.POSITIVE_INFINITY;

    const readHistory = vi.fn(async () => {
      const t = nowRef.ms;
      historyCallTimes.push(t);
      if (t >= acceptSentAt) {
        confirmReadsSeen += 1;
        if (confirmReadsSeen === 1) {
          return {
            ok: false as const,
            reconnect: false as const,
            retry: true,
            rateLimited: true,
            status: 429,
            error: "rate_limited",
          };
        }
        return {
          ok: true as const,
          status: 200,
          data: [{ quoteReqID: "rbl-live", locateStatus: 50, locatePrice: 0.035, locateType: 1, quantity: 500 }],
        };
      }
      return {
        ok: true as const,
        status: 200,
        data: [{ quoteReqID: "rbl-live", locateStatus: 65, locatePrice: 0.035, locateType: 1, quantity: 500 }],
      };
    });

    const acceptOffer = vi.fn(async () => {
      acceptSentAt = nowRef.ms;
      return { ok: true as const, status: 200, data: { locateAcceptSent: "true" } };
    });

    const { tracker } = makeTracker(conn);
    const deps = {
      logStore: fakeLog.store,
      now: () => nowRef.ms,
      readHistory,
      acceptOffer,
      confirmIntervalMs: 1_000,
      confirmBudgetMs: 8_000,
      sleep: async (ms: number) => {
        // Advance virtual clock in 500 ms ticks; every 2000 ms trigger a concurrent offers() poll!
        const target = nowRef.ms + ms;
        while (nowRef.ms < target) {
          nowRef.ms = Math.min(target, nowRef.ms + 500);
          if ((nowRef.ms - 1_750_000_000_000) % 2_000 === 0) {
            await pollTradeZeroLocateOffers({
              connection: conn,
              claimedAccountId: "2TZ35309",
              claimedGeneration: GEN_1,
              quoteReqId: "rbl-live",
              sealTracker: tracker,
              deps,
            });
          }
        }
      },
    };

    // Initial offers poll at t=0
    const initialPoll = await pollTradeZeroLocateOffers({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-live",
      sealTracker: tracker,
      deps,
    });
    expect(initialPoll.ok).toBe(true);

    // Accept arrives at t=500ms
    nowRef.ms += 500;
    const acceptResult = await acceptTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-live",
      acceptId: "rbl-live",
      shownPrice: 0.035,
      sealTracker: tracker,
      deps,
    });

    expect(acceptResult).toMatchObject({ ok: true, status: "accepted", quoteReqId: "rbl-live" });
    expect(acceptOffer).toHaveBeenCalledTimes(1);
    expect(confirmReadsSeen).toBe(2);

    // Verify history calls NEVER exceeded 2 in any 1-second window [t, t+1000)
    for (const start of historyCallTimes) {
      const countInWindow = historyCallTimes.filter((t) => t >= start && t < start + 1_000).length;
      expect(countInWindow, `window starting at ${start}`).toBeLessThanOrEqual(2);
    }
  });

  it("releases accept reservation on not_sent (never says 'rejected') so retry can send once; keeps reservation on real rejection/price/quantity/non-Offered", async () => {
    const nowRef = { ms: 1_750_000_000_000 };
    const fakeLog = makeFakeLogStore(nowRef);
    const conn = makeConn();
    fakeLog.seedQuote({ quoteReqId: "rbl-retry", quantity: 200 });
    const { tracker } = makeTracker(conn);

    // (a) Pre-check history 429 -> not_sent, releases reservation, never says "rejected"
    const rPre429 = await acceptTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-retry",
      acceptId: "rbl-retry",
      shownPrice: 0.04,
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        readHistory: vi.fn(async () => ({
          ok: false as const,
          reconnect: false as const,
          retry: true,
          rateLimited: true,
          status: 429,
          error: "rate_limited",
        })),
        acceptOffer: vi.fn() as never,
      },
    });
    expect(rPre429).toMatchObject({ ok: false, httpStatus: 429, outcome: "not_sent", message: LOCATE_NOT_SENT_MESSAGE });
    if (!rPre429.ok) expect(rPre429.message.toLowerCase()).not.toContain("rejected");

    // (b) Relay 401 refresh path on accept -> not_sent, releases reservation, never says "rejected"
    nowRef.ms += 1_000;
    const readHistOffered = vi.fn(async () => ({
      ok: true as const,
      status: 200,
      data: [{ quoteReqID: "rbl-retry", locateStatus: 65, locatePrice: 0.04, locateType: 1, quantity: 200 }],
    }));
    const r401 = await acceptTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-retry",
      acceptId: "rbl-retry",
      shownPrice: 0.04,
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        readHistory: readHistOffered,
        acceptOffer: vi.fn(async () => ({
          ok: false as const,
          retry: false,
          status: 401,
          error: "unauthorized",
          sealed: "sealed-after-401",
        })),
      },
    });
    expect(r401).toMatchObject({ ok: false, httpStatus: 401, outcome: "not_sent", message: LOCATE_NOT_SENT_MESSAGE });
    if (!r401.ok) expect(r401.message.toLowerCase()).not.toContain("rejected");

    // (c) Retry after not_sent succeeds and sends ONCE!
    nowRef.ms += 1_000;
    let calls = 0;
    const readHistThenFilled = vi.fn(async () => {
      calls += 1;
      const status = calls === 1 ? 65 : 50;
      return {
        ok: true as const,
        status: 200,
        data: [{ quoteReqID: "rbl-retry", locateStatus: status, locatePrice: 0.04, locateType: 1, quantity: 200 }],
      };
    });
    const acceptOnce = vi.fn(async () => ({ ok: true as const, status: 200, data: { locateAcceptSent: "true" } }));
    const rOk = await acceptTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-retry",
      acceptId: "rbl-retry",
      shownPrice: 0.04,
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        sleep: async () => {},
        confirmIntervalMs: 0,
        readHistory: readHistThenFilled,
        acceptOffer: acceptOnce,
      },
    });
    expect(rOk).toMatchObject({ ok: true, status: "accepted", quoteReqId: "rbl-retry" });
    expect(acceptOnce).toHaveBeenCalledTimes(1);
  });

  it("enforces pre-check hardening: fresh read (never joins older in-flight), quantityChanged, quote generation mismatch, and truly concurrent double accept", async () => {
    const nowRef = { ms: 1_750_000_000_000 };
    const fakeLog = makeFakeLogStore(nowRef);
    const conn = makeConn();
    fakeLog.seedQuote({ quoteReqId: "rbl-fresh", quantity: 500 });
    fakeLog.seedQuote({ quoteReqId: "rbl-qty", quantity: 500 });
    fakeLog.seedQuote({ quoteReqId: "rbl-oldgen", generation: "gen-stale-old", quantity: 100 });
    fakeLog.seedQuote({ quoteReqId: "rbl-conc", quantity: 300 });
    const { tracker } = makeTracker(conn);

    // (1) Pre-check does NOT join an older in-flight offers() read started before accept arrived
    let markOldPollStarted!: () => void;
    const oldPollStarted = new Promise<void>((r) => {
      markOldPollStarted = r;
    });
    let resolveOldPoll!: (v: unknown) => void;
    const oldPollPromise = new Promise((r) => {
      resolveOldPoll = r;
    });
    let histSeq = 0;
    const readHistoryFresh = vi.fn(async () => {
      histSeq += 1;
      if (histSeq === 1) {
        markOldPollStarted();
        await oldPollPromise;
        return {
          ok: true as const,
          status: 200,
          data: [{ quoteReqID: "rbl-fresh", locateStatus: 65, locatePrice: 0.04, locateType: 1, quantity: 500 }],
        };
      }
      // Fresh read for accept sees Expired
      return {
        ok: true as const,
        status: 200,
        data: [{ quoteReqID: "rbl-fresh", locateStatus: 67, locatePrice: 0.04, locateType: 1, quantity: 500 }],
      };
    });
    const oldPoll = pollTradeZeroLocateOffers({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-fresh",
      sealTracker: tracker,
      deps: { logStore: fakeLog.store, now: () => nowRef.ms, readHistory: readHistoryFresh },
    });
    await oldPollStarted;
    nowRef.ms += 100; // accept arrives AFTER oldPoll is already in flight
    const acceptFreshRes = await acceptTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-fresh",
      acceptId: "rbl-fresh",
      shownPrice: 0.04,
      sealTracker: tracker,
      deps: { logStore: fakeLog.store, now: () => nowRef.ms, readHistory: readHistoryFresh, acceptOffer: vi.fn() as never },
    });
    resolveOldPoll(null);
    await oldPoll;
    expect(readHistoryFresh).toHaveBeenCalledTimes(2);
    expect(acceptFreshRes).toMatchObject({ ok: false, error: "offer_not_available", offerStatus: "expired" });

    // (2) Quantity changed -> quantityChanged: true, 0 accept calls
    nowRef.ms += 1_000;
    const acceptQtySpy = vi.fn();
    const rQty = await acceptTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-qty",
      acceptId: "rbl-qty",
      shownPrice: 0.04,
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        readHistory: vi.fn(async () => ({
          ok: true as const,
          status: 200,
          data: [{ quoteReqID: "rbl-qty", locateStatus: 65, locatePrice: 0.04, locateType: 1, quantity: 200 }],
        })),
        acceptOffer: acceptQtySpy as never,
      },
    });
    expect(rQty).toMatchObject({ ok: false, httpStatus: 409, quantityChanged: true, quantity: 200 });
    expect(acceptQtySpy).not.toHaveBeenCalled();

    // (3) Quote row generation !== current connection generation -> account_mismatch, 0 relay calls
    const rOldGen = await acceptTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-oldgen",
      acceptId: "rbl-oldgen",
      shownPrice: 0.04,
      sealTracker: tracker,
      deps: { logStore: fakeLog.store, now: () => nowRef.ms, acceptOffer: acceptQtySpy as never },
    });
    expect(rOldGen).toMatchObject({
      ok: false,
      httpStatus: 409,
      outcome: "not_sent",
      error: "account_mismatch",
      message: ACCOUNT_MISMATCH_MESSAGE,
    });

    // (4) Truly concurrent double accept (base id and .SU started together) -> EXACTLY ONE relay accept call!
    nowRef.ms += 1_000;
    let concHistCalls = 0;
    const concReadHistory = vi.fn(async () => {
      concHistCalls += 1;
      await new Promise((r) => setTimeout(r, 10));
      const status = concHistCalls === 1 ? 65 : 50;
      return {
        ok: true as const,
        status: 200,
        data: [
          { quoteReqID: "rbl-conc", locateStatus: status, locatePrice: 0.06, locateType: 3, quantity: 300 },
          { quoteReqID: "rbl-conc.SU", locateStatus: status, locatePrice: 0.03, locateType: 4, quantity: 300 },
        ],
      };
    });
    const concAcceptOffer = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return { ok: true as const, status: 200, data: { locateAcceptSent: "true" } };
    });
    const [c1, c2] = await Promise.all([
      acceptTradeZeroLocate({
        connection: conn,
        claimedAccountId: "2TZ35309",
        claimedGeneration: GEN_1,
        quoteReqId: "rbl-conc",
        acceptId: "rbl-conc",
        shownPrice: 0.06,
        sealTracker: tracker,
        deps: {
          logStore: fakeLog.store,
          now: () => nowRef.ms,
          sleep: async () => {},
          confirmIntervalMs: 0,
          readHistory: concReadHistory,
          acceptOffer: concAcceptOffer,
        },
      }),
      acceptTradeZeroLocate({
        connection: conn,
        claimedAccountId: "2TZ35309",
        claimedGeneration: GEN_1,
        quoteReqId: "rbl-conc",
        acceptId: "rbl-conc.SU",
        shownPrice: 0.03,
        sealTracker: tracker,
        deps: {
          logStore: fakeLog.store,
          now: () => nowRef.ms,
          sleep: async () => {},
          confirmIntervalMs: 0,
          readHistory: concReadHistory,
          acceptOffer: concAcceptOffer,
        },
      }),
    ]);
    expect([c1, c2].filter((r) => r.ok && r.status === "accepted")).toHaveLength(1);
    expect([c1, c2].filter((r) => !r.ok && r.error === "already_attempted")).toHaveLength(1);
    expect(concAcceptOffer).toHaveBeenCalledTimes(1);
  });

  it("returns exact not_confirmed message when uncertain accept never fills, and does not block later quotes", async () => {
    const nowRef = { ms: 1_750_000_000_000 };
    const fakeLog = makeFakeLogStore(nowRef);
    const conn = makeConn();
    fakeLog.seedQuote({ quoteReqId: "rbl-unconf", quantity: 100 });
    const { tracker } = makeTracker(conn);

    const rUnconf = await acceptTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-unconf",
      acceptId: "rbl-unconf",
      shownPrice: 0.04,
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        sleep: async (ms) => {
          nowRef.ms += ms;
        },
        readHistory: vi.fn(async () => ({
          ok: true as const,
          status: 200,
          data: [{ quoteReqID: "rbl-unconf", locateStatus: 65, locatePrice: 0.04, locateType: 1, quantity: 100 }],
        })),
        acceptOffer: vi.fn(async () => ({
          ok: false as const,
          uncertain: true as const,
          quoteReqID: "rbl-unconf",
          status: 0 as const,
        })),
      },
    });
    expect(rUnconf).toMatchObject({
      ok: false,
      httpStatus: 504,
      outcome: "not_confirmed",
      message: LOCATE_NOT_CONFIRMED_MESSAGE,
    });

    // Later quote for another symbol is NOT blocked
    nowRef.ms += 5_000;
    const rNextQuote = await quoteTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      symbol: "NEXT",
      quantity: 100,
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        readAccountDetail: vi.fn(async () => ({
          ok: true as const,
          status: 200,
          data: { account: "2TZ35309", accountType: "Live" },
        })),
        readEasyToBorrow: vi.fn(async () => ({ ok: true as const, status: 200, data: { isEasyToBorrow: false } })),
        requestQuote: vi.fn(async () => ({ ok: true as const, status: 200, data: { locateQuoteSent: "true" } })),
      },
    });
    expect(rNextQuote).toMatchObject({ ok: true, kind: "quoted", symbol: "NEXT" });
  });

  it("evicts stale coalescer entries and returns inventory with totalLocateCosts: null when account-detail fails or needs reconnect", async () => {
    const nowRef = { ms: 1_750_000_000_000 };
    const fakeLog = makeFakeLogStore(nowRef);
    const connA = makeConn({ userId: USER_A });
    const connB = makeConn({ userId: USER_B });
    fakeLog.seedQuote({ userId: USER_A, quoteReqId: "rbl-ev1", quantity: 100 });
    fakeLog.seedQuote({ userId: USER_B, quoteReqId: "rbl-ev2", quantity: 100 });
    const { tracker: tA } = makeTracker(connA);
    const { tracker: tB } = makeTracker(connB);

    await pollTradeZeroLocateOffers({
      connection: connA,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-ev1",
      sealTracker: tA,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        historyEvictMs: 3_000,
        readHistory: vi.fn(async () => ({ ok: true as const, status: 200, data: [] })),
      },
    });
    expect(locateHistoryCacheSize()).toBe(1);

    // Advance past eviction threshold -> USER_A entry evicted when USER_B polls
    nowRef.ms += 4_000;
    await pollTradeZeroLocateOffers({
      connection: connB,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-ev2",
      sealTracker: tB,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        historyEvictMs: 3_000,
        readHistory: vi.fn(async () => ({ ok: true as const, status: 200, data: [] })),
      },
    });
    expect(locateHistoryCacheSize()).toBe(1);

    // Inventory still returns rows with totalLocateCosts: null when account-detail fails OR needs reconnect
    for (const acctReply of [
      { ok: false as const, reconnect: false as const, retry: true, status: 503, error: "tradezero_unavailable" },
      { ok: false as const, reconnect: true as const, status: 401 as const },
    ]) {
      const invRes = await readTradeZeroLocateInventoryView({
        connection: connA,
        claimedAccountId: "2TZ35309",
        claimedGeneration: GEN_1,
        sealTracker: tA,
        deps: {
          readInventory: vi.fn(async () => ({
            ok: true as const,
            status: 200,
            data: [{ symbol: "ABCD", available: 500, sold: 0, toBeSold: 0, unavailable: 0, locateType: 1 }],
          })),
          readAccountDetail: vi.fn(async () => acctReply),
        },
      });
      expect(invRes).toEqual({
        ok: true,
        httpStatus: 200,
        totalLocateCosts: null,
        inventory: [
          {
            symbol: "ABCD",
            available: 500,
            sold: 0,
            toBeSold: 0,
            unavailable: 0,
            locateType: "Locate",
            rawLocateType: 1,
          },
        ],
      });
    }
  });
});
