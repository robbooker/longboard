import type { SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  SECOND_PAYCHECK_WEBINAR,
  WEBINAR_RISK_DISCLOSURE,
  safeHttpsUrl,
  type WebinarConfig,
} from "@/lib/webinar/secondPaycheck";
import {
  SECOND_PAYCHECK_MEDIA,
  type WebinarMediaConfig,
} from "@/lib/webinar/secondPaycheckMedia";
import {
  buildWatchMediaPayload,
  clampSeekTarget,
  computeViewerKey,
  createProgressRateLimiter,
  defaultProgressRateLimiter,
  defaultWatchIpRateLimiter,
  getWatchStateReply,
  postWatchOfferClickReply,
  postWatchProgressReply,
  resolveWatchPageData,
  supabaseWebinarWatchStore,
  WATCH_COOKIE_NAME,
} from "@/lib/webinar/watch";

type WatchRow = {
  id: string;
  webinar_slug: string;
  first_name: string;
  email: string;
  flagged: boolean;
  watch_token: string;
  first_watched_at: string | null;
  last_watched_at: string | null;
  max_position_seconds: number;
  offer_clicked_at: string | null;
  updated_at: string;
};

type Filter =
  | { kind: "eq"; col: keyof WatchRow; val: unknown }
  | { kind: "is"; col: keyof WatchRow; val: null }
  | { kind: "lt"; col: keyof WatchRow; val: number };

function createFakeWatchSupabase(initialRows: WatchRow[] = []) {
  const rows: WatchRow[] = initialRows.map((r) => ({ ...r }));
  let failNextUpdate = false;

  const matches = (row: WatchRow, filters: Filter[]) =>
    filters.every((f) => {
      if (f.kind === "eq") return row[f.col] === f.val;
      if (f.kind === "is") return row[f.col] === null;
      const cur = row[f.col];
      return typeof cur === "number" && cur < f.val;
    });

  const pick = (row: WatchRow, cols: string) => {
    const out: Record<string, unknown> = {};
    for (const col of cols.split(",").map((c) => c.trim())) {
      out[col] = row[col as keyof WatchRow];
    }
    return out;
  };

  const client = {
    from(table: string) {
      if (table !== "webinar_registrations") throw new Error(`Unexpected table: ${table}`);
      const makeBuilder = (op: "select" | "update", payload?: Record<string, unknown>, selectCols = "*") => {
        const filters: Filter[] = [];
        let returningCols: string | null = op === "select" ? selectCols : null;

        const execute = () => {
          if (op === "select") {
            const found = rows.filter((r) => matches(r, filters));
            return { data: found.map((r) => pick(r, selectCols)), error: null };
          }
          if (failNextUpdate) {
            failNextUpdate = false;
            return { data: null, error: { message: "simulated db error" } };
          }
          const updated: WatchRow[] = [];
          for (const row of rows) {
            if (!matches(row, filters)) continue;
            Object.assign(row, payload!);
            updated.push(row);
          }
          return {
            data: returningCols ? updated.map((r) => pick(r, returningCols!)) : null,
            error: null,
          };
        };

        const builder = {
          eq(col: keyof WatchRow, val: unknown) {
            filters.push({ kind: "eq", col, val });
            return builder;
          },
          is(col: keyof WatchRow, val: null) {
            filters.push({ kind: "is", col, val });
            return builder;
          },
          lt(col: keyof WatchRow, val: number) {
            filters.push({ kind: "lt", col, val });
            return builder;
          },
          select(cols: string) {
            returningCols = cols;
            return builder;
          },
          async maybeSingle() {
            const res = execute();
            const list = Array.isArray(res.data) ? res.data : [];
            return { data: list[0] ?? null, error: res.error };
          },
          then<T1 = unknown, T2 = never>(
            onfulfilled?: ((v: ReturnType<typeof execute>) => T1 | PromiseLike<T1>) | null,
            onrejected?: ((r: unknown) => T2 | PromiseLike<T2>) | null,
          ) {
            return Promise.resolve(execute()).then(onfulfilled, onrejected);
          },
        };
        return builder;
      };

      return {
        select(cols: string) {
          return makeBuilder("select", undefined, cols);
        },
        update(patch: Record<string, unknown>) {
          return makeBuilder("update", patch);
        },
      };
    },
  };

  return {
    db: client as unknown as SupabaseClient,
    rows,
    failNextUpdateOnce() {
      failNextUpdate = true;
    },
  };
}

