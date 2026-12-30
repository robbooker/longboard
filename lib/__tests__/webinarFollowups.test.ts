import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthResult } from "@/lib/auth";
import { resendMailer, type Mail } from "@/lib/members/welcome";
import { hasReachedOffer, offerThresholdSeconds, type AdminRegistrantRow, type WebinarRegistrationRow } from "@/lib/webinar/adminStats";
import { loadWebinarEmailMetrics, summarizeWebinarEmails, type WebinarEmailMetrics } from "@/lib/webinar/emailMetrics";
import {
  FOLLOWUP_REFRESH_MS,
  FOLLOWUP_SEND_WINDOW_MS,
  buildWebinarFollowupEmail,
  followupBlockReason,
  followupNeedsOfferTime,
  getFollowupState,
  isDraftFollowup,
  isValidFollowupKey,
  isWebinarFollowupsEnabled,
  followupEasternDay,
  FOLLOWUP_WATCHING_SKIP_MS,
  FOLLOWUP_TRIGGER_DELAY_MS,
  FOLLOWUP_TRIGGER_VALID_MS,
  decideFollowup,
  isFollowupQuietHours,
  triggerDueAtMs,
  lastWatchActivityMs,
  personAtFollowupLimit,
  runWebinarFollowups,
  skippedForWatching,
  sentFollowupCount,
  toReceivedMap,
  supabaseWebinarFollowupStore,
  type FollowupPerson,
  type RunWebinarFollowupsDeps,
  type WebinarFollowupStore,
} from "@/lib/webinar/followupEngine";
import {
  FOLLOWUP_CLICKED_OFFER_EXTRA,
  FOLLOWUP_MAX_PER_DAY,
  FOLLOWUP_QUIET_END_HOUR_ET,
  FOLLOWUP_QUIET_START_HOUR_ET,
  FOLLOWUP_TRIGGER_DELAY_MINUTES,
  WEBINAR_FOLLOWUPS,
  WEBINAR_FOLLOWUP_MAX_PER_PERSON,
  type WebinarFollowupDefinition,
} from "@/lib/webinar/followups";
import { buildWebinarConfirmationEmail } from "@/lib/webinar/register";
import { WEBINAR_REMINDER_KEYS, buildWebinarReminderEmail } from "@/lib/webinar/reminders";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";
import {
  WEBINAR_SEGMENTS,
  countSegments,
  segmentForRegistration,
  skipReasonForRegistration,
  wasMemberBeforeStart,
} from "@/lib/webinar/segments";
import {
  buildWebinarUnsubscribeOneClickUrl,
  buildWebinarUnsubscribeUrl,
  supabaseWebinarUnsubscribeStore,
  unsubscribeFromWebinarFollowups,
  verifyWebinarUnsubscribeToken,
  webinarUnsubscribeToken,
} from "@/lib/webinar/unsubscribe";
import { createFollowupFakeDb } from "./webinarFollowupsFakeDb";

const hoisted = vi.hoisted(() => ({
  db: null as unknown,
  authResult: { ok: false, status: 401, error: "unauthenticated" } as AuthResult,
  offerAt: undefined as number | undefined,
}));

vi.mock("@/lib/webinar/secondPaycheckMedia", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/webinar/secondPaycheckMedia")>();
  return {
    ...actual,
    SECOND_PAYCHECK_MEDIA: {
      ...actual.SECOND_PAYCHECK_MEDIA,
      get offerAtSeconds() {
        // Independent of the real setting: unset in a test means "the offer time is not set".
        return hoisted.offerAt ?? null;
      },
    },
  };
});
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => hoisted.db }));
vi.mock("@/lib/auth", () => ({ requireAdmin: async () => hoisted.authResult }));

import { GET as GET_CRON } from "@/app/api/cron/webinar-followups/route";
import { GET as GET_PREVIEW } from "@/app/api/admin/webinar/followups/preview/route";
import { GET as GET_ADMIN } from "@/app/api/admin/webinar-registrations/route";
import { GET as GET_UNSUB, POST as POST_UNSUB } from "@/app/api/webinar/unsubscribe/route";
import WebinarRegistrationsAdmin from "@/app/admin/webinar-registrations/WebinarRegistrationsAdmin";

const START = "2026-12-18T17:00:00Z";
const START_MS = Date.parse(START);
const HOUR = 60 * 60 * 1000;
const OFFER_AT = 3000;
const OFFER_URL = "https://buy.example.test/club";
const SECRET = "synthetic-service-role-key-never-a-production-secret";
const SITE = () => "https://chat.example.test";
const CONFIG = { slug: "second-paycheck", title: 'The "Second Paycheck" Protocol', startsAtIso: START };
const ADMIN = { ok: true, user: { id: "admin-1", email: "admin@example.test", role: "admin" } } as AuthResult;

let seq = 1;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tokenFor = (seed: string) => createHash("sha256").update(`fu:${seed}`).digest("hex");

function person(overrides: Partial<FollowupPerson> = {}): FollowupPerson {
  const n = seq++;
  return {
    id: uuid(n),
    first_name: `Person${n}`,
    email: `person${n}@example.test`,
    watch_token: tokenFor(String(n)),
    flagged: false,
    created_at: "2026-12-10T12:00:00Z",
    first_watched_at: null,
    last_watched_at: null,
    max_position_seconds: 0,
    offer_clicked_at: null,
    unsubscribed_at: null,
    ...overrides,
  };
}

const watched = { first_watched_at: "2026-12-18T17:01:00Z", max_position_seconds: 600 };
const reached = { first_watched_at: "2026-12-18T17:01:00Z", max_position_seconds: OFFER_AT };
const clicked = { ...reached, offer_clicked_at: "2026-12-18T17:52:00Z" };

function def(overrides: Partial<WebinarFollowupDefinition> = {}): WebinarFollowupDefinition {
  return {
    key: "test_email",
    label: "Test email",
    segments: ["no_show"],
    sendAtIso: "2026-12-18T23:00:00Z",
    subject: "Your replay",
    preview: "Inbox preview",
    greeting: "Hi {firstName},",
    body: ["The **replay** is ready, {firstName}."],
    buttonLabel: "Watch the replay",
    buttonTarget: "briefing",
    afterButton: ["See you soon."],
    signOff: "Rob",
    ...overrides,
  };
}

/** In-memory store with the same claim rule as the table's primary key. */
function memoryStore(people: FollowupPerson[], purchases: Record<string, string[]> = {}) {
  const sends = new Map<string, { status: "sent" | "failed"; error: string | null; sentAt?: string }>();
  const counters = { loads: 0, claims: 0 };
  const store: WebinarFollowupStore = {
    async loadPeople() {
      counters.loads += 1;
      return people.map((p) => ({ ...p }));
    },
    async loadPurchases() {
      return new Map(Object.entries(purchases).map(([k, v]) => [k.toLowerCase(), [...v]]));
    },
    async loadReceived(ids) {
      const wanted = new Set(ids);
      return [...sends.entries()]
        .map(([k, row]) => ({ registrationId: k.split("|")[0], emailKey: k.split("|")[1], status: row.status, sentAt: row.sentAt ?? null }))
        .filter((row) => wanted.has(row.registrationId));
    },
    async claimSend(id, key, sentAtIso) {
      counters.claims += 1;
      const k = `${id}|${key}`;
      if (sends.has(k)) return false;
      sends.set(k, { status: "sent", error: null, sentAt: sentAtIso });
      return true;
    },
    async markSendFailed(id, key, error) {
      const row = sends.get(`${id}|${key}`);
      if (row) Object.assign(row, { status: "failed", error });
    },
  };
  return { store, sends, counters, people, purchases };
}

function fakeMailer(respond: (mail: Mail, index: number) => { ok: boolean; error?: string } = () => ({ ok: true })) {
  const outbox: Mail[] = [];
  const mailer = async (mail: Mail) => {
    outbox.push(mail);
    return respond(mail, outbox.length - 1);
  };
  return { mailer, outbox };
}

function runAt(now: Date | (() => Date), deps: Partial<RunWebinarFollowupsDeps> & { store: WebinarFollowupStore }) {
  return runWebinarFollowups({
    config: CONFIG,
    offerAtSeconds: OFFER_AT,
    offerUrl: OFFER_URL,
    siteUrl: SITE,
    unsubscribeSecret: SECRET,
    sleep: async () => {},
    now: typeof now === "function" ? now : () => now,
    ...deps,
  });
}

const ctx = (purchases: Record<string, string[]> = {}, threshold: number | null = OFFER_AT) => ({
  startsAtIso: START,
  offerThreshold: threshold,
  purchases: new Map(Object.entries(purchases)),
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  hoisted.db = null;
  hoisted.offerAt = undefined;
  hoisted.authResult = { ok: false, status: 401, error: "unauthenticated" };
});

describe("segments (copied from the Kit branch, without Kit)", () => {
  const reg = (o: Partial<WebinarRegistrationRow> = {}) => person(o as Partial<FollowupPerson>);

  it("puts each registrant in exactly one segment", () => {
    expect(segmentForRegistration(reg(), ctx())).toBe("no_show");
    expect(segmentForRegistration(reg(watched), ctx())).toBe("left_early");
    expect(segmentForRegistration(reg(reached), ctx())).toBe("reached_offer");
    expect(segmentForRegistration(reg({ ...reached, max_position_seconds: OFFER_AT - 1 }), ctx())).toBe("left_early");
    expect(segmentForRegistration(reg(clicked), ctx())).toBe("clicked_offer");
    expect(segmentForRegistration(reg({ email: "buyer@example.test" }), ctx({ "buyer@example.test": ["2026-12-18T18:00:00Z"] }))).toBe("bought");
  });

  it("follows the precedence bought > clicked > reached > left early > no-show", () => {
    expect(WEBINAR_SEGMENTS).toEqual(["bought", "clicked_offer", "reached_offer", "left_early", "no_show"]);
    const p = { "b@example.test": ["2026-12-18T18:00:00Z"] };
    expect(segmentForRegistration(reg({ ...clicked, email: "b@example.test" }), ctx(p))).toBe("bought");
    expect(segmentForRegistration(reg({ email: "b@example.test" }), ctx(p))).toBe("bought");
    expect(segmentForRegistration(reg({ ...watched, offer_clicked_at: "2026-12-18T17:30:00Z" }), ctx())).toBe("clicked_offer");
  });

  it("matches the buyer by email ignoring case and spaces", () => {
    const p = { "mixed@example.test": ["2026-12-18T18:00:00Z"] };
    expect(segmentForRegistration(reg({ email: "Mixed@Example.TEST" }), ctx(p))).toBe("bought");
    expect(segmentForRegistration(reg({ email: "  mixed@example.test " }), ctx(p))).toBe("bought");
    expect(segmentForRegistration(reg({ email: "other@example.test" }), ctx(p))).toBe("no_show");
  });

  it("a purchase at or after the start is bought; one before means already a member (skipped)", () => {
    const before = { "x@example.test": ["2026-12-18T16:59:59Z"] };
    const exact = { "x@example.test": [START] };
    expect(segmentForRegistration(reg({ email: "x@example.test" }), ctx(exact))).toBe("bought");
    expect(segmentForRegistration(reg({ email: "x@example.test" }), ctx(before))).toBeNull();
    expect(skipReasonForRegistration(reg({ email: "x@example.test" }), ctx(before))).toBe("member");
    expect(skipReasonForRegistration(reg({ email: "x@example.test" }), ctx(exact))).toBeNull();
    const p = { "member@example.test": ["2025-06-01T12:00:00Z", "2026-12-18T18:00:00Z"] };
    for (const what of [{}, watched, reached, clicked]) {
      expect(segmentForRegistration(reg({ email: "Member@Example.test", ...what }), ctx(p))).toBeNull();
    }
    expect(wasMemberBeforeStart("member@example.test", START, new Map([["member@example.test", "2026-12-18T18:00:00Z"]]))).toBe(false);
  });

  it("skips flagged registrations (flagged wins over member) and counts the rest", () => {
    const p = { "member@example.test": ["2025-06-01T12:00:00Z"] };
    expect(skipReasonForRegistration(reg({ email: "member@example.test", flagged: true }), ctx(p))).toBe("flagged");
    const counts = countSegments([reg({ email: "member@example.test", ...clicked }), reg({ flagged: true }), reg(), reg(watched)], ctx(p));
    expect(counts).toEqual({
      segments: { bought: 0, clicked_offer: 0, reached_offer: 0, left_early: 1, no_show: 1 },
      flaggedSkipped: 1,
      alreadyMembers: 1,
    });
  });

  it("uses the admin page's offer rule, so with no offer time nobody has reached it", () => {
    expect(offerThresholdSeconds(null)).toBeNull();
    expect(offerThresholdSeconds(0)).toBeNull();
    expect(offerThresholdSeconds(Number.NaN)).toBeNull();
    expect(offerThresholdSeconds(1800)).toBe(1800);
    expect(hasReachedOffer(1800, 1800)).toBe(true);
    expect(hasReachedOffer(1799, 1800)).toBe(false);
    expect(hasReachedOffer(99999, null)).toBe(false);
    expect(segmentForRegistration(reg(reached), ctx({}, null))).toBe("left_early");
  });
});

