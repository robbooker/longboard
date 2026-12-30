import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  adminClient: null as SupabaseClient | null,
  cookieToken: undefined as string | undefined,
}));

vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => hoisted.adminClient,
  requestOriginAllowed: () => true,
}));

vi.mock("@/lib/fonts/gainersFonts", () => ({
  gainersHead: { variable: "font-head" },
  gainersBody: { variable: "font-body" },
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "wb_watch" && hoisted.cookieToken ? { value: hoisted.cookieToken } : undefined),
  }),
}));

import { POST as registerPost } from "@/app/api/webinar/register/route";
import { GET as watchStateGet } from "@/app/api/webinar/watch/state/route";
import WebinarPage from "@/app/webinar/page";
import WebinarWatchPage from "@/app/webinar/watch/page";
import WebinarLanding from "@/components/webinar/WebinarLanding";
import { WEBINAR_FOLLOWUPS } from "@/lib/webinar/followups";
import { createWebinarRateLimiter } from "@/lib/signupRateLimit";
import {
  registerForWebinar,
  type SavedRegistration,
  type WebinarRegistrationStore,
} from "@/lib/webinar/register";
import { getWebinarReminderWindows } from "@/lib/webinar/reminders";
import {
  BRIEFING_ENDED_MESSAGE,
  SECOND_PAYCHECK_WEBINAR,
  briefingLabel,
  hasBriefingClosed,
  hasOfferEnded,
  type WebinarConfig,
} from "@/lib/webinar/secondPaycheck";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";
import {
  getWatchStateReply,
  resolveWatchPageData,
  type WatchRegistrationRecord,
  type WebinarWatchStore,
} from "@/lib/webinar/watch";

const CLOSE_ISO = "2027-01-03T05:00:00Z";
const JUST_BEFORE = new Date("2027-01-03T04:59:59.999Z");
const AT_CLOSE = new Date(CLOSE_ISO);
const AFTER_CLOSE = new Date("2027-01-10T12:00:00Z");
const ON_DEMAND = new Date("2026-12-28T15:00:00Z");
const VALID_TOKEN = "a".repeat(64);

const SECRET_MEDIA = {
  introVideoUrl: "https://secret-cdn.example.test/intro-private.mp4",
  mainVideoUrl: "https://secret-cdn.example.test/main-private.mp4",
  mainVideoVerticalUrl: "https://secret-cdn.example.test/main-vertical-private.mp4",
  offerUrl: "https://secret-offer.example.test/club-deal",
  offerAtSeconds: 1234,
  offerAtSecondsVertical: 1111,
};

const originalMedia = { ...SECOND_PAYCHECK_MEDIA };
const originalWebinar = { ...SECOND_PAYCHECK_WEBINAR };

// The Second Paycheck briefing itself stays up (Liz, 12-30). Closing one is still supported, so these
// tests give it a close time.
beforeEach(() => {
  Object.assign(SECOND_PAYCHECK_WEBINAR, { closesAtIso: CLOSE_ISO });
});

afterEach(() => {
  Object.assign(SECOND_PAYCHECK_WEBINAR, originalWebinar);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.assign(SECOND_PAYCHECK_MEDIA, originalMedia);
  hoisted.adminClient = null;
  hoisted.cookieToken = undefined;
});