const VALID_TOKEN = "0123456789abcdef".repeat(4);
const FLAGGED_TOKEN = "fedcba9876543210".repeat(4);
const UNKNOWN_TOKEN = "a".repeat(64);

const PUBLIC_CONFIG: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol',
  dateLabel: "Wednesday, December 16",
  startsAtIso: "2026-12-16T17:00:00Z",
  timeLabel: "12:00 PM Eastern",
  durationMinutes: 90,
  watchPath: "/webinar/watch",
  registrationOpen: true,
  googleTagId: null,
  metaPixelId: null,
};

const MEDIA_CONFIG: WebinarMediaConfig = {
  introVideoUrl: "https://cdn.example.test/intro.mp4",
  mainVideoUrl: "https://cdn.example.test/main.mp4",
  offerAtSeconds: 1800,
  offerUrl: "https://club.example.test/offer",
  offerLabel: "Join the Booker Stock Club for $1",
  allowSeekAhead: false,
};

const hoisted = vi.hoisted(() => ({
  originAllowed: true,
  adminClient: null as SupabaseClient | null,
  cookieToken: undefined as string | undefined,
}));

vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => hoisted.adminClient,
  requestOriginAllowed: () => hoisted.originAllowed,
}));

vi.mock("@/lib/fonts/gainersFonts", () => ({
  gainersHead: { variable: "font-head" },
  gainersBody: { variable: "font-body" },
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === WATCH_COOKIE_NAME && hoisted.cookieToken ? { value: hoisted.cookieToken } : undefined,
  }),
}));

import { GET as tokenRedirectGet } from "@/app/webinar/w/[token]/route";
import { GET as watchStateGet } from "@/app/api/webinar/watch/state/route";
import { POST as watchProgressPost } from "@/app/api/webinar/watch/progress/route";
import { POST as watchOfferClickPost } from "@/app/api/webinar/watch/offer-click/route";
import WebinarWatchPage, { metadata as watchMetadata } from "@/app/webinar/watch/page";
import WebinarWatch from "@/components/webinar/WebinarWatch";

let fake: ReturnType<typeof createFakeWatchSupabase>;
const originalPublicSnapshot = { ...SECOND_PAYCHECK_WEBINAR };
const originalMediaSnapshot = { ...SECOND_PAYCHECK_MEDIA };

beforeEach(() => {
  fake = createFakeWatchSupabase([
    {
      id: "row-1",
      webinar_slug: "second-paycheck",
      first_name: "Alice",
      email: "alice@example.test",
      flagged: false,
      watch_token: VALID_TOKEN,
      first_watched_at: null,
      last_watched_at: null,
      max_position_seconds: 0,
      offer_clicked_at: null,
      updated_at: "2026-12-12T15:00:00.000Z",
    },
    {
      id: "row-flagged",
      webinar_slug: "second-paycheck",
      first_name: "Bot",
      email: "bot@example.test",
      flagged: true,
      watch_token: FLAGGED_TOKEN,
      first_watched_at: null,
      last_watched_at: null,
      max_position_seconds: 0,
      offer_clicked_at: null,
      updated_at: "2026-12-12T15:00:00.000Z",
    },
  ]);
  hoisted.adminClient = fake.db;
  hoisted.originAllowed = true;
  hoisted.cookieToken = undefined;
  defaultProgressRateLimiter.reset();
  defaultWatchIpRateLimiter.reset();
});

