import { describe, expect, it } from "vitest";
import {
  LOCATE_MIN_QUANTITY as SERVER_LOCATE_MIN_QUANTITY,
  LOCATE_QUANTITY_STEP as SERVER_LOCATE_QUANTITY_STEP,
  type LocateOfferRow,
} from "@/lib/tradeZeroLocates";
import {
  LOCATE_ACCEPT_UNCONFIRMED_MESSAGE,
  LOCATE_CANCEL_ACCEPT_ATTEMPTED_MESSAGE,
  LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE,
  LOCATE_CANCEL_FAILED_MESSAGE,
  LOCATE_CANCEL_REFUSED_MESSAGE,
  LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
  LOCATE_DECLINED_MESSAGE,
  LOCATE_FETCH_TIMEOUT_MS,
  LOCATE_MIN_QUANTITY,
  LOCATE_OFFER_EXPIRY_SECONDS,
  LOCATE_POLL_RATE_LIMIT_MS,
  LOCATE_QUANTITY_STEP,
  LOCATE_RECONNECT_HINT,
  LOCATE_ROUTE_401_MESSAGE,
  LOCATE_ROUTE_403_MESSAGE,
  LOCATE_ROUTE_404_MESSAGE,
  LOCATE_SHARES_ERROR_MESSAGE,
  LOCATE_UNCERTAIN_QUOTE_MESSAGE,
  LOCATE_UNREADABLE_REPLY_MESSAGE,
  applyLocateOfferPatch,
  classifyLocateAcceptReply,
  classifyLocateCancelReply,
  classifyLocateInventoryReply,
  classifyLocateOffersReply,
  classifyLocateQuoteReply,
  computeLocateCost,
  formatLocateAcceptPrompt,
  formatLocateKindLabel,
  formatLocatePricePerShare,
  formatLocateStatusLabel,
  formatLocateTotalCost,
  getLocateOfferCountdownView,
  isLocateAcceptAttemptUsed,
  normalizeLocateSymbolInput,
  reconcileLocateAcceptConfirmation,
  roundUpToLocateShares,
  routeErrorStatusMessage,
  sortLocateOffers,
  updateOfferedCountdowns,
  validateLocateFormInput,
  type LocateAcceptConfirmation,
} from "@/lib/tradingDeskLocates";

const makeOffer = (overrides: Partial<LocateOfferRow> = {}): LocateOfferRow => ({
  id: "rbl-q1",
  kind: "Locate",
  rawLocateType: 2,
  status: "offered",
  rawStatus: 65,
  pricePerShare: 0.04,
  totalCost: 12,
  quantity: 300,
  text: null,
  ...overrides,
});

describe("tradingDeskLocates constants and validation", () => {
  it("matches server LOCATE_MIN_QUANTITY and LOCATE_QUANTITY_STEP constants and 10 s fetch timeout", () => {
    expect(LOCATE_MIN_QUANTITY).toBe(SERVER_LOCATE_MIN_QUANTITY);
    expect(LOCATE_QUANTITY_STEP).toBe(SERVER_LOCATE_QUANTITY_STEP);
    expect(LOCATE_FETCH_TIMEOUT_MS).toBe(10_000);
  });

  it("normalizes and validates symbol and shares without any upper cap", () => {
    expect(normalizeLocateSymbolInput("  aapl ")).toBe("AAPL");
    expect(validateLocateFormInput({ symbol: "  tsla ", shares: "300" })).toEqual({
      ok: true,
      symbol: "TSLA",
      quantity: 300,
    });
    expect(validateLocateFormInput({ symbol: "BRK.B", shares: "250000" })).toEqual({
      ok: true,
      symbol: "BRK.B",
      quantity: 250000,
    });

    expect(validateLocateFormInput({ symbol: "   ", shares: "100" })).toMatchObject({
      ok: false,
      field: "symbol",
    });
    expect(validateLocateFormInput({ symbol: "..", shares: "100" })).toMatchObject({
      ok: false,
      field: "symbol",
    });
    expect(validateLocateFormInput({ symbol: "BAD$SYM", shares: "100" })).toMatchObject({
      ok: false,
      field: "symbol",
    });

    for (const badShares of ["", "0", "50", "150", "-100", "100.5", "abc", "99"]) {
      expect(validateLocateFormInput({ symbol: "SYM", shares: badShares })).toEqual({
        ok: false,
        field: "shares",
        message: LOCATE_SHARES_ERROR_MESSAGE,
      });
    }
  });

  it("rounds order-ticket share counts up to the next 100", () => {
    expect(roundUpToLocateShares("1")).toBe("100");
    expect(roundUpToLocateShares("50")).toBe("100");
    expect(roundUpToLocateShares("100")).toBe("100");
    expect(roundUpToLocateShares("101")).toBe("200");
    expect(roundUpToLocateShares("250")).toBe("300");
    expect(roundUpToLocateShares("1200")).toBe("1200");
    expect(roundUpToLocateShares("")).toBe("100");
    expect(roundUpToLocateShares("0")).toBe("100");
    expect(roundUpToLocateShares("not-a-num")).toBe("100");
  });
});