describe("the follow-up config (lib/webinar/followups.ts)", () => {
  it("has valid, unique keys, known segments and send times after the start", () => {
    const keys = WEBINAR_FOLLOWUPS.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const d of WEBINAR_FOLLOWUPS) {
      expect(isValidFollowupKey(d.key)).toBe(true);
      expect(d.segments.length).toBeGreaterThan(0);
      for (const s of d.segments) expect(WEBINAR_SEGMENTS).toContain(s);
      expect(Date.parse(d.sendAtIso)).toBeGreaterThan(START_MS);
      expect(["briefing", "offer"]).toContain(d.buttonTarget);
    }
  });

  it("never sends a buyer the offer button", () => {
    for (const d of WEBINAR_FOLLOWUPS) if (d.segments.includes("bought")) expect(d.buttonTarget).toBe("briefing");
  });

  it("is Liz's approved v2 plan: these seventeen, in send order, every button to the briefing", () => {
    expect(WEBINAR_FOLLOWUPS.map((d) => [d.key, d.segments.join(","), d.sendAtIso, Boolean(d.trigger), Boolean(d.deadline)])).toEqual([
      ["no_show_1", "no_show", "2026-12-18T23:00:00Z", false, false],
      ["left_early_1", "left_early", "2026-12-18T23:00:00Z", true, false],
      ["reached_offer_1", "reached_offer", "2026-12-18T23:00:00Z", true, false],
      ["clicked_offer_1", "clicked_offer", "2026-12-18T23:00:00Z", true, false],
      ["no_show_2", "no_show", "2026-12-19T15:00:00Z", false, false],
      ["clicked_offer_2", "clicked_offer", "2026-12-19T15:00:00Z", false, false],
      ["left_early_2", "left_early", "2026-12-20T15:00:00Z", false, false],
      ["reached_offer_2", "reached_offer", "2026-12-20T15:00:00Z", false, false],
      ["no_show_3", "no_show", "2026-12-22T15:00:00Z", false, false],
      ["left_early_3", "left_early", "2026-12-22T15:00:00Z", false, false],
      ["reached_offer_3", "reached_offer", "2026-12-22T15:00:00Z", false, false],
      ["clicked_offer_3", "clicked_offer", "2026-12-22T15:00:00Z", false, false],
      ["no_show_4", "no_show", "2026-12-28T15:00:00Z", false, false],
      ["left_early_4", "left_early", "2026-12-28T15:00:00Z", false, false],
      ["reached_offer_4", "reached_offer", "2026-12-28T15:00:00Z", false, false],
      ["clicked_offer_4", "clicked_offer", "2026-12-28T15:00:00Z", false, false],
      ["deadline_jan1", "no_show,left_early,reached_offer,clicked_offer", "2026-12-31T15:00:00Z", false, true],
    ]);
    expect(WEBINAR_FOLLOWUPS.filter((d) => d.overCapOnce).map((d) => d.key)).toEqual(["clicked_offer_1"]);
    for (const d of WEBINAR_FOLLOWUPS) {
      expect(d.buttonTarget).toBe("briefing");
      expect(d.buttonLabel.trim().length).toBeGreaterThan(0);
      expect(d.segments).not.toContain("bought");
    }
  });

  it("each group that can be moved into has exactly one first (triggered) email, for that group only; no-show has none", () => {
    for (const group of ["left_early", "reached_offer", "clicked_offer"] as const) {
      const firsts = WEBINAR_FOLLOWUPS.filter((d) => d.trigger && d.segments.includes(group));
      expect(firsts.map((d) => d.segments)).toEqual([[group]]);
      // It is the group's earliest email.
      const groupEmails = WEBINAR_FOLLOWUPS.filter((d) => !d.deadline && d.segments.includes(group));
      expect(Math.min(...groupEmails.map((d) => Date.parse(d.sendAtIso)))).toBe(Date.parse(firsts[0].sendAtIso));
    }
    expect(WEBINAR_FOLLOWUPS.filter((d) => d.trigger && d.segments.includes("no_show"))).toEqual([]);
    expect(WEBINAR_FOLLOWUPS.filter((d) => d.trigger && d.deadline)).toEqual([]);
  });

  it("the send times are the planned Eastern times (noon premiere, 90 minutes)", () => {
    const eastern = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const at = (key: string) => eastern.format(new Date(WEBINAR_FOLLOWUPS.find((d) => d.key === key)!.sendAtIso));
    expect(eastern.format(new Date(SECOND_PAYCHECK_WEBINAR.startsAtIso!))).toBe("Fri, Dec 18, 12:00 PM");
    for (const k of ["no_show_1", "left_early_1", "reached_offer_1", "clicked_offer_1"]) expect(at(k)).toBe("Fri, Dec 18, 6:00 PM");
    for (const k of ["no_show_2", "clicked_offer_2"]) expect(at(k)).toBe("Sat, Dec 19, 10:00 AM");
    for (const k of ["left_early_2", "reached_offer_2"]) expect(at(k)).toBe("Sun, Dec 20, 10:00 AM");
    for (const k of ["no_show_3", "left_early_3"]) expect(at(k)).toBe("Tue, Dec 22, 10:00 AM");
    for (const k of ["no_show_4", "left_early_4"]) expect(at(k)).toBe("Mon, Dec 28, 10:00 AM");
    expect(at("deadline_jan1")).toBe("Thu, Dec 31, 10:00 AM");
    // Every email opens after the briefing has ended (90 minutes after the start), outside quiet hours, before the close.
    for (const d of WEBINAR_FOLLOWUPS) {
      expect(Date.parse(d.sendAtIso)).toBeGreaterThanOrEqual(START_MS + 90 * 60_000);
      expect(isFollowupQuietHours(Date.parse(d.sendAtIso))).toBe(false);
      expect(Date.parse(d.sendAtIso)).toBeLessThan(Date.parse(SECOND_PAYCHECK_WEBINAR.offerEndsAtIso!));
    }
  });

  it("is in schedule order, and no group gets two emails on the same Eastern day", () => {
    const times = WEBINAR_FOLLOWUPS.map((d) => Date.parse(d.sendAtIso));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const seen = new Set<string>();
    for (const d of WEBINAR_FOLLOWUPS) {
      for (const s of d.segments) {
        const slot = `${s}@${followupEasternDay(d)}`;
        expect(seen.has(slot)).toBe(false);
        seen.add(slot);
      }
    }
  });

  it("the settings are plain numbers at the top of followups.ts", () => {
    expect(WEBINAR_FOLLOWUP_MAX_PER_PERSON).toBe(5);
    expect(FOLLOWUP_MAX_PER_DAY).toBe(1);
    expect(FOLLOWUP_CLICKED_OFFER_EXTRA).toBe(1);
    expect([FOLLOWUP_QUIET_START_HOUR_ET, FOLLOWUP_QUIET_END_HOUR_ET]).toEqual([21, 8]);
    expect(FOLLOWUP_TRIGGER_DELAY_MINUTES).toBe(60);
    expect(FOLLOWUP_TRIGGER_DELAY_MS).toBe(HOUR);
    expect(FOLLOWUP_TRIGGER_VALID_MS).toBe(48 * HOUR);
    const source = readFileSync(path.join(process.cwd(), "lib/webinar/followups.ts"), "utf8");
    const settings = source.slice(0, source.indexOf("export type WebinarFollowupButtonTarget"));
    for (const name of ["FOLLOWUP_QUIET_START_HOUR_ET", "FOLLOWUP_QUIET_END_HOUR_ET", "FOLLOWUP_TRIGGER_DELAY_MINUTES", "FOLLOWUP_MAX_PER_DAY", "WEBINAR_FOLLOWUP_MAX_PER_PERSON", "FOLLOWUP_CLICKED_OFFER_EXTRA"]) {
      expect(settings).toMatch(new RegExp(`export const ${name} = \\d+;`));
    }
  });

  it("the four no-show emails are Liz's final copy (copy-seq01-no-show.md, emails 01, 02, 10, 11); no drafts left; no em dashes", () => {
    const noShow = WEBINAR_FOLLOWUPS.filter((d) => d.key.startsWith("no_show_"));
    expect(noShow.map((d) => [d.key, d.label, d.subject, d.preview])).toEqual([
      ["no_show_1", "No-show 01: Friday evening", "I left it up for you.", "It'll take less than 10 minutes of your time."],
      ["no_show_2", "No-show 02: Saturday morning", "I don't want to trade all day.", "And I don't think you need to, either."],
      ["no_show_3", "No-show 10: Tuesday Dec 22", "AI can't do everything.", "But it's changing an awful lot of things."],
      ["no_show_4", "No-show 11: Monday Dec 28", "What would you do with an extra paycheck?", "I've been thinking about this a lot lately."],
    ]);
    for (const d of noShow) {
      expect(isDraftFollowup(d)).toBe(false);
      expect(d.greeting).toBe("");
      expect(d.buttonLabel).toBe("Watch the briefing →");
      expect(d.buttonTarget).toBe("briefing");
      expect(d.afterButton).toEqual([]);
      expect(d.signOff).toBe("I love the heck out of you,\nRob");
      // Email 01 (revised 12-18, batch 1) does not name the briefing.
      expect(d.body.filter((p) => p.includes('**The "Second Paycheck" Protocol.**'))).toHaveLength(d.key === "no_show_1" ? 0 : 1);
    }
    // Liz's revised Email 01 (batch 1, 12-18).
    expect(noShow[0].body).toEqual([
      "I've been asking myself a question lately.",
      "How much should it cost someone to learn how to trade?",
      "I think you're going to like the answer I came up with.",
      "I put together a little presentation that's less than 10 minutes long. And if you missed it today, I left it up for you.",
    ]);
    // Liz's revised Email 02 (batch 2, 12-18).
    expect(noShow[1].body).toEqual([
      "I love trading. But I don't want to spend my entire day doing it.",
      "There are other things I love doing, too.",
      "And I've put together something for people who feel the same way.",
      'I talk about it in **The "Second Paycheck" Protocol.**',
      "You can still watch it this weekend.",
    ]);
    expect(noShow[3].body[0]).toBe("Pay off a credit card?");
    // Matches Liz's file word for word, when it is on this machine.
    const lizFile = path.join(process.env.HOME ?? "", "Documents/webinar-specs/copy-seq01-no-show.md");
    let liz = "";
    try {
      liz = readFileSync(lizFile, "utf8");
    } catch {
      // Not on this machine (CI): the checks above stand.
    }
    if (liz) {
      // Emails 01 and 02 were revised after that file (batches 1 and 2, 12-18): pinned above instead.
      for (const d of noShow.filter((x) => x.key !== "no_show_1" && x.key !== "no_show_2")) {
        expect(liz).toContain(`**Subject:** ${d.subject}`);
        expect(liz).toContain(`**Preview:** ${d.preview}`);
        for (const p of d.body) expect(liz).toContain(`\n${p}\n`);
      }
    }
    // All seventeen are Liz's final copy (the deadline email arrived last, 12-16).
    for (const d of WEBINAR_FOLLOWUPS) expect(isDraftFollowup(d)).toBe(false);
    for (const d of WEBINAR_FOLLOWUPS) expect(JSON.stringify(d)).not.toContain("\u2014");
  });

  it("the four clicked-offer emails are Liz's final copy (copy-seq04-clicked-offer.md, emails 08, 09, 16, 17); the first is triggered and may go over the cap once", () => {
    const clicked = WEBINAR_FOLLOWUPS.filter((d) => d.key.startsWith("clicked_offer_"));
    expect(clicked.map((d) => [d.key, d.subject, d.buttonLabel, d.sendAtIso, d.trigger === true, d.overCapOnce === true])).toEqual([
      ["clicked_offer_1", "Why just a dollar?", "Join me for $1 →", "2026-12-18T23:00:00Z", true, true],
      ["clicked_offer_2", "A second paycheck.", "Join me for $1 →", "2026-12-19T15:00:00Z", false, false],
      ["clicked_offer_3", "There are thousands of stocks.", "Come join me →", "2026-12-22T15:00:00Z", false, false],
      ["clicked_offer_4", "I wish somebody had done this for me.", "Come join me →", "2026-12-28T15:00:00Z", false, false],
    ]);
    for (const d of clicked) {
      expect(isDraftFollowup(d)).toBe(false);
      expect(d.segments).toEqual(["clicked_offer"]);
      expect(d.greeting).toBe("");
      expect(d.buttonTarget).toBe("briefing");
      expect(d.signOff).toBe("I love the heck out of you,\nRob");
    }
    let liz = "";
    try {
      liz = readFileSync(path.join(process.env.HOME ?? "", "Documents/webinar-specs/copy-seq04-clicked-offer.md"), "utf8");
    } catch {
      // Not on this machine (CI): the checks above stand.
    }
    // Liz's revised Email 08 (batch 1, 12-18): adds "One time. Period."
    expect(clicked[0].preview).toBe("There's a reason I set it up this way.");
    expect(clicked[0].body).toEqual([
      "I've spent a lot of years building cool things for traders.",
      "And one of the things I wanted to do with the **Booker Stock Club** was make it easy for just about anybody to come in and see what I do.",
      "That's why it's a dollar.",
      "One time. Period.",
      "I'd love to have you in there with me.",
    ]);
    // Liz's revised Email 09 (batch 2, 12-18).
    expect(clicked[1].preview).toBe("I've set aside a weekend for you.");
    expect(clicked[1].body).toEqual([
      "I don't think you need to quit your job to learn how to trade.",
      "And I certainly don't think you need a hundred thousand dollars in a trading account to start learning.",
      "On January 30 and 31, I'm going to spend two days teaching you my trading systems.",
      "You can join me from home. And if you can't make it, you'll get the recording.",
      "That's included when you join the **Booker Stock Club** for a dollar.",
      "I'd love to have you there.",
    ]);
    // Liz's revised Email 17 (batch 4, 12-18).
    expect(clicked[3].preview).toBe("So I'm going to do it for you in January.");
    expect(clicked[3].body).toEqual([
      "I wish you could have seen me when I first started trading.",
      "Boy, did I have a lot to learn.",
      "And I would have loved to have somebody show me what they were doing and explain why they were doing it.",
      "Starting January 10, I'm going to let you follow along as I trade $5,000 of my own money inside the **Booker Stock Club.**",
      "The wins, the losses, the mistakes. All of it.",
      "Whether you've been trading for twenty years or you've never bought a stock in your life, there's a place for you in there.",
      "I'd love to have you with us.",
    ]);
    if (liz) {
      // Emails 08, 09 and 17 were revised after that file (batches 1, 2 and 4, 12-18): pinned above instead.
      for (const d of clicked.filter((x) => x.key !== "clicked_offer_1" && x.key !== "clicked_offer_2" && x.key !== "clicked_offer_4")) {
        expect(liz).toContain(`**Subject:** ${d.subject}`);
        expect(liz).toContain(`**Preview:** ${d.preview}`);
        expect(liz).toContain(`**Button:** ${d.buttonLabel}`);
        for (const p of d.body) expect(liz).toContain(`\n${p}\n`);
      }
    }
  });

  it("the four reached-offer emails are Liz's final copy (copy-seq03-reached-offer.md, emails 05, 06, 14, 15); the first is triggered", () => {
    const reached = WEBINAR_FOLLOWUPS.filter((d) => d.key.startsWith("reached_offer_"));
    expect(reached.map((d) => [d.key, d.subject, d.buttonLabel, d.sendAtIso, d.trigger === true])).toEqual([
      ["reached_offer_1", "I'd like to spend Monday morning with you.", "Come spend Monday morning with me →", "2026-12-18T23:00:00Z", true],
      ["reached_offer_2", "I'll give you mine.", "Join me in the Booker Stock Club →", "2026-12-20T15:00:00Z", false],
      ["reached_offer_3", "What can you get for a dollar these days?", "Join me for $1 →", "2026-12-22T15:00:00Z", false],
      ["reached_offer_4", "Let's do something different in 2027.", "Come join me →", "2026-12-28T15:00:00Z", false],
    ]);
    for (const d of reached) {
      expect(isDraftFollowup(d)).toBe(false);
      expect(d.segments).toEqual(["reached_offer"]);
      expect(d.greeting).toBe("");
      // Liz: buttons open the personal briefing page, never the checkout directly.
      expect(d.buttonTarget).toBe("briefing");
      expect(d.signOff).toBe("I love the heck out of you,\nRob");
    }
    let liz = "";
    try {
      liz = readFileSync(path.join(process.env.HOME ?? "", "Documents/webinar-specs/copy-seq03-reached-offer.md"), "utf8");
    } catch {
      // Not on this machine (CI): the checks above stand.
    }
    // Liz's revised Email 06 (batch 2, 12-18).
    expect(reached[1].preview).toBe("The trading indicator I use to plan my trades.");
    expect(reached[1].body).toEqual([
      "One of my favorite things to do before the stock market opens is look at the stocks that are already moving.",
      "Sometimes it's a company I've never heard of. And boy, do I love finding out what these little companies are up to.",
      "But just because I'm interested in a stock doesn't mean I want to trade it.",
      "That's where my trading indicator comes in.",
      "I'm going to give you the same one I use and teach you how to use it.",
      "I'd love for you to be able to do this yourself.",
    ]);
    // Liz's revised Email 14 (batch 3, 12-18).
    expect(reached[2].preview).toBe("Turns out, quite a bit.");
    expect(reached[2].body).toEqual([
      "A dollar won't get you much at the grocery store these days.",
      "But it'll get you the #1 stock I'm watching every trading morning, the indicator I use to plan my trades, and Monday mornings with me.",
      "That's the **Booker Stock Club**.",
      "And it's not a dollar for the first month.",
      "It's a dollar. Period.",
      "I'd love to have you in there.",
    ]);
    // Liz's revised Email 15 (batch 4, 12-18).
    expect(reached[3].preview).toBe("I'd love to be a part of your mornings.");
    expect(reached[3].body).toEqual([
      "I've got a pretty simple plan for 2027.",
      "Every trading morning, I'll share the #1 stock I'm watching. And on Monday mornings, we'll get together before the market opens.",
      "That's what the **Booker Stock Club** is there for.",
      "And if you join me before January 1, it'll cost you a dollar. One time.",
      "After that, it'll be $99 a year.",
    ]);
    if (liz) {
      // Emails 06, 14 and 15 were revised after that file (batches 2, 3 and 4, 12-18): pinned above instead.
      for (const d of reached.filter((x) => x.key !== "reached_offer_2" && x.key !== "reached_offer_3" && x.key !== "reached_offer_4")) {
        expect(liz).toContain(`**Subject:** ${d.subject}`);
        expect(liz).toContain(`**Preview:** ${d.preview}`);
        expect(liz).toContain(`**Button:** ${d.buttonLabel}`);
        for (const p of d.body) expect(liz).toContain(`\n${p}\n`);
      }
    }
  });

  it("the deadline email is Liz's batch 5 copy: Thursday December 31, 10 AM Eastern, the last day of the one-time offer", () => {
    const d = WEBINAR_FOLLOWUPS.find((x) => x.deadline)!;
    expect(WEBINAR_FOLLOWUPS.filter((x) => x.deadline)).toHaveLength(1);
    // The key keeps its old name: keys are stored with each send and never renamed.
    expect(d.key).toBe("deadline_jan1");
    expect(d.label).toBe("Deadline 07: Dec 31 (everyone who did not buy)");
    expect(d.sendAtIso).toBe("2026-12-31T15:00:00Z");
    expect(followupEasternDay(d)).toBe("2026-12-31");
    expect(d.segments).toEqual(["no_show", "left_early", "reached_offer", "clicked_offer"]);
    expect(d.subject).toBe("Here's to a wonderful 2027.");
    expect(d.preview).toBe("A quick note before the price changes tomorrow.");
    expect(d.greeting).toBe("");
    expect(d.body).toEqual([
      "I hope you do more of the things you love in 2027 and spend more time with the people you love.",
      "And if trading is one of those things, I hope I can be a little part of that.",
      "A quick note before we get there.",
      "Today is the last day to join the **Booker Stock Club** for $1 and add the Inner Circle for $99. Both are one-time payments.",
      "Starting tomorrow, the **Booker Stock Club** will be $99 a year, and the Inner Circle upgrade will be $299 a year.",
      "If you've been thinking about joining me, here's your link.",
    ]);
    expect(d.buttonLabel).toBe("Watch the briefing \u2192");
    expect(d.buttonTarget).toBe("briefing");
    expect(d.afterButton).toEqual([]);
    expect(d.signOff).toBe("I love the heck out of you,\nRob");
    // It is the last email of the plan and goes out on the last day of the offer, before the briefing closes.
    expect(Math.max(...WEBINAR_FOLLOWUPS.map((x) => Date.parse(x.sendAtIso)))).toBe(Date.parse(d.sendAtIso));
    expect(Date.parse(d.sendAtIso)).toBeLessThan(Date.parse(SECOND_PAYCHECK_WEBINAR.offerEndsAtIso!));
    expect(JSON.stringify(d)).not.toContain("\u2014");
  });

  it("the four left-early emails are Liz's final copy (copy-seq02-left-early.md, emails 03, 04, 12, 13); the first is triggered", () => {
    const leftEarly = WEBINAR_FOLLOWUPS.filter((d) => d.key.startsWith("left_early_"));
    expect(leftEarly.map((d) => [d.key, d.subject, d.preview, d.sendAtIso, d.trigger === true])).toEqual([
      ["left_early_1", "A little thing I thought you'd appreciate.", "Something I use in my own trading.", "2026-12-18T23:00:00Z", true],
      ["left_early_2", "I'd rather show you.", "With my own money.", "2026-12-20T15:00:00Z", false],
      ["left_early_3", "What would I do if I had to start over?", "I'd spend my time a little differently.", "2026-12-22T15:00:00Z", false],
      ["left_early_4", "You don't need another trading strategy.", "At least not a complicated one.", "2026-12-28T15:00:00Z", false],
    ]);
    for (const d of leftEarly) {
      expect(isDraftFollowup(d)).toBe(false);
      expect(d.segments).toEqual(["left_early"]);
      expect(d.greeting).toBe("");
      expect(d.buttonLabel).toBe("Continue watching →");
      expect(d.buttonTarget).toBe("briefing");
      expect(d.signOff).toBe("I love the heck out of you,\nRob");
      expect(d.body.filter((p) => p.includes('**The "Second Paycheck" Protocol')).length).toBe(1);
    }
    // Liz's revised Email 03 (batch 1, 12-18).
    expect(leftEarly[0].body).toEqual([
      "I don't want to just give you the name of a stock.",
      "I'd like you to understand why I'm interested in it in the first place.",
      "And there's something I use in my own trading that I've decided to share with you.",
      'I talk a little bit about that in **The "Second Paycheck" Protocol.**',
      "If you didn't get a chance to finish it, you can pick up right where you left off.",
    ]);
    // Liz's revised Email 04 (batch 2, 12-18).
    expect(leftEarly[1].body).toEqual([
      "It's easy to show you a chart of a stock that made a big move.",
      "I'd rather show you what I actually did with my own money.",
      "I've got a little project planned that I think you'll enjoy.",
      "And you'll get to see the trades that don't work, too.",
      'I talk about it in **The "Second Paycheck" Protocol.**',
      "Here's your link if you didn't get a chance to finish it.",
    ]);
    // Liz's revised Email 12 (batch 3, 12-18).
    expect(leftEarly[2].body).toEqual([
      "If I had to start all over again as a trader, I think I'd spend a lot less time looking for another trading system.",
      "I'd spend more time learning how to use one.",
      "When to get into a trade. When to get out. And when to leave it alone.",
      "Particularly that last part.",
      "I've been thinking about how I can make it a little easier for people to learn those things.",
      'I talk about it in **The "Second Paycheck" Protocol.**',
    ]);
    // Liz's revised Email 13 (batch 4, 12-18).
    expect(leftEarly[3].body).toEqual([
      "I think some of the best things I've learned about trading have come from making things simpler, not more complicated.",
      "Fewer stocks. Fewer decisions. Less time in front of the computer.",
      "And a much better idea of what I'm looking for when the market opens.",
      "That's the kind of trading I'd like to share with you.",
      'If you didn\'t get a chance to finish **The "Second Paycheck" Protocol**, here\'s your link.',
    ]);
    let liz = "";
    try {
      liz = readFileSync(path.join(process.env.HOME ?? "", "Documents/webinar-specs/copy-seq02-left-early.md"), "utf8");
    } catch {
      // Not on this machine (CI): the checks above stand.
    }
    if (liz) {
      // All four were revised after that file (batches 1 to 4, 12-18): pinned above instead.
      for (const d of leftEarly.filter((x) => x.key !== "left_early_1" && x.key !== "left_early_2" && x.key !== "left_early_3" && x.key !== "left_early_4")) {
        expect(liz).toContain(`**Subject:** ${d.subject}`);
        expect(liz).toContain(`**Preview:** ${d.preview}`);
        for (const p of d.body) expect(liz).toContain(`\n${p}\n`);
      }
    }
  });

  it("a ready email with no greeting starts straight with the text, and the two-line sign-off keeps its line break", () => {
    const d = WEBINAR_FOLLOWUPS[0];
    const mail = buildWebinarFollowupEmail(d, { firstName: "Alex", watchToken: "a".repeat(64), unsubscribeToken: "TOKEN", config: CONFIG, offerUrl: OFFER_URL, siteUrl: SITE });
    expect(mail.subject).toBe("I left it up for you.");
    expect(mail.html).not.toContain("Hi Alex");
    expect(mail.html).toContain(">Watch the briefing →</a>");
    expect(mail.html).toContain(`href="https://chat.example.test/webinar/w/${"a".repeat(64)}?e=no_show_1"`);
    expect(mail.html).toContain("I love the heck out of you,<br>Rob</p>");
    expect(mail.text.startsWith("I've been asking myself a question lately.")).toBe(true);
    expect(mail.text).toContain(`And if you missed it today, I left it up for you.\n\nWatch the briefing →: https://chat.example.test/webinar/w/${"a".repeat(64)}?e=no_show_1\n\nI love the heck out of you,\nRob\n`);
  });
});