afterEach(() => {
  Object.assign(SECOND_PAYCHECK_WEBINAR, originalPublicSnapshot);
  Object.assign(SECOND_PAYCHECK_MEDIA, originalMediaSnapshot);
  vi.useRealTimers();
});

describe("safeHttpsUrl & media payload", () => {
  it("treats non-https or invalid video and offer URLs as null", () => {
    expect(safeHttpsUrl("https://cdn.example.test/video.mp4")).toBe("https://cdn.example.test/video.mp4");
    for (const bad of [
      null,
      undefined,
      "",
      "   ",
      "http://cdn.example.test/video.mp4",
      "javascript:alert(1)",
      "data:text/html,<script>",
      "ftp://files.example.test/v.mp4",
      "/relative/video.mp4",
      "not a url",
    ]) {
      expect(safeHttpsUrl(bad)).toBeNull();
    }

    const payload = buildWatchMediaPayload(
      {
        ...MEDIA_CONFIG,
        introVideoUrl: "http://insecure.example.test/intro.mp4",
        mainVideoUrl: "javascript:alert(1)",
        offerUrl: "http://insecure.example.test/offer",
      },
      { maxPositionSeconds: 45 },
    );
    expect(payload.introVideoUrl).toBeNull();
    expect(payload.mainVideoUrl).toBeNull();
    expect(payload.offerUrl).toBeNull();
    expect(payload.resumeSeconds).toBe(45);
  });
});

describe("seek-ahead helper (clampSeekTarget)", () => {
  it("allows rewind and seeks within 2s tolerance, clamps seeks further ahead, and allows all when allowSeekAhead=true", () => {
    expect(clampSeekTarget(50, 120, false)).toBeNull();
    expect(clampSeekTarget(120, 120, false)).toBeNull();
    expect(clampSeekTarget(122, 120, false)).toBeNull();
    expect(clampSeekTarget(122.1, 120, false)).toBe(120);
    expect(clampSeekTarget(600, 120, false)).toBe(120);
    expect(clampSeekTarget(10, 0, false)).toBe(0);
    expect(clampSeekTarget(600, 120, true)).toBeNull();
  });
});

describe("GET /webinar/w/[token]", () => {
  it("sets httpOnly wb_watch cookie and redirects 303 to /webinar/watch without token in redirect URL", async () => {
    const res = await tokenRedirectGet(
      new NextRequest(`https://chat.robbooker.com/webinar/w/${VALID_TOKEN}`),
      { params: Promise.resolve({ token: VALID_TOKEN }) },
    );
    expect(res.status).toBe(303);
    const location = res.headers.get("location") ?? "";
    expect(location).toBe("https://chat.robbooker.com/webinar/watch");
    expect(location).not.toContain(VALID_TOKEN);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");

    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${WATCH_COOKIE_NAME}=${VALID_TOKEN}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Path=\//i);
    expect(cookie).toContain("Max-Age=5184000");
  });

  it("sets no cookie for an invalid token and redirects to /webinar/watch", async () => {
    for (const bad of ["short", "A".repeat(64), `${VALID_TOKEN}0`, "not-a-valid-token!"]) {
      const res = await tokenRedirectGet(
        new NextRequest(`https://chat.robbooker.com/webinar/w/${encodeURIComponent(bad)}`),
        { params: Promise.resolve({ token: bad }) },
      );
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("https://chat.robbooker.com/webinar/watch");
      expect(res.headers.get("set-cookie")).toBeNull();
    }
  });
});