describe("tradingDeskLocates labels, money formatting, and decimal math", () => {
  it("formats locate kinds and statuses with dash/Unknown fallbacks", () => {
    expect(formatLocateKindLabel("Locate")).toBe("Locate");
    expect(formatLocateKindLabel("PreBorrow")).toBe("Pre-borrow");
    expect(formatLocateKindLabel("SingleUse")).toBe("Single use");
    expect(formatLocateKindLabel("unknown")).toBe("—");
    expect(formatLocateKindLabel(null)).toBe("—");

    expect(formatLocateStatusLabel("pending")).toBe("Pending");
    expect(formatLocateStatusLabel("offered")).toBe("Offered");
    expect(formatLocateStatusLabel("rejected")).toBe("Rejected");
    expect(formatLocateStatusLabel("expired")).toBe("Expired");
    expect(formatLocateStatusLabel("filled")).toBe("Filled");
    expect(formatLocateStatusLabel("canceled")).toBe("Canceled");
    expect(formatLocateStatusLabel("unknown")).toBe("Unknown");
    expect(formatLocateStatusLabel(undefined)).toBe("Unknown");
  });

  it("formats per-share price up to 4 decimals, total cost as dollars and cents, and dash on null", () => {
    expect(formatLocatePricePerShare(0.04)).toBe("$0.04");
    expect(formatLocatePricePerShare(0.035)).toBe("$0.035");
    expect(formatLocatePricePerShare(0.0025)).toBe("$0.0025");
    expect(formatLocatePricePerShare(1.5)).toBe("$1.50");
    expect(formatLocatePricePerShare(null)).toBe("—");
    expect(formatLocatePricePerShare(undefined)).toBe("—");
    expect(formatLocatePricePerShare(Number.NaN)).toBe("—");

    expect(formatLocateTotalCost(12)).toBe("$12.00");
    expect(formatLocateTotalCost(1234.5)).toBe("$1,234.50");
    expect(formatLocateTotalCost(null)).toBe("—");
    expect(formatLocateTotalCost(undefined)).toBe("—");

    expect(computeLocateCost(0.03, 300)).toBe(9);
    expect(computeLocateCost(0.0025, 1000)).toBe(2.5);
    expect(computeLocateCost(null, 300)).toBeNull();
    expect(computeLocateCost(0.04, 0)).toBeNull();
  });

  it("formats the accept confirmation prompt", () => {
    expect(formatLocateAcceptPrompt({ symbol: "SYM", quantity: 300, totalCost: 12 })).toBe(
      "Accept 300 SYM for $12.00?",
    );
    expect(formatLocateAcceptPrompt({ symbol: "sym", quantity: 1000, totalCost: 35.5 })).toBe(
      "Accept 1,000 SYM for $35.50?",
    );
    expect(formatLocateAcceptPrompt({ symbol: "SYM", quantity: 300, totalCost: null })).toBe(
      "Accept 300 SYM?",
    );
  });
});