describe("timing windows", () => {
  it("each email is open from its send time for 12 hours", () => {
    const d = def({ sendAtIso: "2026-12-18T23:00:00Z" });
    const at = Date.parse(d.sendAtIso);
    expect(FOLLOWUP_SEND_WINDOW_MS).toBe(12 * HOUR);
    expect(getFollowupState(d, new Date(at - 1))).toBe("upcoming");
    expect(getFollowupState(d, new Date(at))).toBe("open");
    expect(getFollowupState(d, new Date(at + 12 * HOUR - 1))).toBe("open");
    expect(getFollowupState(d, new Date(at + 12 * HOUR))).toBe("closed");
    expect(getFollowupState(def({ sendAtIso: "not a time" }), new Date(at))).toBe("closed");
  });

  it("sends nothing before the time or after the window, and does not even read the database", async () => {
    const m = memoryStore([person()]);
    const { mailer, outbox } = fakeMailer();
    const at = Date.parse("2026-12-18T23:00:00Z");
    for (const t of [at - 60_000, at + 12 * HOUR, at + 30 * 24 * HOUR]) {
      const r = await runAt(new Date(t), { store: m.store, mailer, definitions: [def()] });
      expect(r).toMatchObject({ open: [], due: 0, sent: 0 });
    }
    expect(outbox).toHaveLength(0);
    expect(m.counters.loads).toBe(0);
  });

  it("sends inside the window, but starts no send in its last 30 seconds", async () => {
    // 8 AM Eastern, so the whole 12-hour window is outside quiet hours.
    const morning = def({ sendAtIso: "2026-12-19T13:00:00Z" });
    const at = Date.parse(morning.sendAtIso);
    const a = memoryStore([person()]);
    const sent = fakeMailer();
    expect(await runAt(new Date(at + 5 * 60_000), { store: a.store, mailer: sent.mailer, definitions: [morning] })).toMatchObject({ due: 1, sent: 1 });
    const b = memoryStore([person()]);
    const late = fakeMailer();
    expect(await runAt(new Date(at + 12 * HOUR - 10_000), { store: b.store, mailer: late.mailer, definitions: [morning] })).toMatchObject({ due: 1, sent: 0, remaining: 1 });
    expect(late.outbox).toHaveLength(0);
  });

  it("people who signed up after an email's send time do not get it", async () => {
    const early = person();
    const late = person({ created_at: "2026-12-18T23:30:00Z" });
    const m = memoryStore([early, late]);
    const { mailer, outbox } = fakeMailer();
    await runAt(new Date("2026-12-19T01:00:00Z"), { store: m.store, mailer, definitions: [def()] });
    expect(outbox.map((x) => x.to)).toEqual([early.email]);
  });

  it("one sales email per send time: same-time emails are blocked after the first (ties count)", async () => {
    const p = person();
    const defs = [
      def({ key: "replay_no_show", segments: ["no_show"], subject: "NoShow" }),
      def({ key: "replay_left_early", segments: ["left_early"], subject: "Left" }),
      def({ key: "offer_recap", segments: ["reached_offer", "clicked_offer"], subject: "Recap", buttonTarget: "offer" }),
      def({ key: "day2", segments: ["no_show", "left_early", "reached_offer", "clicked_offer"], sendAtIso: "2026-12-19T15:00:00Z", subject: "Day2" }),
    ];
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    await runAt(new Date("2026-12-18T23:01:00Z"), { store: m.store, mailer, definitions: defs });
    // They start watching after the replay email (now left early), then reach and click the offer.
    m.people[0] = { ...m.people[0], ...watched };
    await runAt(new Date("2026-12-18T23:16:00Z"), { store: m.store, mailer, definitions: defs });
    m.people[0] = { ...m.people[0], ...clicked };
    await runAt(new Date("2026-12-18T23:31:00Z"), { store: m.store, mailer, definitions: defs });
    expect(outbox.map((x) => x.subject)).toEqual(["NoShow"]);
    // A sales email with a strictly later time still goes.
    await runAt(new Date("2026-12-19T15:01:00Z"), { store: m.store, mailer, definitions: defs });
    expect(outbox.map((x) => x.subject)).toEqual(["NoShow", "Day2"]);
  });

  it("buyer emails (none in the plan) are their own older/newer track, but the per-day limit still applies", async () => {
    const p = person({ email: "later-buyer@example.test", ...clicked });
    const defs = [
      def({ key: "same_day_thanks", segments: ["bought"], sendAtIso: "2026-12-18T23:30:00Z", subject: "Same day thanks" }),
      def({ key: "offer_recap", segments: ["reached_offer", "clicked_offer"], sendAtIso: "2026-12-19T15:00:00Z", subject: "Recap", buttonTarget: "offer" }),
      def({ key: "thanks", segments: ["bought"], sendAtIso: "2026-12-19T14:00:00Z", subject: "Thanks" }),
      def({ key: "later_thanks", segments: ["bought"], sendAtIso: "2026-12-20T13:00:00Z", subject: "Later thanks" }),
      def({ key: "latest_thanks", segments: ["bought"], sendAtIso: "2026-12-20T14:00:00Z", subject: "Latest thanks" }),
    ];
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    await runAt(new Date("2026-12-19T15:01:00Z"), { store: m.store, mailer, definitions: defs });
    expect(outbox.map((x) => x.subject)).toEqual(["Recap"]);
    m.purchases["later-buyer@example.test"] = ["2026-12-19T15:10:00Z"];
    // Saturday's buyer email has an earlier send time than the sales email, but a sales email
    // never blocks a buyer email on the older/newer check: only the per-day limit stops it.
    await runAt(new Date("2026-12-19T15:16:00Z"), { store: m.store, mailer, definitions: defs });
    expect(outbox.map((x) => x.subject)).toEqual(["Recap"]);
    // Sunday: newest open buyer email only; the older one is then blocked on the buyer track.
    await runAt(new Date("2026-12-20T14:05:00Z"), { store: m.store, mailer, definitions: defs });
    expect(outbox.map((x) => x.subject)).toEqual(["Recap", "Latest thanks"]);
    await runAt(new Date("2026-12-20T14:20:00Z"), { store: m.store, mailer, definitions: defs });
    expect(outbox).toHaveLength(2);
  });

  it("if two emails are open for someone they get only the newer one, and never an older one after it", async () => {
    const p = person();
    const older = def({ key: "older", sendAtIso: "2026-12-19T13:00:00Z", subject: "Older" });
    const newer = def({ key: "newer", sendAtIso: "2026-12-19T14:00:00Z", subject: "Newer" });
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date("2026-12-19T14:05:00Z"), { store: m.store, mailer, definitions: [older, newer] });
    expect(r.open).toEqual(["older", "newer"]);
    expect(outbox.map((x) => x.subject)).toEqual(["Newer"]);
    await runAt(new Date("2026-12-19T14:20:00Z"), { store: m.store, mailer, definitions: [older, newer] });
    expect(outbox.map((x) => x.subject)).toEqual(["Newer"]);
  });
});

describe("who gets what", () => {
  it("each person gets each email at most once, across runs and overlapping runs", async () => {
    const people = [person(), person(), person()];
    const m = memoryStore(people);
    const { mailer, outbox } = fakeMailer();
    const now = new Date("2026-12-18T23:05:00Z");
    const [one, two] = await Promise.all([
      runAt(now, { store: m.store, mailer, definitions: [def()] }),
      runAt(now, { store: m.store, mailer, definitions: [def()] }),
    ]);
    expect(one.sent + two.sent).toBe(3);
    expect(new Set(outbox.map((x) => x.to)).size).toBe(3);
    const again = await runAt(new Date("2026-12-18T23:20:00Z"), { store: m.store, mailer, definitions: [def()] });
    expect(again).toMatchObject({ due: 0, sent: 0 });
    expect(outbox).toHaveLength(3);
  });

  it("each person is sent the email for their current segment", async () => {
    const noShow = person();
    const left = person(watched);
    const saw = person(reached);
    const click = person(clicked);
    const m = memoryStore([noShow, left, saw, click]);
    const { mailer, outbox } = fakeMailer();
    const defs = [
      def({ key: "a", segments: ["no_show"], subject: "A" }),
      def({ key: "b", segments: ["left_early"], subject: "B" }),
      def({ key: "c", segments: ["reached_offer", "clicked_offer"], subject: "C", buttonTarget: "offer" }),
    ];
    const r = await runAt(new Date("2026-12-18T23:01:00Z"), { store: m.store, mailer, definitions: defs });
    expect(r.emails.map((e) => [e.key, e.due, e.sent])).toEqual([["a", 1, 1], ["b", 1, 1], ["c", 2, 2]]);
    const got = Object.fromEntries(outbox.map((x) => [x.to, x.subject]));
    expect(got).toEqual({ [noShow.email]: "A", [left.email]: "B", [saw.email]: "C", [click.email]: "C" });
  });

  it("bought stops all sales emails: a buyer only gets emails that include bought", async () => {
    const buyer = person({ ...clicked, email: "buyer@example.test" });
    const m = memoryStore([buyer], { "buyer@example.test": ["2026-12-18T18:30:00Z"] });
    const { mailer, outbox } = fakeMailer();
    const defs = [
      def({ key: "sale", segments: ["clicked_offer", "reached_offer", "left_early", "no_show"], subject: "Sale", buttonTarget: "offer" }),
      def({ key: "thanks", segments: ["bought"], subject: "Thanks" }),
    ];
    await runAt(new Date("2026-12-18T23:01:00Z"), { store: m.store, mailer, definitions: defs });
    expect(outbox.map((x) => x.subject)).toEqual(["Thanks"]);
  });

  it("someone who buys during a run is not sent the sales email (purchases are read again)", async () => {
    const first = person({ ...clicked });
    const second = person({ ...clicked, email: "late-buyer@example.test" });
    const m = memoryStore([first, second]);
    let clock = Date.parse("2026-12-18T23:01:00Z");
    const { mailer, outbox } = fakeMailer(() => {
      // Sending takes a while; meanwhile the second person buys.
      clock += FOLLOWUP_REFRESH_MS + 1000;
      m.purchases["late-buyer@example.test"] = ["2026-12-18T23:01:30Z"];
      return { ok: true };
    });
    const r = await runAt(() => new Date(clock), {
      store: m.store,
      mailer,
      definitions: [def({ segments: ["clicked_offer"], buttonTarget: "offer" })],
    });
    expect(outbox.map((x) => x.to)).toEqual([first.email]);
    expect(r).toMatchObject({ due: 2, sent: 1, dropped: 1 });
  });

  it("unsubscribed people get nothing, flagged and earlier members are skipped", async () => {
    const out = person({ unsubscribed_at: "2026-12-18T22:00:00Z" });
    const flagged = person({ flagged: true });
    const member = person({ email: "member@example.test" });
    const ok = person();
    const m = memoryStore([out, flagged, member, ok], { "member@example.test": ["2025-01-01T00:00:00Z"] });
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date("2026-12-18T23:01:00Z"), { store: m.store, mailer, definitions: [def()] });
    expect(outbox.map((x) => x.to)).toEqual([ok.email]);
    expect(r).toMatchObject({ unsubscribed: 1, flaggedSkipped: 1, alreadyMembers: 1, due: 1 });
  });

  it("someone who unsubscribes during a run is not sent anything", async () => {
    const a = person();
    const b = person();
    const m = memoryStore([a, b]);
    let clock = Date.parse("2026-12-18T23:01:00Z");
    const { mailer, outbox } = fakeMailer(() => {
      clock += FOLLOWUP_REFRESH_MS;
      m.people[1].unsubscribed_at = "2026-12-18T23:01:10Z";
      return { ok: true };
    });
    await runAt(() => new Date(clock), { store: m.store, mailer, definitions: [def()] });
    expect(outbox.map((x) => x.to)).toEqual([a.email]);
  });
});

