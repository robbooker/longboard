// Rob 12-21: the Booker Stock Club alert, posted once in the LB room. The switch, once per pick,
// a failure that never reaches the club post, and the rules the wording must keep.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { LB_CLUB_ALERT_COPY } from "@/content/lbClubAlertCopy";
import { LB_CLUB_ALERT_TIMEOUT_MS, lbClubAlertBody, lbClubAlertMessageId, lbClubAlertRepostOn, repostClubPickToLb } from "@/lib/lbClubAlertRepost";
import type { ClubPick } from "@/lib/stockClub";
import { postPick } from "@/lib/stockClubServer";

const ON = { LB_CLUB_ALERT_REPOST: "on" };
const CLUB_ID = "00000000-0000-4000-8000-000000000001";
const pick = (over: Partial<ClubPick> = {}): ClubPick => ({
  ticker: "ABCD",
  name: "Alpha Beta",
  day: "2026-12-21",
  at: "2026-12-21T14:00:00.000Z",
  source: "auto",
  from: "report",
  price: 3.2,
  changePct: 45.21,
  volume: 12_300_000,
  marketCap: 40e6,
  country: "China",
  instOwnPct: 2.1,
  borrow: null,
  levels: [],
  chart: null,
  ...over,
});

type Call = { name: string; args: Record<string, unknown> };
/** A database with the two posting functions: the club's, and the announcement one (same id posts once). */
function fakeDb(opts: { lbError?: string; lbThrows?: boolean; clubPosted?: boolean } = {}) {
  const calls: Call[] = [];
  const lbMessages = new Map<string, { room: string; body: string }>();
  const db = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (name === "post_chat_club_pick")
        return { data: opts.clubPosted === false ? { posted: false, reason: "already_posted" } : { posted: true, messageId: CLUB_ID }, error: null };
      if (name === "queue_chat_club_pick_push") return { data: 1, error: null };
      if (name === "post_chat_longboard_announcement") {
        if (opts.lbThrows) throw new Error("network down");
        if (opts.lbError) return { data: null, error: { message: opts.lbError } };
        const id = String(args.p_id);
        if (lbMessages.has(id)) return { data: { posted: false, reason: "duplicate", messageId: id }, error: null };
        lbMessages.set(id, { room: String(args.p_room), body: String(args.p_body) });
        return { data: { posted: true, messageId: id }, error: null };
      }
      return { data: null, error: { message: "unknown" } };
    },
  } as unknown as SupabaseClient;
  return { db, calls, lbMessages, lbCalls: () => calls.filter((call) => call.name === "post_chat_longboard_announcement") };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the switch", () => {
  it("is on only for LB_CLUB_ALERT_REPOST=on", () => {
    expect(lbClubAlertRepostOn({})).toBe(false);
    for (const value of ["", "off", "true", "1", "yes", "onn", "o n"]) expect(lbClubAlertRepostOn({ LB_CLUB_ALERT_REPOST: value })).toBe(false);
    for (const value of ["on", "ON", " On \n"]) expect(lbClubAlertRepostOn({ LB_CLUB_ALERT_REPOST: value })).toBe(true);
  });

  it("off: nothing is posted and the database is not asked", async () => {
    const { db, calls } = fakeDb();
    expect(await repostClubPickToLb(db, pick(), CLUB_ID, {})).toEqual({ status: "off" });
    expect(calls).toEqual([]);
  });

  it("off (unset): a club post makes exactly the calls it made before", async () => {
    vi.stubEnv("LB_CLUB_ALERT_REPOST", "");
    const { db, calls } = fakeDb();
    expect(await postPick(db, pick())).toEqual({ posted: true, messageId: CLUB_ID });
    expect(calls.map((call) => call.name)).toEqual(["post_chat_club_pick", "queue_chat_club_pick_push"]);
  });
});

describe("one post in the LB room per pick", () => {
  it("on: the club post is followed by one post in room main, by the announcements bot's function", async () => {
    vi.stubEnv("LB_CLUB_ALERT_REPOST", "on");
    const { db, calls, lbCalls } = fakeDb();
    expect(await postPick(db, pick())).toEqual({ posted: true, messageId: CLUB_ID });
    expect(calls.map((call) => call.name)).toEqual(["post_chat_club_pick", "queue_chat_club_pick_push", "post_chat_longboard_announcement"]);
    expect(lbCalls()[0].args).toEqual({ p_id: lbClubAlertMessageId(CLUB_ID), p_room: "main", p_body: lbClubAlertBody(pick()) });
  });

  it("a club post that was refused (a rerun of the same stock) posts nothing in LB", async () => {
    vi.stubEnv("LB_CLUB_ALERT_REPOST", "on");
    const { db, lbCalls } = fakeDb({ clubPosted: false });
    expect((await postPick(db, pick())).posted).toBe(false);
    expect(lbCalls()).toEqual([]);
  });

  it("the same club post asked twice is in LB once", async () => {
    const { db, lbMessages } = fakeDb();
    const first = await repostClubPickToLb(db, pick(), CLUB_ID, ON);
    const again = await repostClubPickToLb(db, pick({ price: 9 }), CLUB_ID.toUpperCase(), ON);
    expect(first.status).toBe("posted");
    expect(again).toEqual({ status: "duplicate", messageId: first.messageId });
    expect(lbMessages.size).toBe(1);
  });

  it("the LB id comes from the club post's id: stable, a uuid, different per pick", () => {
    const id = lbClubAlertMessageId(CLUB_ID);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(lbClubAlertMessageId(CLUB_ID)).toBe(id);
    expect(id).not.toBe(CLUB_ID);
    expect(lbClubAlertMessageId("00000000-0000-4000-8000-000000000002")).not.toBe(id);
  });
});