describe("watch state API", () => {
  it("returns 401 without a cookie, with an unknown token, or with a flagged registration", async () => {
    const noCookie = await watchStateGet(new NextRequest("https://chat.robbooker.com/api/webinar/watch/state"));
    expect(noCookie.status).toBe(401);
    expect(noCookie.headers.get("cache-control")).toBe("no-store");
    expect(await noCookie.json()).toEqual({ ok: false });

    const unknownReq = new NextRequest("https://chat.robbooker.com/api/webinar/watch/state", {
      headers: { cookie: `${WATCH_COOKIE_NAME}=${UNKNOWN_TOKEN}` },
    });
    expect((await watchStateGet(unknownReq)).status).toBe(401);

    const flaggedReq = new NextRequest("https://chat.robbooker.com/api/webinar/watch/state", {
      headers: { cookie: `${WATCH_COOKIE_NAME}=${FLAGGED_TOKEN}` },
    });
    expect((await watchStateGet(flaggedReq)).status).toBe(401);
  });

  it("omits video and offer URLs before the premiere, includes viewerKey, and returns media after", async () => {
    const store = supabaseWebinarWatchStore(fake.db);
    const expectedViewerKey = computeViewerKey("row-1");
    expect(expectedViewerKey).toMatch(/^[0-9a-f]{12}$/);
    expect(VALID_TOKEN).not.toContain(expectedViewerKey);

    const before = await getWatchStateReply(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      media: MEDIA_CONFIG,
      store,
      now: () => new Date("2026-12-16T16:59:00Z"),
    });
    expect(before.status).toBe(200);
    expect(before.body).toEqual({
      ok: true,
      premiered: false,
      viewerKey: expectedViewerKey,
      serverNowIso: "2026-12-16T16:59:00.000Z",
      startsAtIso: "2026-12-16T17:00:00Z",
    });
    const beforeJson = JSON.stringify(before.body);
    expect(beforeJson).not.toContain("cdn.example.test");
    expect(beforeJson).not.toContain("club.example.test");
    expect(beforeJson).not.toContain(VALID_TOKEN);

    fake.rows[0].max_position_seconds = 320;
    const after = await getWatchStateReply(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      media: MEDIA_CONFIG,
      store,
      now: () => new Date("2026-12-16T17:00:00Z"),
    });
    expect(after.status).toBe(200);
    expect(after.body).toEqual({
      ok: true,
      premiered: true,
      viewerKey: expectedViewerKey,
      serverNowIso: "2026-12-16T17:00:00.000Z",
      startsAtIso: "2026-12-16T17:00:00Z",
      introVideoUrl: "https://cdn.example.test/intro.mp4",
      mainVideoUrl: "https://cdn.example.test/main.mp4",
      offerAtSeconds: 1800,
      offerUrl: "https://club.example.test/offer",
      offerLabel: "Join the Booker Stock Club for $1",
      allowSeekAhead: false,
      resumeSeconds: 320,
    });
  });

  it("enforces per-IP 60 req/min rate limit across /api/webinar/watch/* routes", async () => {
    const ip = "198.51.100.42";
    for (let i = 0; i < 60; i++) {
      const res = await watchStateGet(
        new NextRequest("https://chat.robbooker.com/api/webinar/watch/state", {
          headers: { "x-forwarded-for": ip, cookie: `${WATCH_COOKIE_NAME}=${VALID_TOKEN}` },
        }),
      );
      expect(res.status).toBe(200);
    }

    const limitedState = await watchStateGet(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/state", {
        headers: { "x-forwarded-for": ip, cookie: `${WATCH_COOKIE_NAME}=${VALID_TOKEN}` },
      }),
    );
    expect(limitedState.status).toBe(429);
    expect(limitedState.headers.get("cache-control")).toBe("no-store");

    const limitedProgress = await watchProgressPost(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/progress", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": ip,
          cookie: `${WATCH_COOKIE_NAME}=${VALID_TOKEN}`,
        },
        body: JSON.stringify({ position: 10 }),
      }),
    );
    expect(limitedProgress.status).toBe(429);

    const limitedOffer = await watchOfferClickPost(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/offer-click", {
        method: "POST",
        headers: { "x-forwarded-for": ip, cookie: `${WATCH_COOKIE_NAME}=${VALID_TOKEN}` },
      }),
    );
    expect(limitedOffer.status).toBe(429);
  });
});