describe("per-person limit", () => {
  /** The real nine, with their placeholder words swapped for ready copy so a live run sends them. */
  const ready = WEBINAR_FOLLOWUPS.map((d) => ({
    ...d,
    subject: `Ready ${d.key}`,
    preview: "Ready",
    body: ["Ready copy."],
  }));
  const keysSentTo = (outbox: Mail[], to: string) => outbox.filter((x) => x.to === to).map((x) => x.subject.replace("Ready ", ""));

  it("counts only sends that went out, not failed ones, and never the deadline email", () => {
    const received = toReceivedMap([
      { registrationId: "a", emailKey: "k1" },
      { registrationId: "a", emailKey: "k2", status: "sent" },
      { registrationId: "a", emailKey: "k3", status: "failed" },
      { registrationId: "b", emailKey: "k1" },
      { registrationId: "b", emailKey: "k2" },
      { registrationId: "b", emailKey: "k3" },
      { registrationId: "b", emailKey: "k4" },
      { registrationId: "b", emailKey: "k5" },
      { registrationId: "c", emailKey: "no_show_1" },
      { registrationId: "c", emailKey: "no_show_2" },
      { registrationId: "c", emailKey: "deadline_jan1" },
    ]);
    expect(sentFollowupCount(received.get("a"))).toBe(2);
    expect(sentFollowupCount(received.get("nobody"))).toBe(0);
    expect(sentFollowupCount(received.get("c"))).toBe(2);
    expect(personAtFollowupLimit("a", received)).toBe(false);
    expect(personAtFollowupLimit("b", received)).toBe(true);
    expect(personAtFollowupLimit("c", received)).toBe(false);
    expect(personAtFollowupLimit("a", received, WEBINAR_FOLLOWUPS, 2)).toBe(true);
  });

  it("someone already sent 5 gets no 6th, even when a new email is open for their group, but still gets the deadline email", async () => {
    const p = person(reached);
    const m = memoryStore([p]);
    for (const k of ["a", "b", "c", "d", "e"]) m.sends.set(`${p.id}|${k}`, { status: "sent", error: null });
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date("2026-12-18T23:05:00Z"), { store: m.store, mailer, definitions: ready });
    expect(r).toMatchObject({ due: 0, sent: 0, atLimit: 1, maxPerPerson: 5 });
    expect(r.emails.find((e) => e.key === "reached_offer_1")).toMatchObject({ heldLimit: 1 });
    expect(outbox).toHaveLength(0);
    expect(m.counters.claims).toBe(0);
    const deadline = await runAt(new Date("2026-12-31T15:05:00Z"), { store: m.store, mailer, definitions: ready });
    expect(deadline).toMatchObject({ due: 1, sent: 1, atLimit: 1 });
    expect(keysSentTo(outbox, p.email)).toEqual(["deadline_jan1"]);
  });

  it("a failed send does not use up the limit", async () => {
    const p = person(reached);
    const m = memoryStore([p]);
    for (const k of ["a", "b", "c", "d"]) m.sends.set(`${p.id}|${k}`, { status: "sent", error: null });
    m.sends.set(`${p.id}|e`, { status: "failed", error: "resend_500" });
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date("2026-12-18T23:05:00Z"), { store: m.store, mailer, definitions: ready });
    expect(r).toMatchObject({ sent: 1, atLimit: 0 });
    expect(keysSentTo(outbox, p.email)).toEqual(["reached_offer_1"]);
  });

  it("someone who stays in one group gets that group's emails, then the deadline email", async () => {
    const reachedOne = person(reached);
    const noShow = person();
    const clickedOne = person(clicked);
    const leftOne = person(watched);
    const m = memoryStore([reachedOne, noShow, clickedOne, leftOne]);
    const { mailer, outbox } = fakeMailer();
    for (const def of ready) {
      await runAt(new Date(Date.parse(def.sendAtIso) + 5 * 60_000), { store: m.store, mailer, definitions: ready });
    }
    expect(keysSentTo(outbox, reachedOne.email)).toEqual(["reached_offer_1", "reached_offer_2", "reached_offer_3", "reached_offer_4", "deadline_jan1"]);
    expect(keysSentTo(outbox, noShow.email)).toEqual(["no_show_1", "no_show_2", "no_show_3", "no_show_4", "deadline_jan1"]);
    expect(keysSentTo(outbox, clickedOne.email)).toEqual(["clicked_offer_1", "clicked_offer_2", "clicked_offer_3", "clicked_offer_4", "deadline_jan1"]);
    expect(keysSentTo(outbox, leftOne.email)).toEqual(["left_early_1", "left_early_2", "left_early_3", "left_early_4", "deadline_jan1"]);
  });

  it("someone who clicked, already at 5 behavioral emails, still gets the deadline email", async () => {
    const p = person(clicked);
    const m = memoryStore([p]);
    for (const k of ["no_show_1", "no_show_2", "left_early_2", "left_early_3", "clicked_offer_1"]) m.sends.set(`${p.id}|${k}`, { status: "sent", error: null });
    const { mailer, outbox } = fakeMailer();
    expect(await runAt(new Date("2026-12-31T15:05:00Z"), { store: m.store, mailer, definitions: ready })).toMatchObject({ sent: 1, atLimit: 1 });
    expect(keysSentTo(outbox, p.email)).toEqual(["deadline_jan1"]);
  });

  it("the cap stops a 6th behavioral email after group changes, and the deadline email still goes", async () => {
    // Six behavioral emails on six different Eastern days plus the deadline email, so only the cap can stop the 6th.
    const defs = [
      def({ key: "d1_no_show", segments: ["no_show"], sendAtIso: "2026-12-18T23:00:00Z", subject: "d1_no_show" }),
      def({ key: "d2_no_show", segments: ["no_show"], sendAtIso: "2026-12-19T15:00:00Z", subject: "d2_no_show" }),
      def({ key: "d3_left", segments: ["left_early"], sendAtIso: "2026-12-20T15:00:00Z", subject: "d3_left" }),
      def({ key: "d4_left", segments: ["left_early"], sendAtIso: "2026-12-21T15:00:00Z", subject: "d4_left" }),
      def({ key: "d5_reached", segments: ["reached_offer"], sendAtIso: "2026-12-22T15:00:00Z", subject: "d5_reached" }),
      def({ key: "d6_reached", segments: ["reached_offer"], sendAtIso: "2026-12-23T15:00:00Z", subject: "d6_reached" }),
      def({ key: "deadline", segments: ["reached_offer"], sendAtIso: "2027-01-01T15:00:00Z", subject: "deadline", deadline: true }),
    ];
    const p = person();
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    const run = (iso: string, dry = false) => runAt(new Date(iso), { store: m.store, mailer, definitions: defs, dry });
    await run("2026-12-18T23:05:00Z");
    await run("2026-12-19T15:05:00Z");
    m.people[0] = { ...m.people[0], ...watched };
    await run("2026-12-20T15:05:00Z");
    await run("2026-12-21T15:05:00Z");
    m.people[0] = { ...m.people[0], ...reached };
    await run("2026-12-22T15:05:00Z");
    expect(await run("2026-12-23T15:05:00Z", true)).toMatchObject({ due: 0, atLimit: 1 });
    expect(await run("2026-12-23T15:05:00Z")).toMatchObject({ due: 0, sent: 0, atLimit: 1 });
    expect(await run("2027-01-01T15:05:00Z")).toMatchObject({ due: 1, sent: 1, atLimit: 1 });
    expect(outbox.map((x) => x.subject)).toEqual(["d1_no_show", "d2_no_show", "d3_left", "d4_left", "d5_reached", "deadline"]);
  });

  it("dry runs never count towards the limit", async () => {
    const p = person(reached);
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    for (let i = 0; i < 7; i++) {
      const dry = await runAt(new Date("2026-12-18T23:05:00Z"), { store: m.store, mailer, definitions: ready, dry: true });
      expect(dry).toMatchObject({ due: 1, sent: 0, atLimit: 0 });
    }
    expect(m.sends.size).toBe(0);
    await runAt(new Date("2026-12-18T23:05:00Z"), { store: m.store, mailer, definitions: ready });
    expect(keysSentTo(outbox, p.email)).toEqual(["reached_offer_1"]);
  });

  it("the admin numbers apply the limit and count who has reached it", () => {
    const capped = person(reached);
    const open = person(reached);
    const toAdmin = (x: FollowupPerson): AdminRegistrantRow => ({
      id: x.id, firstName: x.first_name, email: x.email, createdAt: x.created_at, utmSource: null, utmCampaign: null, utmContent: null,
      referrer: null, flagged: false, confirmationSent: true, firstWatchedAt: x.first_watched_at, lastWatchedAt: x.first_watched_at,
      maxPositionSeconds: x.max_position_seconds, offerClickedAt: x.offer_clicked_at, boughtAt: null,
    });
    const metrics = summarizeWebinarEmails({
      webinar: { startsAtIso: START },
      rows: [capped, open].map(toAdmin),
      purchases: new Map(),
      reminderSends: [],
      followupSends: [
        { registrationId: capped.id, key: "x1", status: "sent" },
        { registrationId: capped.id, key: "x2", status: "sent" },
        { registrationId: capped.id, key: "x3", status: "sent" },
        { registrationId: capped.id, key: "x4", status: "sent" },
        { registrationId: capped.id, key: "x5", status: "sent" },
        { registrationId: open.id, key: "x1", status: "sent" },
        { registrationId: open.id, key: "x2", status: "failed" },
        { registrationId: open.id, key: "x3", status: "failed" },
      ],
      unsubscribedAt: new Map(),
      offerAtSeconds: OFFER_AT,
      offerUrl: OFFER_URL,
      now: new Date("2026-12-16T12:00:00Z"),
      followupsOn: false,
      remindersOn: false,
    });
    expect(metrics).toMatchObject({ maxPerPerson: 5, atLimit: 1 });
    expect(metrics.emails.find((e) => e.key === "reached_offer_1")).toMatchObject({ state: "upcoming", wouldGetNow: 1, heldLimit: 1 });
  });
});

describe("one follow-up per person per Eastern day", () => {
  const ready = WEBINAR_FOLLOWUPS.map((d) => ({ ...d, subject: `Ready ${d.key}`, preview: "Ready", body: ["Ready copy."] }));
  const keysSentTo = (outbox: Mail[], to: string) => outbox.filter((x) => x.to === to).map((x) => x.subject.replace("Ready ", ""));

  it("the Friday 6 PM no-show who then watches gets the left-early first email next morning, never the same day", async () => {
    const p = person();
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    const run = (iso: string) => runAt(new Date(iso), { store: m.store, mailer, definitions: ready });
    await run("2026-12-18T23:05:00Z"); // Fri 6:05 PM ET: no_show_1
    m.people[0] = { ...m.people[0], first_watched_at: "2026-12-19T00:00:00Z", last_watched_at: "2026-12-19T00:30:00Z", max_position_seconds: 1800 };
    const sameDay = await run("2026-12-19T01:35:00Z"); // Fri 8:35 PM ET: stopped an hour ago, but they had one today
    expect(sameDay).toMatchObject({ due: 0, sent: 0 });
    expect(sameDay.emails.find((e) => e.key === "left_early_1")).toMatchObject({ heldToday: 1 });
    expect((await run("2026-12-19T03:30:00Z")).quietHours).toBe(true); // Fri 10:30 PM ET: quiet hours
    await run("2026-12-19T13:05:00Z"); // Sat 8:05 AM ET: left_early_1 (triggered)
    await run("2026-12-19T15:05:00Z"); // Sat 10:05 AM: nothing (no_show_2 is not theirs any more)
    await run("2026-12-20T15:05:00Z"); // Sun: left_early_2
    expect(keysSentTo(outbox, p.email)).toEqual(["no_show_1", "left_early_1", "left_early_2"]);
  });

  it("a failed send that day does not use up the day", async () => {
    const p = person(watched);
    const m = memoryStore([p]);
    m.sends.set(`${p.id}|no_show_1`, { status: "failed", error: "resend_500" });
    const { mailer, outbox } = fakeMailer();
    await runAt(new Date("2026-12-18T23:05:00Z"), { store: m.store, mailer, definitions: ready });
    expect(keysSentTo(outbox, p.email)).toEqual(["left_early_1"]);
  });

  it("days are Eastern calendar days, not UTC days", () => {
    expect(followupEasternDay({ sendAtIso: "2026-12-18T23:00:00Z" })).toBe("2026-12-18"); // Fri 6:00 PM ET
    expect(followupEasternDay({ sendAtIso: "2026-12-19T04:59:00Z" })).toBe("2026-12-18"); // Fri 11:59 PM ET
    expect(followupEasternDay({ sendAtIso: "2026-12-19T05:00:00Z" })).toBe("2026-12-19"); // Sat 12:00 AM ET
    expect(followupEasternDay({ sendAtIso: "2027-01-01T15:00:00Z" })).toBe("2027-01-01");
    expect(followupEasternDay({ sendAtIso: "nonsense" })).toBeNull();
  });

  it("at the Eastern midnight boundary: 11:59 PM ET is the same day as 6 PM, 12:00 AM ET is the next", () => {
    const p = person();
    const other = def({ key: "other", sendAtIso: "2026-12-19T04:00:00Z" });
    const defs = [def({ key: "fri_6pm" }), other];
    const received = toReceivedMap([{ registrationId: p.id, emailKey: "fri_6pm", sentAt: "2026-12-18T23:05:00Z" }]);
    // 11:59 PM Friday Eastern (Saturday in UTC): still Friday, so the one-a-day limit holds it.
    expect(decideFollowup(p, "no_show", other, received, defs, Date.parse("2026-12-19T04:59:30Z"))).toEqual({ due: false, reason: "today" });
    // 12:00 AM Saturday Eastern: a new day (then only quiet hours hold it).
    expect(decideFollowup(p, "no_show", other, received, defs, Date.parse("2026-12-19T05:00:30Z"))).toEqual({ due: false, reason: "quiet_hours" });
  });

  it("the day is the day it really went, not its scheduled day (a triggered email sent Saturday counts for Saturday)", () => {
    const p = person(watched);
    const sat = def({ key: "sat_10am", segments: ["left_early"], sendAtIso: "2026-12-19T15:00:00Z" });
    const defs = [def({ key: "first", segments: ["left_early"], trigger: true }), sat];
    const received = toReceivedMap([{ registrationId: p.id, emailKey: "first", sentAt: "2026-12-19T13:05:00Z" }]);
    expect(decideFollowup(p, "left_early", sat, received, defs, Date.parse("2026-12-19T15:05:00Z"))).toEqual({ due: false, reason: "today" });
  });

  it("the deadline email counts for its day too", async () => {
    const defs = [
      def({ key: "deadline", segments: ["reached_offer"], sendAtIso: "2027-01-01T15:00:00Z", subject: "deadline", deadline: true }),
      def({ key: "jan1_evening", segments: ["reached_offer"], sendAtIso: "2027-01-01T22:00:00Z", subject: "jan1_evening" }),
    ];
    const p = person(reached);
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    await runAt(new Date("2027-01-01T15:05:00Z"), { store: m.store, mailer, definitions: defs });
    expect(await runAt(new Date("2027-01-01T22:05:00Z"), { store: m.store, mailer, definitions: defs })).toMatchObject({ due: 0, sent: 0 });
    expect(outbox.map((x) => x.subject)).toEqual(["deadline"]);
  });

  it("on the deadline's day nothing else goes before it (so the deadline email is never lost to the one-a-day limit)", async () => {
    const defs = [
      def({ key: "first", segments: ["reached_offer"], sendAtIso: "2026-12-18T23:00:00Z", subject: "first", trigger: true }),
      def({ key: "deadline", segments: ["reached_offer"], sendAtIso: "2027-01-01T15:00:00Z", subject: "deadline", deadline: true }),
    ];
    // Watched to the offer late on New Year's Eve: their first email would be due at 8 AM on Jan 1.
    const p = person({ ...reached, first_watched_at: "2027-01-01T03:00:00Z", last_watched_at: "2027-01-01T04:00:00Z" });
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date("2027-01-01T13:05:00Z"), { store: m.store, mailer, definitions: defs });
    expect(r).toMatchObject({ due: 0, sent: 0 });
    await runAt(new Date("2027-01-01T15:05:00Z"), { store: m.store, mailer, definitions: defs });
    await runAt(new Date("2027-01-01T20:05:00Z"), { store: m.store, mailer, definitions: defs });
    await runAt(new Date("2027-01-02T13:05:00Z"), { store: m.store, mailer, definitions: defs }); // Sat 8:05 AM ET
    expect(outbox.map((x) => x.subject)).toEqual(["deadline", "first"]);
  });
});

