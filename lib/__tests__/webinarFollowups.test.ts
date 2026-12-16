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
import { WEBINAR_FOLLOWUPS, WEBINAR_FOLLOWUP_MAX_PER_PERSON, type WebinarFollowupDefinition } from "@/lib/webinar/followups";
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
        return hoisted.offerAt ?? actual.SECOND_PAYCHECK_MEDIA.offerAtSeconds;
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
  const sends = new Map<string, { status: "sent" | "failed"; error: string | null }>();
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
        .map(([k, row]) => ({ registrationId: k.split("|")[0], emailKey: k.split("|")[1], status: row.status }))
        .filter((row) => wanted.has(row.registrationId));
    },
    async claimSend(id, key) {
      counters.claims += 1;
      const k = `${id}|${key}`;
      if (sends.has(k)) return false;
      sends.set(k, { status: "sent", error: null });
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

  it("is Liz's approved plan: exactly these nine, in send order, each to one group, every button to the briefing", () => {
    expect(WEBINAR_FOLLOWUPS.map((d) => [d.key, d.label, d.segments.join(","), d.sendAtIso])).toEqual([
      ["no_show_1", "No-show: Friday afternoon", "no_show", "2026-12-18T21:00:00Z"],
      ["left_early_1", "Left early: Friday evening", "left_early", "2026-12-18T23:00:00Z"],
      ["reached_offer_1", "Reached offer: Friday evening", "reached_offer", "2026-12-18T23:00:00Z"],
      ["clicked_offer_1", "Clicked offer: Friday evening", "clicked_offer", "2026-12-18T23:00:00Z"],
      ["no_show_2", "No-show: Saturday morning", "no_show", "2026-12-19T15:00:00Z"],
      ["clicked_offer_2", "Clicked offer: Saturday", "clicked_offer", "2026-12-19T15:00:00Z"],
      ["left_early_2", "Left early: Sunday", "left_early", "2026-12-20T15:00:00Z"],
      ["reached_offer_2", "Reached offer: Sunday", "reached_offer", "2026-12-20T15:00:00Z"],
      ["reached_offer_last", "Last chance (deadline)", "reached_offer,clicked_offer", "2027-01-01T15:00:00Z"],
    ]);
    expect(WEBINAR_FOLLOWUPS.filter((d) => d.deadline).map((d) => d.key)).toEqual(["reached_offer_last"]);
    for (const d of WEBINAR_FOLLOWUPS) {
      expect(d.buttonTarget).toBe("briefing");
      expect(d.buttonLabel).toBe("Watch the briefing");
      expect(d.segments).not.toContain("bought");
    }
  });

  it("the send times are the planned Eastern times (noon premiere, 90 minutes)", () => {
    const eastern = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const at = (key: string) => eastern.format(new Date(WEBINAR_FOLLOWUPS.find((d) => d.key === key)!.sendAtIso));
    expect(eastern.format(new Date(SECOND_PAYCHECK_WEBINAR.startsAtIso!))).toBe("Fri, Dec 18, 12:00 PM");
    expect(at("no_show_1")).toBe("Fri, Dec 18, 4:00 PM");
    expect(at("no_show_2")).toBe("Sat, Dec 19, 10:00 AM");
    for (const k of ["left_early_1", "reached_offer_1", "clicked_offer_1"]) expect(at(k)).toBe("Fri, Dec 18, 6:00 PM");
    expect(at("clicked_offer_2")).toBe("Sat, Dec 19, 10:00 AM");
    for (const k of ["left_early_2", "reached_offer_2"]) expect(at(k)).toBe("Sun, Dec 20, 10:00 AM");
    expect(at("reached_offer_last")).toBe("Fri, Jan 1, 10:00 AM");
    // Every email opens after the briefing has ended (90 minutes after the start).
    for (const d of WEBINAR_FOLLOWUPS) expect(Date.parse(d.sendAtIso)).toBeGreaterThanOrEqual(START_MS + 90 * 60_000);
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

  it("caps every person at 3 follow-ups", () => {
    expect(WEBINAR_FOLLOWUP_MAX_PER_PERSON).toBe(3);
  });

  it("is all placeholders until Liz's copy is in, and has no em dashes", () => {
    for (const d of WEBINAR_FOLLOWUPS) {
      expect(isDraftFollowup(d)).toBe(true);
      const words = JSON.stringify(d);
      expect(words).not.toContain("\u2014");
    }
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
    const at = Date.parse("2026-12-18T23:00:00Z");
    const a = memoryStore([person()]);
    const sent = fakeMailer();
    expect(await runAt(new Date(at + 5 * 60_000), { store: a.store, mailer: sent.mailer, definitions: [def()] })).toMatchObject({ due: 1, sent: 1 });
    const b = memoryStore([person()]);
    const late = fakeMailer();
    expect(await runAt(new Date(at + 12 * HOUR - 10_000), { store: b.store, mailer: late.mailer, definitions: [def()] })).toMatchObject({ due: 1, sent: 0, remaining: 1 });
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
    const older = def({ key: "older", sendAtIso: "2026-12-18T23:00:00Z", subject: "Older" });
    const newer = def({ key: "newer", sendAtIso: "2026-12-19T05:00:00Z", subject: "Newer" });
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date("2026-12-19T06:00:00Z"), { store: m.store, mailer, definitions: [older, newer] });
    expect(r.open).toEqual(["older", "newer"]);
    expect(outbox.map((x) => x.subject)).toEqual(["Newer"]);
    await runAt(new Date("2026-12-19T06:15:00Z"), { store: m.store, mailer, definitions: [older, newer] });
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
      { registrationId: "c", emailKey: "no_show_1" },
      { registrationId: "c", emailKey: "no_show_2" },
      { registrationId: "c", emailKey: "reached_offer_last" },
    ]);
    expect(sentFollowupCount(received.get("a"))).toBe(2);
    expect(sentFollowupCount(received.get("nobody"))).toBe(0);
    expect(sentFollowupCount(received.get("c"))).toBe(2);
    expect(personAtFollowupLimit("a", received)).toBe(false);
    expect(personAtFollowupLimit("b", received)).toBe(true);
    expect(personAtFollowupLimit("c", received)).toBe(false);
    expect(personAtFollowupLimit("a", received, WEBINAR_FOLLOWUPS, 2)).toBe(true);
  });

  it("someone already sent 3 gets no 4th, even when a new email is open for their group, but still gets the deadline email", async () => {
    const p = person(reached);
    const m = memoryStore([p]);
    for (const k of ["a", "b", "c"]) m.sends.set(`${p.id}|${k}`, { status: "sent", error: null });
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date("2026-12-18T23:05:00Z"), { store: m.store, mailer, definitions: ready });
    expect(r).toMatchObject({ due: 0, sent: 0, atLimit: 1, maxPerPerson: 3 });
    expect(outbox).toHaveLength(0);
    expect(m.counters.claims).toBe(0);
    const deadline = await runAt(new Date("2027-01-01T15:05:00Z"), { store: m.store, mailer, definitions: ready });
    expect(deadline).toMatchObject({ due: 1, sent: 1, atLimit: 1 });
    expect(keysSentTo(outbox, p.email)).toEqual(["reached_offer_last"]);
  });

  it("a failed send does not use up the limit", async () => {
    const p = person(reached);
    const m = memoryStore([p]);
    m.sends.set(`${p.id}|a`, { status: "sent", error: null });
    m.sends.set(`${p.id}|b`, { status: "sent", error: null });
    m.sends.set(`${p.id}|c`, { status: "failed", error: "resend_500" });
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date("2026-12-18T23:05:00Z"), { store: m.store, mailer, definitions: ready });
    expect(r).toMatchObject({ sent: 1, atLimit: 0 });
    expect(keysSentTo(outbox, p.email)).toEqual(["reached_offer_1"]);
  });

  it("someone who stays in one group gets that group's emails (the deadline email goes to reached and clicked)", async () => {
    const reachedOne = person(reached);
    const noShow = person();
    const clickedOne = person(clicked);
    const leftOne = person(watched);
    const m = memoryStore([reachedOne, noShow, clickedOne, leftOne]);
    const { mailer, outbox } = fakeMailer();
    for (const def of ready) {
      await runAt(new Date(Date.parse(def.sendAtIso) + 5 * 60_000), { store: m.store, mailer, definitions: ready });
    }
    expect(keysSentTo(outbox, reachedOne.email)).toEqual(["reached_offer_1", "reached_offer_2", "reached_offer_last"]);
    expect(keysSentTo(outbox, noShow.email)).toEqual(["no_show_1", "no_show_2"]);
    expect(keysSentTo(outbox, clickedOne.email)).toEqual(["clicked_offer_1", "clicked_offer_2", "reached_offer_last"]);
    expect(keysSentTo(outbox, leftOne.email)).toEqual(["left_early_1", "left_early_2"]);
  });

  it("someone who clicked, already at 3 behavioral emails, still gets the deadline email", async () => {
    const p = person(clicked);
    const m = memoryStore([p]);
    for (const k of ["no_show_1", "no_show_2", "left_early_2"]) m.sends.set(`${p.id}|${k}`, { status: "sent", error: null });
    const { mailer, outbox } = fakeMailer();
    expect(await runAt(new Date("2027-01-01T15:05:00Z"), { store: m.store, mailer, definitions: ready })).toMatchObject({ sent: 1, atLimit: 1 });
    expect(keysSentTo(outbox, p.email)).toEqual(["reached_offer_last"]);
  });

  it("the cap stops a 4th behavioral email after group changes, and the deadline email still goes", async () => {
    // Four behavioral emails on four different Eastern days plus the deadline email, so only the cap can stop the 4th.
    const defs = [
      def({ key: "d1_no_show", segments: ["no_show"], sendAtIso: "2026-12-18T21:00:00Z", subject: "d1_no_show" }),
      def({ key: "d2_no_show", segments: ["no_show"], sendAtIso: "2026-12-19T15:00:00Z", subject: "d2_no_show" }),
      def({ key: "d3_left", segments: ["left_early"], sendAtIso: "2026-12-20T15:00:00Z", subject: "d3_left" }),
      def({ key: "d4_reached", segments: ["reached_offer"], sendAtIso: "2026-12-21T15:00:00Z", subject: "d4_reached" }),
      def({ key: "deadline", segments: ["reached_offer"], sendAtIso: "2027-01-01T15:00:00Z", subject: "deadline", deadline: true }),
    ];
    const p = person();
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    const run = (iso: string, dry = false) => runAt(new Date(iso), { store: m.store, mailer, definitions: defs, dry });
    await run("2026-12-18T21:05:00Z");
    await run("2026-12-19T15:05:00Z");
    m.people[0] = { ...m.people[0], ...watched };
    await run("2026-12-20T15:05:00Z");
    m.people[0] = { ...m.people[0], ...reached };
    expect(await run("2026-12-21T15:05:00Z", true)).toMatchObject({ due: 0, atLimit: 1 });
    expect(await run("2026-12-21T15:05:00Z")).toMatchObject({ due: 0, sent: 0, atLimit: 1 });
    expect(await run("2027-01-01T15:05:00Z")).toMatchObject({ due: 1, sent: 1, atLimit: 1 });
    expect(outbox.map((x) => x.subject)).toEqual(["d1_no_show", "d2_no_show", "d3_left", "deadline"]);
  });

  it("the real plan: no-show Friday, still a no-show Saturday, then watches to the offer: 3 behavioral, then the deadline email", async () => {
    const p = person();
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    const run = (iso: string) => runAt(new Date(iso), { store: m.store, mailer, definitions: ready });
    await run("2026-12-18T21:05:00Z");
    await run("2026-12-19T15:05:00Z");
    m.people[0] = { ...m.people[0], ...reached };
    await run("2026-12-20T15:05:00Z");
    expect(await run("2027-01-01T15:05:00Z")).toMatchObject({ sent: 1, atLimit: 1 });
    expect(keysSentTo(outbox, p.email)).toEqual(["no_show_1", "no_show_2", "reached_offer_2", "reached_offer_last"]);
  });

  it("dry runs never count towards the limit", async () => {
    const p = person(reached);
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    for (let i = 0; i < 5; i++) {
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
    expect(metrics).toMatchObject({ maxPerPerson: 3, atLimit: 1 });
    expect(metrics.emails.find((e) => e.key === "reached_offer_1")).toMatchObject({ state: "upcoming", wouldGetNow: 1 });
  });
});

