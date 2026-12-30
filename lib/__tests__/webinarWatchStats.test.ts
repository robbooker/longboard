import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildWebinarTokenUrl } from "@/lib/webinar/register";
import {
  WATCH_COOKIE_NAME,
  WATCH_EMAIL_COOKIE_NAME,
  WATCH_SECONDS_PER_SAVE_CAP,
  WATCH_VISIT_GAP_SECONDS,
  createProgressRateLimiter,
  defaultWatchIpRateLimiter,
  isValidEmailKey,
  postWatchOpenReply,
  postWatchProgressReply,
  supabaseWebinarWatchStore,
  watchSecondsForSave,
  type WatchRegistrationRecord,
  type WebinarWatchStore,
} from "@/lib/webinar/watch";

/**
 * Follow-ups v2 watch statistics (collected only): page opens and visits, real watch time from
 * the progress saves, and clicks on each email's personal link. Synthetic data only.
 */

const TOKEN = "b".repeat(64);
const CONFIG = {
  slug: "second-paycheck",
  title: "Test briefing",
  dateLabel: "Friday",
  startsAtIso: "2026-12-18T17:00:00Z",
  timeLabel: "12:00 PM Eastern",
  durationMinutes: 90,
  watchPath: "/webinar/watch",
  registrationOpen: true,
  googleTagId: null,
  metaPixelId: null,
  closesAtIso: "2027-01-03T05:00:00Z",
};

const hoisted = vi.hoisted(() => ({ db: null as unknown, originAllowed: true }));
vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => hoisted.db,
  requestOriginAllowed: () => hoisted.originAllowed,
}));

import { GET as tokenRedirectGet } from "@/app/webinar/w/[token]/route";
import { POST as watchOpenPost } from "@/app/api/webinar/watch/open/route";

function memoryWatchStore(record: Partial<WatchRegistrationRecord> = {}) {
  const row: WatchRegistrationRecord = {
    id: "reg-1",
    webinarSlug: "second-paycheck",
    firstName: "Alex",
    flagged: false,
    firstWatchedAt: null,
    lastWatchedAt: null,
    maxPositionSeconds: 0,
    offerClickedAt: null,
    ...record,
  };
  const calls = { progress: [] as number[], seconds: [] as number[], opens: [] as string[], clicks: [] as string[] };
  const fail = { seconds: false, opens: false, clicks: false };
  const store: Required<WebinarWatchStore> = {
    async findByToken(_slug, token) {
      return token === TOKEN ? { ...row } : null;
    },
    async recordProgress(_id, position, nowIso) {
      calls.progress.push(position);
      row.lastWatchedAt = nowIso;
      row.firstWatchedAt ??= nowIso;
      row.maxPositionSeconds = Math.max(row.maxPositionSeconds, position);
    },
    async recordOfferClick() {},
    async addWatchSeconds(_id, seconds) {
      if (fail.seconds) throw new Error("no column yet");
      calls.seconds.push(seconds);
    },
    async recordPageOpen(_id, nowIso) {
      if (fail.opens) throw new Error("no function yet");
      calls.opens.push(nowIso);
    },
    async recordEmailClick(_id, key) {
      if (fail.clicks) throw new Error("no table yet");
      calls.clicks.push(key);
    },
  };
  return { store, calls, fail, row };
}

describe("watch time from the progress saves", () => {
  it("counts the wall-clock time since the previous save, at most 30 seconds a save", () => {
    const now = Date.parse("2026-12-18T17:10:00Z");
    expect(WATCH_SECONDS_PER_SAVE_CAP).toBe(30);
    expect(watchSecondsForSave("2026-12-18T17:09:30Z", now, 900)).toBe(30);
    expect(watchSecondsForSave("2026-12-18T17:09:48Z", now, 900)).toBe(12);
    // A long pause (or a jump ahead) adds at most one save's worth, never the gap or the jump.
    expect(watchSecondsForSave("2026-12-18T16:00:00Z", now, 3000)).toBe(30);
    // The very first save: the position (the player cannot skip ahead), capped.
    expect(watchSecondsForSave(null, now, 12)).toBe(12);
    expect(watchSecondsForSave(null, now, 600)).toBe(30);
    expect(watchSecondsForSave(null, now, 0)).toBe(0);
    // A clock that went backwards adds nothing.
    expect(watchSecondsForSave("2026-12-18T17:11:00Z", now, 900)).toBe(0);
  });

  it("each accepted save adds its seconds; a skipped save adds nothing; a failure to add never fails the save", async () => {
    const { store, calls, fail } = memoryWatchStore({ lastWatchedAt: "2026-12-18T17:20:00Z", firstWatchedAt: "2026-12-18T17:01:00Z" });
    let nowMs = Date.parse("2026-12-18T17:20:30Z");
    const limiter = createProgressRateLimiter({ now: () => nowMs });
    const save = (position: number) => postWatchProgressReply(TOKEN, { position }, { config: CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) });
    expect((await save(1200)).status).toBe(200);
    expect(calls.seconds).toEqual([30]);
    nowMs += 5_000;
    expect((await save(1205)).body).toMatchObject({ ok: true, skipped: true });
    expect(calls.seconds).toEqual([30]);
    nowMs += 25_000;
    fail.seconds = true;
    expect((await save(1230)).status).toBe(200);
    expect(calls.progress).toEqual([1200, 1230]);
  });
});