describe("skipped while watching (activity within the hour before the send time, or since)", () => {
  const ready = WEBINAR_FOLLOWUPS.map((d) => ({ ...d, subject: `Ready ${d.key}`, preview: "Ready", body: ["Ready copy."] }));
  const keysSentTo = (outbox: Mail[], to: string) => outbox.filter((x) => x.to === to).map((x) => x.subject.replace("Ready ", ""));
  const SEND = "2026-12-20T15:00:00Z"; // left_early_2 and reached_offer_2, Sun 10:00 AM ET
  const at = (ms: number) => new Date(ms).toISOString();
  const SEND_MS = Date.parse(SEND);

  it("the window is 60 minutes and uses the latest of last watched, first watched and offer click", () => {
    expect(FOLLOWUP_WATCHING_SKIP_MS).toBe(60 * 60_000);
    const p = { first_watched_at: "2026-12-18T17:01:00Z", last_watched_at: "2026-12-20T14:30:00Z", offer_clicked_at: "2026-12-18T17:52:00Z" };
    expect(lastWatchActivityMs(p)).toBe(Date.parse("2026-12-20T14:30:00Z"));
    expect(lastWatchActivityMs({ first_watched_at: null, last_watched_at: null, offer_clicked_at: null })).toBeNull();
    const d = { sendAtIso: SEND };
    expect(skippedForWatching({ ...p, last_watched_at: at(SEND_MS - 60 * 60_000) }, d)).toBe(true);
    expect(skippedForWatching({ ...p, last_watched_at: at(SEND_MS - 61 * 60_000) }, d)).toBe(false);
    expect(skippedForWatching({ ...p, last_watched_at: null, offer_clicked_at: at(SEND_MS - 10 * 60_000) }, d)).toBe(true);
    expect(skippedForWatching({ first_watched_at: null, last_watched_at: null, offer_clicked_at: null }, d)).toBe(false);
  });

  it("active within the hour before the send time: skipped", async () => {
    const p = person({ ...watched, last_watched_at: at(SEND_MS - 20 * 60_000) });
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date(SEND_MS + 5 * 60_000), { store: m.store, mailer, definitions: ready });
    expect(r).toMatchObject({ due: 0, sent: 0 });
    expect(r.emails.find((e) => e.key === "left_early_2")).toMatchObject({ due: 0, skippedWatching: 1 });
    expect(outbox).toHaveLength(0);
  });

  // They already had the left-early first email on Friday, so only the calendar email is in play.
  const hadFirst = (m: ReturnType<typeof memoryStore>, id: string) =>
    m.sends.set(`${id}|left_early_1`, { status: "sent", error: null, sentAt: "2026-12-18T23:05:00Z" });

  it("last active 61 minutes before the send time: sent", async () => {
    const p = person({ ...watched, last_watched_at: at(SEND_MS - 61 * 60_000) });
    const m = memoryStore([p]);
    hadFirst(m, p.id);
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date(SEND_MS + 5 * 60_000), { store: m.store, mailer, definitions: ready });
    expect(r.emails.find((e) => e.key === "left_early_2")).toMatchObject({ due: 1, sent: 1, skippedWatching: 0 });
    expect(keysSentTo(outbox, p.email)).toEqual(["left_early_2"]);
  });

  it("active after the send time, during the window: skipped for good, not sent later in the window", async () => {
    const p = person({ ...watched, last_watched_at: "2026-12-18T17:40:00Z" });
    const m = memoryStore([p]);
    hadFirst(m, p.id);
    const { mailer, outbox } = fakeMailer();
    // Not due before the send time; they start watching at 10:20 AM, before the first run.
    m.people[0] = { ...m.people[0], last_watched_at: at(SEND_MS + 20 * 60_000) };
    expect(await runAt(new Date(SEND_MS + 30 * 60_000), { store: m.store, mailer, definitions: ready })).toMatchObject({ due: 0, sent: 0 });
    // They stop; later runs in the same window still skip them.
    for (const h of [2, 6, 11]) {
      expect(await runAt(new Date(SEND_MS + h * HOUR), { store: m.store, mailer, definitions: ready })).toMatchObject({ due: 0, sent: 0 });
    }
    expect(outbox).toHaveLength(0);
    expect(m.counters.claims).toBe(0);
  });

  it("someone who starts watching during a run is dropped (watch activity is read again)", async () => {
    const a = person(watched);
    const b = person(watched);
    const m = memoryStore([a, b]);
    let clock = SEND_MS + 60_000;
    const { mailer, outbox } = fakeMailer(() => {
      clock += FOLLOWUP_REFRESH_MS;
      m.people[1].last_watched_at = new Date(clock).toISOString();
      return { ok: true };
    });
    const r = await runAt(() => new Date(clock), { store: m.store, mailer, definitions: ready });
    expect(outbox.map((x) => x.to)).toEqual([a.email]);
    expect(r).toMatchObject({ sent: 1, dropped: 1 });
  });

  it("applies to the deadline email too", async () => {
    const deadlineMs = Date.parse("2026-12-31T15:00:00Z");
    const watching = person({ ...reached, last_watched_at: at(deadlineMs - 5 * 60_000) });
    const notWatching = person(reached);
    const m = memoryStore([watching, notWatching]);
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date(deadlineMs + 5 * 60_000), { store: m.store, mailer, definitions: ready });
    expect(r.emails.find((e) => e.key === "deadline_jan1")).toMatchObject({ due: 1, sent: 1, skippedWatching: 1 });
    expect(outbox.map((x) => x.to)).toEqual([notWatching.email]);
  });

  it("the admin numbers count who was skipped for watching", () => {
    const watching = person({ ...watched, last_watched_at: at(SEND_MS - 5 * 60_000) });
    const other = person(watched);
    const toAdmin = (x: FollowupPerson): AdminRegistrantRow => ({
      id: x.id, firstName: x.first_name, email: x.email, createdAt: x.created_at, utmSource: null, utmCampaign: null, utmContent: null,
      referrer: null, flagged: false, confirmationSent: true, firstWatchedAt: x.first_watched_at, lastWatchedAt: x.last_watched_at,
      maxPositionSeconds: x.max_position_seconds, offerClickedAt: x.offer_clicked_at, boughtAt: null,
    });
    const metrics = summarizeWebinarEmails({
      webinar: { startsAtIso: START },
      rows: [watching, other].map(toAdmin),
      purchases: new Map(),
      reminderSends: [],
      // Both had the left-early first email on Friday.
      followupSends: [watching, other].map((x) => ({ registrationId: x.id, key: "left_early_1", status: "sent" as const, sentAt: "2026-12-18T23:05:00Z" })),
      unsubscribedAt: new Map(),
      offerAtSeconds: OFFER_AT,
      offerUrl: OFFER_URL,
      now: new Date(SEND_MS + 10 * 60_000),
      followupsOn: false,
      remindersOn: false,
    });
    expect(metrics.emails.find((e) => e.key === "left_early_2")).toMatchObject({ state: "open", wouldGetNow: 1, skippedWatching: 1 });
    expect(metrics.emails.find((e) => e.key === "no_show_2")).toMatchObject({ skippedWatching: 0 });
  });
});

describe("v2 journeys (Liz's examples, cron every 15 minutes)", () => {
  const ready = WEBINAR_FOLLOWUPS.map((d) => ({ ...d, subject: `Ready ${d.key}`, preview: "Ready", body: ["Ready copy."] }));
  const STEP = 15 * 60_000;
  const et = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  /** Runs the sender every 15 minutes from `fromIso` to `toIso`, applying `events` (person changes) as their time comes. */
  async function simulate(
    people: FollowupPerson[],
    defs: readonly WebinarFollowupDefinition[],
    fromIso: string,
    toIso: string,
    events: Array<[string, (m: ReturnType<typeof memoryStore>) => void]> = [],
    purchases: Record<string, string[]> = {},
  ) {
    const m = memoryStore(people, purchases);
    const log: Array<{ to: string; key: string; at: string }> = [];
    let clock = Date.parse(fromIso);
    const { mailer } = fakeMailer((mail) => {
      log.push({ to: mail.to, key: mail.subject.replace("Ready ", ""), at: et.format(new Date(clock)) });
      return { ok: true };
    });
    const pending = events.map(([iso, fn]) => ({ ms: Date.parse(iso), fn })).sort((a, b) => a.ms - b.ms);
    for (; clock <= Date.parse(toIso); clock += STEP) {
      while (pending.length && pending[0].ms <= clock) pending.shift()!.fn(m);
      await runAt(() => new Date(clock), { store: m.store, mailer, definitions: defs });
    }
    const sentTo = (p: FollowupPerson) => log.filter((x) => x.to === p.email).map((x) => `${x.key} @ ${x.at}`);
    return { m, log, sentTo };
  }

  it("late watcher (Dec 23) who reaches the offer: first email about an hour after they stop, then the next calendar email (Dec 28), then Jan 1; passed dates skipped", async () => {
    // Liz's reached-offer emails are being rewritten; this uses her journey shape with a Dec 28 email.
    const defs = [
      def({ key: "reached_first", segments: ["reached_offer"], sendAtIso: "2026-12-18T23:00:00Z", trigger: true, subject: "Ready reached_first" }),
      def({ key: "reached_sun", segments: ["reached_offer"], sendAtIso: "2026-12-20T15:00:00Z", subject: "Ready reached_sun" }),
      def({ key: "reached_dec28", segments: ["reached_offer"], sendAtIso: "2026-12-28T15:00:00Z", subject: "Ready reached_dec28" }),
      def({ key: "deadline", segments: ["no_show", "left_early", "reached_offer", "clicked_offer"], sendAtIso: "2027-01-01T15:00:00Z", deadline: true, subject: "Ready deadline" }),
    ];
    const p = person({ created_at: "2026-12-22T20:00:00Z" });
    const { sentTo } = await simulate([p], defs, "2026-12-23T12:00:00Z", "2027-01-02T04:00:00Z", [
      // Dec 23, 2:00 PM to 3:10 PM Eastern: watches to the offer.
      ["2026-12-23T19:00:00Z", (m) => Object.assign(m.people[0], { first_watched_at: "2026-12-23T19:00:00Z", last_watched_at: "2026-12-23T19:00:00Z" })],
      ["2026-12-23T20:10:00Z", (m) => Object.assign(m.people[0], { last_watched_at: "2026-12-23T20:10:00Z", max_position_seconds: OFFER_AT })],
    ]);
    expect(sentTo(p)).toEqual(["reached_first @ Dec 23, 4:15 PM", "reached_dec28 @ Dec 28, 10:00 AM", "deadline @ Jan 1, 10:00 AM"]);
  });

  it("the same with the real plan for someone who leaves early on Dec 23: first left-early email, Dec 28, Dec 31", async () => {
    const p = person({ created_at: "2026-12-22T20:00:00Z" });
    const { sentTo } = await simulate([p], ready, "2026-12-23T12:00:00Z", "2027-01-02T04:00:00Z", [
      ["2026-12-23T19:00:00Z", (m) => Object.assign(m.people[0], { first_watched_at: "2026-12-23T19:00:00Z", last_watched_at: "2026-12-23T19:40:00Z", max_position_seconds: 1200 })],
    ]);
    expect(sentTo(p)).toEqual(["left_early_1 @ Dec 23, 3:45 PM", "left_early_4 @ Dec 28, 10:00 AM", "deadline_jan1 @ Dec 31, 10:00 AM"]);
  });

  it("moving up twice: no-show emails, then the left-early first email, then the reached-offer first email; old groups' emails stop", async () => {
    const p = person();
    const { sentTo } = await simulate([p], ready, "2026-12-18T22:00:00Z", "2027-01-02T04:00:00Z", [
      // Sat Dec 19, 11:00 to 11:30 AM Eastern: watches part of it.
      ["2026-12-19T16:00:00Z", (m) => Object.assign(m.people[0], { first_watched_at: "2026-12-19T16:00:00Z", last_watched_at: "2026-12-19T16:30:00Z", max_position_seconds: 1800 })],
      // Mon Dec 21, 2:00 to 2:40 PM Eastern: comes back and watches to the offer.
      ["2026-12-21T19:00:00Z", (m) => Object.assign(m.people[0], { last_watched_at: "2026-12-21T19:40:00Z", max_position_seconds: OFFER_AT })],
    ]);
    expect(sentTo(p)).toEqual([
      "no_show_1 @ Dec 18, 6:00 PM",
      "no_show_2 @ Dec 19, 10:00 AM",
      // Due Saturday 12:30 PM, but they had one Saturday: next morning at 8 (then Sunday's left-early email is skipped).
      "left_early_1 @ Dec 20, 8:00 AM",
      "reached_offer_1 @ Dec 21, 3:45 PM",
      "reached_offer_3 @ Dec 22, 10:00 AM",
      // That is five: the cap, so Dec 28 is skipped; the deadline email does not count.
      "deadline_jan1 @ Dec 31, 10:00 AM",
    ]);
  });

  it("through several groups in one sitting: only the first email of the group they end in", async () => {
    const p = person({ created_at: "2026-12-22T16:00:00Z" });
    const { sentTo } = await simulate([p], ready, "2026-12-22T16:00:00Z", "2026-12-24T04:00:00Z", [
      // Tue Dec 22, 1:00 to 2:10 PM Eastern: left early, reached the offer, clicked it.
      ["2026-12-22T18:00:00Z", (m) => Object.assign(m.people[0], { first_watched_at: "2026-12-22T18:00:00Z", last_watched_at: "2026-12-22T18:00:00Z", max_position_seconds: 60 })],
      ["2026-12-22T18:30:00Z", (m) => Object.assign(m.people[0], { last_watched_at: "2026-12-22T18:30:00Z", max_position_seconds: 1800 })],
      ["2026-12-22T19:00:00Z", (m) => Object.assign(m.people[0], { last_watched_at: "2026-12-22T19:00:00Z", max_position_seconds: OFFER_AT })],
      ["2026-12-22T19:10:00Z", (m) => Object.assign(m.people[0], { offer_clicked_at: "2026-12-22T19:10:00Z" })],
    ]);
    expect(sentTo(p)).toEqual(["clicked_offer_1 @ Dec 22, 3:15 PM"]);
  });

  it("an overnight trigger waits until 8 AM Eastern", async () => {
    const p = person({ created_at: "2026-12-22T16:00:00Z" });
    const { sentTo } = await simulate([p], ready, "2026-12-23T20:00:00Z", "2026-12-24T20:00:00Z", [
      // Wed Dec 23, 10:00 to 10:30 PM Eastern.
      ["2026-12-24T03:00:00Z", (m) => Object.assign(m.people[0], { first_watched_at: "2026-12-24T03:00:00Z", last_watched_at: "2026-12-24T03:30:00Z", max_position_seconds: 1800 })],
    ]);
    expect(sentTo(p)).toEqual(["left_early_1 @ Dec 24, 8:00 AM"]);
  });

  it("buyers and unsubscribed people get no triggered email either", async () => {
    const buyer = person({ email: "late-buyer@example.test", created_at: "2026-12-22T16:00:00Z" });
    const out = person({ created_at: "2026-12-22T16:00:00Z", unsubscribed_at: "2026-12-22T17:00:00Z" });
    const control = person({ created_at: "2026-12-22T16:00:00Z" });
    const watch = (i: number) => (m: ReturnType<typeof memoryStore>) =>
      Object.assign(m.people[i], { first_watched_at: "2026-12-23T15:00:00Z", last_watched_at: "2026-12-23T15:50:00Z", max_position_seconds: OFFER_AT, offer_clicked_at: "2026-12-23T15:50:00Z" });
    const { log, sentTo } = await simulate([buyer, out, control], ready, "2026-12-23T14:00:00Z", "2026-12-24T04:00:00Z",
      [["2026-12-23T15:00:00Z", watch(0)], ["2026-12-23T15:00:00Z", watch(1)], ["2026-12-23T15:00:00Z", watch(2)]],
      { "late-buyer@example.test": ["2026-12-23T15:55:00Z"] },
    );
    expect(log.map((x) => x.to)).toEqual([control.email]);
    expect(sentTo(control)).toEqual(["clicked_offer_1 @ Dec 23, 12:00 PM"]);
  });

  it("sending switched on late: a trigger older than 48 hours is not sent; they get the group's next calendar email, and never the first after it", async () => {
    const p = person({ ...watched, last_watched_at: "2026-12-19T17:00:00Z" }); // left early, stopped Sat noon
    const { m, sentTo } = await simulate([p], ready, "2026-12-22T13:00:00Z", "2026-12-24T04:00:00Z", [
      // They watch a little more on Dec 23 (still left early): the first email is not sent after a later one.
      ["2026-12-23T15:00:00Z", (mm) => Object.assign(mm.people[0], { last_watched_at: "2026-12-23T15:20:00Z", max_position_seconds: 900 })],
    ]);
    expect(sentTo(p)).toEqual(["left_early_3 @ Dec 22, 10:00 AM"]);
    const decision = decideFollowup(m.people[0], "left_early", ready[1], toReceivedMap([{ registrationId: p.id, emailKey: "left_early_3", sentAt: "2026-12-22T15:00:00Z" }]), ready, Date.parse("2026-12-23T18:00:00Z"));
    expect(decision).toEqual({ due: false, reason: "superseded" });
  });
});