describe("tradingDeskLocates ordering, advisory countdown, reconciliation, and patching", () => {
  it("sorts base quote id before .SU sibling", () => {
    const base = makeOffer({ id: "rbl-1" });
    const su = makeOffer({ id: "rbl-1.SU", kind: "SingleUse" });
    expect(sortLocateOffers([su, base], "rbl-1").map((r) => r.id)).toEqual(["rbl-1", "rbl-1.SU"]);
  });

  it("treats the 30 s countdown as advisory: expires at 0, then re-enables and drops countdown if a later poll still reports Offered", () => {
    const t0 = 1_750_000_000_000;
    const state1 = updateOfferedCountdowns({}, [makeOffer({ id: "rbl-1", status: "offered" })], t0);
    expect(state1).toEqual({
      "rbl-1": { firstSeenMs: t0, confirmedStillOffered: false },
    });

    // At +6 s -> 24 s left, not expired, countdown shown
    expect(getLocateOfferCountdownView(state1["rbl-1"], t0 + 6_000)).toEqual({
      secondsLeft: 24,
      expired: false,
      showCountdown: true,
      label: "24s",
      ariaLabel: "Offer expires in 24 seconds",
      urgent: false,
    });

    // Last few seconds: still counting, flagged urgent; one second reads "1 second"
    expect(getLocateOfferCountdownView(state1["rbl-1"], t0 + 25_000)).toMatchObject({
      secondsLeft: 5,
      label: "5s",
      urgent: true,
    });
    expect(getLocateOfferCountdownView(state1["rbl-1"], t0 + 26_000)).toMatchObject({ urgent: true });
    expect(getLocateOfferCountdownView(state1["rbl-1"], t0 + 29_000)).toMatchObject({
      label: "1s",
      ariaLabel: "Offer expires in 1 second",
      urgent: true,
    });
    expect(getLocateOfferCountdownView(state1["rbl-1"], t0 + 24_000)).toMatchObject({ label: "6s", urgent: false });

    // Poll at +4 s with sibling preserves rbl-1 firstSeenMs and records rbl-1.SU
    const state2 = updateOfferedCountdowns(
      state1,
      [
        makeOffer({ id: "rbl-1", status: "offered" }),
        makeOffer({ id: "rbl-1.SU", status: "offered" }),
      ],
      t0 + 4_000,
    );
    expect(state2["rbl-1"]).toEqual({ firstSeenMs: t0, confirmedStillOffered: false });
    expect(state2["rbl-1.SU"]).toEqual({ firstSeenMs: t0 + 4_000, confirmedStillOffered: false });

    // At +30 s (before next poll confirms) -> locally expired, Accept disabled
    expect(getLocateOfferCountdownView(state2["rbl-1"], t0 + LOCATE_OFFER_EXPIRY_SECONDS * 1000)).toEqual({
      secondsLeft: 0,
      expired: true,
      showCountdown: false,
      label: "Expired",
      ariaLabel: "Offer expired",
      urgent: false,
    });

    // Later poll at +31.5 s still reports rbl-1 as Offered -> TradeZero's status wins!
    const state3 = updateOfferedCountdowns(
      state2,
      [
        makeOffer({ id: "rbl-1", status: "offered" }),
        makeOffer({ id: "rbl-1.SU", status: "offered" }),
      ],
      t0 + 31_500,
    );
    expect(state3["rbl-1"]).toEqual({ firstSeenMs: t0, confirmedStillOffered: true });
    // Sibling (seen at t0 + 4 s) has only elapsed 27.5 s -> still counting down
    expect(state3["rbl-1.SU"]).toEqual({ firstSeenMs: t0 + 4_000, confirmedStillOffered: false });

    // rbl-1 is no longer expired and drops countdown text
    expect(getLocateOfferCountdownView(state3["rbl-1"], t0 + 35_000)).toEqual({
      secondsLeft: 0,
      expired: false,
      showCountdown: false,
      label: null,
      ariaLabel: null,
      urgent: false,
    });

    // Once TradeZero marks rbl-1 expired, it is removed from the countdown map
    const state4 = updateOfferedCountdowns(
      state3,
      [makeOffer({ id: "rbl-1", status: "expired" })],
      t0 + 36_000,
    );
    expect(state4["rbl-1"]).toBeUndefined();
  });

  it("reconciles open confirmation and closes it on price, quantity, status, expiry, attemptUsed, or account/generation changes", () => {
    const confirm: LocateAcceptConfirmation = {
      accountId: "ACC-1",
      generation: "gen-1",
      quoteReqId: "rbl-q1",
      acceptId: "rbl-q1",
      symbol: "SYM",
      quantity: 300,
      pricePerShare: 0.04,
      totalCost: 12,
    };
    const baseOffer = makeOffer();

    expect(
      reconcileLocateAcceptConfirmation(confirm, {
        accountId: "ACC-1",
        generation: "gen-1",
        quoteReqId: "rbl-q1",
        offers: [baseOffer],
      }),
    ).toEqual({ confirmation: confirm, closedReason: null });

    expect(
      reconcileLocateAcceptConfirmation(confirm, {
        accountId: "ACC-1",
        generation: "gen-1",
        quoteReqId: "rbl-q1",
        offers: [baseOffer],
        attemptUsed: true,
      }),
    ).toEqual({ confirmation: null, closedReason: "attempt_used" });

    expect(
      reconcileLocateAcceptConfirmation(confirm, {
        accountId: "ACC-1",
        generation: "gen-1",
        quoteReqId: "rbl-q1",
        offers: [makeOffer({ pricePerShare: 0.05, totalCost: 15 })],
      }),
    ).toEqual({ confirmation: null, closedReason: "price_changed" });

    expect(
      reconcileLocateAcceptConfirmation(confirm, {
        accountId: "ACC-1",
        generation: "gen-1",
        quoteReqId: "rbl-q1",
        offers: [makeOffer({ quantity: 200, totalCost: 8 })],
      }),
    ).toEqual({ confirmation: null, closedReason: "quantity_changed" });

    expect(
      reconcileLocateAcceptConfirmation(confirm, {
        accountId: "ACC-1",
        generation: "gen-1",
        quoteReqId: "rbl-q1",
        offers: [makeOffer({ status: "expired" })],
      }),
    ).toEqual({ confirmation: null, closedReason: "status_changed" });

    expect(
      reconcileLocateAcceptConfirmation(confirm, {
        accountId: "ACC-1",
        generation: "gen-1",
        quoteReqId: "rbl-q1",
        offers: [baseOffer],
        locallyExpiredIds: new Set(["rbl-q1"]),
      }),
    ).toEqual({ confirmation: null, closedReason: "expired" });

    expect(
      reconcileLocateAcceptConfirmation(confirm, {
        accountId: "ACC-2",
        generation: "gen-1",
        quoteReqId: "rbl-q1",
        offers: [baseOffer],
      }),
    ).toEqual({ confirmation: null, closedReason: "account_changed" });

    expect(
      reconcileLocateAcceptConfirmation(confirm, {
        accountId: "ACC-1",
        generation: "gen-2",
        quoteReqId: "rbl-q1",
        offers: [baseOffer],
      }),
    ).toEqual({ confirmation: null, closedReason: "account_changed" });
  });

  it("patches an offer row's price or quantity and recomputes totalCost", () => {
    const updated = applyLocateOfferPatch([makeOffer()], "rbl-q1", { pricePerShare: 0.06 });
    expect(updated[0].pricePerShare).toBe(0.06);
    expect(updated[0].totalCost).toBe(18);

    const qtyUpdated = applyLocateOfferPatch(updated, "rbl-q1", { quantity: 500 });
    expect(qtyUpdated[0].quantity).toBe(500);
    expect(qtyUpdated[0].totalCost).toBe(30);
  });
});