function decode(html: string): string {
  return html
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/** A Supabase client that fails the test if anything touches the database. */
function untouchableDb(): SupabaseClient {
  return {
    from() {
      throw new Error("database must not be touched after the briefing closes");
    },
  } as unknown as SupabaseClient;
}

function recordingWatchStore(record: WatchRegistrationRecord | null) {
  const calls: string[] = [];
  const store: WebinarWatchStore = {
    async findByToken(_slug, token) {
      calls.push(token);
      return record;
    },
    async recordProgress() {},
    async recordOfferClick() {},
  };
  return { store, calls };
}

const VIEWER: WatchRegistrationRecord = {
  id: "reg-1",
  webinarSlug: "second-paycheck",
  firstName: "Avery",
  flagged: false,
  firstWatchedAt: null,
  lastWatchedAt: null,
  maxPositionSeconds: 3000,
  offerClickedAt: "2026-12-18T18:20:00Z",
};

describe("hasBriefingClosed", () => {
  it("the Second Paycheck briefing stays up; only its $1 price ends, the second the yearly prices start", () => {
    expect(originalWebinar.closesAtIso).toBeNull();
    expect(hasBriefingClosed(new Date("2030-01-01T00:00:00Z"), originalWebinar)).toBe(false);
    expect(originalWebinar.offerEndsAtIso).toBe("2027-01-01T06:00:00Z");
    // 11:59 PM Central on Thursday December 31, then midnight.
    expect([hasOfferEnded(new Date("2027-01-01T05:59:59.999Z")), hasOfferEnded(new Date("2027-01-01T06:00:00Z")), hasOfferEnded(AFTER_CLOSE)]).toEqual([false, true, true]);
    expect([hasOfferEnded(AFTER_CLOSE, {}), hasOfferEnded(AFTER_CLOSE, { offerEndsAtIso: "not a date" })]).toEqual([false, false]);
  });

  it("closes a briefing at its close time, not a moment before", () => {
    expect(hasBriefingClosed(JUST_BEFORE)).toBe(false);
    expect(hasBriefingClosed(AT_CLOSE)).toBe(true);
    expect(hasBriefingClosed(AFTER_CLOSE)).toBe(true);
    expect(hasBriefingClosed(new Date("2026-12-18T17:00:00Z"))).toBe(false);
  });

  it("never closes a webinar without a valid close time", () => {
    expect(hasBriefingClosed(AFTER_CLOSE, {})).toBe(false);
    expect(hasBriefingClosed(AFTER_CLOSE, { closesAtIso: null })).toBe(false);
    expect(hasBriefingClosed(AFTER_CLOSE, { closesAtIso: "not a date" })).toBe(false);
    expect(hasBriefingClosed(AFTER_CLOSE, { closesAtIso: "2027-01-10T12:00:00Z" })).toBe(true);
  });

  it("leaves every reminder and follow-up send time before the $1 price ends", () => {
    const closeMs = Date.parse(SECOND_PAYCHECK_WEBINAR.offerEndsAtIso!);
    const reminderWindows = getWebinarReminderWindows(SECOND_PAYCHECK_WEBINAR);
    expect(reminderWindows.length).toBeGreaterThan(0);
    for (const window of reminderWindows) expect(window.closesAtMs).toBeLessThan(closeMs);
    expect(WEBINAR_FOLLOWUPS.length).toBeGreaterThan(0);
    for (const followup of WEBINAR_FOLLOWUPS) expect(Date.parse(followup.sendAtIso)).toBeLessThan(closeMs);
  });
});

describe("sign-ups around the close", () => {
  function fakeStore() {
    const upserts: string[] = [];
    const store: WebinarRegistrationStore = {
      async upsertRegistration(input) {
        upserts.push(input.email);
        const saved: SavedRegistration = {
          id: "reg-1",
          watchToken: VALID_TOKEN,
          confirmationSentAt: null,
          flagged: false,
        };
        return saved;
      },
      async countConfirmationsSentSince() {
        return 0;
      },
      async claimConfirmationSend() {
        return true;
      },
      async releaseConfirmationClaim() {},
    };
    return { store, upserts };
  }

  it("still signs people up (on demand) just before the close", async () => {
    const { store, upserts } = fakeStore();
    const sent: string[] = [];
    const reply = await registerForWebinar({ firstName: "Early", email: "early@example.test" }, "198.51.100.1", {
      store,
      rateLimiter: createWebinarRateLimiter(),
      mailer: async (mail) => {
        sent.push(mail.text);
        return { ok: true };
      },
      now: () => JUST_BEFORE,
    });
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ ok: true, onDemand: true });
    expect(upserts).toEqual(["early@example.test"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Your briefing is ready to watch now.");
  });

  it("refuses sign-ups from the close on: 410, nothing stored, no email", async () => {
    for (const now of [AT_CLOSE, AFTER_CLOSE]) {
      const { store, upserts } = fakeStore();
      let mailed = 0;
      const reply = await registerForWebinar({ firstName: "Late", email: "late@example.test" }, "198.51.100.2", {
        store,
        rateLimiter: createWebinarRateLimiter(),
        mailer: async () => {
          mailed += 1;
          return { ok: true };
        },
        now: () => now,
      });
      expect(reply).toEqual({
        status: 410,
        body: { ok: false, error: "briefing_ended", message: BRIEFING_ENDED_MESSAGE },
      });
      expect(upserts).toHaveLength(0);
      expect(mailed).toBe(0);
    }
  });

  it("does not close a webinar config that has no close time", async () => {
    const config: WebinarConfig = { ...SECOND_PAYCHECK_WEBINAR, closesAtIso: undefined };
    const { store } = fakeStore();
    const reply = await registerForWebinar({ firstName: "Open", email: "open@example.test" }, "198.51.100.3", {
      config,
      store,
      rateLimiter: createWebinarRateLimiter(),
      mailer: async () => ({ ok: true }),
      now: () => AFTER_CLOSE,
    });
    expect(reply.status).toBe(200);
  });

  it("the register API answers 410 JSON after the close without touching the database or sending mail", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AFTER_CLOSE);
    hoisted.adminClient = untouchableDb();
    vi.stubGlobal("fetch", async () => {
      throw new Error("no network calls (no email) after the briefing closes");
    });

    const res = await registerPost(
      new NextRequest("https://chat.robbooker.com/api/webinar/register", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10" },
        body: JSON.stringify({ firstName: "Late", email: "late@example.test" }),
      }),
    );
    expect(res.status).toBe(410);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await res.json()).toEqual({ ok: false, error: "briefing_ended", message: BRIEFING_ENDED_MESSAGE });
  });
});