describe("v2 rules, one at a time", () => {
  const ready = WEBINAR_FOLLOWUPS.map((d) => ({ ...d, subject: `Ready ${d.key}`, preview: "Ready", body: ["Ready copy."] }));
  const key = (k: string) => ready.find((d) => d.key === k)!;
  const sent = (id: string, keys: string[], day = "2026-12-") =>
    toReceivedMap(keys.map((k, i) => ({ registrationId: id, emailKey: k, sentAt: `${day}${String(10 + i).padStart(2, "0")}T15:00:00Z` })));

  it("quiet hours are 9 PM to 8 AM Eastern", () => {
    expect(isFollowupQuietHours(Date.parse("2026-12-19T01:59:00Z"))).toBe(false); // 8:59 PM ET
    expect(isFollowupQuietHours(Date.parse("2026-12-19T02:00:00Z"))).toBe(true); // 9:00 PM ET
    expect(isFollowupQuietHours(Date.parse("2026-12-19T12:59:00Z"))).toBe(true); // 7:59 AM ET
    expect(isFollowupQuietHours(Date.parse("2026-12-19T13:00:00Z"))).toBe(false); // 8:00 AM ET
  });

  it("a live run in quiet hours reads nothing and sends nothing; a dry run counts who is waiting", async () => {
    const p = person({ ...watched, last_watched_at: "2026-12-19T01:30:00Z" }); // stopped 8:30 PM ET Friday
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    const live = await runAt(new Date("2026-12-19T03:00:00Z"), { store: m.store, mailer, definitions: ready });
    expect(live).toMatchObject({ quietHours: true, due: 0, sent: 0 });
    expect(live.notes.join(" ")).toMatch(/Quiet hours/);
    expect(m.counters.loads).toBe(0);
    const dry = await runAt(new Date("2026-12-19T03:00:00Z"), { store: m.store, mailer, definitions: ready, dry: true });
    expect(dry.emails.find((e) => e.key === "left_early_1")).toMatchObject({ due: 0, heldQuietHours: 1 });
    expect(outbox).toHaveLength(0);
  });

  it("a first email waits until an hour after their last watch activity", () => {
    const p = person({ ...watched, last_watched_at: "2026-12-23T15:00:00Z" });
    expect(triggerDueAtMs(p, key("left_early_1"))).toBe(Date.parse("2026-12-23T16:00:00Z"));
    const none = toReceivedMap([]);
    expect(decideFollowup(p, "left_early", key("left_early_1"), none, ready, Date.parse("2026-12-23T15:59:00Z"))).toEqual({ due: false, reason: "waiting_inactive" });
    expect(decideFollowup(p, "left_early", key("left_early_1"), none, ready, Date.parse("2026-12-23T16:00:00Z"))).toEqual({ due: true, triggered: true });
    // People who stopped long before 6 PM Friday get it at 6 PM Friday, as a calendar email.
    expect(decideFollowup(person(watched), "left_early", key("left_early_1"), none, ready, Date.parse("2026-12-18T23:00:00Z"))).toEqual({ due: true, triggered: false });
    // And it is never sent before its calendar time.
    expect(decideFollowup(person(watched), "left_early", key("left_early_1"), none, ready, Date.parse("2026-12-18T22:59:00Z"))).toEqual({ due: false, reason: "upcoming" });
  });

  it("someone who watched close to 6 PM Friday gets the first email an hour after they stop, not skipped", () => {
    const p = person({ ...watched, last_watched_at: "2026-12-18T22:30:00Z" });
    expect(decideFollowup(p, "left_early", key("left_early_1"), toReceivedMap([]), ready, Date.parse("2026-12-18T23:05:00Z"))).toEqual({ due: false, reason: "waiting_inactive" });
    expect(decideFollowup(p, "left_early", key("left_early_1"), toReceivedMap([]), ready, Date.parse("2026-12-18T23:30:00Z"))).toEqual({ due: true, triggered: true });
  });

  it("the real plan on Thursday December 31: quiet hours, the deadline-day hold and the one-per-day rule all apply to the moved deadline email", () => {
    const none = toReceivedMap([]);
    const p = person(reached);
    const deadline = key("deadline_jan1");
    // Before 10 AM Eastern it is upcoming; from 10 AM until 10 PM (12 hours) it is due; after that it is closed, never sent late.
    expect(decideFollowup(p, "reached_offer", deadline, none, ready, Date.parse("2026-12-31T14:55:00Z"))).toEqual({ due: false, reason: "upcoming" });
    expect(decideFollowup(p, "reached_offer", deadline, none, ready, Date.parse("2026-12-31T15:05:00Z"))).toEqual({ due: true, triggered: false });
    // 9:30 PM Eastern on Dec 31 is inside its window but in quiet hours.
    expect(decideFollowup(p, "reached_offer", deadline, none, ready, Date.parse("2027-01-01T02:30:00Z"))).toEqual({ due: false, reason: "quiet_hours" });
    expect(decideFollowup(p, "reached_offer", deadline, none, ready, Date.parse("2027-01-01T03:00:00Z"))).toEqual({ due: false, reason: "closed" });
    expect(decideFollowup(p, "reached_offer", deadline, none, ready, Date.parse("2027-01-01T15:05:00Z"))).toEqual({ due: false, reason: "closed" });
    // The Dec 28 emails are three days earlier: no clash with the one-per-day rule.
    const hadDec28 = toReceivedMap([{ registrationId: p.id, emailKey: "reached_offer_4", status: "sent", sentAt: "2026-12-28T15:05:00Z" }]);
    expect(decideFollowup(p, "reached_offer", deadline, hadDec28, ready, Date.parse("2026-12-31T15:05:00Z")).due).toBe(true);
    // Someone who reaches the offer late on Dec 30: their first email would be due at 8 AM on Dec 31,
    // but it is held that morning so the deadline email goes first, then held for the rest of the day.
    const late = person({ ...reached, first_watched_at: "2026-12-31T02:00:00Z", last_watched_at: "2026-12-31T03:00:00Z" });
    expect(decideFollowup(late, "reached_offer", key("reached_offer_1"), none, ready, Date.parse("2026-12-31T13:05:00Z"))).toEqual({ due: false, reason: "deadline_day" });
    const hadDeadline = toReceivedMap([{ registrationId: late.id, emailKey: "deadline_jan1", status: "sent", sentAt: "2026-12-31T15:05:00Z" }]);
    expect(decideFollowup(late, "reached_offer", key("reached_offer_1"), hadDeadline, ready, Date.parse("2026-12-31T20:05:00Z"))).toEqual({ due: false, reason: "today" });
    // Anyone who buys is in no group the deadline email goes to.
    expect(decideFollowup(p, "bought", deadline, none, ready, Date.parse("2026-12-31T15:05:00Z"))).toEqual({ due: false, reason: "not_for_group" });
  });

  it("at most 5 behavioral follow-ups; the clicked-offer first email may be the one extra, once; the deadline email is outside it", () => {
    const p = person({ ...clicked, last_watched_at: "2026-12-23T14:00:00Z", offer_clicked_at: "2026-12-23T14:00:00Z" });
    const five = sent(p.id, ["no_show_1", "no_show_2", "left_early_1", "left_early_2", "left_early_3"]);
    const at = Date.parse("2026-12-23T15:00:00Z");
    expect(decideFollowup(person(watched), "left_early", key("left_early_4"), five, ready, Date.parse("2026-12-28T15:05:00Z")).due).toBe(true);
    expect(decideFollowup({ ...p, id: p.id }, "clicked_offer", key("clicked_offer_1"), five, ready, at)).toEqual({ due: true, triggered: true });
    const six = sent(p.id, ["no_show_1", "no_show_2", "left_early_1", "left_early_2", "left_early_3", "clicked_offer_1"]);
    expect(decideFollowup(p, "clicked_offer", key("deadline_jan1"), six, ready, Date.parse("2026-12-31T15:05:00Z")).due).toBe(true);
    // Any other email stops at 5, the reached-offer first email included.
    const q = person({ ...reached, last_watched_at: "2026-12-23T14:00:00Z" });
    const fiveQ = sent(q.id, ["no_show_1", "no_show_2", "left_early_1", "left_early_2", "left_early_3"]);
    expect(decideFollowup(q, "reached_offer", key("reached_offer_1"), fiveQ, ready, at)).toEqual({ due: false, reason: "limit" });
  });

  it("the clicked-offer extra in a run: someone with 5 who clicks the offer still gets its first email", async () => {
    const p = person({ ...clicked, last_watched_at: "2026-12-23T15:00:00Z", offer_clicked_at: "2026-12-23T15:00:00Z" });
    const m = memoryStore([p]);
    ["no_show_1", "no_show_2", "left_early_1", "left_early_2", "left_early_3"].forEach((k, i) =>
      m.sends.set(`${p.id}|${k}`, { status: "sent", error: null, sentAt: `2026-12-${18 + i}T23:05:00Z` }));
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date("2026-12-23T16:05:00Z"), { store: m.store, mailer, definitions: ready });
    expect(r).toMatchObject({ sent: 1, atLimit: 1 });
    expect(r.emails.find((e) => e.key === "clicked_offer_1")).toMatchObject({ due: 1, triggered: 1 });
    expect(outbox.map((x) => x.subject)).toEqual(["Ready clicked_offer_1"]);
  });

  it("each email at most once, triggered or calendar: a first email already sent at 6 PM Friday is never triggered again", () => {
    const p = person({ ...watched, last_watched_at: "2026-12-22T15:00:00Z" });
    const got = sent(p.id, ["left_early_1"], "2026-12-");
    expect(decideFollowup(p, "left_early", key("left_early_1"), got, ready, Date.parse("2026-12-23T15:00:00Z"))).toEqual({ due: false, reason: "has_it" });
  });

  it("no follow-up once the briefing has closed", () => {
    const p = person(reached);
    const closed = { closesAtIso: "2027-01-03T05:00:00Z" };
    expect(decideFollowup(p, "reached_offer", key("reached_offer_1"), toReceivedMap([]), ready, Date.parse("2027-01-03T15:00:00Z"), { config: closed })).toEqual({ due: false, reason: "briefing_closed" });
  });

  it("no follow-up once the $1 price has ended, though the briefing itself stays up", () => {
    const p = person(reached);
    const ends = Date.parse(SECOND_PAYCHECK_WEBINAR.offerEndsAtIso!);
    const at = (ms: number) => decideFollowup(p, "reached_offer", key("reached_offer_1"), toReceivedMap([]), ready, ms, { config: SECOND_PAYCHECK_WEBINAR });
    expect(at(Date.parse("2026-12-31T18:00:00Z"))).not.toMatchObject({ reason: "briefing_closed" });
    for (const ms of [ends, ends + 9 * 3600_000]) expect(at(ms)).toEqual({ due: false, reason: "briefing_closed" });
  });

  it("the admin numbers show triggered emails, held counts, clicks and watch statistics", () => {
    const a = person({ ...watched, last_watched_at: "2026-12-23T15:00:00Z" }); // left early, stopped 10 AM Dec 23
    const b = person({ ...clicked, last_watched_at: "2026-12-23T15:00:00Z", offer_clicked_at: "2026-12-23T15:00:00Z" }); // clicked 10 AM Dec 23
    const c = person();
    const toAdmin = (x: FollowupPerson): AdminRegistrantRow => ({
      id: x.id, firstName: x.first_name, email: x.email, createdAt: x.created_at, utmSource: null, utmCampaign: null, utmContent: null,
      referrer: null, flagged: false, confirmationSent: true, firstWatchedAt: x.first_watched_at, lastWatchedAt: x.last_watched_at ?? x.first_watched_at,
      maxPositionSeconds: x.max_position_seconds, offerClickedAt: x.offer_clicked_at, boughtAt: null,
    });
    const metrics = summarizeWebinarEmails({
      webinar: { startsAtIso: START },
      rows: [a, b, c].map(toAdmin),
      purchases: new Map(),
      reminderSends: [],
      // b already had an email today (Eastern), at 8:05 AM.
      followupSends: [{ registrationId: b.id, key: "no_show_3", status: "sent", sentAt: "2026-12-23T13:05:00Z" }],
      unsubscribedAt: new Map(),
      offerAtSeconds: OFFER_AT,
      offerUrl: OFFER_URL,
      now: new Date("2026-12-23T17:00:00Z"), // Wed Dec 23, noon Eastern
      followupsOn: false,
      remindersOn: false,
      definitions: ready,
      watchStats: [
        { id: a.id, pageOpenedAt: "2026-12-18T17:00:00Z", pageOpenCount: 4, visitCount: 3, watchSecondsTotal: 1500 },
        { id: b.id, pageOpenedAt: "2026-12-18T17:00:00Z", pageOpenCount: 1, visitCount: 1, watchSecondsTotal: 3300 },
        { id: c.id, pageOpenedAt: "2026-12-20T17:00:00Z", pageOpenCount: 2, visitCount: 1, watchSecondsTotal: 0 },
      ],
      clicks: [
        { registrationId: a.id, key: "left_early_2", clickedAt: "2026-12-20T15:30:00Z" },
        { registrationId: c.id, key: "no_show_2", clickedAt: "2026-12-20T17:00:00Z" },
        { registrationId: a.id, key: "no_show_2", clickedAt: "2026-12-23T16:00:00Z" },
      ],
    });
    const row = (k: string) => metrics.emails.find((e) => e.key === k)!;
    expect(row("left_early_1")).toMatchObject({ trigger: true, state: "closed", wouldGetNow: 1 });
    expect(row("clicked_offer_1")).toMatchObject({ trigger: true, wouldGetNow: 0, heldToday: 1 });
    expect(row("deadline_jan1")).toMatchObject({ deadline: true, state: "upcoming" });
    expect(row("left_early_2")).toMatchObject({ clicked: 1, watchedAfterClick: 1 });
    // a clicked no_show_2 after their last watch; c never watched.
    expect(row("no_show_2")).toMatchObject({ clicked: 2, watchedAfterClick: 0 });
    expect(row("day_before")).toMatchObject({ clicked: 0, watchedAfterClick: 0 });
    expect(metrics.watchStats).toEqual({ openedPage: 3, pageOpens: 7, openedNotWatched: 1, returnVisitors: 1, returnVisits: 2, watchSecondsTotal: 4800, watchers: 2 });
    expect(metrics.personStats[a.id]).toEqual({ opens: 4, visits: 3, watchSeconds: 1500 });
    expect(metrics.quietHoursNow).toBe(false);
    // Without the new columns or table: not available, not zero.
    const without = summarizeWebinarEmails({
      webinar: { startsAtIso: START }, rows: [a].map(toAdmin), purchases: new Map(), reminderSends: [], followupSends: [],
      unsubscribedAt: new Map(), offerAtSeconds: OFFER_AT, offerUrl: OFFER_URL, now: new Date("2026-12-23T17:00:00Z"), followupsOn: false, remindersOn: false,
    });
    expect(without.watchStats).toBeNull();
    expect(without.emails.find((e) => e.key === "no_show_1")).toMatchObject({ clicked: null, watchedAfterClick: null });
  });
});

describe("buyers and unsubscribed people never get a follow-up", () => {
  const ready = WEBINAR_FOLLOWUPS.map((d) => ({ ...d, subject: `Ready ${d.key}`, preview: "Ready", body: ["Ready copy."] }));

  it("across the whole plan, deadline email included", async () => {
    const buyerReached = person({ ...reached, email: "buyer-reached@example.test" });
    const buyerClicked = person({ ...clicked, email: "buyer-clicked@example.test" });
    const buyerNoShow = person({ email: "buyer-noshow@example.test" });
    const outReached = person({ ...reached, unsubscribed_at: "2026-12-18T19:00:00Z" });
    const outNoShow = person({ unsubscribed_at: "2026-12-18T19:00:00Z" });
    const control = person(reached);
    const outClicked = person({ ...clicked, unsubscribed_at: "2026-12-18T19:00:00Z" });
    const m = memoryStore([buyerReached, buyerClicked, buyerNoShow, outReached, outNoShow, outClicked, control], {
      "buyer-reached@example.test": ["2026-12-18T18:30:00Z"],
      "buyer-clicked@example.test": ["2026-12-18T18:30:00Z"],
      "buyer-noshow@example.test": ["2026-12-20T12:00:00Z"],
    });
    const { mailer, outbox } = fakeMailer();
    for (const d of ready) await runAt(new Date(Date.parse(d.sendAtIso) + 5 * 60_000), { store: m.store, mailer, definitions: ready });
    const recipients = new Set(outbox.map((x) => x.to));
    for (const p of [buyerReached, buyerClicked, buyerNoShow, outReached, outNoShow, outClicked]) expect(recipients.has(p.email)).toBe(false);
    expect(outbox.filter((x) => x.to === control.email).map((x) => x.subject)).toEqual([
      "Ready reached_offer_1",
      "Ready reached_offer_2",
      "Ready reached_offer_3",
      "Ready reached_offer_4",
      "Ready deadline_jan1",
    ]);
  });
});

describe("guards", () => {
  it("draft guard: a live run sends no [DRAFT] email; a dry run still counts it", async () => {
    const m = memoryStore([person(), person()]);
    const { mailer, outbox } = fakeMailer();
    const draft = def({ subject: "[DRAFT] Your replay" });
    const live = await runAt(new Date("2026-12-18T23:01:00Z"), { store: m.store, mailer, definitions: [draft] });
    expect(live).toMatchObject({ due: 2, sent: 0, refused: 2, emails: [{ key: "test_email", refused: "draft", due: 2 }] });
    expect(live.notes.join(" ")).toContain("[DRAFT]");
    expect(outbox).toHaveLength(0);
    expect(m.counters.claims).toBe(0);
    const dry = await runAt(new Date("2026-12-18T23:01:00Z"), { store: m.store, mailer, definitions: [draft], dry: true });
    expect(dry).toMatchObject({ due: 2, remaining: 2, sent: 0, emails: [{ refused: "draft", due: 2 }] });
    expect(isDraftFollowup(def({ subject: "  [DRAFT] x" }))).toBe(true);
    expect(isDraftFollowup(def({ subject: "Draft notes" }))).toBe(false);
  });

  it("draft guard looks at every word a reader sees, not just the subject", async () => {
    const marked: Array<Partial<WebinarFollowupDefinition>> = [
      { subject: "Ready [draft]" },
      { preview: "[DRAFT] preview" },
      { greeting: "Placeholder greeting {firstName}," },
      { body: ["Fine.", "Liz's placeholder text goes here."] },
      { buttonLabel: "[DRAFT] Watch" },
      { afterButton: ["PLACEHOLDER"] },
      { signOff: "Rob [DRAFT]" },
    ];
    for (const change of marked) {
      const d = def(change);
      expect(isDraftFollowup(d)).toBe(true);
      expect(followupBlockReason(d, { offerThreshold: OFFER_AT, offerUrl: OFFER_URL })).toBe("draft");
      const m = memoryStore([person()]);
      const { mailer, outbox } = fakeMailer();
      const r = await runAt(new Date("2026-12-18T23:01:00Z"), { store: m.store, mailer, definitions: [d] });
      expect(r).toMatchObject({ due: 1, sent: 0, refused: 1 });
      expect(outbox).toHaveLength(0);
    }
    // The admin-only label is not read by anyone getting the email.
    expect(isDraftFollowup(def({ label: "Placeholder label" }))).toBe(false);
    expect(isDraftFollowup(def())).toBe(false);
  });

  it("offer-time guard: without the offer time, emails for only one of reached/left early are refused and the answer says so", async () => {
    const left = person(watched);
    const sawIt = person(reached); // with no offer time this person counts as left early
    const noShow = person();
    const m = memoryStore([left, sawIt, noShow]);
    const { mailer, outbox } = fakeMailer();
    const defs = [
      def({ key: "left_only", segments: ["left_early"], subject: "Left" }),
      def({ key: "reached_only", segments: ["reached_offer", "clicked_offer"], subject: "Reached" }),
      def({ key: "no_show_only", segments: ["no_show"], subject: "NoShow" }),
    ];
    expect(followupNeedsOfferTime(defs[0])).toBe(true);
    expect(followupNeedsOfferTime(defs[1])).toBe(true);
    expect(followupNeedsOfferTime(def({ segments: ["reached_offer", "left_early"] }))).toBe(false);
    expect(followupNeedsOfferTime(defs[2])).toBe(false);
    const r = await runAt(new Date("2026-12-18T23:01:00Z"), { store: m.store, mailer, definitions: defs, offerAtSeconds: null });
    expect(r.offerTimeSet).toBe(false);
    expect(r.emails.map((e) => [e.key, e.due, e.sent, e.refused])).toEqual([
      ["left_only", 2, 0, "offer_time_not_set"],
      ["reached_only", 0, 0, "offer_time_not_set"],
      ["no_show_only", 1, 1, null],
    ]);
    expect(outbox.map((x) => x.subject)).toEqual(["NoShow"]);
    expect(r.notes.join(" ")).toMatch(/offer time is not set/);
    const dry = await runAt(new Date("2026-12-18T23:01:00Z"), { store: memoryStore([left, sawIt]).store, definitions: defs, offerAtSeconds: null, dry: true });
    expect(dry.emails[0]).toMatchObject({ due: 2, remaining: 2, refused: "offer_time_not_set" });
  });

  it("refuses offer emails when the offer link is missing", () => {
    expect(followupBlockReason(def({ buttonTarget: "offer" }), { offerThreshold: OFFER_AT, offerUrl: null })).toBe("offer_url_missing");
    expect(followupBlockReason(def({ buttonTarget: "briefing" }), { offerThreshold: OFFER_AT, offerUrl: null })).toBeNull();
  });

  it("stops at once on a refused send (429), never retries it, and stops after three failures in a row", async () => {
    const people = [person(), person(), person(), person(), person()];
    const m = memoryStore(people);
    const limited = fakeMailer((_, i) => (i === 1 ? { ok: false, error: "resend_429" } : { ok: true }));
    const r = await runAt(new Date("2026-12-18T23:01:00Z"), { store: m.store, mailer: limited.mailer, definitions: [def()] });
    expect(r).toMatchObject({ sent: 1, failed: 1, stopped: "rate_limited" });
    expect(m.sends.get(`${people[1].id}|test_email`)).toMatchObject({ status: "failed", error: "resend_429" });
    const next = await runAt(new Date("2026-12-18T23:16:00Z"), { store: m.store, mailer: limited.mailer, definitions: [def()] });
    expect(limited.outbox.filter((x) => x.to === people[1].email)).toHaveLength(1);
    expect(next.sent).toBe(3);

    const m2 = memoryStore([person(), person(), person(), person()]);
    const broken = fakeMailer(() => ({ ok: false, error: "resend_500 for someone@example.test" }));
    const r2 = await runAt(new Date("2026-12-18T23:01:00Z"), { store: m2.store, mailer: broken.mailer, definitions: [def()] });
    expect(r2).toMatchObject({ failed: 3, stopped: "failures", remaining: 1 });
    expect([...m2.sends.values()].every((s) => !String(s.error).includes("@"))).toBe(true);
  });

  it("paces sends and keeps to the run budget", async () => {
    const m = memoryStore([person(), person(), person()]);
    const pauses: number[] = [];
    const { mailer } = fakeMailer();
    const r = await runAt(new Date("2026-12-18T23:01:00Z"), {
      store: m.store,
      mailer,
      definitions: [def()],
      maxPerRun: 2,
      sleep: async (ms) => void pauses.push(ms),
    });
    expect(r).toMatchObject({ sent: 2, remaining: 1, stopped: "budget" });
    expect(pauses).toEqual([600]);
  });

  it("will not send without the unsubscribe secret", async () => {
    const m = memoryStore([person()]);
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date("2026-12-18T23:01:00Z"), { store: m.store, mailer, definitions: [def()], unsubscribeSecret: "" });
    expect(r.stopped).toBe("unsubscribe_not_configured");
    expect(outbox).toHaveLength(0);
    expect(m.counters.claims).toBe(0);
  });
});