describe("one follow-up per person per Eastern day", () => {
  const ready = WEBINAR_FOLLOWUPS.map((d) => ({ ...d, subject: `Ready ${d.key}`, preview: "Ready", body: ["Ready copy."] }));
  const keysSentTo = (outbox: Mail[], to: string) => outbox.filter((x) => x.to === to).map((x) => x.subject.replace("Ready ", ""));

  it("the Friday 4 PM no-show who then watches does not get the Friday 6 PM left-early email; Sunday's comes", async () => {
    const p = person();
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    const run = (iso: string) => runAt(new Date(iso), { store: m.store, mailer, definitions: ready });
    await run("2026-12-18T21:05:00Z"); // Fri 4:05 PM ET: no_show_1
    m.people[0] = { ...m.people[0], ...watched };
    const sameDay = await run("2026-12-18T23:05:00Z"); // Fri 6:05 PM ET: left_early_1 is the same day
    expect(sameDay).toMatchObject({ due: 0, sent: 0 });
    await run("2026-12-19T03:30:00Z"); // Fri 10:30 PM ET, still open, still Friday
    await run("2026-12-19T15:05:00Z"); // Sat: nothing for left early
    await run("2026-12-20T15:05:00Z"); // Sun: left_early_2
    expect(keysSentTo(outbox, p.email)).toEqual(["no_show_1", "left_early_2"]);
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

  it("at the Eastern midnight boundary: 11:59 PM ET is the same day as 6 PM, 12:00 AM ET is the next", async () => {
    const defs = [
      def({ key: "fri_6pm", sendAtIso: "2026-12-18T23:00:00Z", subject: "fri_6pm" }),
      def({ key: "fri_1159pm", sendAtIso: "2026-12-19T04:59:00Z", subject: "fri_1159pm" }), // UTC Saturday, Eastern Friday
      def({ key: "sat_midnight", sendAtIso: "2026-12-19T05:00:00Z", subject: "sat_midnight" }), // UTC Saturday, Eastern Saturday
    ];
    const p = person();
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    await runAt(new Date("2026-12-18T23:05:00Z"), { store: m.store, mailer, definitions: defs });
    expect(await runAt(new Date("2026-12-19T04:59:30Z"), { store: m.store, mailer, definitions: defs })).toMatchObject({ due: 0, sent: 0 });
    await runAt(new Date("2026-12-19T05:00:30Z"), { store: m.store, mailer, definitions: defs });
    expect(outbox.map((x) => x.subject)).toEqual(["fri_6pm", "sat_midnight"]);
  });

  it("applies to the deadline email too", async () => {
    const defs = [
      def({ key: "jan1_morning", segments: ["reached_offer"], sendAtIso: "2027-01-01T13:00:00Z", subject: "jan1_morning" }),
      def({ key: "deadline", segments: ["reached_offer"], sendAtIso: "2027-01-01T15:00:00Z", subject: "deadline", deadline: true }),
    ];
    const p = person(reached);
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    await runAt(new Date("2027-01-01T13:05:00Z"), { store: m.store, mailer, definitions: defs });
    expect(await runAt(new Date("2027-01-01T15:05:00Z"), { store: m.store, mailer, definitions: defs })).toMatchObject({ due: 0, sent: 0 });
    expect(outbox.map((x) => x.subject)).toEqual(["jan1_morning"]);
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

  it("last active 61 minutes before the send time: sent", async () => {
    const p = person({ ...watched, last_watched_at: at(SEND_MS - 61 * 60_000) });
    const m = memoryStore([p]);
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date(SEND_MS + 5 * 60_000), { store: m.store, mailer, definitions: ready });
    expect(r.emails.find((e) => e.key === "left_early_2")).toMatchObject({ due: 1, sent: 1, skippedWatching: 0 });
    expect(keysSentTo(outbox, p.email)).toEqual(["left_early_2"]);
  });

  it("active after the send time, during the window: skipped for good, not sent later in the window", async () => {
    const p = person({ ...watched, last_watched_at: "2026-12-18T17:40:00Z" });
    const m = memoryStore([p]);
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
    const deadlineMs = Date.parse("2027-01-01T15:00:00Z");
    const watching = person({ ...reached, last_watched_at: at(deadlineMs - 5 * 60_000) });
    const notWatching = person(reached);
    const m = memoryStore([watching, notWatching]);
    const { mailer, outbox } = fakeMailer();
    const r = await runAt(new Date(deadlineMs + 5 * 60_000), { store: m.store, mailer, definitions: ready });
    expect(r.emails.find((e) => e.key === "reached_offer_last")).toMatchObject({ due: 1, sent: 1, skippedWatching: 1 });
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
      followupSends: [],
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
      "Ready reached_offer_last",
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
    expect(m.sends.get(`${people[1].id}|test_email`)).toEqual({ status: "failed", error: "resend_429" });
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

  it("fills the name, bolds **words**, links the personal page, and has a one-click unsubscribe", () => {
    const mail = buildWebinarFollowupEmail(def(), input);
    expect(mail.subject).toBe("Your replay");
    expect(mail.tag).toBe("webinar-followup");
    expect(mail.html).toContain("Hi Alex,");
    expect(mail.html).toContain("The <strong>replay</strong> is ready, Alex.");
    expect(mail.html).toContain(`href="https://chat.example.test/webinar/w/${"a".repeat(64)}"`);
    expect(mail.html).toContain('href="https://chat.example.test/webinar/unsubscribe?t=TOKEN"');
    expect(mail.html).toContain(">Unsubscribe</a>");
    expect(mail.html).toContain("Inbox preview");
    expect(mail.text).toContain("Watch the replay: https://chat.example.test/webinar/w/");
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
      day_before: "529b89558449c7eef28db936c0926cd04c97a0818517899f91a8e09aa2e76096",
      morning_of: "291cf2119a5a976f8c916699ba00015ff96ee03daeaa55da73d0a9f94e856d31",
      hour_before: "3de6fe1ea572b1037f9bcc31e40b43587adb8e7ce4d3bb01c8bcaee1aa6b63c0",
      at_start: "d0ea1d3080fc741c163b637f43e348a17d45df8584e676d080d9f7633c9c4969",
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
      maxPerPerson: 3,
      atLimit: 0,
      due: 2,
      sent: 0,
    });
    expect(body.emails.find((e: { key: string }) => e.key === "no_show_1")).toMatchObject({ due: 1, refused: "draft" });
    expect(body.emails.find((e: { key: string }) => e.key === "left_early_1")).toMatchObject({ due: 1, refused: "draft" });
    const text = JSON.stringify(body);
    expect(text).not.toContain("@");
    for (const secret of ["Zelda", "Yuri", "Buyer", "00000000-0000-4000"]) expect(text).not.toContain(secret);
    expect(outbox).toHaveLength(0);
    expect(fake.tables.webinar_followup_sends ?? []).toHaveLength(0);
    expect(fake.ops.some((o) => o.op !== "select")).toBe(false);
  });

  it("switched on with only [DRAFT] emails: refuses them all, claims nobody, and says why", async () => {
    const { fake, outbox } = setup("2026-12-18T23:05:00Z", [person(), person(watched)]);
    vi.stubEnv("WEBINAR_FOLLOWUPS", " On ");
    const body = await (await cron()).json();
    expect(body).toMatchObject({ ok: true, sending: true, dry: false, sent: 0, refused: 2, offerTimeSet: false });
    expect(body.notes.join(" ")).toMatch(/DRAFT/);
    expect(body.notes.join(" ")).toMatch(/offer time is not set/);
    expect(outbox).toHaveLength(0);
    expect(fake.tables.webinar_followup_sends ?? []).toHaveLength(0);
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
      { registrationId: p.id, emailKey: "k1", status: "sent" },
      { registrationId: p.id, emailKey: "k2", status: "failed" },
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
      expect(html).toContain("Hi Alex,");
      expect(html).toContain("Unsubscribe</a>");
    }
    expect(WEBINAR_FOLLOWUPS).toHaveLength(9);
    const text = await (await preview("?email=reached_offer_last&format=text")).text();
    expect(text).toMatch(/^Subject: \[DRAFT\] /);
    expect(text).toMatch(new RegExp(`Watch the briefing: https://\\S+/webinar/w/${"0".repeat(64)}`));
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
    expect(body.emails.emails.find((e) => e.key === "no_show_1")).toMatchObject({ failed: 1, state: "open", blocked: "draft" });
    expect(body.emails.emails.filter((e) => e.kind === "followup").map((e) => e.key)).toEqual(WEBINAR_FOLLOWUPS.map((d) => d.key));
    expect(body.emails).toMatchObject({ maxPerPerson: 3, atLimit: 0 });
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
    expect(html).toContain("Dec 18, 2026, 4:00 PM ET");
    expect(html).toContain("Jan 1, 2027, 10:00 AM ET");
    expect(html).toContain("Did not watch");
    expect(html.replace(/<!-- -->/g, "")).toContain("Limit: at most 3 follow-ups per person (plus the deadline email)");
    expect(html.replace(/<!-- -->/g, "").replace(/\s+/g, " ")).toContain("and at most one per day (Eastern)");
    expect(html).toContain("Draft, held");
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