describe("page opens, visits and email clicks (POST /api/webinar/watch/open)", () => {
  const now = () => new Date("2026-12-19T15:30:00Z");

  it("records the opening, and a click on the email the link came from", async () => {
    const { store, calls } = memoryWatchStore();
    expect(await postWatchOpenReply(TOKEN, undefined, { config: CONFIG, store, now })).toEqual({ status: 200, body: { ok: true } });
    expect(calls.opens).toEqual(["2026-12-19T15:30:00.000Z"]);
    expect(calls.clicks).toEqual([]);
    await postWatchOpenReply(TOKEN, "no_show_2", { config: CONFIG, store, now });
    expect(calls.clicks).toEqual(["no_show_2"]);
    for (const bad of ["No_Show", "no-show", "", "x".repeat(61), "drop table;"]) {
      await postWatchOpenReply(TOKEN, bad, { config: CONFIG, store, now });
    }
    expect(calls.clicks).toEqual(["no_show_2"]);
    expect(calls.opens).toHaveLength(7);
  });

  it("before the premiere counts too (the page is opened, nothing played)", async () => {
    const { store, calls } = memoryWatchStore();
    expect((await postWatchOpenReply(TOKEN, undefined, { config: CONFIG, store, now: () => new Date("2026-12-17T15:00:00Z") })).status).toBe(200);
    expect(calls.opens).toHaveLength(1);
  });

  it("refuses unknown and flagged links and a closed briefing; a failure to record is still answered OK", async () => {
    const { store, calls, fail } = memoryWatchStore();
    expect((await postWatchOpenReply("c".repeat(64), undefined, { config: CONFIG, store, now })).status).toBe(401);
    expect((await postWatchOpenReply("short", undefined, { config: CONFIG, store, now })).status).toBe(401);
    expect((await postWatchOpenReply(TOKEN, undefined, { config: CONFIG, store, now: () => new Date("2027-01-03T05:00:00Z") })).status).toBe(410);
    const flagged = memoryWatchStore({ flagged: true });
    expect((await postWatchOpenReply(TOKEN, undefined, { config: CONFIG, store: flagged.store, now })).status).toBe(401);
    expect(calls.opens).toHaveLength(0);
    fail.opens = true;
    fail.clicks = true;
    expect((await postWatchOpenReply(TOKEN, "no_show_2", { config: CONFIG, store, now })).status).toBe(200);
  });

  it("the Supabase store uses the one-statement functions and records each click once", async () => {
    const rpc: Array<[string, Record<string, unknown>]> = [];
    const upserts: Array<[Record<string, unknown>, Record<string, unknown>]> = [];
    const db = {
      rpc: async (name: string, args: Record<string, unknown>) => {
        rpc.push([name, args]);
        return { error: null };
      },
      from: (table: string) => ({
        upsert: async (row: Record<string, unknown>, opts: Record<string, unknown>) => {
          expect(table).toBe("webinar_email_clicks");
          upserts.push([row, opts]);
          return { error: null };
        },
      }),
    };
    const store = supabaseWebinarWatchStore(db as never);
    await store.recordPageOpen!("reg-1", "2026-12-19T15:30:00.000Z");
    await store.addWatchSeconds!("reg-1", 30);
    await store.recordEmailClick!("reg-1", "left_early_2", "2026-12-19T15:30:00.000Z");
    expect(rpc).toEqual([
      ["webinar_record_page_open", { p_registration_id: "reg-1", p_now: "2026-12-19T15:30:00.000Z", p_visit_gap_seconds: WATCH_VISIT_GAP_SECONDS }],
      ["webinar_add_watch_seconds", { p_registration_id: "reg-1", p_seconds: 30 }],
    ]);
    expect(WATCH_VISIT_GAP_SECONDS).toBe(30 * 60);
    expect(upserts).toEqual([[{ registration_id: "reg-1", email_key: "left_early_2", clicked_at: "2026-12-19T15:30:00.000Z" }, { onConflict: "registration_id,email_key", ignoreDuplicates: true }]]);
  });
});