describe("the email", () => {
  const input = { firstName: "Alex", watchToken: "a".repeat(64), unsubscribeToken: "TOKEN", config: CONFIG, offerUrl: OFFER_URL, siteUrl: SITE };

  it("reads like a personal note: no heading, and the risk line in small italics without its label (Liz, 12-16)", () => {
    const mail = buildWebinarFollowupEmail(def(), input);
    expect(mail.html).not.toContain("Limited-Time Briefing");
    expect(mail.html).not.toContain("<h1");
    expect(mail.html + mail.text).not.toContain("Standard Risk Disclosure");
    expect(mail.html).toContain("font-style:italic");
    expect(mail.html).toContain("Trading micro-cap and small-cap stocks involves substantial risk of loss");
    expect(mail.text).toContain("Trading micro-cap and small-cap stocks involves substantial risk of loss");
    // The reminders keep the branded heading and the labelled risk line.
    const reminder = buildWebinarReminderEmail("day_before", "Alex", SECOND_PAYCHECK_WEBINAR, "a".repeat(64), SITE);
    expect(reminder.html).toContain("Limited-Time Briefing");
    expect(reminder.html).toContain("Standard Risk Disclosure:");
  });

  it("fills the name, bolds **words**, links the personal page, and has a one-click unsubscribe", () => {
    const mail = buildWebinarFollowupEmail(def(), input);
    expect(mail.subject).toBe("Your replay");
    expect(mail.tag).toBe("webinar-followup");
    expect(mail.html).toContain("Hi Alex,");
    expect(mail.html).toContain("The <strong>replay</strong> is ready, Alex.");
    // The personal link says which email it came from, so opening it counts as a click on this email.
    expect(mail.html).toContain(`href="https://chat.example.test/webinar/w/${"a".repeat(64)}?e=test_email"`);
    expect(mail.html).toContain('href="https://chat.example.test/webinar/unsubscribe?t=TOKEN"');
    expect(mail.html).toContain(">Unsubscribe</a>");
    expect(mail.html).toContain("Inbox preview");
    expect(mail.text).toContain(`Watch the replay: https://chat.example.test/webinar/w/${"a".repeat(64)}?e=test_email`);
    expect(mail.text).toContain("Unsubscribe: https://chat.example.test/webinar/unsubscribe?t=TOKEN");
    expect(mail.headers).toEqual({
      "List-Unsubscribe": "<https://chat.example.test/api/webinar/unsubscribe?t=TOKEN>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(mail.html + mail.text).not.toContain("\u2014");
  });

  it("uses the offer link for offer emails and escapes names", () => {
    const mail = buildWebinarFollowupEmail(def({ buttonTarget: "offer" }), { ...input, firstName: "<b>Al</b>" });
    expect(mail.html).toContain(`href="${OFFER_URL}"`);
    expect(mail.html).not.toContain("/webinar/w/");
    expect(mail.html).toContain("&lt;b&gt;Al&lt;/b&gt;");
    expect(() => buildWebinarFollowupEmail(def({ buttonTarget: "offer" }), { ...input, offerUrl: null })).toThrow();
  });

  it("goes through Resend with the List-Unsubscribe headers", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_synthetic");
    vi.stubEnv("MEMBERS_FROM_EMAIL", "Rob <webinar@example.test>");
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response("{}", { status: 200 });
    });
    const p = person();
    const m = memoryStore([p]);
    await runAt(new Date("2026-12-18T23:01:00Z"), { store: m.store, mailer: resendMailer, definitions: [def()] });
    expect(bodies).toHaveLength(1);
    const token = webinarUnsubscribeToken(p.id, SECRET)!;
    expect(bodies[0].headers).toEqual({
      "List-Unsubscribe": `<${buildWebinarUnsubscribeOneClickUrl(token, SITE)}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(String(bodies[0].html)).toContain(buildWebinarUnsubscribeUrl(token, SITE).replace(/&/g, "&amp;"));
  });
});

describe("existing emails are unchanged", () => {
  it("confirmation and reminder emails are byte-identical to main", () => {
    const h = (s: string) => createHash("sha256").update(s).digest("hex");
    const site = () => "https://chat.example.test";
    const tok = "a".repeat(64);
    const out: Record<string, string> = {};
    for (const now of ["2026-12-10T12:00:00Z", "2026-12-19T12:00:00Z"]) {
      out[`confirmation@${now}`] = h(JSON.stringify({ ...buildWebinarConfirmationEmail("Alex", SECOND_PAYCHECK_WEBINAR, tok, site, new Date(now)), fromName: undefined }));
    }
    for (const k of WEBINAR_REMINDER_KEYS) out[k] = h(JSON.stringify({ ...buildWebinarReminderEmail(k, "Alex", SECOND_PAYCHECK_WEBINAR, tok, site), fromName: undefined }));
    // Hashes of the current emails (reminders updated to Liz’s final copy 12-16). Change on purpose only.
    expect(out).toEqual({
      "confirmation@2026-12-10T12:00:00Z": "26d640be429084d03dcb41d902be244f0b3f5767273f080c406b33b39e628bdc",
      "confirmation@2026-12-19T12:00:00Z": "431f225bd0bf5b33054d83cc6856dd3f349e9562e721c01683b8bd6e8ff82bfa",
      day_before: "e6a92a4ccf387ae2735caade30d89ed2b425504c745f4a8ecea1bb9a8488da01",
      morning_of: "fccff31a8d04da8512e40b9361a0dced1e4adf1571bf80b493685dc74f147f40",
      hour_before: "ab26951d35c72a7fceef68f3353588b84bed0554fcb03340ba5af7f428fa62e4",
      at_start: "aa9911f2651cca5ad1aa2542932b871fa431d7e4b89117e26d4a12dfbe67b552",
    });
  });

  it("a mail without headers is sent to Resend exactly as before (plus the reply-to)", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_synthetic");
    vi.stubEnv("MEMBERS_FROM_EMAIL", "Rob <webinar@example.test>");
    const raw: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      raw.push(String(init?.body));
      return new Response("{}", { status: 200 });
    });
    await resendMailer({ to: "a@example.test", subject: "S", text: "T", html: "H", tag: "webinar-reminder" });
    await resendMailer({ to: "a@example.test", subject: "S", text: "T", html: "H", tag: "webinar-reminder", headers: {} });
    const before = '{"from":"Rob <webinar@example.test>","to":["a@example.test"],"subject":"S","text":"T","html":"H","reply_to":["support@robbooker.com"],"tags":[{"name":"kind","value":"webinar-reminder"}]}';
    expect(raw).toEqual([before, before]);
  });
});

describe("unsubscribe tokens", () => {
  const id = uuid(42);

  it("a token made for a registration verifies to that registration", () => {
    const token = webinarUnsubscribeToken(id, SECRET)!;
    expect(token).toMatch(/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    expect(verifyWebinarUnsubscribeToken(token, SECRET)).toBe(id);
    expect(webinarUnsubscribeToken(id.toUpperCase(), SECRET)).toBe(token);
  });

  it("rejects invalid and tampered tokens, other secrets, and a missing secret", () => {
    const token = webinarUnsubscribeToken(id, SECRET)!;
    const [tid, sig] = token.split(".");
    const otherId = uuid(43);
    for (const bad of [
      "",
      "nonsense",
      tid,
      `${tid}.`,
      `${otherId}.${sig}`,
      `${tid}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`,
      `${tid}.${sig}x`,
      `${tid}.${sig}.extra`,
      null,
      42,
    ]) {
      expect(verifyWebinarUnsubscribeToken(bad, SECRET)).toBeNull();
    }
    expect(verifyWebinarUnsubscribeToken(token, "another-secret")).toBeNull();
    expect(verifyWebinarUnsubscribeToken(token, undefined)).toBeNull();
    expect(webinarUnsubscribeToken(id, undefined)).toBeNull();
    expect(webinarUnsubscribeToken("not-a-uuid", SECRET)).toBeNull();
  });

  it("records the unsubscribe once, never clears it, never deletes, and tells unknown links apart", async () => {
    const fake = createFollowupFakeDb({ webinar_registrations: [{ id, unsubscribed_at: null }] });
    const store = supabaseWebinarUnsubscribeStore(fake.db);
    const token = webinarUnsubscribeToken(id, SECRET)!;
    const deps = { store, secret: SECRET, now: () => new Date("2026-12-19T01:00:00Z") };
    expect(await unsubscribeFromWebinarFollowups(token, deps)).toEqual({ status: 200, body: { ok: true } });
    expect(fake.tables.webinar_registrations[0].unsubscribed_at).toBe("2026-12-19T01:00:00.000Z");
    expect(await unsubscribeFromWebinarFollowups(token, { ...deps, now: () => new Date("2026-12-20T00:00:00Z") })).toEqual({ status: 200, body: { ok: true } });
    expect(fake.tables.webinar_registrations[0].unsubscribed_at).toBe("2026-12-19T01:00:00.000Z");
    expect(await unsubscribeFromWebinarFollowups(webinarUnsubscribeToken(uuid(99), SECRET), deps)).toEqual({ status: 400, body: { ok: false, error: "invalid_link" } });
    expect(await unsubscribeFromWebinarFollowups("tampered", deps)).toEqual({ status: 400, body: { ok: false, error: "invalid_link" } });
    expect(fake.ops.some((o) => o.op === "delete")).toBe(false);
    expect(fake.tables.webinar_registrations).toHaveLength(1);
  });
});

describe("unsubscribe route", () => {
  const id = uuid(7);
  const setup = () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SECRET);
    const fake = createFollowupFakeDb({ webinar_registrations: [{ id, unsubscribed_at: null }] });
    hoisted.db = fake.db;
    return { fake, token: webinarUnsubscribeToken(id, SECRET)! };
  };
  const url = (q = "") => `https://chat.example.test/api/webinar/unsubscribe${q}`;

  it("one-click POST from a mail app (token in the address) unsubscribes", async () => {
    const { fake, token } = setup();
    const res = await POST_UNSUB(
      new NextRequest(url(`?t=${encodeURIComponent(token)}`), {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(fake.tables.webinar_registrations[0].unsubscribed_at).toBeTruthy();
  });

  it("the page's JSON POST works; a tampered token is refused and changes nothing", async () => {
    const { fake, token } = setup();
    const bad = await POST_UNSUB(new NextRequest(url(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ t: `${token}x` }) }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ ok: false, error: "invalid_link" });
    expect(fake.tables.webinar_registrations[0].unsubscribed_at).toBeNull();
    const good = await POST_UNSUB(new NextRequest(url(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ t: token }) }));
    expect(good.status).toBe(200);
    expect(fake.tables.webinar_registrations[0].unsubscribed_at).toBeTruthy();
  });

  it("the no-script form redirects back to the page; GET only redirects and writes nothing", async () => {
    const { fake, token } = setup();
    const get = await GET_UNSUB(new NextRequest(url(`?t=${encodeURIComponent(token)}`)));
    expect(get.status).toBe(303);
    expect(get.headers.get("location")).toBe(`https://chat.example.test/webinar/unsubscribe?t=${encodeURIComponent(token)}`);
    expect(fake.tables.webinar_registrations[0].unsubscribed_at).toBeNull();
    const form = await POST_UNSUB(
      new NextRequest(url(), {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ t: token, from: "page" }).toString(),
      }),
    );
    expect(form.status).toBe(303);
    expect(form.headers.get("location")).toBe("https://chat.example.test/webinar/unsubscribe?done=1");
    expect(fake.tables.webinar_registrations[0].unsubscribed_at).toBeTruthy();
  });

  it("answers 503 when the database is not there", async () => {
    const { token } = setup();
    hoisted.db = null;
    const res = await POST_UNSUB(new NextRequest(url(`?t=${encodeURIComponent(token)}`), { method: "POST", body: "List-Unsubscribe=One-Click" }));
    expect(res.status).toBe(503);
  });
});