describe("routeErrorStatusMessage", () => {
  it("maps 401/403/404 {error} replies without message and returns null for other statuses", () => {
    expect(routeErrorStatusMessage(401, { error: "unauthenticated" })).toBe(LOCATE_ROUTE_401_MESSAGE);
    expect(routeErrorStatusMessage(403, { error: "forbidden" })).toBe(LOCATE_ROUTE_403_MESSAGE);
    expect(routeErrorStatusMessage(404, { error: "not_found" })).toBe(LOCATE_ROUTE_404_MESSAGE);
    expect(routeErrorStatusMessage(500, { error: "boom" })).toBeNull();
    expect(routeErrorStatusMessage(401, {})).toBeNull();
  });
});

describe("classifyLocateQuoteReply", () => {
  it("classifies ETB, quoted, uncertain quoted, error replies with hints, and route-level 401/403/404", () => {
    expect(
      classifyLocateQuoteReply({
        httpStatus: 200,
        body: { ok: true, kind: "etb", symbol: "AAPL" },
        requestedSymbol: "AAPL",
        requestedQuantity: 300,
      }),
    ).toEqual({
      kind: "etb",
      symbol: "AAPL",
      message: "AAPL is easy to borrow. No locate needed.",
    });

    expect(
      classifyLocateQuoteReply({
        httpStatus: 200,
        body: { ok: true, kind: "quoted", quoteReqId: "rbl-abc", symbol: "SYM", quantity: 300 },
        requestedSymbol: "SYM",
        requestedQuantity: 300,
      }),
    ).toEqual({
      kind: "quoted",
      quoteReqId: "rbl-abc",
      symbol: "SYM",
      quantity: 300,
      uncertain: false,
      notice: null,
    });

    expect(
      classifyLocateQuoteReply({
        httpStatus: 200,
        body: {
          ok: true,
          kind: "quoted",
          quoteReqId: "rbl-unc",
          symbol: "SYM",
          quantity: 300,
          uncertain: true,
          outcome: "uncertain",
        },
        requestedSymbol: "SYM",
        requestedQuantity: 300,
      }),
    ).toEqual({
      kind: "quoted",
      quoteReqId: "rbl-unc",
      symbol: "SYM",
      quantity: 300,
      uncertain: true,
      notice: LOCATE_UNCERTAIN_QUOTE_MESSAGE,
    });

    expect(
      classifyLocateQuoteReply({
        httpStatus: 429,
        body: {
          ok: false,
          outcome: "not_sent",
          error: "symbol_cooldown",
          message: "Wait before quoting SYM again.",
          retryAfterSeconds: 18,
          reconnect: true,
        },
        requestedSymbol: "SYM",
        requestedQuantity: 300,
      }),
    ).toEqual({
      kind: "error",
      outcome: "not_sent",
      error: "symbol_cooldown",
      message: "Wait before quoting SYM again.",
      retryAfterSeconds: 18,
      retryHint: "Try again in 18 s.",
      reconnect: true,
      reconnectHint: LOCATE_RECONNECT_HINT,
    });

    // Route-level { error } without message for 401/403/404
    expect(
      classifyLocateQuoteReply({
        httpStatus: 401,
        body: { error: "unauthenticated" },
        requestedSymbol: "SYM",
        requestedQuantity: 300,
      }),
    ).toMatchObject({ kind: "error", message: LOCATE_ROUTE_401_MESSAGE });
    expect(
      classifyLocateQuoteReply({
        httpStatus: 403,
        body: { error: "forbidden" },
        requestedSymbol: "SYM",
        requestedQuantity: 300,
      }),
    ).toMatchObject({ kind: "error", message: LOCATE_ROUTE_403_MESSAGE });
    expect(
      classifyLocateQuoteReply({
        httpStatus: 404,
        body: { error: "not_found" },
        requestedSymbol: "SYM",
        requestedQuantity: 300,
      }),
    ).toMatchObject({ kind: "error", message: LOCATE_ROUTE_404_MESSAGE });

    // Preserves verbatim TradeZero text including HTML-like characters
    expect(
      classifyLocateQuoteReply({
        httpStatus: 400,
        body: {
          ok: false,
          outcome: "rejected",
          error: "tradezero_rejected",
          message: "No shares for <b>SYM</b>",
        },
        requestedSymbol: "SYM",
        requestedQuantity: 300,
      }),
    ).toMatchObject({
      kind: "error",
      outcome: "rejected",
      message: "No shares for <b>SYM</b>",
      retryHint: null,
      reconnectHint: null,
    });
  });

  it("treats unknown or garbled quote replies (including 500 {error} without message) as unreadable", () => {
    for (const [httpStatus, bad] of [
      [200, null],
      [200, undefined],
      [200, "ok"],
      [200, []],
      [200, {}],
      [200, { ok: true, kind: "quoted" }],
      [200, { ok: true, kind: "mystery" }],
      [200, { ok: false }],
      [500, { error: "internal" }],
    ] as const) {
      expect(
        classifyLocateQuoteReply({
          httpStatus,
          body: bad,
          requestedSymbol: "SYM",
          requestedQuantity: 300,
        }),
      ).toEqual({ kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE });
    }
  });
});

