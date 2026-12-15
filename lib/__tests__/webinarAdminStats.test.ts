import { readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  buildAdminRows,
  escapeCsvCell,
  formatWatchedPosition,
  loadClubPurchaseEmails,
  loadWebinarRegistrations,
  matchBoughtAt,
  summarizeWebinar,
  toCsv,
  WEBINAR_REGISTRATION_ADMIN_COLUMNS,
  type AdminRegistrantRow,
  type WebinarRegistrationRow,
} from "@/lib/webinar/adminStats";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";

const SECRET_TOKEN_A = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const SECRET_TOKEN_B = "f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f";

type FakeDbState = {
  webinar_registrations: Record<string, unknown>[];
  member_purchases: Record<string, unknown>[];
  member_people: Record<string, unknown>[];
  selectCalls: { table: string; columns: string }[];
  orderCalls: { table: string; col: string; ascending: boolean }[];
  rangeCalls: { table: string; from: number; to: number }[];
  eqCalls: { table: string; col: string; val: unknown }[];
  leakSecretTokenInSelect: boolean;
  repeatLastRowOnSecondPage: boolean;
  failTable: string | null;
};

function createFakeAdminDb(initial?: Partial<FakeDbState>) {
  const state: FakeDbState = {
    webinar_registrations: initial?.webinar_registrations ?? [],
    member_purchases: initial?.member_purchases ?? [],
    member_people: initial?.member_people ?? [],
    selectCalls: [],
    orderCalls: [],
    rangeCalls: [],
    eqCalls: [],
    leakSecretTokenInSelect: initial?.leakSecretTokenInSelect ?? false,
    repeatLastRowOnSecondPage: initial?.repeatLastRowOnSecondPage ?? false,
    failTable: initial?.failTable ?? null,
  };

  const client = {
    from(table: "webinar_registrations" | "member_purchases" | "member_people") {
      return {
        select(columns: string) {
          state.selectCalls.push({ table, columns });
          const filters: Array<(row: Record<string, unknown>) => boolean> = [];
          const orders: Array<{ col: string; ascending: boolean }> = [];
          let rangeBounds: [number, number] | null = null;

          const execute = () => {
            if (state.failTable === table) {
              return { data: null, error: { message: "simulated_db_failure" } };
            }
            let list = [...(state[table] ?? [])].filter((r) => filters.every((fn) => fn(r)));
            if (orders.length > 0) {
              list.sort((a, b) => {
                for (const ord of orders) {
                  const av = String(a[ord.col] ?? "");
                  const bv = String(b[ord.col] ?? "");
                  if (av !== bv) {
                    return ord.ascending ? av.localeCompare(bv) : bv.localeCompare(av);
                  }
                }
                return 0;
              });
            }
            if (rangeBounds) {
              const [from, to] = rangeBounds;
              if (state.repeatLastRowOnSecondPage && table === "webinar_registrations" && from >= 1000) {
                // Simulate a page overlap repeating the last row of page 1 at the start of page 2.
                const overlap = list.slice(from - 1, from);
                const rest = list.slice(from, to + 1);
                list = [...overlap, ...rest];
              } else {
                list = list.slice(from, to + 1);
              }
            }
            const colList = columns.split(",").map((c) => c.trim());
            const projected = list.map((row) => {
              if (state.leakSecretTokenInSelect) {
                // Intentionally return the full row including watch_token to test defense in depth.
                return { ...row };
              }
              const out: Record<string, unknown> = {};
              for (const col of colList) {
                out[col] = row[col];
              }
              return out;
            });
            return { data: projected, error: null };
          };

          const builder = {
            eq(col: string, val: unknown) {
              state.eqCalls.push({ table, col, val });
              filters.push((r) => r[col] === val);
              return builder;
            },
            in(col: string, vals: unknown[]) {
              filters.push((r) => vals.includes(r[col]));
              return builder;
            },
            gte(col: string, val: string) {
              filters.push((r) => String(r[col] ?? "") >= val);
              return builder;
            },
            order(col: string, opts?: { ascending?: boolean }) {
              const asc = opts?.ascending ?? true;
              state.orderCalls.push({ table, col, ascending: asc });
              orders.push({ col, ascending: asc });
              return builder;
            },
            range(from: number, to: number) {
              state.rangeCalls.push({ table, from, to });
              rangeBounds = [from, to];
              return builder;
            },
            then<T1 = unknown, T2 = never>(
              onfulfilled?: ((v: ReturnType<typeof execute>) => T1 | PromiseLike<T1>) | null,
              onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null,
            ) {
              return Promise.resolve(execute()).then(onfulfilled, onrejected);
            },
          };

          return builder;
        },
      };
    },
  };

  return {
    db: client as unknown as SupabaseClient,
    state,
  };
}

function makeRow(overrides: Partial<WebinarRegistrationRow> = {}): WebinarRegistrationRow {
  return {
    id: "reg-1",
    webinar_slug: "second-paycheck",
    first_name: "Alice",
    email: "alice@example.test",
    utm_source: null,
    utm_medium: null,
    utm_campaign: null,
    utm_content: null,
    utm_term: null,
    referrer: null,
    flagged: false,
    confirmation_sent_at: "2026-12-10T15:00:00.000Z",
    created_at: "2026-12-10T15:00:00.000Z",
    updated_at: "2026-12-10T15:00:00.000Z",
    first_watched_at: null,
    last_watched_at: null,
    max_position_seconds: 0,
    offer_clicked_at: null,
    ...overrides,
  };
}

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  adminDb: null as SupabaseClient | null,
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => mocks.adminDb,
}));

