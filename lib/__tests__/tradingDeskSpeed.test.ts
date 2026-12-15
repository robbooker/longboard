import { describe, expect, it } from "vitest";
import { canAccessChatRoom, type ChatEntitlements } from "@/lib/chatAccess";
import { resolveInitialCollapsed } from "@/lib/studioGainersMini";
import {
  DESK_GAINERS_COLLAPSED_STORAGE_KEY,
  LOCATE_AUTOFILL_ACTION,
  LOCATE_AUTOFILL_ORDER_TYPE,
  LOCATE_AUTOFILL_SHARES,
  canSubscribeDeskGainers,
  formatLocateFillNotice,
  isOrderTicketBusy,
  normalizeLocateAcceptedSymbol,
  resolveGainerClickFill,
  resolveLocateAcceptedTicketFill,
  shouldRenderDeskGainers,
} from "@/lib/tradingDeskSpeed";

describe("normalizeLocateAcceptedSymbol", () => {
  it("trims, uppercases, and strips a trailing .SU suffix while preserving real dotted tickers", () => {
    expect(normalizeLocateAcceptedSymbol("sym")).toBe("SYM");
    expect(normalizeLocateAcceptedSymbol("  sym.SU  ")).toBe("SYM");
    expect(normalizeLocateAcceptedSymbol("dual.su")).toBe("DUAL");
    expect(normalizeLocateAcceptedSymbol("BRK.B")).toBe("BRK.B");
    expect(normalizeLocateAcceptedSymbol("BRK.B.SU")).toBe("BRK.B");
    expect(normalizeLocateAcceptedSymbol("   ")).toBe("");
    expect(normalizeLocateAcceptedSymbol(".SU")).toBe("");
  });
});

describe("resolveLocateAcceptedTicketFill", () => {
  it("fills symbol, 100 shares, Short, and fresh Limit defaults once per accepted locate", () => {
    const first = resolveLocateAcceptedTicketFill({
      input: { acceptKey: "ACC-1:rbl-q1.SU", symbol: "dual.su" },
      current: { symbol: "" },
      busy: { hasReviewOpen: false, submitting: false },
      handledKeys: new Set<string>(),
    });

    expect(first.applied).toBe(true);
    if (!first.applied) return;
    expect(first.next).toEqual({
      symbol: "DUAL",
      shares: LOCATE_AUTOFILL_SHARES,
      action: LOCATE_AUTOFILL_ACTION,
      orderType: LOCATE_AUTOFILL_ORDER_TYPE,
      limitPrice: "",
      stopPrice: "",
    });
    expect(first.next.shares).toBe("100");
    expect(first.next.action).toBe("Short");
    expect(first.notice).toBeNull();
    expect(first.handledKeys.has("ACC-1:rbl-q1.SU")).toBe(true);

    // Repeating the same acceptKey (poll or re-render) does nothing.
    const repeat = resolveLocateAcceptedTicketFill({
      input: { acceptKey: "ACC-1:rbl-q1.SU", symbol: "dual.su" },
      current: { symbol: "OTHER" },
      busy: { hasReviewOpen: false, submitting: false },
      handledKeys: first.handledKeys,
    });
    expect(repeat).toEqual({
      applied: false,
      reason: "already_handled",
      handledKeys: first.handledKeys,
    });

    // A different acceptKey for a later locate applies cleanly.
    const second = resolveLocateAcceptedTicketFill({
      input: { acceptKey: "ACC-1:rbl-q2", symbol: "NEWX" },
      current: { symbol: "DUAL" },
      busy: { hasReviewOpen: false, submitting: false },
      handledKeys: first.handledKeys,
    });
    expect(second.applied).toBe(true);
    if (!second.applied) return;
    expect(second.next.symbol).toBe("NEWX");
    expect(second.notice).toBe("Filled in from your NEWX locate.");
  });

  it("shows the exact replacement notice only when a different non-empty symbol was in the ticket", () => {
    const replaced = resolveLocateAcceptedTicketFill({
      input: { acceptKey: "ACC-1:rbl-q3", symbol: "XYZ.SU" },
      current: { symbol: "AAPL" },
      busy: { hasReviewOpen: false, submitting: false },
      handledKeys: new Set<string>(),
    });
    expect(replaced.applied).toBe(true);
    if (replaced.applied) {
      expect(replaced.notice).toBe("Filled in from your XYZ locate.");
      expect(replaced.notice).not.toContain("\u2014");
    }

    const sameSymbol = resolveLocateAcceptedTicketFill({
      input: { acceptKey: "ACC-1:rbl-q4", symbol: "XYZ" },
      current: { symbol: " xyz " },
      busy: { hasReviewOpen: false, submitting: false },
      handledKeys: new Set<string>(),
    });
    expect(sameSymbol.applied).toBe(true);
    if (sameSymbol.applied) {
      expect(sameSymbol.notice).toBeNull();
    }

    expect(formatLocateFillNotice("SYM")).toBe("Filled in from your SYM locate.");
  });

  it("does not overwrite the ticket while a confirmation is open or an order is being sent, and consumes the key", () => {
    const withReview = resolveLocateAcceptedTicketFill({
      input: { acceptKey: "ACC-1:rbl-q5", symbol: "SYM" },
      current: { symbol: "AAPL" },
      busy: { hasReviewOpen: true, submitting: false },
      handledKeys: new Set<string>(),
    });
    expect(withReview.applied).toBe(false);
    if (!withReview.applied) {
      expect(withReview.reason).toBe("ticket_busy");
      expect(withReview.handledKeys.has("ACC-1:rbl-q5")).toBe(true);
    }

    // Closing the confirmation later must not replay the skipped accept.
    const afterClose = resolveLocateAcceptedTicketFill({
      input: { acceptKey: "ACC-1:rbl-q5", symbol: "SYM" },
      current: { symbol: "AAPL" },
      busy: { hasReviewOpen: false, submitting: false },
      handledKeys: withReview.handledKeys,
    });
    expect(afterClose.applied).toBe(false);
    if (!afterClose.applied) {
      expect(afterClose.reason).toBe("already_handled");
    }

    const whileSubmitting = resolveLocateAcceptedTicketFill({
      input: { acceptKey: "ACC-1:rbl-q6", symbol: "SYM" },
      current: { symbol: "" },
      busy: { hasReviewOpen: false, submitting: true },
      handledKeys: new Set<string>(),
    });
    expect(whileSubmitting.applied).toBe(false);
    if (!whileSubmitting.applied) {
      expect(whileSubmitting.reason).toBe("ticket_busy");
    }
  });

  it("leaves a ticket that is changing an open order alone (a fill would turn the change into a new order)", () => {
    const editing = resolveLocateAcceptedTicketFill({
      input: { acceptKey: "ACC-1:rbl-q7", symbol: "SYM" },
      current: { symbol: "AAPL" },
      busy: { hasReviewOpen: false, submitting: false, editing: true },
      handledKeys: new Set<string>(),
    });
    expect(editing.applied).toBe(false);
    if (!editing.applied) {
      expect(editing.reason).toBe("ticket_busy");
      expect(editing.handledKeys.has("ACC-1:rbl-q7")).toBe(true);
    }
    expect(resolveGainerClickFill("abcd", { hasReviewOpen: false, submitting: false, editing: true })).toEqual({ symbol: "ABCD", fillLocate: true, fillTicket: false });
  });

  it("ignores empty or .SU-only symbols", () => {
    const empty = resolveLocateAcceptedTicketFill({
      input: { acceptKey: "ACC-1:rbl-q7", symbol: ".SU" },
      current: { symbol: "AAPL" },
      busy: { hasReviewOpen: false, submitting: false },
      handledKeys: new Set<string>(),
    });
    expect(empty.applied).toBe(false);
    if (!empty.applied) {
      expect(empty.reason).toBe("empty_symbol");
    }
  });
});