describe("watch links around the close", () => {
  it("plays the video for a registrant before the close", async () => {
    Object.assign(SECOND_PAYCHECK_MEDIA, SECRET_MEDIA);
    const { store } = recordingWatchStore(VIEWER);
    const data = await resolveWatchPageData(VALID_TOKEN, { store, now: () => JUST_BEFORE });
    expect(data).toMatchObject({ access: true, premiered: true, mainVideoUrl: SECRET_MEDIA.mainVideoUrl });
  });

  it("shows the ended state to everyone from the close on, even people who reached the offer", async () => {
    Object.assign(SECOND_PAYCHECK_MEDIA, SECRET_MEDIA);
    for (const token of [VALID_TOKEN, undefined, "not-a-token"]) {
      const { store, calls } = recordingWatchStore(VIEWER);
      const data = await resolveWatchPageData(token, { store, now: () => AT_CLOSE });
      expect(data).toEqual({ access: false, ended: true });
      expect(calls).toHaveLength(0);
      expect(JSON.stringify(data)).not.toContain("secret-");
    }
  });

  it("the watch state API answers 410 with no media after the close, and still plays before it", async () => {
    Object.assign(SECOND_PAYCHECK_MEDIA, SECRET_MEDIA);
    const { store } = recordingWatchStore(VIEWER);
    const before = await getWatchStateReply(VALID_TOKEN, { store, now: () => ON_DEMAND });
    expect(before.status).toBe(200);
    expect(JSON.stringify(before.body)).toContain(SECRET_MEDIA.mainVideoUrl);

    const after = await getWatchStateReply(VALID_TOKEN, { store, now: () => AFTER_CLOSE });
    expect(after).toEqual({ status: 410, body: { ok: false, error: "briefing_ended" } });

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AFTER_CLOSE);
    hoisted.adminClient = untouchableDb();
    hoisted.cookieToken = VALID_TOKEN;
    const res = await watchStateGet(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/state", {
        headers: { cookie: `wb_watch=${VALID_TOKEN}`, "x-forwarded-for": "203.0.113.11" },
      }),
    );
    expect(res.status).toBe(410);
    const text = await res.text();
    expect(text).not.toContain("secret-");
    expect(JSON.parse(text)).toEqual({ ok: false, error: "briefing_ended" });
  });

  it("the watch page renders the ended state with no video URL after the close", async () => {
    Object.assign(SECOND_PAYCHECK_MEDIA, SECRET_MEDIA);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AFTER_CLOSE);
    hoisted.adminClient = untouchableDb();
    hoisted.cookieToken = VALID_TOKEN;

    const raw = renderToStaticMarkup(await WebinarWatchPage());
    const html = decode(raw);
    expect(html).toContain("This briefing has ended");
    expect(html).toContain(BRIEFING_ENDED_MESSAGE);
    expect(raw).not.toContain("secret-");
    expect(raw).not.toContain(".mp4");
    expect(raw).not.toContain("<video");
    expect(html).not.toContain("Open your briefing from your email");
  });
});