describe("classifyLocateOffersReply", () => {
  it("classifies valid offers, 429 rate limit, errors, route 401/403/404, and garbled replies", () => {
    expect(
      classifyLocateOffersReply({
        httpStatus: 429,
        body: { ok: false, rateLimited: true, message: "Slow down" },
      }),
    ).toEqual({ kind: "rate_limited", retryDelayMs: LOCATE_POLL_RATE_LIMIT_MS });

    expect(
      classifyLocateOffersReply({
        httpStatus: 429,
        body: null,
      }),
    ).toEqual({ kind: "rate_limited", retryDelayMs: LOCATE_POLL_RATE_LIMIT_MS });

    const ok = classifyLocateOffersReply({
      httpStatus: 200,
      body: {
        ok: true,
        quoteReqId: "rbl-1",
        symbol: "SYM",
        quantity: 300,
        state: "offered",
        keepPolling: true,
        hasPendingSibling: true,
        offers: [
          makeOffer({ id: "rbl-1.SU", kind: "SingleUse", pricePerShare: 0.02, totalCost: 6 }),
          makeOffer({ id: "rbl-1", kind: "Locate", pricePerShare: 0.04, totalCost: 12 }),
        ],
      },
    });
    expect(ok.kind).toBe("ok");
    if (ok.kind === "ok") {
      expect(ok.offers.map((o) => o.id)).toEqual(["rbl-1", "rbl-1.SU"]);
      expect(ok.hasPendingSibling).toBe(true);
      expect(ok.keepPolling).toBe(true);
    }

    expect(
      classifyLocateOffersReply({
        httpStatus: 401,
        body: { ok: false, error: "reconnect_required", message: "Session expired.", reconnect: true },
      }),
    ).toEqual({
      kind: "error",
      error: "reconnect_required",
      message: "Session expired.",
      reconnect: true,
      reconnectHint: LOCATE_RECONNECT_HINT,
    });

    expect(
      classifyLocateOffersReply({ httpStatus: 401, body: { error: "unauthenticated" } }),
    ).toMatchObject({ kind: "error", message: LOCATE_ROUTE_401_MESSAGE });
    expect(
      classifyLocateOffersReply({ httpStatus: 403, body: { error: "forbidden" } }),
    ).toMatchObject({ kind: "error", message: LOCATE_ROUTE_403_MESSAGE });
    expect(
      classifyLocateOffersReply({ httpStatus: 404, body: { error: "not_found" } }),
    ).toMatchObject({ kind: "error", message: LOCATE_ROUTE_404_MESSAGE });

    for (const bad of [
      null,
      {},
      { ok: true, offers: "bad", keepPolling: true },
      { ok: true, quoteReqId: "rbl-1", offers: [null], keepPolling: true },
    ]) {
      expect(classifyLocateOffersReply({ httpStatus: 200, body: bad })).toEqual({
        kind: "unreadable",
        message: LOCATE_UNREADABLE_REPLY_MESSAGE,
      });
    }
  });
});