import { GET } from "@/app/api/admin/webinar-registrations/route";
import WebinarRegistrationsAdmin from "@/app/admin/webinar-registrations/WebinarRegistrationsAdmin";

const ADMIN_USER = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@example.test",
  role: "admin" as const,
};

const originalMediaSnapshot = { ...SECOND_PAYCHECK_MEDIA };

beforeEach(() => {
  mocks.requireAdmin.mockReset();
  mocks.requireAdmin.mockResolvedValue({ ok: true, user: ADMIN_USER });
  mocks.adminDb = null;
});

afterEach(() => {
  Object.assign(SECOND_PAYCHECK_MEDIA, originalMediaSnapshot);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("summarizeWebinar", () => {
  it("computes totals, excludes flagged rows, handles offerAtSeconds (including <= 0), and picks earliest purchase at or after registration", () => {
    const rows: WebinarRegistrationRow[] = [
      // Registered Dec 10, watched 2000s (reached offer), clicked, has 3 purchases (one before, two after -> earliest after wins)
      makeRow({
        id: "r1",
        first_name: "Alice",
        email: "alice@example.test",
        utm_source: " Newsletter ",
        utm_campaign: "Launch-A",
        created_at: "2026-12-10T15:00:00.000Z",
        first_watched_at: "2026-12-16T17:01:00.000Z",
        max_position_seconds: 2000,
        offer_clicked_at: "2026-12-16T17:35:00.000Z",
      }),
      // Registered Dec 10, watched 1200s (below 1800 offer), did NOT click, bought AT exact registration time -> counts as bought
      makeRow({
        id: "r2",
        first_name: "Bob",
        email: "bob@example.test",
        utm_source: "newsletter",
        utm_campaign: "launch-a",
        created_at: "2026-12-10T16:00:00.000Z",
        first_watched_at: "2026-12-16T17:02:00.000Z",
        max_position_seconds: 1200,
        offer_clicked_at: null,
      }),
      // Registered Dec 12, did NOT watch, confirmation not sent, bought BEFORE registration -> NOT counted as bought
      makeRow({
        id: "r3",
        first_name: "Carol",
        email: "carol@example.test",
        utm_source: "   ",
        utm_campaign: null,
        confirmation_sent_at: null,
        created_at: "2026-12-12T18:00:00.000Z",
      }),
      // Registered at 03:30 UTC on Dec 13 -> belongs to Dec 12 in America/New_York (EST = UTC-5 -> 22:30 Dec 12)
      makeRow({
        id: "r4",
        first_name: "Dan",
        email: "dan@example.test",
        utm_source: null,
        utm_campaign: "",
        created_at: "2026-12-13T03:30:00.000Z",
        first_watched_at: "2026-12-16T17:10:00.000Z",
        max_position_seconds: 1800,
        offer_clicked_at: "2026-12-16T17:40:00.000Z",
      }),
      // Flagged spam-trap row -> counted ONLY in totals.flagged, excluded everywhere else
      makeRow({
        id: "r-flagged",
        first_name: "Spammer",
        email: "spam@example.test",
        utm_source: "spambot",
        utm_campaign: "spamcamp",
        flagged: true,
        confirmation_sent_at: "2026-12-11T15:00:00.000Z",
        created_at: "2026-12-11T15:00:00.000Z",
        first_watched_at: "2026-12-16T17:05:00.000Z",
        max_position_seconds: 3000,
        offer_clicked_at: "2026-12-16T17:30:00.000Z",
      }),
    ];

    const purchases = new Map<string, string[]>([
      [
        "alice@example.test",
        [
          "2026-12-09T10:00:00.000Z", // before registration
          "2026-12-20T18:00:00.000Z", // later purchase
          "2026-12-16T18:00:00.000Z", // EARLIEST at/after registration
        ],
      ],
      ["bob@example.test", ["2026-12-10T16:00:00.000Z"]], // exact match -> counts
      ["carol@example.test", ["2026-12-12T17:59:59.000Z"]], // 1s before registration -> excluded
      ["spam@example.test", ["2026-12-16T18:00:00.000Z"]], // flagged -> excluded
    ]);

    expect(matchBoughtAt("alice@example.test", "2026-12-10T15:00:00.000Z", purchases)).toBe(
      "2026-12-16T18:00:00.000Z",
    );
    expect(matchBoughtAt("carol@example.test", "2026-12-12T18:00:00.000Z", purchases)).toBeNull();

    const withOffer = summarizeWebinar(rows, purchases, {
      offerAtSeconds: 1800,
      nowIso: "2026-12-25T18:00:00.000Z", // ignored for byDay end date
      premiereIso: null,
    });

    expect(withOffer.totals).toEqual({
      registered: 4,
      flagged: 1,
      confirmationSent: 3,
      watched: 3,
      reachedOffer: 2, // r1 (2000) and r4 (1800)
      clickedOffer: 2, // r1 and r4
      bought: 2, // r1 and r2
    });

    expect(withOffer.rates).toEqual({
      confirmationSentOfRegistered: 3 / 4,
      watchedOfRegistered: 3 / 4,
      reachedOfferOfWatched: 2 / 3,
      clickedOfferOfReachedOffer: 1,
      clickedOfferOfWatched: 2 / 3,
      boughtOfClickedOffer: 1,
      boughtOfRegistered: 2 / 4,
    });

    // Dec 10 has r1, r2 (2); Dec 11 is zero-filled (flagged row excluded); Dec 12 has r3 + r4 (03:30 UTC Dec 13 -> Dec 12 ET)
    // Does NOT extend to nowIso (Dec 25).
    expect(withOffer.byDay).toEqual([
      { date: "2026-12-10", count: 2 },
      { date: "2026-12-11", count: 0 },
      { date: "2026-12-12", count: 2 },
    ]);

    // Source grouping normalizes whitespace/case and uses "(direct)" for null/empty
    expect(withOffer.bySource).toEqual([
      { key: "(direct)", registered: 2, watched: 1, clickedOffer: 1, bought: 0 },
      { key: "newsletter", registered: 2, watched: 2, clickedOffer: 1, bought: 2 },
    ]);

    expect(withOffer.byCampaign).toEqual([
      { key: "(direct)", registered: 2, watched: 1, clickedOffer: 1, bought: 0 },
      { key: "launch-a", registered: 2, watched: 2, clickedOffer: 1, bought: 2 },
    ]);

    expect(withOffer.byContent).toEqual([
      { key: "(none)", registered: 4, watched: 3, clickedOffer: 2, bought: 2 },
    ]);

    // offerAtSeconds null, 0, or negative -> reachedOffer is null and dependent rates are null
    for (const badOffer of [null, undefined, 0, -60]) {
      const noOffer = summarizeWebinar(rows, purchases, {
        offerAtSeconds: badOffer,
        nowIso: "2026-12-13T04:00:00.000Z",
      });
      expect(noOffer.totals.reachedOffer).toBeNull();
      expect(noOffer.rates.reachedOfferOfWatched).toBeNull();
      expect(noOffer.rates.clickedOfferOfReachedOffer).toBeNull();
      expect(noOffer.rates.clickedOfferOfWatched).toBe(2 / 3);
    }
  });

  it("ends byDay at the later of last sign-up day and premiere day, caps at 60 days, and handles March DST spring-forward", () => {
    // 1. Premiere day later than last sign-up day (Dec 10 sign-up, Dec 12 premiere, Dec 30 nowIso -> ends Dec 12)
    const endsAtPremiere = summarizeWebinar(
      [makeRow({ id: "p1", created_at: "2026-12-10T15:00:00.000Z" })],
      new Map(),
      { premiereIso: "2026-12-12T17:00:00.000Z", nowIso: "2026-12-30T18:00:00.000Z" },
    );
    expect(endsAtPremiere.byDay).toEqual([
      { date: "2026-12-10", count: 1 },
      { date: "2026-12-11", count: 0 },
      { date: "2026-12-12", count: 0 },
    ]);

    // 2. Last sign-up day later than premiere day -> ends at last sign-up day
    const endsAtLastSignup = summarizeWebinar(
      [
        makeRow({ id: "s1", created_at: "2026-12-10T15:00:00.000Z" }),
        makeRow({ id: "s2", created_at: "2026-12-14T15:00:00.000Z" }),
      ],
      new Map(),
      { premiereIso: "2026-12-12T17:00:00.000Z", nowIso: "2026-12-30T18:00:00.000Z" },
    );
    expect(endsAtLastSignup.byDay.map((d) => d.date)).toEqual([
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "2026-12-13",
      "2026-12-14",
    ]);

    // 3. More than 60 days span -> keeps only the most recent 60 days
    const longSpan = summarizeWebinar(
      [
        makeRow({ id: "old", created_at: "2026-09-01T15:00:00.000Z" }),
        makeRow({ id: "recent", created_at: "2026-12-10T15:00:00.000Z" }),
      ],
      new Map(),
      { premiereIso: "2026-12-10T17:00:00.000Z" },
    );
    expect(longSpan.byDay).toHaveLength(60);
    expect(longSpan.byDay[0]).toEqual({ date: "2026-10-12", count: 0 });
    expect(longSpan.byDay[59]).toEqual({ date: "2026-12-10", count: 1 });

    // 4. Across March 8, 2026 US Eastern DST spring-forward (2:00 AM EST -> 3:00 AM EDT)
    const dstRows: WebinarRegistrationRow[] = [
      // 23:30 EST on Mar 7 -> Mar 7
      makeRow({ id: "d1", email: "d1@e.test", created_at: "2026-03-08T04:30:00.000Z" }),
      // 00:30 EST on Mar 8 -> Mar 8
      makeRow({ id: "d2", email: "d2@e.test", created_at: "2026-03-08T05:30:00.000Z" }),
      // 23:30 EDT on Mar 8 (after spring-forward, UTC-4!) -> Mar 8
      makeRow({ id: "d3", email: "d3@e.test", created_at: "2026-03-09T03:30:00.000Z" }),
      // 00:30 EDT on Mar 9 -> Mar 9
      makeRow({ id: "d4", email: "d4@e.test", created_at: "2026-03-09T04:30:00.000Z" }),
      // Mar 11 (leaves Mar 10 as zero-filled gap)
      makeRow({ id: "d5", email: "d5@e.test", created_at: "2026-03-11T14:00:00.000Z" }),
    ];
    const dstSummary = summarizeWebinar(dstRows, new Map(), { premiereIso: null });
    expect(dstSummary.byDay).toEqual([
      { date: "2026-03-07", count: 1 },
      { date: "2026-03-08", count: 2 },
      { date: "2026-03-09", count: 1 },
      { date: "2026-03-10", count: 0 },
      { date: "2026-03-11", count: 1 },
    ]);
  });

  it("caps rates at 1 (100%) and returns null rates on zero denominators", () => {
    const empty = summarizeWebinar(
      [makeRow({ id: "only-flagged", flagged: true })],
      new Map(),
      { offerAtSeconds: 900, nowIso: "2026-12-12T18:00:00.000Z" },
    );

    expect(empty.totals).toEqual({
      registered: 0,
      flagged: 1,
      confirmationSent: 0,
      watched: 0,
      reachedOffer: 0,
      clickedOffer: 0,
      bought: 0,
    });
    expect(empty.rates).toEqual({
      confirmationSentOfRegistered: null,
      watchedOfRegistered: null,
      reachedOfferOfWatched: null,
      clickedOfferOfReachedOffer: null,
      clickedOfferOfWatched: null,
      boughtOfClickedOffer: null,
      boughtOfRegistered: null,
    });
    expect(empty.byDay).toEqual([]);
    expect(empty.bySource).toEqual([]);
    expect(empty.byCampaign).toEqual([]);
    expect(empty.byContent).toEqual([]);

    // Clicked offer (2) > reached offer (1) -> clickedOfferOfReachedOffer capped at 1
    const overHundred = summarizeWebinar(
      [
        makeRow({
          id: "c1",
          email: "c1@e.test",
          first_watched_at: "2026-12-16T17:01:00Z",
          max_position_seconds: 2000,
          offer_clicked_at: "2026-12-16T17:35:00Z",
        }),
        makeRow({
          id: "c2",
          email: "c2@e.test",
          first_watched_at: "2026-12-16T17:01:00Z",
          max_position_seconds: 100,
          offer_clicked_at: "2026-12-16T17:05:00Z",
        }),
      ],
      new Map(),
      { offerAtSeconds: 1800 },
    );
    expect(overHundred.rates.clickedOfferOfReachedOffer).toBe(1);
  });

  it("sorts source groups by registered descending and formats watched positions as mm:ss", () => {
    const rows = [
      makeRow({ id: "1", email: "a@e.test", utm_source: "youtube" }),
      makeRow({ id: "2", email: "b@e.test", utm_source: "email" }),
      makeRow({ id: "3", email: "c@e.test", utm_source: "email" }),
      makeRow({ id: "4", email: "d@e.test", utm_source: "email" }),
      makeRow({ id: "5", email: "e@e.test", utm_source: null }),
      makeRow({ id: "6", email: "f@e.test", utm_source: "" }),
    ];
    const summary = summarizeWebinar(rows, new Map(), { nowIso: "2026-12-10T18:00:00.000Z" });
    expect(summary.bySource.map((s) => [s.key, s.registered])).toEqual([
      ["email", 3],
      ["(direct)", 2],
      ["youtube", 1],
    ]);

    expect(formatWatchedPosition(0, null)).toBe("-");
    expect(formatWatchedPosition(0, "2026-12-16T17:00:00Z")).toBe("00:00");
    expect(formatWatchedPosition(65, "2026-12-16T17:00:00Z")).toBe("01:05");
    expect(formatWatchedPosition(5400, "2026-12-16T17:00:00Z")).toBe("90:00");
  });

  it("groups byContent separately under one campaign, handles missing content as (none), groups case-insensitively, and excludes flagged rows", () => {
    const rows: WebinarRegistrationRow[] = [
      makeRow({
        id: "c1",
        email: "c1@e.test",
        utm_source: "kit",
        utm_campaign: "second-paycheck",
        utm_content: " Inv01_Monday ",
        first_watched_at: "2026-12-16T17:01:00.000Z",
        offer_clicked_at: "2026-12-16T17:30:00.000Z",
      }),
      makeRow({
        id: "c2",
        email: "c2@e.test",
        utm_source: "kit",
        utm_campaign: "second-paycheck",
        utm_content: "inv01_monday",
        first_watched_at: "2026-12-16T17:02:00.000Z",
      }),
      makeRow({
        id: "c3",
        email: "c3@e.test",
        utm_source: "kit",
        utm_campaign: "second-paycheck",
        utm_content: "PROMO01_MONDAY",
        first_watched_at: null,
      }),
      makeRow({
        id: "c4",
        email: "c4@e.test",
        utm_source: null,
        utm_campaign: null,
        utm_content: null,
      }),
      makeRow({
        id: "c5",
        email: "c5@e.test",
        utm_source: "kit",
        utm_campaign: "second-paycheck",
        utm_content: "   ",
      }),
      makeRow({
        id: "c-flagged",
        email: "spam@e.test",
        utm_source: "kit",
        utm_campaign: "second-paycheck",
        utm_content: "promo01_monday",
        flagged: true,
      }),
    ];

    const purchases = new Map<string, string[]>([
      ["c1@e.test", ["2026-12-16T18:00:00.000Z"]],
    ]);

    const summary = summarizeWebinar(rows, purchases, {});

    // Campaign keeps both daily and promo emails together; byContent separates them
    expect(summary.byCampaign).toEqual([
      { key: "second-paycheck", registered: 4, watched: 2, clickedOffer: 1, bought: 1 },
      { key: "(direct)", registered: 1, watched: 0, clickedOffer: 0, bought: 0 },
    ]);

    expect(summary.byContent).toEqual([
      { key: "(none)", registered: 2, watched: 0, clickedOffer: 0, bought: 0 },
      { key: "inv01_monday", registered: 2, watched: 2, clickedOffer: 1, bought: 1 },
      { key: "promo01_monday", registered: 1, watched: 0, clickedOffer: 0, bought: 0 },
    ]);
  });
});

describe("toCsv & escapeCsvCell", () => {
  it("prefixes UTF-8 BOM, escapes quotes/commas/newlines, and defuses formulas even after leading whitespace", () => {
    expect(escapeCsvCell("plain")).toBe("plain");
    expect(escapeCsvCell("  normal text")).toBe("  normal text");
    expect(escapeCsvCell(null)).toBe("");
    expect(escapeCsvCell('He said "hi", ok')).toBe('"He said ""hi"", ok"');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');

    // Direct formula triggers
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(escapeCsvCell("+1+2")).toBe("'+1+2");
    expect(escapeCsvCell("-100")).toBe("'-100");
    expect(escapeCsvCell("@SUM(A1:A2)")).toBe("'@SUM(A1:A2)");
    expect(escapeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(escapeCsvCell("\r=1+1")).toBe('"\'\r=1+1"');

    // Leading whitespace before formula trigger
    expect(escapeCsvCell("  =1+1")).toBe("'  =1+1");
    expect(escapeCsvCell("  +cmd")).toBe("'  +cmd");
    expect(escapeCsvCell(" -50")).toBe("' -50");
    expect(escapeCsvCell("   @evil")).toBe("'   @evil");
    expect(escapeCsvCell(" \n=1+1")).toBe('"\' \n=1+1"');

    // Formula + comma needs both leading quote and CSV quoting
    expect(escapeCsvCell('=HYPERLINK("https://evil.test","click")')).toBe(
      "\"'=HYPERLINK(\"\"https://evil.test\"\",\"\"click\"\")\"",
    );

    const rows: AdminRegistrantRow[] = [
      {
        id: "id-1",
        firstName: "  =SUM(A1,B1)",
        email: "alice@example.test",
        createdAt: "2026-12-12T15:00:00.000Z",
        utmSource: "newsletter",
        utmCampaign: 'winter, "special"',
        utmContent: "inv01_monday",
        referrer: "https://example.test/a\nb",
        flagged: false,
        confirmationSent: true,
        firstWatchedAt: "2026-12-16T17:05:00.000Z",
        lastWatchedAt: "2026-12-16T17:20:00.000Z",
        maxPositionSeconds: 900,
        offerClickedAt: null,
        boughtAt: "2026-12-16T18:00:00.000Z",
      },
    ];

    const csv = toCsv(rows);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    const withoutBom = csv.slice(1);
    const [header, line] = withoutBom.trimEnd().split("\r\n");
    expect(header).toBe(
      "id,first_name,email,created_at,utm_source,utm_campaign,utm_content,referrer,flagged,confirmation_sent,first_watched_at,last_watched_at,max_position_seconds,offer_clicked_at,bought_at",
    );
    expect(header).not.toContain("watch_token");
    expect(line).toContain('"\'  =SUM(A1,B1)"');
    expect(line).toContain('"winter, ""special"""');
    expect(line).toContain("inv01_monday");
    expect(csv).toContain('"https://example.test/a\nb"');
  });
});

describe("Supabase loaders (paging, dedupe, & purchase join)", () => {
  function makeStoredRows(count: number) {
    return Array.from({ length: count }, (_, i) => {
      const hour = Math.floor(i / 3600);
      const minute = Math.floor((i % 3600) / 60);
      const second = i % 60;
      return {
        id: `id-${String(i).padStart(4, "0")}`,
        webinar_slug: "second-paycheck",
        first_name: `User${i}`,
        email: `user${i}@example.test`,
        utm_source: null,
        utm_medium: null,
        utm_campaign: null,
        utm_content: null,
        utm_term: null,
        referrer: null,
        flagged: false,
        confirmation_sent_at: null,
        created_at: `2026-12-10T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`,
        updated_at: "2026-12-10T00:00:00.000Z",
        watch_token: SECRET_TOKEN_A,
        first_watched_at: null,
        last_watched_at: null,
        max_position_seconds: 0,
        offer_clicked_at: null,
      };
    });
  }

  it("pages ascending, deduplicates repeated rows across pages, never selects watch_token, and re-sorts newest first", async () => {
    const fake = createFakeAdminDb({
      webinar_registrations: makeStoredRows(1050),
      leakSecretTokenInSelect: true,
      repeatLastRowOnSecondPage: true,
    });

    const loaded = await loadWebinarRegistrations(fake.db, "second-paycheck");
    expect(loaded).toHaveLength(1050);
    expect(new Set(loaded.map((r) => r.id)).size).toBe(1050);

    expect(fake.state.orderCalls.slice(0, 2)).toEqual([
      { table: "webinar_registrations", col: "created_at", ascending: true },
      { table: "webinar_registrations", col: "id", ascending: true },
    ]);
    expect(fake.state.rangeCalls).toEqual([
      { table: "webinar_registrations", from: 0, to: 999 },
      { table: "webinar_registrations", from: 1000, to: 1999 },
    ]);
    expect(WEBINAR_REGISTRATION_ADMIN_COLUMNS).not.toContain("watch_token");
    for (const call of fake.state.selectCalls) {
      expect(call.columns).not.toContain("watch_token");
    }
    expect("watch_token" in loaded[0]).toBe(false);
    expect(JSON.stringify(loaded)).not.toContain(SECRET_TOKEN_A);

    // buildAdminRows re-sorts newest first
    const adminRows = buildAdminRows(loaded, new Map());
    expect(adminRows[0].id).toBe("id-1049");
    expect(adminRows[adminRows.length - 1].id).toBe("id-0000");
  });

  it("handles an exact multiple of 1,000 rows cleanly", async () => {
    const fake = createFakeAdminDb({
      webinar_registrations: makeStoredRows(1000),
    });

    const loaded = await loadWebinarRegistrations(fake.db, "second-paycheck");
    expect(loaded).toHaveLength(1000);
    expect(fake.state.rangeCalls).toEqual([
      { table: "webinar_registrations", from: 0, to: 999 },
      { table: "webinar_registrations", from: 1000, to: 1999 },
    ]);
  });

  it("loads ever-paid (including canceled), non-refunded, livemode=true club purchases and keeps all times per email", async () => {
    const fake = createFakeAdminDb({
      member_people: [
        { id: "p1", email: "Buyer1@Example.TEST" },
        { id: "p2", email: "canceled@example.test" },
        { id: "p3", email: "refunded@example.test" },
        { id: "p4", email: "testmode@example.test" },
        { id: "p5", email: "unpaid@example.test" },
        { id: "p6", email: "other@example.test" },
      ],
      member_purchases: [
        {
          id: "pur-1b",
          person_id: "p1",
          product_key: "booker-stock-club",
          status: "active",
          refunded: false,
          livemode: true,
          created_at: "2026-12-18T18:00:00.000Z",
        },
        {
          id: "pur-1a",
          person_id: "p1",
          product_key: "booker-stock-club",
          status: "paid",
          refunded: false,
          livemode: true,
          created_at: "2026-12-16T18:00:00.000Z",
        },
        // Canceled but not refunded -> counts (ever paid)
        {
          id: "pur-canceled",
          person_id: "p2",
          product_key: "booker-stock-club",
          status: "canceled",
          refunded: false,
          livemode: true,
          created_at: "2026-12-16T18:02:00.000Z",
        },
        // Refunded -> does NOT count
        {
          id: "pur-refunded",
          person_id: "p3",
          product_key: "booker-stock-club",
          status: "paid",
          refunded: true,
          livemode: true,
          created_at: "2026-12-16T18:05:00.000Z",
        },
        // livemode=false -> does NOT count
        {
          id: "pur-testmode",
          person_id: "p4",
          product_key: "booker-stock-club",
          status: "paid",
          refunded: false,
          livemode: false,
          created_at: "2026-12-16T18:07:00.000Z",
        },
        // Incomplete -> does NOT count
        {
          id: "pur-unpaid",
          person_id: "p5",
          product_key: "booker-stock-club",
          status: "incomplete",
          refunded: false,
          livemode: true,
          created_at: "2026-12-16T18:10:00.000Z",
        },
        // Different product -> does NOT count
        {
          id: "pur-other",
          person_id: "p6",
          product_key: "rockwell",
          status: "paid",
          refunded: false,
          livemode: true,
          created_at: "2026-12-16T18:15:00.000Z",
        },
        // Older than sinceIso -> does NOT count
        {
          id: "pur-old",
          person_id: "p1",
          product_key: "booker-stock-club",
          status: "paid",
          refunded: false,
          livemode: true,
          created_at: "2026-12-01T00:00:00.000Z",
        },
      ],
    });

    const map = await loadClubPurchaseEmails(fake.db, "2026-12-10T00:00:00.000Z");
    expect(fake.state.eqCalls).toContainEqual({
      table: "member_purchases",
      col: "livemode",
      val: true,
    });
    expect(Array.from(map.entries())).toEqual([
      ["buyer1@example.test", ["2026-12-16T18:00:00.000Z", "2026-12-18T18:00:00.000Z"]],
      ["canceled@example.test", ["2026-12-16T18:02:00.000Z"]],
    ]);
  });
});

describe("GET /api/admin/webinar-registrations", () => {
  it("refuses unauthenticated callers (401) and non-admins (403) on both JSON and CSV with Cache-Control: no-store", async () => {
    mocks.requireAdmin.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    const unauthJson = await GET(
      new NextRequest("https://chat.robbooker.com/api/admin/webinar-registrations"),
    );
    expect(unauthJson.status).toBe(401);
    expect(unauthJson.headers.get("cache-control")).toBe("no-store");

    const unauthCsv = await GET(
      new NextRequest("https://chat.robbooker.com/api/admin/webinar-registrations?format=csv"),
    );
    expect(unauthCsv.status).toBe(401);
    expect(unauthCsv.headers.get("cache-control")).toBe("no-store");

    mocks.requireAdmin.mockResolvedValue({ ok: false, status: 403, error: "admin_only" });
    const nonAdminJson = await GET(
      new NextRequest("https://chat.robbooker.com/api/admin/webinar-registrations"),
    );
    expect(nonAdminJson.status).toBe(403);
    expect(nonAdminJson.headers.get("cache-control")).toBe("no-store");

    const nonAdminCsv = await GET(
      new NextRequest("https://chat.robbooker.com/api/admin/webinar-registrations?format=csv"),
    );
    expect(nonAdminCsv.status).toBe(403);
    expect(nonAdminCsv.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 503 with Cache-Control: no-store when DB is missing or fails and logs error message only", async () => {
    mocks.adminDb = null;
    const missingDb = await GET(
      new NextRequest("https://chat.robbooker.com/api/admin/webinar-registrations"),
    );
    expect(missingDb.status).toBe(503);
    expect(missingDb.headers.get("cache-control")).toBe("no-store");
    expect(await missingDb.json()).toEqual({ error: "unavailable" });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = createFakeAdminDb({ failTable: "webinar_registrations" });
    mocks.adminDb = failing.db;

    const dbErr = await GET(
      new NextRequest("https://chat.robbooker.com/api/admin/webinar-registrations"),
    );
    expect(dbErr.status).toBe(503);
    expect(dbErr.headers.get("cache-control")).toBe("no-store");
    expect(await dbErr.json()).toEqual({ error: "unavailable" });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0].join(" ")).toContain("simulated_db_failure");
  });

  it("returns trimmed JSON rows, full BOM CSV with filename header, and never leaks watch_token", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T18:00:00.000Z"));
    SECOND_PAYCHECK_MEDIA.offerAtSeconds = 1800;

    const fake = createFakeAdminDb({
      leakSecretTokenInSelect: true,
      webinar_registrations: [
        {
          id: "reg-1",
          webinar_slug: "second-paycheck",
          first_name: "Alice",
          email: "alice@example.test",
          utm_source: "newsletter",
          utm_medium: "email",
          utm_campaign: "dec-launch",
          utm_content: "inv01_monday",
          utm_term: null,
          referrer: "https://robbooker.com/",
          flagged: false,
          confirmation_sent_at: "2026-12-12T15:00:00.000Z",
          created_at: "2026-12-12T15:00:00.000Z",
          updated_at: "2026-12-12T15:00:00.000Z",
          watch_token: SECRET_TOKEN_A,
          first_watched_at: "2026-12-16T17:01:00.000Z",
          last_watched_at: "2026-12-16T17:35:00.000Z",
          max_position_seconds: 1950,
          offer_clicked_at: "2026-12-16T17:34:00.000Z",
        },
        {
          id: "reg-2",
          webinar_slug: "second-paycheck",
          first_name: "  =EVIL(1)",
          email: "bot@example.test",
          utm_source: null,
          utm_medium: null,
          utm_campaign: null,
          utm_content: null,
          utm_term: null,
          referrer: null,
          flagged: true,
          confirmation_sent_at: null,
          created_at: "2026-12-12T16:00:00.000Z",
          updated_at: "2026-12-12T16:00:00.000Z",
          watch_token: SECRET_TOKEN_B,
          first_watched_at: null,
          last_watched_at: null,
          max_position_seconds: 0,
          offer_clicked_at: null,
        },
      ],
      member_people: [{ id: "person-1", email: "alice@example.test" }],
      member_purchases: [
        {
          id: "purchase-2",
          person_id: "person-1",
          product_key: "booker-stock-club",
          status: "active",
          refunded: false,
          livemode: true,
          created_at: "2026-12-19T18:00:00.000Z",
        },
        {
          id: "purchase-1",
          person_id: "person-1",
          product_key: "booker-stock-club",
          status: "paid",
          refunded: false,
          livemode: true,
          created_at: "2026-12-16T18:00:00.000Z",
        },
      ],
    });
    mocks.adminDb = fake.db;

    const jsonRes = await GET(
      new NextRequest("https://chat.robbooker.com/api/admin/webinar-registrations"),
    );
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get("cache-control")).toBe("no-store");
    const rawJsonText = await jsonRes.text();
    expect(rawJsonText).not.toContain("watch_token");
    expect(rawJsonText).not.toContain("watchToken");
    expect(rawJsonText).not.toContain(SECRET_TOKEN_A);
    expect(rawJsonText).not.toContain(SECRET_TOKEN_B);

    const parsed = JSON.parse(rawJsonText);
    expect(parsed.webinar).toEqual({
      slug: "second-paycheck",
      title: 'The "Second Paycheck" Protocol',
      startsAtIso: "2026-12-18T17:00:00Z",
    });
    expect(parsed.summary.totals).toEqual({
      registered: 1,
      flagged: 1,
      confirmationSent: 1,
      watched: 1,
      reachedOffer: 1,
      clickedOffer: 1,
      bought: 1,
    });
    expect(parsed.summary.byContent).toEqual([
      { key: "inv01_monday", registered: 1, watched: 1, clickedOffer: 1, bought: 1 },
    ]);
    expect(parsed.rows).toHaveLength(2);
    // Browser payload rows carry ONLY the 10 trimmed table/search fields
    expect(Object.keys(parsed.rows[0]).sort()).toEqual(
      [
        "boughtAt",
        "createdAt",
        "email",
        "firstName",
        "firstWatchedAt",
        "flagged",
        "id",
        "maxPositionSeconds",
        "offerClickedAt",
        "utmSource",
      ].sort(),
    );
    // Earliest purchase at/after registration is picked
    const aliceRow = parsed.rows.find((r: { id: string }) => r.id === "reg-1");
    expect(aliceRow.boughtAt).toBe("2026-12-16T18:00:00.000Z");

    const csvRes = await GET(
      new NextRequest("https://chat.robbooker.com/api/admin/webinar-registrations?format=csv"),
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(csvRes.headers.get("cache-control")).toBe("no-store");
    expect(csvRes.headers.get("content-disposition")).toBe(
      'attachment; filename="webinar-registrations-second-paycheck-2026-12-13.csv"',
    );

    const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
    expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = new TextDecoder("utf-8", { ignoreBOM: true }).decode(csvBytes);
    expect(csvText.startsWith("\uFEFF")).toBe(true);
    expect(csvText).not.toContain("watch_token");
    expect(csvText).not.toContain("watchToken");
    expect(csvText).not.toContain(SECRET_TOKEN_A);
    expect(csvText).not.toContain(SECRET_TOKEN_B);
    expect(csvText).toContain("'  =EVIL(1)");
    expect(csvText).toContain("alice@example.test");
    // CSV still keeps every field (utm_campaign, utm_content, referrer, confirmation_sent, last_watched_at)
    expect(csvText).toContain("dec-launch");
    expect(csvText).toContain("inv01_monday");
    expect(csvText).toContain("https://robbooker.com/");
    expect(csvText).toContain("2026-12-16T17:35:00.000Z");
  });
});

describe("Admin UI component, accessibility, & server-only boundaries", () => {
  it("renders accessible tables, Bought rate of registered, capped percent, polite status line, and no download attr or banned copy", () => {
    const html = renderToStaticMarkup(
      createElement(WebinarRegistrationsAdmin, {
        initialData: {
          webinar: {
            slug: "second-paycheck",
            title: 'The "Second Paycheck" Protocol',
            startsAtIso: "2026-12-18T17:00:00Z",
          },
          summary: {
            totals: {
              registered: 10,
              flagged: 2,
              confirmationSent: 9,
              watched: 6,
              reachedOffer: null,
              clickedOffer: 3,
              bought: 1,
            },
            rates: {
              confirmationSentOfRegistered: 0.9,
              watchedOfRegistered: 1.4, // should cap display at 100%
              reachedOfferOfWatched: null,
              clickedOfferOfReachedOffer: null,
              clickedOfferOfWatched: 0.5,
              boughtOfClickedOffer: 1 / 3,
              boughtOfRegistered: 0.1,
            },
            byDay: [{ date: "2026-12-12", count: 10 }],
            bySource: [{ key: "newsletter", registered: 10, watched: 6, clickedOffer: 3, bought: 1 }],
            byCampaign: [{ key: "(direct)", registered: 10, watched: 6, clickedOffer: 3, bought: 1 }],
            byContent: [
              { key: "inv01_monday", registered: 6, watched: 4, clickedOffer: 2, bought: 1 },
              { key: "promo01_monday", registered: 3, watched: 2, clickedOffer: 1, bought: 0 },
              { key: "(none)", registered: 1, watched: 0, clickedOffer: 0, bought: 0 },
            ],
          },
          rows: [
            {
              id: "r1",
              firstName: "Alice",
              email: "alice@example.test",
              createdAt: "2026-12-12T15:00:00.000Z",
              utmSource: "newsletter",
              flagged: false,
              firstWatchedAt: "2026-12-16T17:05:00.000Z",
              maxPositionSeconds: 754,
              offerClickedAt: "2026-12-16T17:19:00.000Z",
              boughtAt: "2026-12-16T18:00:00.000Z",
            },
            {
              id: "r-spam",
              firstName: "BotUser",
              email: "bot@example.test",
              createdAt: "2026-12-12T16:00:00.000Z",
              utmSource: null,
              flagged: true,
              firstWatchedAt: null,
              maxPositionSeconds: 0,
              offerClickedAt: null,
              boughtAt: null,
            },
          ],
        },
      }),
    );

    expect(html).toContain("Download CSV");
    expect(html).not.toMatch(/<a[^>]+download\b/);
    expect(html).toContain("Refresh");
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Spam-trap sign-ups hidden: 2");
    expect(html).toContain("100% of registered");
    expect(html).not.toContain("140%");
    expect(html).toContain("10% of registered");
    expect(html).toContain("Sign-ups by day");
    expect(html).toContain("Where they came from");
    expect(html).toContain("Registrants");
    expect(html).toContain("12:34");
    expect(html).toContain("Show spam-trap sign-ups");
    expect(html).toContain('scope="col"');
    expect(html).toContain('aria-label="Sign-ups by source"');
    expect(html).toContain('aria-label="Sign-ups by campaign"');
    expect(html).toContain('aria-label="Sign-ups by email"');
    expect(html).toContain("By email (utm_content)");
    expect(html).toContain("inv01_monday");
    expect(html).toContain("promo01_monday");
    expect(html).toContain("(none)");
    expect(html).toContain('aria-label="Registrants"');
    // Flagged row is hidden by default
    expect(html).not.toContain("BotUser");
    // No em dashes and never the word "live" in visible text
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(visibleText).not.toContain("\u2014");
    expect(visibleText.toLowerCase()).not.toMatch(/\blive\b/);

    // Verify client component and shared stats module never import server-only secondPaycheckMedia
    const root = process.cwd();
    const clientSource = readFileSync(
      path.join(root, "app/admin/webinar-registrations/WebinarRegistrationsAdmin.tsx"),
      "utf8",
    );
    const statsSource = readFileSync(path.join(root, "lib/webinar/adminStats.ts"), "utf8");
    const adminClientSource = readFileSync(path.join(root, "app/admin/AdminClient.tsx"), "utf8");
    expect(clientSource).not.toMatch(/secondPaycheckMedia/);
    expect(statsSource).not.toMatch(/secondPaycheckMedia/);
    expect(adminClientSource).toContain("Webinar Registrations →");
  });
});
