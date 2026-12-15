import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ReleaseLocateAcceptPatch,
  ReserveLocateAcceptEntry,
  ReserveLocateCancelEntry,
  ReserveLocateQuoteEntry,
  TradeZeroLocateLogRow,
  TradeZeroLocateLogStore,
  UpdateLocateLogPatch,
} from "@/lib/tradeZeroLocateLog";
import {
  LIVE_ACCOUNT_REQUIRED_MESSAGE,
  LOCATE_ALREADY_DECLINED_MESSAGE,
  LOCATE_CANCEL_ACCEPT_ATTEMPTED_MESSAGE,
  LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE,
  LOCATE_CANCEL_FAILED_MESSAGE,
  LOCATE_CANCEL_REFUSED_MESSAGE,
  LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
  LOCATE_NOT_CONFIRMED_MESSAGE,
  LOCATE_NOT_SENT_MESSAGE,
  LOCATE_QUOTE_REQ_ID_RE,
  acceptTradeZeroLocate,
  cancelTradeZeroLocate,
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
  validateLocateCancelInput,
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
      // Models the shared decision index: (user_id, quote_req_id) where action in ('accept','cancel')
      // and coalesce(result_status,'') <> 'not_sent'. Synchronous check + insert models the database.
      const holder = rows.find(
        (r) =>
          (r.action === "accept" || r.action === "cancel") &&
          r.userId === entry.userId &&
          r.quoteReqId === entry.quoteReqId &&
          (r.resultStatus ?? "") !== "not_sent",
      );
      if (holder) {
        return { status: holder.action === "cancel" ? "already_declined" : "already_attempted" };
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
    async reserveCancel(entry: ReserveLocateCancelEntry) {
      if (unavailable) return { status: "unavailable" };
      const holder = rows.find(
        (r) =>
          (r.action === "accept" || r.action === "cancel") &&
          r.userId === entry.userId &&
          r.quoteReqId === entry.quoteReqId &&
          (r.resultStatus ?? "") !== "not_sent",
      );
      if (holder) {
        if (holder.action === "accept") return { status: "accept_attempted", acceptStatus: holder.resultStatus };
        if (holder.resultStatus === "sending") return { status: "in_progress" };
        return { status: "reserved", id: holder.id, repeat: true };
      }
      const id = nextId++;
      const iso = new Date(nowRef.ms).toISOString();
      rows.push({
        id,
        userId: entry.userId,
        accountId: entry.accountId,
        generation: entry.generation,
        action: "cancel",
        quoteReqId: entry.quoteReqId,
        acceptReqId: null,
        symbol: entry.symbol,
        quantity: entry.quantity,
        shownPrice: null,
        locateType: null,
        resultStatus: "sending",
        resultText: entry.resultText ?? null,
        httpStatus: null,
        createdAt: iso,
        updatedAt: iso,
      });
      return { status: "reserved", id, repeat: false };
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

  function seedAccept(overrides: Partial<TradeZeroLocateLogRow> & { quoteReqId: string }) {
    const id = nextId++;
    const iso = new Date(nowRef.ms).toISOString();
    rows.push({
      id,
      userId: USER_A,
      accountId: "2TZ35309",
      generation: GEN_1,
      action: "accept",
      acceptReqId: overrides.quoteReqId,
      symbol: "ABCD",
      quantity: 100,
      shownPrice: 0.04,
      locateType: 1,
      resultStatus: "filled",
      resultText: "Filled",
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
    seedAccept,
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

describe("lib/tradeZeroLocates cancel() ownership, accept guard, history outcome, error, and reconnect", () => {
  it("validates quoteReqId, enforces ownership and generation binding, and refuses after an accept attempt without sending cancel", async () => {
    const nowRef = { ms: 1_750_000_000_000 };
    const fakeLog = makeFakeLogStore(nowRef);
    const conn = makeConn();
    const { tracker } = makeTracker(conn);
    const cancelSpy = vi.fn();

    // Bad quoteReqId
    expect(validateLocateCancelInput({ quoteReqId: "../bad" }).ok).toBe(false);
    const rBadId = await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-1.SU",
      sealTracker: tracker,
      deps: { logStore: fakeLog.store, cancelOffer: cancelSpy as never },
    });
    expect(rBadId).toMatchObject({ ok: false, httpStatus: 400, error: "invalid_quote_req_id" });

    // Quote belongs to another user or account -> 404 quote_not_found
    fakeLog.seedQuote({ userId: USER_B, quoteReqId: "rbl-other-user", quantity: 100 });
    fakeLog.seedQuote({ userId: USER_A, accountId: "OTHER-ACCT", quoteReqId: "rbl-other-acct", quantity: 100 });
    for (const qid of ["rbl-missing", "rbl-other-user", "rbl-other-acct"]) {
      const res = await cancelTradeZeroLocate({
        connection: conn,
        claimedAccountId: "2TZ35309",
        claimedGeneration: GEN_1,
        quoteReqId: qid,
        sealTracker: tracker,
        deps: { logStore: fakeLog.store, cancelOffer: cancelSpy as never },
      });
      expect(res).toMatchObject({ ok: false, httpStatus: 404, error: "quote_not_found" });
    }

    // Quote belongs to an older connection generation -> 409 account_mismatch
    fakeLog.seedQuote({ quoteReqId: "rbl-oldgen", generation: "gen-old", quantity: 100 });
    const rOldGen = await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-oldgen",
      sealTracker: tracker,
      deps: { logStore: fakeLog.store, cancelOffer: cancelSpy as never },
    });
    expect(rOldGen).toMatchObject({ ok: false, httpStatus: 409, error: "account_mismatch" });

    // Refuse when log shows an accept was already attempted (sending or filled) -> never send cancel
    fakeLog.seedQuote({ quoteReqId: "rbl-accepted", quantity: 200 });
    fakeLog.seedAccept({ quoteReqId: "rbl-accepted", resultStatus: "sending" });
    const rAlready = await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-accepted",
      sealTracker: tracker,
      deps: { logStore: fakeLog.store, cancelOffer: cancelSpy as never },
    });
    // An accept still in flight is NOT called "already accepted" (it may yet fail): neutral wording.
    expect(rAlready).toEqual({
      ok: false,
      httpStatus: 409,
      outcome: "not_sent",
      error: "accept_attempted",
      message: LOCATE_CANCEL_ACCEPT_ATTEMPTED_MESSAGE,
    });
    expect(fakeLog.rows.some((r) => r.action === "cancel" && r.quoteReqId === "rbl-accepted")).toBe(false);

    fakeLog.seedQuote({ quoteReqId: "rbl-filled", quantity: 200 });
    fakeLog.seedAccept({ quoteReqId: "rbl-filled", resultStatus: "filled" });
    const rFilledAccept = await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-filled",
      sealTracker: tracker,
      deps: { logStore: fakeLog.store, cancelOffer: cancelSpy as never },
    });
    expect(rFilledAccept).toEqual({
      ok: false,
      httpStatus: 409,
      outcome: "not_sent",
      error: "already_accepted",
      message: LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE,
    });

    // An accept released as not_sent (provably never reached TradeZero) no longer blocks a decline.
    fakeLog.seedQuote({ quoteReqId: "rbl-released", quantity: 200 });
    fakeLog.seedAccept({ quoteReqId: "rbl-released", resultStatus: "not_sent" });
    expect(cancelSpy).not.toHaveBeenCalled();
    cancelSpy.mockResolvedValue({ ok: false, status: 503, retry: true, error: "relay_not_configured" });
    await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-released",
      sealTracker: tracker,
      deps: { logStore: fakeLog.store, cancelOffer: cancelSpy as never },
    });
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it("never treats the 200 acknowledgement as the outcome; reads real status from history (52 -> canceled, 67 -> expired, 50 -> already_accepted, stuck 65 -> not_confirmed)", async () => {
    const nowRef = { ms: 1_750_000_000_000 };
    const fakeLog = makeFakeLogStore(nowRef);
    const conn = makeConn();
    const { tracker } = makeTracker(conn);
    const ackOk = vi.fn(async () => ({ ok: true as const, status: 200, data: { locateCancelSent: "true" } }));

    // (1) History stays 65 Offered -> acknowledgement alone is NOT treated as canceled (returns 504 not_confirmed)
    fakeLog.seedQuote({ quoteReqId: "rbl-stuck", quantity: 300 });
    const rStuck = await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-stuck",
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        sleep: async (ms) => {
          nowRef.ms += ms;
        },
        confirmIntervalMs: 1_000,
        confirmBudgetMs: 3_000,
        cancelOffer: ackOk,
        readHistory: vi.fn(async () => ({
          ok: true as const,
          status: 200,
          data: [{ quoteReqID: "rbl-stuck", locateStatus: 65, locatePrice: 0.04, locateType: 1, quantity: 300 }],
        })),
      },
    });
    expect(rStuck).toMatchObject({
      ok: false,
      httpStatus: 504,
      outcome: "not_confirmed",
      error: "not_confirmed",
      message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
      canAccept: false,
    });
    expect(fakeLog.rows.find((r) => r.action === "cancel" && r.quoteReqId === "rbl-stuck")?.resultStatus).toBe(
      "not_confirmed",
    );

    // (2) History transitions 65 -> 52 Canceled (Reg SHO pair: both base and .SU become 52)
    nowRef.ms += 2_000;
    fakeLog.seedQuote({ quoteReqId: "rbl-pair", quantity: 300 });
    let pairPoll = 0;
    const rCanceled = await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-pair",
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        sleep: async (ms) => {
          nowRef.ms += ms;
        },
        confirmIntervalMs: 1_000,
        confirmBudgetMs: 5_000,
        cancelOffer: ackOk,
        readHistory: vi.fn(async () => {
          pairPoll += 1;
          const st = pairPoll === 1 ? 65 : 52;
          return {
            ok: true as const,
            status: 200,
            data: [
              { quoteReqID: "rbl-pair", locateStatus: st, locatePrice: 0.05, locateType: 3, quantity: 300, text: st === 52 ? "Quote canceled." : undefined },
              { quoteReqID: "rbl-pair.SU", locateStatus: st, locatePrice: 0.03, locateType: 4, quantity: 300, text: st === 52 ? "Quote canceled." : undefined },
            ],
          };
        }),
      },
    });
    expect(rCanceled).toMatchObject({
      ok: true,
      httpStatus: 200,
      status: "canceled",
      quoteReqId: "rbl-pair",
    });
    if (rCanceled.ok) {
      expect(rCanceled.offers).toHaveLength(2);
      expect(rCanceled.offers.every((o) => o.status === "canceled")).toBe(true);
    }
    expect(pairPoll).toBe(2);
    expect(fakeLog.rows.find((r) => r.action === "cancel" && r.quoteReqId === "rbl-pair")).toMatchObject({
      action: "cancel",
      resultStatus: "canceled",
      resultText: "Quote canceled.",
      httpStatus: 200,
    });

    // (3) History shows 67 Expired -> status: "expired"
    nowRef.ms += 2_000;
    fakeLog.seedQuote({ quoteReqId: "rbl-exp", quantity: 200 });
    const rExpired = await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-exp",
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        sleep: async () => {},
        confirmIntervalMs: 0,
        cancelOffer: ackOk,
        readHistory: vi.fn(async () => ({
          ok: true as const,
          status: 200,
          data: [{ quoteReqID: "rbl-exp", locateStatus: 67, locatePrice: 0.04, locateType: 1, quantity: 200 }],
        })),
      },
    });
    expect(rExpired).toMatchObject({ ok: true, httpStatus: 200, status: "expired", quoteReqId: "rbl-exp" });
    expect(fakeLog.rows.find((r) => r.action === "cancel" && r.quoteReqId === "rbl-exp")?.resultStatus).toBe("expired");

    // (4) History shows 50 Filled -> 409 already_accepted (cannot undo Filled)
    nowRef.ms += 2_000;
    fakeLog.seedQuote({ quoteReqId: "rbl-fill", quantity: 200 });
    const rFilled = await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-fill",
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        sleep: async () => {},
        confirmIntervalMs: 0,
        cancelOffer: ackOk,
        readHistory: vi.fn(async () => ({
          ok: true as const,
          status: 200,
          data: [{ quoteReqID: "rbl-fill", locateStatus: 50, locatePrice: 0.04, locateType: 1, quantity: 200 }],
        })),
      },
    });
    expect(rFilled).toMatchObject({
      ok: false,
      httpStatus: 409,
      outcome: "already_accepted",
      error: "already_accepted",
      offerStatus: "filled",
      message: LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE,
    });
    expect(fakeLog.rows.find((r) => r.action === "cancel" && r.quoteReqId === "rbl-fill")?.resultStatus).toBe("filled");

    // (5) Cancel may be attempted more than once for the same quote (no unique reservation)
    nowRef.ms += 2_000;
    const rSecondCancel = await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-pair",
      sealTracker: tracker,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        sleep: async () => {},
        confirmIntervalMs: 0,
        cancelOffer: ackOk,
        readHistory: vi.fn(async () => ({
          ok: true as const,
          status: 200,
          data: [{ quoteReqID: "rbl-pair", locateStatus: 52, locatePrice: 0.05, locateType: 3, quantity: 300 }],
        })),
      },
    });
    expect(rSecondCancel).toMatchObject({ ok: true, status: "canceled" });
    expect(ackOk).toHaveBeenCalledTimes(5);
    // The repeat decline reuses the first decline row, which keeps holding the quote's decision slot.
    expect(fakeLog.rows.filter((r) => r.action === "cancel" && r.quoteReqId === "rbl-pair")).toHaveLength(1);
  });

  it("handles TradeZero errors and reconnect on both cancel send and history polling, persisting rotated seals", async () => {
    const nowRef = { ms: 1_750_000_000_000 };
    const fakeLog = makeFakeLogStore(nowRef);
    const conn = makeConn();
    fakeLog.seedQuote({ quoteReqId: "rbl-err", quantity: 100 });

    // (1) TradeZero 400 error persists rotated seal and returns plain failure message
    const { tracker: t1, updates: u1 } = makeTracker(conn);
    const rTzErr = await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-err",
      sealTracker: t1,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        cancelOffer: vi.fn(async () => ({
          ok: false as const,
          retry: false,
          status: 400,
          error: "bad_request",
          text: "Invalid cancel",
          sealed: "sealed-cancel-err",
        })),
      },
    });
    expect(rTzErr).toMatchObject({
      ok: false,
      httpStatus: 400,
      outcome: "rejected",
      error: "bad_request",
      message: LOCATE_CANCEL_REFUSED_MESSAGE,
      canAccept: true,
    });
    // A definite 4xx refusal releases the decision slot (not_sent), keeping what TradeZero said.
    expect(fakeLog.rows.filter((r) => r.action === "cancel" && r.quoteReqId === "rbl-err")).toMatchObject([
      { resultStatus: "not_sent", httpStatus: 400, resultText: "Refused by TradeZero (400): Invalid cancel" },
    ]);
    expect(u1).toContainEqual(expect.objectContaining({ sealed: "sealed-cancel-err" }));

    // (2) Reconnect on cancel send -> 401 reconnect: true and marks connection reconnect_required
    const { tracker: t2, updates: u2 } = makeTracker(conn);
    const rReconnSend = await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-err",
      sealTracker: t2,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        cancelOffer: vi.fn(async () => ({
          ok: false as const,
          reconnect: true as const,
          status: 401 as const,
        })),
      },
    });
    expect(rReconnSend).toMatchObject({
      ok: false,
      httpStatus: 401,
      outcome: "not_sent",
      reconnect: true,
      error: "reconnect_required",
      message: LOCATE_CANCEL_FAILED_MESSAGE,
      canAccept: true,
    });
    expect(u2).toContainEqual(expect.objectContaining({ status: "reconnect" }));

    // (3) Reconnect during history polling -> 401 reconnect: true and marks connection reconnect_required
    const { tracker: t3, updates: u3 } = makeTracker(conn);
    const rReconnHist = await cancelTradeZeroLocate({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: "rbl-err",
      sealTracker: t3,
      deps: {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        sleep: async () => {},
        confirmIntervalMs: 0,
        cancelOffer: vi.fn(async () => ({ ok: true as const, status: 200, data: { locateCancelSent: "true" } })),
        readHistory: vi.fn(async () => ({
          ok: false as const,
          reconnect: true as const,
          status: 401 as const,
        })),
      },
    });
    expect(rReconnHist).toMatchObject({
      ok: false,
      httpStatus: 401,
      outcome: "not_confirmed",
      reconnect: true,
      error: "reconnect_required",
      message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
      canAccept: false,
    });
    expect(u3).toContainEqual(expect.objectContaining({ status: "reconnect" }));

    // (4) That unconfirmed decline holds the slot. A repeat that TradeZero now refuses with a 4xx, or
    //     that is not sent at all, must NOT release it: Accept stays impossible and is said so.
    const repeatCases = [
      { ok: false as const, retry: false as const, status: 400, error: "bad_request", text: "Invalid cancel" },
      { ok: false as const, retry: true as const, status: 503, error: "relay_not_configured" },
    ];
    for (const reply of repeatCases) {
      const { tracker: t4 } = makeTracker(conn);
      const rRepeat = await cancelTradeZeroLocate({
        connection: conn,
        claimedAccountId: "2TZ35309",
        claimedGeneration: GEN_1,
        quoteReqId: "rbl-err",
        sealTracker: t4,
        deps: { logStore: fakeLog.store, now: () => nowRef.ms, cancelOffer: vi.fn(async () => reply) as never },
      });
      expect(rRepeat).toMatchObject({ ok: false, canAccept: false, message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE });
    }
    const acceptOffer = vi.fn();
    const { tracker: t5 } = makeTracker(conn);
    expect(
      await acceptTradeZeroLocate({
        connection: conn,
        claimedAccountId: "2TZ35309",
        claimedGeneration: GEN_1,
        quoteReqId: "rbl-err",
        acceptId: "rbl-err",
        shownPrice: 0.04,
        sealTracker: t5,
        deps: { logStore: fakeLog.store, now: () => nowRef.ms, acceptOffer: acceptOffer as never },
      }),
    ).toMatchObject({ ok: false, error: "already_declined" });
    expect(acceptOffer).not.toHaveBeenCalled();

    // (5) A 200 whose acknowledgement flag is false is not a definite refusal: the slot stays held.
    fakeLog.seedQuote({ quoteReqId: "rbl-ackfalse", quantity: 100 });
    const { tracker: t6 } = makeTracker(conn);
    expect(
      await cancelTradeZeroLocate({
        connection: conn,
        claimedAccountId: "2TZ35309",
        claimedGeneration: GEN_1,
        quoteReqId: "rbl-ackfalse",
        sealTracker: t6,
        deps: {
          logStore: fakeLog.store,
          now: () => nowRef.ms,
          cancelOffer: vi.fn(async () => ({ ok: false as const, retry: false as const, status: 200, error: "locate_rejected" })) as never,
        },
      }),
    ).toMatchObject({ ok: false, outcome: "rejected", canAccept: false, message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE });
    expect(fakeLog.rows.find((r) => r.action === "cancel" && r.quoteReqId === "rbl-ackfalse")?.resultStatus).toBe("locate_rejected");
  });
  it("closes the Accept/Decline race: once a decline row exists the accept is never sent, and whichever reserves first is the only one that reaches TradeZero", async () => {
    const nowRef = { ms: 1_750_000_000_000 };
    const conn = makeConn();
    const offered = (qid: string) => [
      { quoteReqID: qid, locateStatus: 65, locatePrice: 0.04, locateType: 1, quantity: 200 },
    ];
    const canceled = (qid: string) => [
      { quoteReqID: qid, locateStatus: 52, locatePrice: 0.04, locateType: 1, quantity: 200, text: "Quote canceled." },
    ];
    const acceptArgs = (qid: string) => ({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: qid,
      acceptId: qid,
      shownPrice: 0.04,
    });
    const cancelArgs = (qid: string) => ({
      connection: conn,
      claimedAccountId: "2TZ35309",
      claimedGeneration: GEN_1,
      quoteReqId: qid,
    });

    // (1) Decline finished (Canceled), then Accept: answered "already declined", TradeZero never called.
    {
      clearLocateHistoryCache();
      const fakeLog = makeFakeLogStore(nowRef);
      fakeLog.seedQuote({ quoteReqId: "rbl-r1", quantity: 200 });
      const { tracker } = makeTracker(conn);
      const acceptOffer = vi.fn();
      const readHistory = vi.fn(async () => ({ ok: true as const, status: 200, data: canceled("rbl-r1") }));
      const deps = {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        sleep: async () => {},
        confirmIntervalMs: 0,
        cancelOffer: vi.fn(async () => ({ ok: true as const, status: 200, data: { locateCancelSent: "true" } })),
        acceptOffer: acceptOffer as never,
        readHistory,
      };
      const declined = await cancelTradeZeroLocate({ ...cancelArgs("rbl-r1"), sealTracker: tracker, deps });
      expect(declined).toMatchObject({ ok: true, status: "canceled" });
      const historyReadsBefore = readHistory.mock.calls.length;
      const accepted = await acceptTradeZeroLocate({ ...acceptArgs("rbl-r1"), sealTracker: tracker, deps });
      expect(accepted).toEqual({
        ok: false,
        httpStatus: 409,
        outcome: "not_sent",
        error: "already_declined",
        message: LOCATE_ALREADY_DECLINED_MESSAGE,
      });
      expect(acceptOffer).not.toHaveBeenCalled();
      // Refused at the reservation, before the accept pre-check read.
      expect(readHistory.mock.calls.length).toBe(historyReadsBefore);
      expect(fakeLog.rows.some((r) => r.action === "accept")).toBe(false);
    }

    // (2) Decline still in flight when Accept arrives: accept refused; a second decline is "in progress".
    {
      clearLocateHistoryCache();
      const fakeLog = makeFakeLogStore(nowRef);
      fakeLog.seedQuote({ quoteReqId: "rbl-r2", quantity: 200 });
      const { tracker } = makeTracker(conn);
      const acceptOffer = vi.fn();
      let releaseCancel: () => void = () => {};
      const cancelGate = new Promise<void>((resolve) => {
        releaseCancel = resolve;
      });
      const cancelOffer = vi.fn(async () => {
        await cancelGate;
        return { ok: true as const, status: 200, data: { locateCancelSent: "true" } };
      });
      const deps = {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        sleep: async () => {},
        confirmIntervalMs: 0,
        cancelOffer,
        acceptOffer: acceptOffer as never,
        readHistory: vi.fn(async () => ({ ok: true as const, status: 200, data: canceled("rbl-r2") })),
      };
      const declining = cancelTradeZeroLocate({ ...cancelArgs("rbl-r2"), sealTracker: tracker, deps });
      const accepted = await acceptTradeZeroLocate({ ...acceptArgs("rbl-r2"), sealTracker: tracker, deps });
      expect(accepted).toMatchObject({ ok: false, httpStatus: 409, error: "already_declined" });
      const second = await cancelTradeZeroLocate({ ...cancelArgs("rbl-r2"), sealTracker: tracker, deps });
      expect(second).toMatchObject({ ok: false, httpStatus: 409, outcome: "not_sent", error: "decline_in_progress" });
      releaseCancel();
      expect(await declining).toMatchObject({ ok: true, status: "canceled" });
      expect(acceptOffer).not.toHaveBeenCalled();
      expect(cancelOffer).toHaveBeenCalledTimes(1);
    }

    // (3) Accept reserved first (still in its pre-check read) when Decline arrives: decline never sent.
    {
      clearLocateHistoryCache();
      const fakeLog = makeFakeLogStore(nowRef);
      fakeLog.seedQuote({ quoteReqId: "rbl-r3", quantity: 200 });
      const { tracker } = makeTracker(conn);
      const cancelOffer = vi.fn();
      let acceptSent = false;
      let releaseHistory: () => void = () => {};
      const historyGate = new Promise<void>((resolve) => {
        releaseHistory = resolve;
      });
      const acceptOffer = vi.fn(async () => {
        acceptSent = true;
        return { ok: true as const, status: 200, data: { locateAcceptSent: "true" } };
      });
      const deps = {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        sleep: async () => {},
        confirmIntervalMs: 0,
        cancelOffer: cancelOffer as never,
        acceptOffer,
        readHistory: vi.fn(async () => {
          await historyGate;
          return {
            ok: true as const,
            status: 200,
            data: acceptSent
              ? [{ quoteReqID: "rbl-r3", locateStatus: 50, locatePrice: 0.04, locateType: 1, quantity: 200 }]
              : offered("rbl-r3"),
          };
        }),
      };
      const accepting = acceptTradeZeroLocate({ ...acceptArgs("rbl-r3"), sealTracker: tracker, deps });
      // Let the accept reach its reservation and block on the pre-check history read.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fakeLog.rows.some((r) => r.action === "accept" && r.resultStatus === "sending")).toBe(true);
      const declined = await cancelTradeZeroLocate({ ...cancelArgs("rbl-r3"), sealTracker: tracker, deps });
      expect(declined).toMatchObject({ ok: false, httpStatus: 409, outcome: "not_sent", error: "accept_attempted" });
      expect(cancelOffer).not.toHaveBeenCalled();
      releaseHistory();
      expect(await accepting).toMatchObject({ ok: true, status: "accepted" });
      expect(acceptOffer).toHaveBeenCalledTimes(1);
      // After the accept is confirmed Filled, a decline is told plainly, and still never sent.
      const late = await cancelTradeZeroLocate({ ...cancelArgs("rbl-r3"), sealTracker: tracker, deps });
      expect(late).toMatchObject({ ok: false, error: "already_accepted", message: LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE });
      expect(cancelOffer).not.toHaveBeenCalled();
    }

    // (4) Fired together: exactly one of the two reaches TradeZero, whichever order they start in.
    for (const order of ["accept-first", "decline-first"] as const) {
      clearLocateHistoryCache();
      const fakeLog = makeFakeLogStore(nowRef);
      fakeLog.seedQuote({ quoteReqId: "rbl-r4", quantity: 200 });
      const { tracker } = makeTracker(conn);
      let sent: "accept" | "cancel" | null = null;
      const acceptOffer = vi.fn(async () => {
        sent = "accept";
        return { ok: true as const, status: 200, data: { locateAcceptSent: "true" } };
      });
      const cancelOffer = vi.fn(async () => {
        sent = "cancel";
        return { ok: true as const, status: 200, data: { locateCancelSent: "true" } };
      });
      const deps = {
        logStore: fakeLog.store,
        now: () => nowRef.ms,
        sleep: async () => {},
        confirmIntervalMs: 0,
        cancelOffer,
        acceptOffer,
        readHistory: vi.fn(async () => ({
          ok: true as const,
          status: 200,
          data:
            sent === "accept"
              ? [{ quoteReqID: "rbl-r4", locateStatus: 50, locatePrice: 0.04, locateType: 1, quantity: 200 }]
              : sent === "cancel"
                ? canceled("rbl-r4")
                : offered("rbl-r4"),
        })),
      };
      const startAccept = () => acceptTradeZeroLocate({ ...acceptArgs("rbl-r4"), sealTracker: tracker, deps });
      const startCancel = () => cancelTradeZeroLocate({ ...cancelArgs("rbl-r4"), sealTracker: tracker, deps });
      const [first, second] =
        order === "accept-first"
          ? await Promise.all([startAccept(), startCancel()])
          : await Promise.all([startCancel(), startAccept()]);
      expect(acceptOffer.mock.calls.length + cancelOffer.mock.calls.length, order).toBe(1);
      expect(first.ok, order).toBe(true);
      expect(second.ok, order).toBe(false);
      expect(sent, order).toBe(order === "accept-first" ? "accept" : "cancel");
    }
  });
});
