import { describe, expect, it } from "vitest";
import {
  clampMeterPct,
  classifyTier,
  computeChangeFromAlertPct,
  computeStopPrice,
  describePriceLabel,
  extractRowTicker,
  formatAlertTimeEt,
  formatDollarPrice,
  formatMeterStatusText,
  formatPriceAtEt,
  formatSuperstarBorrow,
  formatTradingDay,
  formatUpAtAlertPct,
  formatUpdatedTimeEt,
  meterAngleDeg,
  selectFirstMissedPivotAbove,
  shapeSuperstarCard,
  shapeSuperstarCards,
  sortSuperstarCards,
  type ClubPickDbRow,
  type SuperstarFreshFacts,
  type SuperstarSnapshot,
} from "@/lib/superstarShorts";

describe("Superstar Shorts pure shaping", () => {
  it("classifies tiers accurately at boundaries 99.9, 100, 199.9, and 200", () => {
    expect(classifyTier(99.9)).toBe("other");
    expect(classifyTier(99.96)).toBe("other");
    expect(classifyTier(100)).toBe("watch");
    expect(classifyTier(199.9)).toBe("watch");
    expect(classifyTier(199.96)).toBe("watch");
    expect(classifyTier(200)).toBe("superstar");
    expect(classifyTier(312.5)).toBe("superstar");
    expect(classifyTier(0)).toBe("other");
    expect(classifyTier(-15)).toBe("other");
    expect(classifyTier(null)).toBe("other");
    expect(classifyTier(undefined)).toBe("other");
    expect(classifyTier(Number.NaN)).toBe("other");
  });

  it("floors upAtAlertPct to one decimal whenever rounding would cross 100 or 200 so badge and figure always agree", () => {
    // 100% edge
    expect(classifyTier(99.96)).toBe("other");
    expect(formatUpAtAlertPct(99.96)).toBe("99.9%");
    expect(formatUpAtAlertPct(99.99)).toBe("99.9%");
    expect(formatUpAtAlertPct(99.9)).toBe("99.9%");
    expect(formatUpAtAlertPct(100)).toBe("100%");

    // 200% edge
    expect(classifyTier(199.96)).toBe("watch");
    expect(formatUpAtAlertPct(199.96)).toBe("199.9%");
    expect(formatUpAtAlertPct(199.99)).toBe("199.9%");
    expect(formatUpAtAlertPct(199.9)).toBe("199.9%");
    expect(formatUpAtAlertPct(200)).toBe("200%");

    // Regular values
    expect(formatUpAtAlertPct(312)).toBe("312%");
    expect(formatUpAtAlertPct(312.4)).toBe("312.4%");
    expect(formatUpAtAlertPct(null)).toBeNull();
  });

  it("computes signed changeFromAlertPct rounded to one decimal without -0", () => {
    expect(computeChangeFromAlertPct(4, 4.5)).toBe(12.5);
    expect(computeChangeFromAlertPct(4, 4.494)).toBe(12.4);
    expect(computeChangeFromAlertPct(4, 3.676)).toBe(-8.1);
    // Symmetric half-away-from-zero rounding
    expect(computeChangeFromAlertPct(100, 112.35)).toBe(12.4);
    expect(computeChangeFromAlertPct(100, 91.85)).toBe(-8.2);
    // Exact zero and tiny negative that rounds to 0 (never -0)
    expect(Object.is(computeChangeFromAlertPct(5, 5), 0)).toBe(true);
    expect(Object.is(computeChangeFromAlertPct(100, 99.99), 0)).toBe(true);
    // Missing or invalid prices return null
    expect(computeChangeFromAlertPct(4, null)).toBeNull();
    expect(computeChangeFromAlertPct(null, 5)).toBeNull();
    expect(computeChangeFromAlertPct(0, 5)).toBeNull();
    expect(computeChangeFromAlertPct(-2, 5)).toBeNull();
    expect(computeChangeFromAlertPct(4, 0)).toBeNull();
  });

  it("computes stopPrice as alertPrice x 2 without floating-point noise", () => {
    expect(computeStopPrice(5)).toBe(10);
    expect(computeStopPrice(1.15)).toBe(2.3);
    expect(computeStopPrice(0.4512)).toBe(0.9024);
    expect(computeStopPrice(null)).toBeNull();
    expect(computeStopPrice(0)).toBeNull();
    expect(computeStopPrice(-3)).toBeNull();
  });

  it("selects the lowest missed pivot strictly above alertPrice, ignoring cmp, sma200, and pivots at or below alertPrice", () => {
    const levels = [
      { kind: "missed", price: 3.5, label: "Missed pivot · Jan 26" },
      { kind: "missed", price: 4.0, label: "Missed pivot · Feb 26" },
      { kind: "cmp", price: 4.2, label: "Monthly pivot (CMP)" },
      { kind: "sma200", price: 4.5, label: "Daily 200 SMA" },
      { kind: "missed", price: 6.1, label: "Missed pivot · Mar 26" },
      { kind: "missed", price: 5.25, label: "Missed pivot · Apr 26" },
    ];
    expect(selectFirstMissedPivotAbove(levels, 4.0)).toEqual({
      price: 5.25,
      label: "Missed pivot · Apr 26",
    });

    // Only cmp and sma200 above alertPrice -> null
    expect(
      selectFirstMissedPivotAbove(
        [
          { kind: "cmp", price: 5.0, label: "Monthly pivot (CMP)" },
          { kind: "sma200", price: 6.0, label: "Daily 200 SMA" },
        ],
        4.0,
      ),
    ).toBeNull();

    // Only missed pivots below or equal to alertPrice -> null
    expect(
      selectFirstMissedPivotAbove(
        [
          { kind: "missed", price: 3.9, label: "Missed pivot · May 26" },
          { kind: "missed", price: 4.0, label: "Missed pivot · Jun 26" },
        ],
        4.0,
      ),
    ).toBeNull();

    // Missing or invalid levels / alertPrice
    expect(selectFirstMissedPivotAbove(null, 4.0)).toBeNull();
    expect(selectFirstMissedPivotAbove(levels, null)).toBeNull();
  });

  it("uses Gainers Table ticker pattern ^[A-Z][A-Z. ]{0,11}$ and prefers row.ticker over data.ticker", () => {
    expect(extractRowTicker({ ticker: "BRK.B", data: { ticker: "OTHER" } })).toBe("BRK.B");
    expect(extractRowTicker({ ticker: null, data: { ticker: "ABCD" } })).toBe("ABCD");

    // Valid dot/space ticker passes; digits or hyphens fail
    const dotCard = shapeSuperstarCard(
      { message_id: "m1", ticker: "BRK.B", data: { ticker: "WRONG", price: 5, changePct: 120 } },
      { lastPrice: 5.5, priceAt: "2026-12-14T14:29:00Z" },
    );
    expect(dotCard?.ticker).toBe("BRK.B");
    expect(
      shapeSuperstarCard({ message_id: "m2", ticker: "AB1", data: { price: 5, changePct: 120 } }, null),
    ).toBeNull();
    expect(
      shapeSuperstarCard({ message_id: "m3", ticker: "AB-C", data: { price: 5, changePct: 120 } }, null),
    ).toBeNull();

    // shapeSuperstarCards looks up snapshots and fresh facts by row.ticker first
    const cards = shapeSuperstarCards(
      [{ message_id: "m4", ticker: "ROW", data: { ticker: "DATA", price: 4, changePct: 210, country: "Saved" } }],
      new Map([
        ["ROW", { lastPrice: 4.8, priceAt: "2026-12-14T14:30:00Z" }],
        ["DATA", { lastPrice: 9.9, priceAt: "2026-12-14T14:30:00Z" }],
      ]),
      {
        freshByTicker: new Map<string, SuperstarFreshFacts>([
          ["ROW", { country: "Hong Kong", borrow: { status: "etb", etb: true } }],
        ]),
      },
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      ticker: "ROW",
      priceNow: 4.8,
      priceAt: "2026-12-14T14:30:00.000Z",
      country: "Hong Kong",
      borrow: { status: "etb", etb: true },
    });
  });

  it("sorts cards superstar first, then watch, then other; newest alert first inside a tier", () => {
    const rows: ClubPickDbRow[] = [
      {
        message_id: "m1",
        day: "2026-12-14",
        ticker: "OTHA",
        data: { ticker: "OTHA", name: "Other Old", at: "2026-12-14T13:00:00Z", price: 3, changePct: 50, levels: [], borrow: null, country: null },
      },
      {
        message_id: "m2",
        day: "2026-12-14",
        ticker: "WATA",
        data: { ticker: "WATA", name: "Watch Old", at: "2026-12-14T13:10:00Z", price: 4, changePct: 120, levels: [], borrow: null, country: null },
      },
      {
        message_id: "m3",
        day: "2026-12-14",
        ticker: "SUPA",
        data: { ticker: "SUPA", name: "Super Old", at: "2026-12-14T13:05:00Z", price: 5, changePct: 210, levels: [], borrow: null, country: null },
      },
      {
        message_id: "m4",
        day: "2026-12-14",
        ticker: "SUPB",
        data: { ticker: "SUPB", name: "Super New", at: "2026-12-14T14:30:00Z", price: 6, changePct: 200, levels: [], borrow: null, country: null },
      },
      {
        message_id: "m5",
        day: "2026-12-14",
        ticker: "WATB",
        data: { ticker: "WATB", name: "Watch New", at: "2026-12-14T14:00:00Z", price: 4.5, changePct: 199.9, levels: [], borrow: null, country: null },
      },
      {
        message_id: "m6",
        day: "2026-12-14",
        ticker: "OTHB",
        data: { ticker: "OTHB", name: "Other New", at: "2026-12-14T14:15:00Z", price: 2.5, changePct: 99.9, levels: [], borrow: null, country: null },
      },
    ];

    const cards = shapeSuperstarCards(rows, new Map());
    expect(cards.map((c) => c.ticker)).toEqual(["SUPB", "SUPA", "WATB", "WATA", "OTHB", "OTHA"]);
    expect(cards.map((c) => c.tier)).toEqual(["superstar", "superstar", "watch", "watch", "other", "other"]);

    // Missing alertAt sorts after valid timestamps within same tier
    const resorted = sortSuperstarCards([
      { ...cards[0], ticker: "ZNO", alertAt: null },
      cards[0],
    ]);
    expect(resorted.map((c) => c.ticker)).toEqual(["SUPB", "ZNO"]);
  });

  it("handles missing data, unposted rows (null message_id), priceAt, fresh fallbacks, and optional day range cleanly", () => {
    const snapshots = new Map<string, SuperstarSnapshot | null>([
      ["LIVE", { lastPrice: 6.2, priceAt: "2026-12-14T14:29:10Z", dayHigh: 7.1, dayLow: 4.9 }],
      ["NOPX", null],
    ]);

    const rows: ClubPickDbRow[] = [
      // Unposted row (message_id null) must be excluded
      {
        message_id: null,
        day: "2026-12-14",
        ticker: "SKIP",
        data: { ticker: "SKIP", price: 5, changePct: 300 },
      },
      // Live snapshot with full data
      {
        message_id: "m-live",
        day: "2026-12-14",
        ticker: "LIVE",
        created_at: "2026-12-14T14:15:00Z",
        data: {
          ticker: "LIVE",
          name: "Live Corp",
          at: "2026-12-14T14:15:00Z",
          price: 5.0,
          changePct: 312,
          country: "Hong Kong",
          borrow: { status: "offered", etb: false, pricePerShare: 0.04, locateType: "Locate" },
          levels: [{ kind: "missed", price: 8.5, label: "Missed pivot · Aug 26" }],
        },
      },
      // Missing optional fields and null snapshot
      {
        message_id: "m-nopx",
        day: "2026-12-14",
        ticker: "NOPX",
        created_at: "2026-12-14T13:00:00Z",
        data: {},
      },
    ];

    const todayCards = shapeSuperstarCards(rows, snapshots, { includeDayRange: true });
    expect(todayCards).toHaveLength(2);
    expect(todayCards[0]).toEqual({
      messageId: "m-live",
      ticker: "LIVE",
      name: "Live Corp",
      alertAt: "2026-12-14T14:15:00.000Z",
      alertPrice: 5,
      upAtAlertPct: 312,
      tier: "superstar",
      priceNow: 6.2,
      priceAt: "2026-12-14T14:29:10.000Z",
      changeFromAlertPct: 24,
      highOfDay: 7.1,
      lowOfDay: 4.9,
      stopPrice: 10,
      firstMissedPivotAbove: { price: 8.5, label: "Missed pivot · Aug 26" },
      borrow: { etb: false, status: "offered", pricePerShare: 0.04 },
      country: "Hong Kong",
    });

    expect(todayCards[1]).toEqual({
      messageId: "m-nopx",
      ticker: "NOPX",
      name: "",
      alertAt: "2026-12-14T13:00:00.000Z",
      alertPrice: null,
      upAtAlertPct: null,
      tier: "other",
      priceNow: null,
      priceAt: null,
      changeFromAlertPct: null,
      stopPrice: null,
      firstMissedPivotAbove: null,
      borrow: null,
      country: null,
    });

    // When includeDayRange is false (prior day fallback), omit highOfDay/lowOfDay
    const priorDayCards = shapeSuperstarCards(rows, snapshots, { includeDayRange: false });
    expect(priorDayCards[0].highOfDay).toBeUndefined();
    expect(priorDayCards[0].lowOfDay).toBeUndefined();
  });

  it("handles malformed data JSON safely without throwing", () => {
    const malformedRows: ClubPickDbRow[] = [
      { message_id: "m-bad-json", ticker: "BADA", data: "{not valid json" },
      { message_id: "m-null", ticker: "BADB", data: null },
      { message_id: "m-array", ticker: "BADC", data: [1, 2, 3] },
      { message_id: "m-num", ticker: "BADD", data: 42 },
      { message_id: "m-noticker", ticker: null, data: { price: 5, changePct: 250 } },
      // Valid JSON string should still parse cleanly
      {
        message_id: "m-str-ok",
        ticker: "GOOD",
        data: JSON.stringify({ ticker: "GOOD", name: "Good String Inc", at: "2026-12-14T14:15:00Z", price: 2.5, changePct: 225 }),
      },
    ];

    expect(shapeSuperstarCard(malformedRows[0], null)).toBeNull();
    expect(shapeSuperstarCard(malformedRows[1], null)).toBeNull();
    expect(shapeSuperstarCard(malformedRows[2], null)).toBeNull();
    expect(shapeSuperstarCard(malformedRows[3], null)).toBeNull();
    expect(shapeSuperstarCard(malformedRows[4], null)).toBeNull();

    const cards = shapeSuperstarCards(
      malformedRows,
      new Map([["GOOD", { lastPrice: 3.0, priceAt: "2026-12-14T14:29:00Z" }]]),
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      ticker: "GOOD",
      name: "Good String Inc",
      tier: "superstar",
      alertPrice: 2.5,
      priceNow: 3.0,
      priceAt: "2026-12-14T14:29:00.000Z",
      changeFromAlertPct: 20,
      stopPrice: 5,
    });
  });

  it("produces honest price labels based on priceAt age (2-minute threshold)", () => {
    const nowMs = Date.parse("2026-12-14T14:30:00.000Z");

    // Fresh (90 seconds old) -> "Price now"
    expect(describePriceLabel("2026-12-14T14:28:30.000Z", nowMs)).toEqual({
      label: "Price now",
      timeLabel: null,
    });

    // Exactly 2 minutes old -> still "Price now"
    expect(describePriceLabel("2026-12-14T14:28:00.000Z", nowMs)).toEqual({
      label: "Price now",
      timeLabel: null,
    });

    // Older than 2 minutes (e.g. Friday 4:00 PM ET) -> "Last price" with ET time & weekday
    expect(describePriceLabel("2026-12-11T21:00:00.000Z", nowMs)).toEqual({
      label: "Last price",
      timeLabel: "4:00 PM ET Fri",
    });

    // Missing or invalid timestamp -> "Last price" without time
    expect(describePriceLabel(null, nowMs)).toEqual({ label: "Last price", timeLabel: null });
    expect(describePriceLabel("not-a-date", nowMs)).toEqual({ label: "Last price", timeLabel: null });
    expect(formatPriceAtEt("2026-12-11T21:00:00.000Z")).toBe("4:00 PM ET Fri");
  });

  it("formats display values, updated seconds, and meter angles cleanly without em dashes", () => {
    expect(formatDollarPrice(4.5)).toBe("$4.50");
    expect(formatDollarPrice(0.4512)).toBe("$0.4512");
    expect(formatDollarPrice(null)).toBe("-");

    expect(formatAlertTimeEt("2026-12-14T14:15:00Z")).toBe("9:15 AM ET");
    expect(formatUpdatedTimeEt("2026-12-14T14:15:30Z")).toBe("9:15:30 AM ET");
    expect(formatTradingDay("2026-12-14")).toBe("Mon, Dec 14, 2026");

    expect(formatSuperstarBorrow({ etb: true, status: "etb" })).toBe("Easy to borrow");
    expect(formatSuperstarBorrow({ etb: false, status: "offered", pricePerShare: 0.04 })).toBe("Borrow offered ($0.04)");
    expect(formatSuperstarBorrow({ etb: false, status: "offered" })).toBe("Borrow offered");
    expect(formatSuperstarBorrow({ etb: false, status: "none" })).toBe("No borrow found");
    expect(formatSuperstarBorrow({ etb: null, status: "limit" })).toBe("TZ daily limit reached");
    expect(formatSuperstarBorrow({ etb: null, status: "error" })).toBe("-");
    expect(formatSuperstarBorrow(null)).toBe("-");

    expect(formatMeterStatusText(12.4)).toBe("12.4% above the alert price");
    expect(formatMeterStatusText(-8.1)).toBe("8.1% below the alert price");
    expect(formatMeterStatusText(0)).toBe("At the alert price (0.0%)");
    expect(formatMeterStatusText(null)).toBe("Current price unavailable");

    expect(clampMeterPct(-80)).toBe(-50);
    expect(clampMeterPct(150)).toBe(100);
    expect(clampMeterPct(25)).toBe(25);

    expect(meterAngleDeg(-50)).toBe(180);
    expect(meterAngleDeg(-90)).toBe(180);
    expect(meterAngleDeg(0)).toBe(90);
    expect(meterAngleDeg(50)).toBe(45);
    expect(meterAngleDeg(100)).toBe(0);
    expect(meterAngleDeg(160)).toBe(0);

    // Ensure no em dashes appear in any formatted user-facing string
    const samples = [
      formatDollarPrice(null),
      formatSuperstarBorrow(null),
      formatSuperstarBorrow({ etb: null, status: "error" }),
      formatMeterStatusText(null),
      formatUpdatedTimeEt("2026-12-14T14:15:30Z") ?? "",
      formatPriceAtEt("2026-12-11T21:00:00.000Z") ?? "",
    ];
    for (const s of samples) {
      expect(s).not.toContain("\u2014");
    }
  });
});