describe("the email link says which email it came from", () => {
  beforeEach(() => {
    // The routes read the real clock, and the briefing closes on Jan 3, 2027 (closesAtIso): from then
    // on they answer "closed". These tests are about the open briefing, so the date is pinned inside it
    // (only Date is faked; timers still run). The close itself is covered in webinarBriefingClose.test.ts.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-20T15:00:00Z") });
    hoisted.originAllowed = true;
    defaultWatchIpRateLimiter.reset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("buildWebinarTokenUrl adds ?e=<key> only when asked (confirmation and reminder links are unchanged)", () => {
    const site = () => "https://chat.example.test/";
    expect(buildWebinarTokenUrl(TOKEN, site)).toBe(`https://chat.example.test/webinar/w/${TOKEN}`);
    expect(buildWebinarTokenUrl(TOKEN, site, "no_show_1")).toBe(`https://chat.example.test/webinar/w/${TOKEN}?e=no_show_1`);
    expect(buildWebinarTokenUrl(TOKEN, site, "Bad Key")).toBe(`https://chat.example.test/webinar/w/${TOKEN}`);
    expect(isValidEmailKey("deadline_jan1")).toBe(true);
    expect(isValidEmailKey("x".repeat(61))).toBe(false);
  });

  it("the link route keeps the key in a short-lived cookie and still never touches the database", async () => {
    hoisted.db = new Proxy({}, { get: () => { throw new Error("the link route must not read the database"); } });
    const res = await tokenRedirectGet(new NextRequest(`https://chat.robbooker.com/webinar/w/${TOKEN}?e=left_early_2`), { params: Promise.resolve({ token: TOKEN }) });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://chat.robbooker.com/webinar/watch");
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith(`${WATCH_COOKIE_NAME}=${TOKEN}`))).toBe(true);
    const tag = cookies.find((c) => c.startsWith(`${WATCH_EMAIL_COOKIE_NAME}=`)) ?? "";
    expect(tag).toContain(`${WATCH_EMAIL_COOKIE_NAME}=left_early_2`);
    expect(tag).toMatch(/HttpOnly/i);
    expect(tag).toContain("Max-Age=3600");
    for (const bad of ["Left-Early", "", "a%20b"]) {
      const plain = await tokenRedirectGet(new NextRequest(`https://chat.robbooker.com/webinar/w/${TOKEN}?e=${bad}`), { params: Promise.resolve({ token: TOKEN }) });
      expect(plain.headers.getSetCookie().some((c) => c.startsWith(`${WATCH_EMAIL_COOKIE_NAME}=`))).toBe(false);
    }
    // A bad token sets nothing, key or not.
    const badToken = await tokenRedirectGet(new NextRequest("https://chat.robbooker.com/webinar/w/short?e=no_show_1"), { params: Promise.resolve({ token: "short" }) });
    expect(badToken.headers.getSetCookie()).toEqual([]);
  });

  it("the open route records the click from the cookie and clears it, so a reload is not another click", async () => {
    const rpc: string[] = [];
    const clicks: string[] = [];
    const row = { id: "reg-1", webinar_slug: "second-paycheck", first_name: "Alex", flagged: false, first_watched_at: null, last_watched_at: null, max_position_seconds: 0, offer_clicked_at: null };
    const chain = { eq: () => chain, maybeSingle: async () => ({ data: row, error: null }) };
    hoisted.db = {
      rpc: async (name: string) => {
        rpc.push(name);
        return { error: null };
      },
      from: (table: string) => ({
        select: () => chain,
        upsert: async (r: { email_key: string }) => {
          expect(table).toBe("webinar_email_clicks");
          clicks.push(r.email_key);
          return { error: null };
        },
      }),
    };
    const res = await watchOpenPost(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/open", {
        method: "POST",
        headers: { cookie: `${WATCH_COOKIE_NAME}=${TOKEN}; ${WATCH_EMAIL_COOKIE_NAME}=left_early_2` },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(rpc).toEqual(["webinar_record_page_open"]);
    expect(clicks).toEqual(["left_early_2"]);
    const cleared = res.headers.getSetCookie().find((c) => c.startsWith(`${WATCH_EMAIL_COOKIE_NAME}=`)) ?? "";
    expect(cleared).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);

    hoisted.originAllowed = false;
    const blocked = await watchOpenPost(new NextRequest("https://chat.robbooker.com/api/webinar/watch/open", { method: "POST", headers: { cookie: `${WATCH_COOKIE_NAME}=${TOKEN}` } }));
    expect(blocked.status).toBe(403);
    hoisted.originAllowed = true;
    const noCookie = await watchOpenPost(new NextRequest("https://chat.robbooker.com/api/webinar/watch/open", { method: "POST" }));
    expect(noCookie.status).toBe(401);
  });

  it("the watch page sends the opening once, only for a valid link, after it loads", () => {
    const root = process.cwd();
    const page = readFileSync(path.join(root, "app/webinar/watch/page.tsx"), "utf8");
    expect(page).toContain("{data.access && <WebinarOpenBeacon />}");
    const beacon = readFileSync(path.join(root, "components/webinar/WebinarOpenBeacon.tsx"), "utf8");
    expect(beacon).toContain('"/api/webinar/watch/open"');
    expect(beacon).toMatch(/useEffect/);
  });
});