describe("watch progress & offer-click APIs", () => {
  it("refuses progress with 409 before the premiere, clamps, conditionally raises max, sets first_watched_at once, supports final:true at 2s, and does not consume limiter on failed writes", async () => {
    const store = supabaseWebinarWatchStore(fake.db);
    let nowMs = Date.parse("2026-12-16T16:00:00Z");
    const limiter = createProgressRateLimiter({ now: () => nowMs });

    const pre = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 60 },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(pre.status).toBe(409);

    // Move past premiere.
    nowMs = Date.parse("2026-12-16T17:05:00Z");

    const badPos = await postWatchProgressReply(
      VALID_TOKEN,
      { position: Number.NaN },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(badPos.status).toBe(400);

    // Failed write returns 503 and does NOT consume the 10-second limiter.
    fake.failNextUpdateOnce();
    const failed = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 120 },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(failed.status).toBe(503);

    // Immediate retry succeeds (proving the failed write did not consume the limiter).
    const first = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 120.8 },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(first).toEqual({ status: 200, body: { ok: true, maxPositionSeconds: 120 } });
    const firstWatchedAt = fake.rows[0].first_watched_at;
    expect(firstWatchedAt).toBe("2026-12-16T17:05:00.000Z");
    expect(fake.rows[0].max_position_seconds).toBe(120);

    // Within 1s: even final:true is skipped.
    nowMs += 1_000;
    const tooSoonFinal = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 150, final: true },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(tooSoonFinal).toEqual({ status: 200, body: { ok: true, skipped: true } });
    expect(fake.rows[0].max_position_seconds).toBe(120);

    // At 2s: regular write is still skipped, but final:true goes through!
    nowMs += 1_000;
    const regularTooSoon = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 150 },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(regularTooSoon).toEqual({ status: 200, body: { ok: true, skipped: true } });

    const finalSave = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 185, final: true },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(finalSave).toEqual({ status: 200, body: { ok: true, maxPositionSeconds: 185 } });
    expect(fake.rows[0].max_position_seconds).toBe(185);
    expect(fake.rows[0].first_watched_at).toBe(firstWatchedAt);

    // After 10s with lower position (-10 clamps to 0): max_position_seconds stays 185, first_watched_at unchanged.
    nowMs += 10_000;
    const lower = await postWatchProgressReply(
      VALID_TOKEN,
      { position: -10 },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(lower).toEqual({ status: 200, body: { ok: true, maxPositionSeconds: 185 } });
    expect(fake.rows[0].max_position_seconds).toBe(185);
    expect(fake.rows[0].first_watched_at).toBe(firstWatchedAt);
    expect(fake.rows[0].last_watched_at).toBe(new Date(nowMs).toISOString());

    // After 10s with position > 43200: clamps to 43200.
    nowMs += 11_000;
    const high = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 99999 },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(high).toEqual({ status: 200, body: { ok: true, maxPositionSeconds: 43200 } });
    expect(fake.rows[0].max_position_seconds).toBe(43200);
    expect(fake.rows[0].first_watched_at).toBe(firstWatchedAt);
  });

  it("enforces cookie auth and origin check on POST /api/webinar/watch/progress and offer-click", async () => {
    hoisted.originAllowed = false;
    const blockedProgress = await watchProgressPost(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/progress", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `${WATCH_COOKIE_NAME}=${VALID_TOKEN}` },
        body: JSON.stringify({ position: 50 }),
      }),
    );
    expect(blockedProgress.status).toBe(403);

    const blockedOffer = await watchOfferClickPost(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/offer-click", {
        method: "POST",
        headers: { cookie: `${WATCH_COOKIE_NAME}=${VALID_TOKEN}` },
      }),
    );
    expect(blockedOffer.status).toBe(403);

    hoisted.originAllowed = true;
    const noCookieOffer = await watchOfferClickPost(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/offer-click", { method: "POST" }),
    );
    expect(noCookieOffer.status).toBe(401);
  });

  it("refuses offer-click before premiere (409) and records offer_clicked_at once after premiere", async () => {
    const store = supabaseWebinarWatchStore(fake.db);
    const pre = await postWatchOfferClickReply(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      store,
      now: () => new Date("2026-12-16T16:59:59Z"),
    });
    expect(pre.status).toBe(409);
    expect(fake.rows[0].offer_clicked_at).toBeNull();

    const first = await postWatchOfferClickReply(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      store,
      now: () => new Date("2026-12-16T17:35:00Z"),
    });
    expect(first).toEqual({ status: 200, body: { ok: true } });
    expect(fake.rows[0].offer_clicked_at).toBe("2026-12-16T17:35:00.000Z");

    const second = await postWatchOfferClickReply(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      store,
      now: () => new Date("2026-12-16T17:40:00Z"),
    });
    expect(second).toEqual({ status: 200, body: { ok: true } });
    expect(fake.rows[0].offer_clicked_at).toBe("2026-12-16T17:35:00.000Z");
  });
});