describe("landing page around the close", () => {
  beforeEach(() => {
    Object.assign(SECOND_PAYCHECK_MEDIA, SECRET_MEDIA);
  });

  it("shows the sign-up form just before the close", () => {
    const html = decode(renderToStaticMarkup(createElement(WebinarLanding, { now: JUST_BEFORE })));
    expect(html).toContain('name="wb_hp"');
    expect(html).toContain("Get instant access →");
    expect(html).not.toContain("This briefing has ended");
  });

  it("before the premiere: the premiere date and seat wording", () => {
    const html = decode(renderToStaticMarkup(createElement(WebinarLanding, { now: new Date("2026-12-18T16:59:00Z") })));
    expect(html).toContain("LIMITED-TIME BRIEFING • PREMIERES FRIDAY, DECEMBER 18");
    expect(html).toContain("Reserve my seat for Friday →");
    expect(html).toContain("Save my free seat for Friday →");
    expect(html).toContain("Free · Friday, December 18 · 12:00 PM Eastern");
    expect(html).toContain("Join me this Friday, December 18, and see how");
    expect(html).not.toContain("Watch now");
  });

  it("from the premiere on: Watch now, no dates, no seat, no calendar (Liz, 12-16)", () => {
    for (const now of [new Date("2026-12-18T17:00:00Z"), new Date("2026-12-29T12:00:00Z")]) {
      const html = decode(renderToStaticMarkup(createElement(WebinarLanding, { now })));
      expect(html).toContain("LIMITED-TIME BRIEFING • WATCH NOW");
      expect(html).toContain("Free · Watch now");
      expect(html).not.toContain("January 2");
      expect(html).not.toContain("Available:");
      expect(html).not.toContain("Available through");
      expect(html).toContain("Watch it now, and see how the Second Paycheck Protocol works");
      expect(html).toContain("Get instant access →");
      expect(html).toContain("Watch it free");
      expect(html).not.toContain("PREMIERES");
      expect(html).not.toContain("for Friday");
      expect(html).not.toContain("December 18");
      expect(html).not.toContain("Reserve");
      expect(html).not.toMatch(/On Friday|Show up on Friday/);
      expect(html).toContain("In this briefing, I’m going to show you");
      expect(html).toContain("Watch this if:");
    }
  });

  it("from the end of the $1 price on, nothing says limited time: the page, the watch page and the confirmation email (Liz, 12-30)", async () => {
    const { buildWebinarConfirmationEmail } = await import("@/lib/webinar/register");
    const said = (now: Date) => {
      const { html } = buildWebinarConfirmationEmail("Alex", originalWebinar, "a".repeat(64), () => "https://chat.example.test", now);
      return [decode(renderToStaticMarkup(createElement(WebinarLanding, { now, config: originalWebinar }))), html, briefingLabel(now, originalWebinar)];
    };
    for (const text of said(new Date("2027-01-01T05:59:59Z"))) expect(text).toMatch(/limited[- ]time/i);
    for (const now of [new Date("2027-01-01T06:00:00Z"), AFTER_CLOSE]) {
      for (const text of said(now)) {
        expect(text).toMatch(/free briefing/i);
        expect(text).not.toMatch(/limited[- ]time/i);
      }
    }
  });

  it("shows only the calm ended line from the close on: no form, no countdown, no scarcity text", () => {
    for (const now of [AT_CLOSE, AFTER_CLOSE]) {
      const raw = renderToStaticMarkup(createElement(WebinarLanding, { now }));
      const html = decode(raw);
      expect(html).toContain("This briefing has ended");
      expect(html).toContain(BRIEFING_ENDED_MESSAGE);
      expect((raw.match(/<h1\b/g) ?? []).length).toBe(1);
      expect(raw).not.toContain("<form");
      expect(raw).not.toContain('name="wb_hp"');
      expect(raw).not.toContain('name="email"');
      expect(html).not.toContain("Reserve my seat");
      expect(html).not.toContain("Save my");
      expect(html).not.toContain("limited time");
      expect(html).not.toContain("LIMITED-TIME");
      expect(raw).not.toContain("secret-");
      expect(raw).not.toContain("—");
    }
  });

  it("the /webinar page switches by itself once the clock passes the close", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(JUST_BEFORE);
    expect(renderToStaticMarkup(createElement(WebinarPage))).toContain('name="wb_hp"');
    vi.setSystemTime(AFTER_CLOSE);
    const html = decode(renderToStaticMarkup(createElement(WebinarPage)));
    expect(html).toContain(BRIEFING_ENDED_MESSAGE);
    expect(html).not.toContain('name="wb_hp"');
  });
});