describe("GET /api/cron/webinar-followups", () => {
  const CRON = "synthetic-followup-cron-secret";
  const cron = (query = "", auth: string | null = `Bearer ${CRON}`) =>
    GET_CRON(new NextRequest(`https://chat.robbooker.com/api/cron/webinar-followups${query}`, { headers: auth ? { authorization: auth } : {} }));

  function setup(now: string, registrations: FollowupPerson[], purchases: Array<{ email: string; at: string }> = []) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(now));
    vi.stubEnv("CRON_SECRET", CRON);
    vi.stubEnv("WEBINAR_FOLLOWUPS", "off");
    vi.stubEnv("RESEND_API_KEY", "re_synthetic");
    vi.stubEnv("MEMBERS_FROM_EMAIL", "Rob <webinar@example.test>");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SECRET);
    const fake = createFollowupFakeDb({
      webinar_registrations: registrations.map((r) => ({ ...r, webinar_slug: "second-paycheck" })),
      member_people: purchases.map((p, i) => ({ id: `person-${i}`, email: p.email })),
      member_purchases: purchases.map((p, i) => ({
        id: `purchase-${i}`,
        person_id: `person-${i}`,
        product_key: "booker-stock-club",
        status: "paid",
        refunded: false,
        livemode: true,
        created_at: p.at,
      })),
    });
    hoisted.db = fake.db;
    const outbox: unknown[] = [];
    vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
      if (!String(u).startsWith("https://api.resend.com/")) throw new Error(`Unexpected fetch ${u}`);
      outbox.push(JSON.parse(String(init?.body)));
      return new Response("{}", { status: 200 });
    });
    return { fake, outbox };
  }

  it("refuses without the cron secret", async () => {
    setup("2026-12-18T23:05:00Z", [person()]);
    expect((await cron("", null)).status).toBe(401);
    expect((await cron("", "Bearer wrong")).status).toBe(401);
    expect((await cron("?dry=1", null)).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await cron("", "Bearer ")).status).toBe(401);
  });

  it("switch off: sends nothing and reads nothing", async () => {
    const { fake, outbox } = setup("2026-12-18T23:05:00Z", [person()]);
    const res = await cron();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, sending: false });
    expect(outbox).toHaveLength(0);
    expect(fake.ops).toHaveLength(0);
  });

  it("dry run works with the switch off and answers with counts only", async () => {
    const rows = [
      person({ first_name: "Zelda", email: "zelda@example.test" }),
      person({ ...watched, first_name: "Yuri", email: "yuri@example.test" }),
      person({ first_name: "Buyer", email: "buyer@example.test" }),
      person({ flagged: true }),
    ];
    const { fake, outbox } = setup("2026-12-18T23:05:00Z", rows, [{ email: "buyer@example.test", at: "2026-12-18T18:00:00Z" }]);
    const res = await cron("?dry=1");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      sending: false,
      dry: true,
      open: ["no_show_1", "left_early_1", "reached_offer_1", "clicked_offer_1"],
      segments: { bought: 1, clicked_offer: 0, reached_offer: 0, left_early: 1, no_show: 1 },
      flaggedSkipped: 1,
      maxPerPerson: 5,
      atLimit: 0,
      quietHours: false,
      due: 2,
      sent: 0,
    });
    expect(body.emails.find((e: { key: string }) => e.key === "no_show_1")).toMatchObject({ due: 1, refused: null });
    expect(body.emails.find((e: { key: string }) => e.key === "left_early_1")).toMatchObject({ due: 1, refused: "offer_time_not_set" });
    const text = JSON.stringify(body);
    expect(text).not.toContain("@");
    for (const secret of ["Zelda", "Yuri", "Buyer", "00000000-0000-4000"]) expect(text).not.toContain(secret);
    expect(outbox).toHaveLength(0);
    expect(fake.tables.webinar_followup_sends ?? []).toHaveLength(0);
    expect(fake.ops.some((o) => o.op !== "select")).toBe(false);
  });

  it("switched on: left-early emails are refused while the offer time is not set (nobody claimed, and it says why)", async () => {
    const { fake, outbox } = setup("2026-12-18T23:05:00Z", [person({ ...watched, first_name: "Wes" }), person({ ...watched, first_name: "Vic" })]);
    vi.stubEnv("WEBINAR_FOLLOWUPS", " On ");
    const body = await (await cron()).json();
    expect(body).toMatchObject({ ok: true, sending: true, dry: false, sent: 0, refused: 2, offerTimeSet: false });
    expect(body.notes.join(" ")).toMatch(/offer time is not set/);
    expect(outbox).toHaveLength(0);
    expect(fake.tables.webinar_followup_sends ?? []).toHaveLength(0);
  });

  it("switched on: Liz's Dec 31 deadline email goes to a no-show, once, and waits until 2 PM Eastern for the date to be confirmed", async () => {
    const { fake, outbox } = setup("2026-12-31T18:59:00Z", [person({ first_name: "Nia" })]);
    vi.stubEnv("WEBINAR_FOLLOWUPS", "on");
    expect(await (await cron()).json()).toMatchObject({ ok: true, sent: 0 });
    vi.setSystemTime(new Date("2026-12-31T19:00:30Z"));
    const body = await (await cron()).json();
    expect(body).toMatchObject({ ok: true, sending: true, dry: false, sent: 1, refused: 0 });
    expect(outbox.map((m) => (m as { subject: string }).subject)).toEqual(["Here's to a wonderful 2027."]);
    expect(fake.tables.webinar_followup_sends ?? []).toHaveLength(1);
    const again = await (await cron()).json();
    expect(again).toMatchObject({ sent: 0 });
    expect(outbox).toHaveLength(1);
  });

  it("switched on: Liz's no-show email (final copy) goes to a no-show, with the tagged personal link and no greeting", async () => {
    const p = person({ first_name: "Una", email: "una@example.test" });
    const { fake, outbox } = setup("2026-12-18T23:05:00Z", [p]);
    vi.stubEnv("WEBINAR_FOLLOWUPS", "on");
    const body = await (await cron()).json();
    expect(body).toMatchObject({ ok: true, sending: true, sent: 1, refused: 0 });
    expect(outbox).toHaveLength(1);
    const mail = outbox[0] as { to: string | string[]; subject: string; html: string; text: string };
    expect(mail.subject).toBe("I left it up for you.");
    expect(mail.html).toContain(`/webinar/w/${p.watch_token}?e=no_show_1`);
    expect(mail.html).not.toContain("Hi Una");
    expect((fake.tables.webinar_followup_sends ?? []).map((r) => r.email_key)).toEqual(["no_show_1"]);
  });

  it("stops before claiming anyone when mail is not set up", async () => {
    const { fake } = setup("2026-12-18T23:05:00Z", [person()]);
    vi.stubEnv("WEBINAR_FOLLOWUPS", "on");
    vi.stubEnv("RESEND_API_KEY", "");
    const res = await cron();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, sending: true, error: "email_not_configured" });
    expect(fake.ops).toHaveLength(0);
  });

  it("the Supabase store claims each (person, email) once and records failures", async () => {
    const p = person();
    const fake = createFollowupFakeDb({ webinar_registrations: [{ ...p, webinar_slug: "second-paycheck" }] });
    const store = supabaseWebinarFollowupStore(fake.db);
    expect((await store.loadPeople("second-paycheck")).map((x) => x.id)).toEqual([p.id]);
    expect(await store.claimSend(p.id, "k1", "2026-12-18T23:00:00Z")).toBe(true);
    expect(await store.claimSend(p.id, "k1", "2026-12-18T23:00:01Z")).toBe(false);
    expect(await store.claimSend(p.id, "k2", "2026-12-18T23:00:02Z")).toBe(true);
    await store.markSendFailed(p.id, "k2", "resend_500 to x@example.test");
    expect(fake.tables.webinar_followup_sends).toEqual([
      { registration_id: p.id, email_key: "k1", sent_at: "2026-12-18T23:00:00Z", status: "sent", error: null },
      { registration_id: p.id, email_key: "k2", sent_at: "2026-12-18T23:00:02Z", status: "failed", error: "resend_500 to [redacted]" },
    ]);
    expect(await store.loadReceived([p.id])).toEqual([
      { registrationId: p.id, emailKey: "k1", status: "sent", sentAt: "2026-12-18T23:00:00Z" },
      { registrationId: p.id, emailKey: "k2", status: "failed", sentAt: "2026-12-18T23:00:02Z" },
    ]);
  });

  it("reads every send row even past the 1000-row page limit", async () => {
    const p = person();
    const many = Array.from({ length: 1200 }, (_, i) => ({ registration_id: p.id, email_key: `k${i}`, status: "sent" }));
    const fake = createFollowupFakeDb({
      webinar_registrations: [{ ...p, webinar_slug: "second-paycheck" }],
      webinar_followup_sends: many,
      webinar_reminder_sends: Array.from({ length: 1100 }, (_, i) => ({ registration_id: p.id, reminder: `r${i}`, status: "sent" })),
    });
    expect(await supabaseWebinarFollowupStore(fake.db).loadReceived([p.id])).toHaveLength(1200);
    const others = Array.from({ length: 250 }, (_, i) => uuid(5000 + i));
    expect(await supabaseWebinarFollowupStore(fake.db).loadReceived([...others, p.id])).toHaveLength(1200);
    const adminRow = { id: p.id, firstName: "A", email: p.email, createdAt: p.created_at, utmSource: null, utmCampaign: null, utmContent: null, referrer: null, flagged: false, confirmationSent: true, firstWatchedAt: null, lastWatchedAt: null, maxPositionSeconds: 0, offerClickedAt: null, boughtAt: null };
    const metrics = await loadWebinarEmailMetrics(fake.db, { slug: "second-paycheck", startsAtIso: START }, [adminRow], { offerAtSeconds: null, offerUrl: OFFER_URL, now: new Date("2026-12-19T00:00:00Z") });
    expect(metrics.people[p.id].sent).toHaveLength(2300);
  });

  it("the switch is on only for 'on'", () => {
    expect(isWebinarFollowupsEnabled("on")).toBe(true);
    expect(isWebinarFollowupsEnabled(" ON ")).toBe(true);
    for (const v of [undefined, "", "off", "true", "1", "yes"]) expect(isWebinarFollowupsEnabled(v)).toBe(false);
  });
});

describe("GET /api/admin/webinar/followups/preview", () => {
  const preview = (q: string) => GET_PREVIEW(new NextRequest(`https://chat.robbooker.com/api/admin/webinar/followups/preview${q}`));

  it("needs an admin and a known email", async () => {
    expect((await preview("?email=no_show_1")).status).toBe(401);
    hoisted.authResult = ADMIN;
    const bad = await preview("?email=nope");
    expect(bad.status).toBe(400);
    expect((await bad.json()).allowed).toEqual(WEBINAR_FOLLOWUPS.map((d) => d.key));
  });

  it("renders every follow-up for a made-up person, HTML and text", async () => {
    hoisted.authResult = ADMIN;
    for (const d of WEBINAR_FOLLOWUPS) {
      const res = await preview(`?email=${d.key}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      const html = await res.text();
      // Liz's emails have no greeting line; the placeholders still say "Hi Alex,".
      if (d.greeting) expect(html).toContain("Hi Alex,");
      else expect(html).not.toContain("Hi Alex,");
      expect(html).toContain("Unsubscribe</a>");
    }
    expect(WEBINAR_FOLLOWUPS).toHaveLength(17);
    const text = await (await preview("?email=deadline_jan1&format=text")).text();
    expect(text).toMatch(/^Subject: Here's to a wonderful 2027\./);
    expect(text).toMatch(new RegExp(`Watch the briefing \u2192?: https://\\S+/webinar/w/${"0".repeat(64)}`));
    expect(text).not.toContain("buy.stripe.com");
  });
});

describe("admin email numbers", () => {
  const admin = (p: FollowupPerson): AdminRegistrantRow => ({
    id: p.id,
    firstName: p.first_name,
    email: p.email,
    createdAt: p.created_at,
    utmSource: null,
    utmCampaign: null,
    utmContent: null,
    referrer: null,
    flagged: p.flagged,
    confirmationSent: true,
    firstWatchedAt: p.first_watched_at,
    lastWatchedAt: p.first_watched_at,
    maxPositionSeconds: p.max_position_seconds,
    offerClickedAt: p.offer_clicked_at,
    boughtAt: null,
  });

  it("counts sent and failed per email, who would get each now, segments, unsubscribes, and each person's emails", () => {
    const a = person();
    const b = person(watched);
    const c = person({ email: "buyer@example.test" });
    const d = person();
    const defs = [
      def({ key: "early", segments: ["no_show", "left_early"], sendAtIso: "2026-12-18T23:00:00Z", subject: "[DRAFT] Early" }),
      def({ key: "later", segments: ["left_early"], sendAtIso: "2026-12-19T15:00:00Z" }),
      def({ key: "gone", segments: ["no_show"], sendAtIso: "2026-12-18T05:00:00Z" }),
    ];
    const metrics = summarizeWebinarEmails({
      webinar: { startsAtIso: START },
      rows: [a, b, c, d].map(admin),
      purchases: new Map([["buyer@example.test", ["2026-12-18T18:00:00Z"]]]),
      reminderSends: [
        { registrationId: a.id, key: "day_before", status: "sent" },
        { registrationId: b.id, key: "day_before", status: "failed" },
        { registrationId: a.id, key: "at_start", status: "sent" },
      ],
      followupSends: [{ registrationId: a.id, key: "early", status: "sent" }],
      unsubscribedAt: new Map([[d.id, "2026-12-18T22:00:00Z"]]),
      offerAtSeconds: null,
      offerUrl: OFFER_URL,
      now: new Date("2026-12-19T01:00:00Z"),
      definitions: defs,
      followupsOn: false,
      remindersOn: true,
    });
    const row = (key: string) => metrics.emails.find((e) => e.key === key)!;
    expect(metrics.emails.map((e) => e.key)).toEqual([...WEBINAR_REMINDER_KEYS, "early", "later", "gone"]);
    expect(row("day_before")).toMatchObject({ kind: "reminder", sent: 1, failed: 1, sendAtIso: "2026-12-17T17:00:00.000Z" });
    expect(row("early")).toMatchObject({ state: "open", sent: 1, wouldGetNow: 1, draft: true, blocked: "draft" });
    expect(row("later")).toMatchObject({ state: "upcoming", wouldGetNow: 1, blocked: "offer_time_not_set" });
    expect(row("gone")).toMatchObject({ state: "closed", wouldGetNow: null });
    expect(metrics.segments.map((s) => [s.key, s.count])).toEqual([
      ["bought", 1],
      ["clicked_offer", 0],
      ["reached_offer", 0],
      ["left_early", 1],
      ["no_show", 2],
    ]);
    expect(metrics).toMatchObject({ unsubscribed: 1, offerTimeSet: false, followupsOn: false, remindersOn: true });
    expect(metrics.people[a.id]).toEqual({ sent: ["day_before", "at_start", "early"], failed: [] });
    expect(metrics.people[b.id]).toEqual({ sent: [], failed: ["day_before"] });
  });

  it("the admin API carries the numbers (no tokens), and the page shows them", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-19T01:00:00Z"));
    hoisted.authResult = ADMIN;
    const p = person();
    const fake = createFollowupFakeDb({
      webinar_registrations: [{ ...p, webinar_slug: "second-paycheck", updated_at: p.created_at, confirmation_sent_at: p.created_at, unsubscribed_at: null }],
      webinar_reminder_sends: [{ registration_id: p.id, reminder: "day_before", status: "sent" }],
      webinar_followup_sends: [{ registration_id: p.id, email_key: "no_show_1", status: "failed" }],
    });
    hoisted.db = fake.db;
    const res = await GET_ADMIN(new NextRequest("https://chat.robbooker.com/api/admin/webinar-registrations"));
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain(p.watch_token);
    const body = JSON.parse(raw) as { emails: WebinarEmailMetrics; rows: unknown[] };
    expect(body.emails.emails.find((e) => e.key === "no_show_1")).toMatchObject({ failed: 1, state: "open", blocked: null, draft: false });
    expect(body.emails.emails.find((e) => e.key === "deadline_jan1")).toMatchObject({ blocked: null, draft: false });
    expect(body.emails.emails.filter((e) => e.kind === "followup").map((e) => e.key)).toEqual(WEBINAR_FOLLOWUPS.map((d) => d.key));
    expect(body.emails).toMatchObject({ maxPerPerson: 5, atLimit: 0, limits: { maxPerPerson: 5, perDay: 1, clickedOfferExtra: 1, quietStartHourEt: 21, quietEndHourEt: 8, triggerDelayMinutes: 60 } });
    expect(body.emails.people[p.id]).toEqual({ sent: ["day_before"], failed: ["no_show_1"] });
    expect(Object.keys(body.rows[0] as object)).toHaveLength(10);

    // Missing follow-up table (migration not applied yet): the page still loads, numbers are null.
    fake.failTables.add("webinar_followup_sends");
    const degraded = await (await GET_ADMIN(new NextRequest("https://chat.robbooker.com/api/admin/webinar-registrations"))).json();
    expect(degraded.emails).toBeNull();
    expect(degraded.rows).toHaveLength(1);

    const html = renderToStaticMarkup(
      createElement(WebinarRegistrationsAdmin, { initialData: { ...body, rows: body.rows, emails: body.emails } as never }),
    );
    expect(html).toContain("Emails");
    expect(html).toContain('aria-label="Emails sent"');
    expect(html).toContain("Would get it now");
    expect(html).toContain("Reminder: day before");
    for (const d of WEBINAR_FOLLOWUPS) expect(html).toContain(d.label);
    expect(html).toContain("Dec 18, 2026, 6:00 PM ET");
    expect(html).toContain("or about 60 min after someone moves up into this group and stops watching");
    expect(html).toContain("Triggered");
    expect(html).toContain("Watched after click");
    expect(html).toContain("Briefing page");
    expect(html).toContain("Dec 31, 2026, 10:00 AM ET");
    expect(html).toContain("Did not watch");
    const limitText = html.replace(/<!-- -->/g, "").replace(/\s+/g, " ").replace(/&#x27;/g, "'");
    expect(limitText).toContain("Limits: at most 5 follow-ups per person (plus the deadline email; the clicked-offer first email may go 1 over, once)");
    expect(limitText).toContain("at most one per day (Eastern); none from 9 PM to 8 AM Eastern.");
    expect(limitText).toContain("A group's first email also goes about 60 minutes after someone moves up into it and stops watching.");
    expect(html).not.toContain("Draft, held");
    expect(html).toContain("Sending now");
    expect(html).toContain("Members before the start (skipped)");
    expect(html).toContain("The offer time is not set");
    expect(html).toContain("1, 1 failed");
    for (const d of WEBINAR_FOLLOWUPS) expect(html).toContain(`/api/admin/webinar/followups/preview?email=${d.key}`);
    const visible = html.replace(/<[^>]+>/g, " ");
    expect(visible).not.toContain("\u2014");
    expect(visible.toLowerCase()).not.toMatch(/\blive\b/);

    expect(html).not.toContain("Skipped: watching");
    const withSkips = { ...body.emails, emails: body.emails.emails.map((e) => (e.key === "left_early_2" ? { ...e, skippedWatching: 2 } : e)) };
    const skippedHtml = renderToStaticMarkup(createElement(WebinarRegistrationsAdmin, { initialData: { ...body, emails: withSkips } as never }));
    expect(skippedHtml.replace(/<!-- -->/g, "")).toContain("Skipped: watching 2");
    expect(skippedHtml).toContain('data-testid="skipped-watching-left_early_2"');

    const unavailable = renderToStaticMarkup(createElement(WebinarRegistrationsAdmin, { initialData: { ...body, emails: null } as never }));
    expect(unavailable).toContain("Email numbers are unavailable right now.");
  });

  it("server-only modules stay out of the client component", () => {
    const root = process.cwd();
    const client = readFileSync(path.join(root, "app/admin/webinar-registrations/WebinarRegistrationsAdmin.tsx"), "utf8");
    const importLines = client.split("\n").filter((l) => /^import /.test(l));
    for (const line of importLines.filter((l) => l.includes("emailMetrics") || l.includes("followup"))) {
      expect(line).toMatch(/^import type /);
    }
    expect(client).not.toMatch(/secondPaycheckMedia/);
    for (const file of ["lib/webinar/followups.ts", "lib/webinar/segments.ts", "lib/webinar/emailMetrics.ts", "lib/webinar/adminStats.ts"]) {
      expect(readFileSync(path.join(root, file), "utf8")).not.toMatch(/secondPaycheckMedia/);
    }
  });
});