describe("WebinarWatchPage render", () => {
  it("renders the no-access view when there is no cookie and sets noindex + no-referrer metadata", async () => {
    hoisted.cookieToken = undefined;
    const html = renderToStaticMarkup(await WebinarWatchPage());
    expect(html).toContain("Open your briefing from your email");
    expect(html).toContain("Register for free");
    expect(html).toContain('href="/webinar"');
    expect(html).toContain(WEBINAR_RISK_DISCLOSURE);
    expect(watchMetadata.robots).toEqual({ index: false, follow: false });
    expect(watchMetadata.referrer).toBe("no-referrer");
  });

  it("before the premiere renders the waiting room and leaks NO video or offer URLs even when configured", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
    Object.assign(SECOND_PAYCHECK_WEBINAR, PUBLIC_CONFIG);
    Object.assign(SECOND_PAYCHECK_MEDIA, MEDIA_CONFIG);
    hoisted.cookieToken = VALID_TOKEN;

    const html = renderToStaticMarkup(await WebinarWatchPage());
    expect(html).toContain("Alice");
    expect(html).toContain("This page opens the briefing automatically when the countdown ends.");
    expect(html).toContain("Add it to your calendar");
    expect(html).toContain(WEBINAR_RISK_DISCLOSURE);
    expect(html).not.toContain("cdn.example.test");
    expect(html).not.toContain("club.example.test");
    expect(html).not.toContain(VALID_TOKEN);
  });

  it("after the premiere renders preparation notice when mainVideoUrl is null and Start/Continue when ready", async () => {
    const store = supabaseWebinarWatchStore(fake.db);
    const notReadyData = await resolveWatchPageData(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      media: { ...MEDIA_CONFIG, mainVideoUrl: null },
      store,
      now: () => new Date("2026-12-16T17:05:00Z"),
    });
    const notReadyHtml = renderToStaticMarkup(createElement(WebinarWatch, { initialData: notReadyData }));
    expect(notReadyHtml).toContain("The briefing is being prepared. Please check back shortly.");
    expect(notReadyHtml).not.toContain("<video");

    const readyData = await resolveWatchPageData(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      media: MEDIA_CONFIG,
      store,
      now: () => new Date("2026-12-16T17:05:00Z"),
    });
    const readyHtml = renderToStaticMarkup(createElement(WebinarWatch, { initialData: readyData }));
    expect(readyHtml).toContain("Start the briefing");
    expect((readyHtml.match(/<video\b/g) ?? []).length).toBe(1);

    fake.rows[0].max_position_seconds = 1850;
    const resumeData = await resolveWatchPageData(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      media: MEDIA_CONFIG,
      store,
      now: () => new Date("2026-12-16T17:35:00Z"),
    });
    const resumeHtml = renderToStaticMarkup(createElement(WebinarWatch, { initialData: resumeData }));
    expect(resumeHtml).toContain("Continue where you left off");
    expect(resumeHtml).toContain("Start from the beginning");
    expect(resumeHtml).toContain("Join the Booker Stock Club for $1");
  });
});