describe("confirmation email and replies after the premiere (Liz, 12-16)", () => {
  it("someone signing up after the premiere: no seat, no date or time, no add-to-calendar, no close date", async () => {
    const { buildWebinarConfirmationEmail } = await import("@/lib/webinar/register");
    const mail = buildWebinarConfirmationEmail("Alex", SECOND_PAYCHECK_WEBINAR, "a".repeat(64), () => "https://chat.example.test", new Date("2026-12-20T12:00:00Z"));
    for (const body of [mail.text, mail.html]) {
      expect(body).toContain("Thanks for signing up for");
      expect(body).toContain("Your briefing is ready to watch now.");
      expect(body).not.toContain("January 2");
      expect(body).not.toContain("seat");
      expect(body).not.toContain("December 18");
      expect(body).not.toContain("12:00 PM Eastern");
      expect(body).not.toMatch(/calendar/i);
    }
    const before = buildWebinarConfirmationEmail("Alex", SECOND_PAYCHECK_WEBINAR, "a".repeat(64), () => "https://chat.example.test", new Date("2026-12-16T12:00:00Z"));
    expect(before.text).toContain("Your seat is reserved for");
    expect(before.text).toContain("Date: Friday, December 18");
  });

  it("MEMBERS_REPLY_TO is used only when it is one plain address", async () => {
    const { memberReplyTo } = await import("@/lib/mail/replyTo");
    vi.stubEnv("MEMBERS_REPLY_TO", "");
    expect(memberReplyTo()).toBe("support@robbooker.com");
    vi.stubEnv("MEMBERS_REPLY_TO", " help@example.test ");
    expect(memberReplyTo()).toBe("help@example.test");
    for (const bad of ["a@b.c, d@e.f", "Rob <a@b.c>", "not-an-email"]) {
      vi.stubEnv("MEMBERS_REPLY_TO", bad);
      expect(memberReplyTo()).toBe("support@robbooker.com");
    }
    vi.unstubAllEnvs();
  });
});