describe("a failure in LB never reaches the club post", () => {
  it("the database refuses: logged, and the club post still answers posted", async () => {
    vi.stubEnv("LB_CLUB_ALERT_REPOST", "on");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { db } = fakeDb({ lbError: "longboard_chat_paused" });
    expect(await postPick(db, pick())).toEqual({ posted: true, messageId: CLUB_ID });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0][0]).toBe("stock-club LB repost failed:");
  });

  it("the call throws: logged, and the club post still answers posted", async () => {
    vi.stubEnv("LB_CLUB_ALERT_REPOST", "on");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { db } = fakeDb({ lbThrows: true });
    expect(await postPick(db, pick())).toEqual({ posted: true, messageId: CLUB_ID });
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("a call that hangs is given up after the cap: logged as a timeout, and the club post still answers posted", async () => {
    vi.stubEnv("LB_CLUB_ALERT_REPOST", "on");
    vi.useFakeTimers();
    try {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const { db } = fakeDb();
      const real = db.rpc.bind(db) as unknown as (name: string, args: Record<string, unknown>) => Promise<unknown>;
      (db as unknown as { rpc: unknown }).rpc = (name: string, args: Record<string, unknown>) => (name === "post_chat_longboard_announcement" ? new Promise(() => {}) : real(name, args));
      let done: unknown = null;
      const work = postPick(db, pick()).then((result) => (done = result));
      await vi.advanceTimersByTimeAsync(LB_CLUB_ALERT_TIMEOUT_MS - 1);
      expect(done).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      await work;
      expect(done).toEqual({ posted: true, messageId: CLUB_ID });
      expect(logged.mock.calls).toEqual([["stock-club LB repost failed: timeout"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the cap is 5 seconds, and a post that answers in time leaves no timer behind", async () => {
    expect(LB_CLUB_ALERT_TIMEOUT_MS).toBe(5_000);
    vi.useFakeTimers();
    try {
      expect((await repostClubPickToLb(fakeDb().db, pick(), CLUB_ID, ON)).status).toBe("posted");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("on its own it answers failed and never throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await repostClubPickToLb(fakeDb({ lbThrows: true }).db, pick(), CLUB_ID, ON)).status).toBe("failed");
    expect((await repostClubPickToLb(fakeDb({ lbError: "x" }).db, pick(), CLUB_ID, ON)).status).toBe("failed");
    expect((await repostClubPickToLb({} as SupabaseClient, pick(), CLUB_ID, ON)).status).toBe("failed");
  });
});

describe("the message", () => {
  it("reads: the ticker, the club alert's facts, a blank line, the explainer", () => {
    expect(lbClubAlertBody(pick())).toBe(
      [
        "Booker Stock Club #1 Stock of the Day: $ABCD",
        "$3.20 · +45.2% today · Volume 12.3M",
        "Country: China · Inst own: 2.1% · Borrow: -",
        "",
        "The rule Rob backtested on these alerts: buy after the alert, sell 30 minutes later, with a 10% stop. For education only, not a recommendation to buy or sell anything.",
      ].join("\n"),
    );
  });

  it("a ticker is put in as it is, whatever characters it has", () => {
    expect(lbClubAlertBody(pick({ ticker: "$&$'$`" })).split("\n")[0]).toBe("Booker Stock Club #1 Stock of the Day: $$&$'$`");
  });

  it("a dash for every missing value, and no long dash anywhere", () => {
    const body = lbClubAlertBody(pick({ price: null, changePct: null, volume: null, country: null, instOwnPct: null }));
    expect(body.split("\n").slice(1, 3)).toEqual(["- · - today · Volume -", "Country: - · Inst own: - · Borrow: -"]);
    expect(body).not.toMatch(/[–—]/);
  });

  it("shows the levels above when the pick has some, as the club alert does", () => {
    const body = lbClubAlertBody(pick({ levels: [{ kind: "cmp", label: "CMP", price: 4.5 }, { kind: "sma200", label: "200 SMA", price: 6 }] as ClubPick["levels"] }));
    expect(body.split("\n")[3]).toBe("Levels above: $4.50 CMP · $6.00 200 SMA");
  });

  it("names no data source", () => {
    expect(lbClubAlertBody(pick())).not.toMatch(/\bTZ\b|TradeZero|DilutionTracker|Polygon|Gainers|\bfrom\b|source/i);
  });

  it("fits the announcement limit with room to spare", () => {
    expect(lbClubAlertBody(pick()).length).toBeLessThan(1000);
  });
});

describe("the wording's rules (content/lbClubAlertCopy.ts)", () => {
  const words = Object.values(LB_CLUB_ALERT_COPY).join("\n");

  it("has the two placeholder lines exactly", () => {
    expect(LB_CLUB_ALERT_COPY.headline).toBe("Booker Stock Club #1 Stock of the Day: $TICKER");
    expect(LB_CLUB_ALERT_COPY.explainer).toBe(
      "The rule Rob backtested on these alerts: buy after the alert, sell 30 minutes later, with a 10% stop. For education only, not a recommendation to buy or sell anything.",
    );
  });

  it("no em dashes", () => {
    expect(words).not.toMatch(/[–—]/);
  });

  it("never the word live", () => {
    expect(words).not.toMatch(/\blive\b/i);
  });

  it("no claim that it works or makes money", () => {
    expect(words).not.toMatch(/\b(works?|worked|working|profit\w*|money|win\w*|won|guarantee\w*|proven|proves?|beats?|returns?|gains?|earn\w*|success\w*|high[- ]probability|edge)\b/i);
  });

  it("says it is for education and not a recommendation", () => {
    expect(LB_CLUB_ALERT_COPY.explainer).toMatch(/For education only, not a recommendation/);
  });
});