describe("classifyLocateAcceptReply", () => {
  it("classifies accepted, priceChanged/quantityChanged (server message or Get a new quote fallback), not_confirmed (with reconnect), rejected, attempt-consuming errors, and released not_sent", () => {
    const accepted = classifyLocateAcceptReply({
      httpStatus: 200,
      body: {
        ok: true,
        status: "accepted",
        quoteReqId: "rbl-1",
        acceptId: "rbl-1",
        offer: makeOffer({ status: "filled", quantity: 300 }),
      },
      fallbackSymbol: "SYM",
      fallbackQuantity: 300,
    });
    expect(accepted).toMatchObject({
      kind: "accepted",
      message: "Locate accepted: 300 SYM.",
      attemptUsed: true,
    });
    expect(isLocateAcceptAttemptUsed(accepted)).toBe(true);

    // priceChanged with server message -> uses server message verbatim, attemptUsed: true
    expect(
      classifyLocateAcceptReply({
        httpStatus: 409,
        body: {
          ok: false,
          outcome: "not_sent",
          error: "price_changed",
          priceChanged: true,
          pricePerShare: 0.055,
          message: "Offer price changed since you reviewed it. Request a new quote.",
        },
        fallbackSymbol: "SYM",
        fallbackQuantity: 300,
      }),
    ).toEqual({
      kind: "price_changed",
      pricePerShare: 0.055,
      outcome: "not_sent",
      message: "Offer price changed since you reviewed it. Request a new quote.",
      attemptUsed: true,
    });

    // priceChanged without server message -> uses "Get a new quote." fallback
    expect(
      classifyLocateAcceptReply({
        httpStatus: 409,
        body: {
          ok: false,
          outcome: "not_sent",
          error: "price_changed",
          priceChanged: true,
          pricePerShare: 0.055,
        },
        fallbackSymbol: "SYM",
        fallbackQuantity: 300,
      }),
    ).toEqual({
      kind: "price_changed",
      pricePerShare: 0.055,
      outcome: "not_sent",
      message: "The price changed to $0.055 per share. Get a new quote.",
      attemptUsed: true,
    });

    // quantityChanged with and without server message
    expect(
      classifyLocateAcceptReply({
        httpStatus: 409,
        body: {
          ok: false,
          outcome: "not_sent",
          error: "quantity_changed",
          quantityChanged: true,
          quantity: 500,
          message: "Offer quantity changed (500 instead of 300). Request a new quote.",
        },
        fallbackSymbol: "SYM",
        fallbackQuantity: 300,
      }),
    ).toEqual({
      kind: "quantity_changed",
      quantity: 500,
      outcome: "not_sent",
      message: "Offer quantity changed (500 instead of 300). Request a new quote.",
      attemptUsed: true,
    });

    expect(
      classifyLocateAcceptReply({
        httpStatus: 409,
        body: {
          ok: false,
          outcome: "not_sent",
          error: "quantity_changed",
          quantityChanged: true,
          quantity: 500,
        },
        fallbackSymbol: "SYM",
        fallbackQuantity: 300,
      }),
    ).toEqual({
      kind: "quantity_changed",
      quantity: 500,
      outcome: "not_sent",
      message: "The quantity changed to 500 shares. Get a new quote.",
      attemptUsed: true,
    });

    // not_confirmed preserves reconnect hint
    expect(
      classifyLocateAcceptReply({
        httpStatus: 401,
        body: {
          ok: false,
          outcome: "not_confirmed",
          error: "reconnect_required",
          reconnect: true,
          message: "We could not confirm this locate. Check your TradeZero account before you quote again.",
        },
        fallbackSymbol: "SYM",
        fallbackQuantity: 300,
      }),
    ).toEqual({
      kind: "not_confirmed",
      outcome: "not_confirmed",
      message: "We could not confirm this locate. Check your TradeZero account before you quote again.",
      reconnect: true,
      reconnectHint: LOCATE_RECONNECT_HINT,
      attemptUsed: true,
    });

    // Rejected -> attemptUsed: true
    expect(
      classifyLocateAcceptReply({
        httpStatus: 400,
        body: {
          ok: false,
          outcome: "rejected",
          error: "tradezero_rejected",
          message: "Insufficient buying power <b>test</b>",
        },
        fallbackSymbol: "SYM",
        fallbackQuantity: 300,
      }),
    ).toMatchObject({
      kind: "error",
      outcome: "rejected",
      message: "Insufficient buying power <b>test</b>",
      attemptUsed: true,
    });

    // offer_not_available and already_attempted -> attemptUsed: true despite outcome: "not_sent"
    expect(
      classifyLocateAcceptReply({
        httpStatus: 409,
        body: {
          ok: false,
          outcome: "not_sent",
          error: "offer_not_available",
          offerStatus: "expired",
          message: "This locate offer has expired. Request a new quote.",
        },
        fallbackSymbol: "SYM",
        fallbackQuantity: 300,
      }),
    ).toMatchObject({ kind: "error", offerStatus: "expired", attemptUsed: true });

    expect(
      classifyLocateAcceptReply({
        httpStatus: 409,
        body: {
          ok: false,
          outcome: "not_sent",
          error: "already_attempted",
          message: "This locate offer has already been attempted.",
        },
        fallbackSymbol: "SYM",
        fallbackQuantity: 300,
      }),
    ).toMatchObject({ kind: "error", attemptUsed: true });

    // Released not_sent -> attemptUsed: false (user may retry while offer is live)
    const released = classifyLocateAcceptReply({
      httpStatus: 503,
      body: {
        ok: false,
        outcome: "not_sent",
        error: "not_sent",
        message: "Not sent. Try again.",
      },
      fallbackSymbol: "SYM",
      fallbackQuantity: 300,
    });
    expect(released).toMatchObject({
      kind: "error",
      outcome: "not_sent",
      message: "Not sent. Try again.",
      attemptUsed: false,
    });
    expect(isLocateAcceptAttemptUsed(released)).toBe(false);

    // Route-level 401/403/404 {error} without message -> error, attemptUsed: false
    expect(
      classifyLocateAcceptReply({
        httpStatus: 401,
        body: { error: "unauthenticated" },
        fallbackSymbol: "SYM",
        fallbackQuantity: 300,
      }),
    ).toMatchObject({ kind: "error", message: LOCATE_ROUTE_401_MESSAGE, attemptUsed: false });
    expect(
      classifyLocateAcceptReply({
        httpStatus: 403,
        body: { error: "forbidden" },
        fallbackSymbol: "SYM",
        fallbackQuantity: 300,
      }),
    ).toMatchObject({ kind: "error", message: LOCATE_ROUTE_403_MESSAGE, attemptUsed: false });
    expect(
      classifyLocateAcceptReply({
        httpStatus: 404,
        body: { error: "not_found" },
        fallbackSymbol: "SYM",
        fallbackQuantity: 300,
      }),
    ).toMatchObject({ kind: "error", message: LOCATE_ROUTE_404_MESSAGE, attemptUsed: false });
  });

  it("treats unreadable or garbled accept replies as not_confirmed (never Try again)", () => {
    for (const [httpStatus, bad] of [
      [200, null],
      [200, "garbled"],
      [200, {}],
      [200, { ok: true, status: "maybe" }],
      [409, { ok: false, priceChanged: true, pricePerShare: "bad" }],
      [409, { ok: false, quantityChanged: true, quantity: 0 }],
      [500, { ok: false }],
      [502, { error: "bad_gateway" }],
    ] as const) {
      expect(
        classifyLocateAcceptReply({
          httpStatus,
          body: bad,
          fallbackSymbol: "SYM",
          fallbackQuantity: 300,
        }),
      ).toEqual({
        kind: "not_confirmed",
        outcome: "not_confirmed",
        message: LOCATE_ACCEPT_UNCONFIRMED_MESSAGE,
        reconnect: false,
        reconnectHint: null,
        attemptUsed: true,
      });
    }
  });
});