describe("resolveGainerClickFill", () => {
  it("fills both locate and ticket boxes when the ticket is idle", () => {
    expect(isOrderTicketBusy({ hasReviewOpen: false, submitting: false })).toBe(false);
    expect(resolveGainerClickFill("  aehl ", { hasReviewOpen: false, submitting: false })).toEqual({
      symbol: "AEHL",
      fillLocate: true,
      fillTicket: true,
    });
    expect(resolveGainerClickFill("   ", { hasReviewOpen: false, submitting: false })).toBeNull();
  });

  it("fills only the locate box when a confirmation is open or an order is being sent", () => {
    expect(resolveGainerClickFill("NEWT", { hasReviewOpen: true, submitting: false })).toEqual({
      symbol: "NEWT",
      fillLocate: true,
      fillTicket: false,
    });
    expect(resolveGainerClickFill("NEWT", { hasReviewOpen: false, submitting: true })).toEqual({
      symbol: "NEWT",
      fillLocate: true,
      fillTicket: false,
    });
  });
});

describe("desk Gainers access and collapse defaults", () => {
  it("hides the list unless the desk is trading, the member has gainers access, and authorized rows loaded", () => {
    const withGainers: ChatEntitlements = { longboard: true, boardroom: true, shortscout: false, admin: false };
    const rockwellOnly: ChatEntitlements = { longboard: false, shortscout: false, admin: false, member: ["rockwell"] };
    const publicOnly: ChatEntitlements = { longboard: false, shortscout: false, admin: false, member: ["public-webinar"] };

    expect(canAccessChatRoom(withGainers, "gainers")).toBe(true);
    expect(canAccessChatRoom(rockwellOnly, "gainers")).toBe(false);
    expect(canAccessChatRoom(publicOnly, "gainers")).toBe(false);

    expect(canSubscribeDeskGainers({ canTrade: true, canReadGainers: true })).toBe(true);
    expect(canSubscribeDeskGainers({ canTrade: false, canReadGainers: true })).toBe(false);
    expect(canSubscribeDeskGainers({ canTrade: true, canReadGainers: false })).toBe(false);

    expect(shouldRenderDeskGainers({ canTrade: true, canReadGainers: true, rows: [] })).toBe(true);
    expect(shouldRenderDeskGainers({ canTrade: true, canReadGainers: true, rows: null })).toBe(false);
    expect(shouldRenderDeskGainers({ canTrade: true, canReadGainers: false, rows: [] })).toBe(false);
    expect(shouldRenderDeskGainers({ canTrade: false, canReadGainers: true, rows: [] })).toBe(false);
  });

  it("uses its own storage key and defaults to collapsed on narrow screens (<700px)", () => {
    expect(DESK_GAINERS_COLLAPSED_STORAGE_KEY).toBe("longboard-desk-gainers-collapsed-v1");
    expect(resolveInitialCollapsed(null, true)).toBe(true);
    expect(resolveInitialCollapsed(null, false)).toBe(false);
    expect(resolveInitialCollapsed(false, true)).toBe(false);
    expect(resolveInitialCollapsed(true, false)).toBe(true);
  });
});