describe("classifyLocateInventoryReply", () => {
  it("classifies valid inventory, errors, route 401/403/404, and garbled replies", () => {
    expect(
      classifyLocateInventoryReply({
        httpStatus: 200,
        body: {
          ok: true,
          inventory: [
            {
              symbol: "sym",
              available: 300,
              sold: 0,
              toBeSold: 0,
              unavailable: 0,
              locateType: "Locate",
              rawLocateType: 2,
            },
          ],
          totalLocateCosts: 12.5,
        },
      }),
    ).toEqual({
      kind: "ok",
      inventory: [
        {
          symbol: "SYM",
          available: 300,
          sold: 0,
          toBeSold: 0,
          unavailable: 0,
          locateType: "Locate",
          rawLocateType: 2,
        },
      ],
      totalLocateCosts: 12.5,
    });

    expect(
      classifyLocateInventoryReply({
        httpStatus: 503,
        body: { ok: false, error: "tradezero_unavailable", message: "Inventory unavailable." },
      }),
    ).toEqual({
      kind: "error",
      error: "tradezero_unavailable",
      message: "Inventory unavailable.",
      reconnect: false,
      reconnectHint: null,
    });

    expect(
      classifyLocateInventoryReply({ httpStatus: 401, body: { error: "unauthenticated" } }),
    ).toMatchObject({ kind: "error", message: LOCATE_ROUTE_401_MESSAGE });
    expect(
      classifyLocateInventoryReply({ httpStatus: 403, body: { error: "forbidden" } }),
    ).toMatchObject({ kind: "error", message: LOCATE_ROUTE_403_MESSAGE });
    expect(
      classifyLocateInventoryReply({ httpStatus: 404, body: { error: "not_found" } }),
    ).toMatchObject({ kind: "error", message: LOCATE_ROUTE_404_MESSAGE });

    for (const bad of [
      null,
      {},
      { ok: true, inventory: "nope" },
      { ok: true, inventory: [{ symbol: "SYM" }] },
    ]) {
      expect(classifyLocateInventoryReply({ httpStatus: 200, body: bad })).toEqual({
        kind: "unreadable",
        message: LOCATE_UNREADABLE_REPLY_MESSAGE,
      });
    }
  });
});

describe("classifyLocateCancelReply", () => {
  it("treats the flood guard's slow_down as nothing sent: one plain line, Accept and Decline both stay", () => {
    expect(
      classifyLocateCancelReply({
        httpStatus: 429,
        body: { ok: false, error: "slow_down", outcome: "not_sent", message: "Too many requests at once. Try again in a moment.", retryAfterSeconds: 1 },
      }),
    ).toEqual({
      kind: "error",
      outcome: "not_sent",
      error: "slow_down",
      message: "Too many requests at once. Try again in a moment.",
      canAccept: true,
      reconnect: false,
      reconnectHint: null,
    });
  });

  it("classifies canceled, expired, rejected, already_accepted, reconnect, and failure replies", () => {
    const canceled = classifyLocateCancelReply({
      httpStatus: 200,
      body: {
        ok: true,
        status: "canceled",
        quoteReqId: "rbl-1",
        offers: [
          makeOffer({ id: "rbl-1.SU", status: "canceled", rawStatus: 52, text: "Quote canceled." }),
          makeOffer({ id: "rbl-1", status: "canceled", rawStatus: 52, text: "Quote canceled." }),
        ],
      },
    });
    expect(canceled.kind).toBe("canceled");
    if (canceled.kind === "canceled") {
      expect(canceled.message).toBe(LOCATE_DECLINED_MESSAGE);
      expect(canceled.offers.map((o) => o.id)).toEqual(["rbl-1", "rbl-1.SU"]);
    }

    const expired = classifyLocateCancelReply({
      httpStatus: 200,
      body: {
        ok: true,
        status: "expired",
        quoteReqId: "rbl-2",
        offers: [makeOffer({ id: "rbl-2", status: "expired", rawStatus: 67 })],
      },
    });
    expect(expired).toMatchObject({ kind: "expired", quoteReqId: "rbl-2" });

    const already = classifyLocateCancelReply({
      httpStatus: 409,
      body: {
        ok: false,
        outcome: "already_accepted",
        error: "already_accepted",
        offerStatus: "filled",
        offers: [makeOffer({ id: "rbl-3", status: "filled", rawStatus: 50 })],
        message: LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE,
      },
    });
    expect(already).toMatchObject({
      kind: "already_accepted",
      message: LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE,
    });

    const reconn = classifyLocateCancelReply({
      httpStatus: 401,
      body: {
        ok: false,
        outcome: "not_sent",
        error: "reconnect_required",
        reconnect: true,
        canAccept: true,
        message: LOCATE_CANCEL_FAILED_MESSAGE,
      },
    });
    expect(reconn).toEqual({
      kind: "error",
      outcome: "not_sent",
      error: "reconnect_required",
      message: LOCATE_CANCEL_FAILED_MESSAGE,
      canAccept: true,
      reconnect: true,
      reconnectHint: LOCATE_RECONNECT_HINT,
    });

    // "Nothing was charged" can never be reported while any row of the quote is Filled, even if the
    // server reply claimed canceled (for example one half of a pair Filled and the other Canceled).
    const mixed = classifyLocateCancelReply({
      httpStatus: 200,
      body: {
        ok: true,
        status: "canceled",
        quoteReqId: "rbl-4",
        offers: [
          makeOffer({ id: "rbl-4", status: "filled", rawStatus: 50 }),
          makeOffer({ id: "rbl-4.SU", status: "canceled", rawStatus: 52 }),
        ],
      },
    });
    expect(mixed).toMatchObject({ kind: "already_accepted", message: LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE });

    // A "canceled" reply whose rows do not show Canceled is not trusted.
    expect(
      classifyLocateCancelReply({
        httpStatus: 200,
        body: {
          ok: true,
          status: "canceled",
          quoteReqId: "rbl-5",
          offers: [makeOffer({ id: "rbl-5", status: "offered", rawStatus: 65 })],
        },
      }),
    ).toMatchObject({ kind: "error", canAccept: false, message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE });

    // TradeZero definitely refused the decline (server says Accept can still be sent): both buttons.
    expect(
      classifyLocateCancelReply({
        httpStatus: 400,
        body: { ok: false, outcome: "rejected", error: "bad_request", canAccept: true, message: "x" },
      }),
    ).toMatchObject({ kind: "error", canAccept: true, message: LOCATE_CANCEL_REFUSED_MESSAGE });

    // The decline may have reached TradeZero: Accept must not be offered, whatever the outcome label.
    for (const body of [
      { ok: false, outcome: "not_confirmed", error: "not_confirmed", canAccept: false },
      { ok: false, outcome: "rejected", error: "locate_rejected", canAccept: false },
      { ok: false, outcome: "not_sent", error: "relay_not_configured", canAccept: false },
      { ok: false, outcome: "not_sent", error: "decline_in_progress", canAccept: false },
      { ok: false, outcome: "rejected", error: "bad_request" },
    ]) {
      expect(classifyLocateCancelReply({ httpStatus: 504, body })).toMatchObject({
        kind: "error",
        canAccept: false,
        message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
      });
    }

    // A refusal by the route itself (never reached the decline code) leaves Accept as it was.
    for (const [httpStatus, error] of [[401, "unauthorized"], [403, "forbidden"], [404, "not_found"], [400, "invalid_json"]] as const) {
      expect(classifyLocateCancelReply({ httpStatus, body: { error } })).toMatchObject({
        kind: "error",
        canAccept: true,
        message: LOCATE_CANCEL_FAILED_MESSAGE,
      });
    }

    // Accept already pressed (not confirmed Filled): the decline was not sent, said plainly.
    expect(
      classifyLocateCancelReply({
        httpStatus: 409,
        body: { ok: false, outcome: "not_sent", error: "accept_attempted", message: "x" },
      }),
    ).toMatchObject({ kind: "error", error: "accept_attempted", message: LOCATE_CANCEL_ACCEPT_ATTEMPTED_MESSAGE });

    for (const bad of [null, {}, { ok: true, status: "mystery", quoteReqId: "rbl-1", offers: [] }, { ok: false }]) {
      expect(classifyLocateCancelReply({ httpStatus: 502, body: bad })).toMatchObject({
        kind: "error",
        canAccept: false,
        message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
      });
    }
  });
});
