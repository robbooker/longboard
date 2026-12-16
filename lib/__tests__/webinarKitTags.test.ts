import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthResult } from "@/lib/auth";
import { hasReachedOffer, offerThresholdSeconds, type WebinarRegistrationRow } from "@/lib/webinar/adminStats";
import { kitHttpClient, type KitClient, type KitResult, type KitTag } from "@/lib/webinar/kitClient";
import {
  KIT_MAX_FAILURES_PER_PERSON,
  WEBINAR_KIT_TAG_NAMES,
  getWebinarKitTagWindow,
  isInWebinarKitTagWindow,
  isWebinarKitTagsEnabled,
  planWebinarKitChanges,
  runWebinarKitTags,
  sanitizeKitError,
  segmentForRegistration,
  skipReasonForRegistration,
  wasMemberBeforeStart,
  type WebinarKitSegment,
  type WebinarKitTagState,
  type WebinarKitTagStore,
} from "@/lib/webinar/kitTags";
import { supabaseWebinarKitTagStore } from "@/lib/webinar/kitTagsStore";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";
import type { SupabaseClient } from "@supabase/supabase-js";

const hoisted = vi.hoisted(() => ({
  store: null as WebinarKitTagStore | null,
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

vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => ({}) }));
vi.mock("@/lib/auth", () => ({ requireAdmin: async () => hoisted.authResult }));
vi.mock("@/lib/webinar/kitTagsStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/webinar/kitTagsStore")>();
  return {
    ...actual,
    supabaseWebinarKitTagStore: (db: SupabaseClient) => hoisted.store ?? actual.supabaseWebinarKitTagStore(db),
  };
});

import { GET as GET_CRON } from "@/app/api/cron/webinar-kit-tags/route";

const START = "2026-12-18T17:00:00Z";
const START_MS = Date.parse(START);
const HOUR = 60 * 60 * 1000;
const IN_WINDOW = new Date(START_MS + 3 * HOUR);
const OFFER_AT = 3000;
const CONFIG = { slug: "second-paycheck", startsAtIso: START };

let nextId = 1;
function reg(overrides: Partial<WebinarRegistrationRow> = {}): WebinarRegistrationRow {
  const n = nextId++;
  return {
    id: `reg-${String(n).padStart(4, "0")}`,
    webinar_slug: "second-paycheck",
    first_name: `Person${n}`,
    email: `person${n}@example.test`,
    utm_source: null,
    utm_medium: null,
    utm_campaign: null,
    utm_content: null,
    utm_term: null,
    referrer: null,
    flagged: false,
    confirmation_sent_at: null,
    created_at: `2026-12-10T12:00:${String(n % 60).padStart(2, "0")}Z`,
    updated_at: "2026-12-10T12:00:00Z",
    first_watched_at: null,
    last_watched_at: null,
    max_position_seconds: 0,
    offer_clicked_at: null,
    ...overrides,
  };
}

const watched = { first_watched_at: "2026-12-18T17:01:00Z", max_position_seconds: 600 };
const reached = { first_watched_at: "2026-12-18T17:01:00Z", max_position_seconds: OFFER_AT };
const clicked = { ...reached, offer_clicked_at: "2026-12-18T17:52:00Z" };

type MemoryRow = {
  segment: WebinarKitSegment | null;
  subscriberSyncedAt: string | null;
  failures: number;
  claimId: string | null;
  claimedAt: string | null;
  lastError: string | null;
};

/** In-memory store with the same claim rule as webinar_kit_tag_claim() in the migration. */
function memoryStore(rows: WebinarRegistrationRow[], purchases: Record<string, string[]> = {}) {
  const table = new Map<string, MemoryRow>();
  const counters = { claims: 0, loads: 0 };
  const store: WebinarKitTagStore = {
    async loadRegistrations() {
      counters.loads += 1;
      return rows;
    },
    async loadPurchases() {
      const out = new Map<string, string[]>();
      for (const [email, times] of Object.entries(purchases)) {
        if (times.length) out.set(email.toLowerCase(), [...times]);
      }
      return out;
    },
    async loadStates(ids) {
      const out: WebinarKitTagState[] = [];
      for (const id of ids) {
        const row = table.get(id);
        if (row) out.push({ registrationId: id, segment: row.segment, subscriberSyncedAt: row.subscriberSyncedAt, failures: row.failures });
      }
      return out;
    },
    async claim(id, expected, claimId, nowIso) {
      counters.claims += 1;
      const row = table.get(id);
      if (!row) {
        if (expected !== null) return false;
        table.set(id, { segment: null, subscriberSyncedAt: null, failures: 0, claimId, claimedAt: nowIso, lastError: null });
        return true;
      }
      const stale = row.claimedAt !== null && Date.parse(row.claimedAt) < Date.parse(nowIso) - 15 * 60 * 1000;
      if (row.segment !== expected || (row.claimId !== null && !stale)) return false;
      row.claimId = claimId;
      row.claimedAt = nowIso;
      return true;
    },
    async markSubscriberSynced(id, claimId, nowIso) {
      const row = table.get(id);
      if (row && row.claimId === claimId) row.subscriberSyncedAt = nowIso;
    },
    async finish(id, claimId, segment) {
      const row = table.get(id);
      if (!row || row.claimId !== claimId) return;
      if (row.segment === "bought" && segment !== "bought") throw new Error("bought is final");
      Object.assign(row, { segment, claimId: null, claimedAt: null, failures: 0, lastError: null });
    },
    async fail(id, claimId, error, failures) {
      const row = table.get(id);
      if (!row || row.claimId !== claimId) return;
      Object.assign(row, { claimId: null, claimedAt: null, failures, lastError: error });
    },
  };
  return { store, table, counters };
}

type KitCall = { op: string; tag?: string; email?: string };

/** Fake Kit: keeps tags and who has them; `respond` can make any call fail. */
function fakeKit(options: { tags?: KitTag[]; respond?: (call: KitCall, index: number) => number | null; delay?: () => Promise<void> } = {}) {
  const tags: KitTag[] = [...(options.tags ?? [])];
  const has = new Map<string, Set<string>>();
  const subscribers = new Map<string, string>();
  const calls: KitCall[] = [];
  let nextTagId = 1000;
  const nameOf = (id: number) => tags.find((t) => t.id === id)?.name ?? `#${id}`;
  const run = async <T>(call: KitCall, ok: () => T): Promise<KitResult<T>> => {
    calls.push(call);
    if (options.delay) await options.delay();
    const status = options.respond?.(call, calls.length - 1) ?? null;
    if (status !== null) return { ok: false, status, error: `kit_${status}_${call.op}` };
    return { ok: true, value: ok() };
  };
  const client: KitClient = {
    upsertSubscriber: (email, firstName) => run({ op: "upsert", email }, () => {
      subscribers.set(email, firstName);
      return null;
    }),
    listTags: () => run({ op: "list" }, () => ({ tags: [...tags], nextCursor: null })),
    createTag: (name) => run({ op: "create", tag: name }, () => {
      const tag = { id: nextTagId++, name };
      tags.push(tag);
      return tag;
    }),
    tagSubscriber: (tagId, email) => run({ op: "tag", tag: nameOf(tagId), email }, () => {
      if (!subscribers.has(email)) throw new Error("tagging someone Kit does not know");
      if (!has.has(email)) has.set(email, new Set());
      has.get(email)!.add(nameOf(tagId));
      return null;
    }),
    untagSubscriber: (tagId, email) => run({ op: "untag", tag: nameOf(tagId), email }, () => {
      has.get(email)?.delete(nameOf(tagId));
      return null;
    }),
  };
  const tagsOf = (email: string) => [...(has.get(email) ?? [])].sort();
  return { client, calls, tags, tagsOf, subscribers };
}

function runAt(now: Date, deps: Partial<Parameters<typeof runWebinarKitTags>[0]> & { store: WebinarKitTagStore }) {
  return runWebinarKitTags({
    config: CONFIG,
    offerAtSeconds: OFFER_AT,
    now: () => now,
    sleep: async () => {},
    ...deps,
  });
}

const ctx = (purchases: Record<string, string[]> = {}, threshold: number | null = OFFER_AT) => ({
  startsAtIso: START,
  offerThreshold: threshold,
  purchases: new Map(Object.entries(purchases)),
});

describe("segment rules", () => {
  it("puts each registrant in exactly one segment", () => {
    expect(segmentForRegistration(reg(), ctx())).toBe("no_show");
    expect(segmentForRegistration(reg(watched), ctx())).toBe("left_early");
    expect(segmentForRegistration(reg(reached), ctx())).toBe("reached_offer");
    expect(segmentForRegistration(reg({ ...reached, max_position_seconds: OFFER_AT + 500 }), ctx())).toBe("reached_offer");
    expect(segmentForRegistration(reg({ ...reached, max_position_seconds: OFFER_AT - 1 }), ctx())).toBe("left_early");
    expect(segmentForRegistration(reg(clicked), ctx())).toBe("clicked_offer");
    const buyer = reg({ email: "buyer@example.test" });
    expect(segmentForRegistration(buyer, ctx({ "buyer@example.test": ["2026-12-18T18:00:00Z"] }))).toBe("bought");
  });

  it("follows the precedence bought > clicked > reached > left early > no-show", () => {
    const p = { "b@example.test": ["2026-12-18T18:00:00Z"] };
    expect(segmentForRegistration(reg({ ...clicked, email: "b@example.test" }), ctx(p))).toBe("bought");
    // A buyer who never opened the page is still a buyer.
    expect(segmentForRegistration(reg({ email: "b@example.test" }), ctx(p))).toBe("bought");
    // Clicked without reaching the offer point (e.g. skipped there) is still a click.
    expect(segmentForRegistration(reg({ ...watched, offer_clicked_at: "2026-12-18T17:30:00Z" }), ctx())).toBe("clicked_offer");
  });

  it("skips flagged registrations entirely", () => {
    const p = { "f@example.test": ["2026-12-18T18:00:00Z"] };
    expect(segmentForRegistration(reg({ ...clicked, flagged: true, email: "f@example.test" }), ctx(p))).toBeNull();
    const plan = planWebinarKitChanges([reg({ flagged: true }), reg()], new Map(), ctx());
    expect(plan.flaggedSkipped).toBe(1);
    expect(plan.changes).toHaveLength(1);
    expect(plan.segments).toEqual({ bought: 0, clicked_offer: 0, reached_offer: 0, left_early: 0, no_show: 1 });
  });

  it("matches the buyer by email ignoring case", () => {
    const p = { "mixed@example.test": ["2026-12-18T18:00:00Z"] };
    expect(segmentForRegistration(reg({ email: "Mixed@Example.TEST" }), ctx(p))).toBe("bought");
    expect(segmentForRegistration(reg({ email: "  mixed@example.test " }), ctx(p))).toBe("bought");
    expect(segmentForRegistration(reg({ email: "other@example.test" }), ctx(p))).toBe("no_show");
  });

  it("counts a purchase at or after the start as bought; one before the start means already a member", () => {
    const before = { "x@example.test": ["2026-12-18T16:59:59Z"] };
    const exact = { "x@example.test": [START] };
    expect(segmentForRegistration(reg({ email: "x@example.test" }), ctx(exact))).toBe("bought");
    expect(segmentForRegistration(reg({ email: "x@example.test", ...clicked }), ctx(exact))).toBe("bought");
    // Not bought at the webinar: they were already a member, so they are skipped entirely.
    expect(segmentForRegistration(reg({ email: "x@example.test" }), ctx(before))).toBeNull();
    expect(skipReasonForRegistration(reg({ email: "x@example.test" }), ctx(before))).toBe("member");
    expect(skipReasonForRegistration(reg({ email: "x@example.test" }), ctx(exact))).toBeNull();
  });

  it("skips anyone who was already a member before the start, whatever they did", () => {
    const p = { "member@example.test": ["2025-06-01T12:00:00Z", "2026-12-18T18:00:00Z"] };
    for (const what of [{}, watched, reached, clicked]) {
      expect(segmentForRegistration(reg({ email: "Member@Example.test", ...what }), ctx(p))).toBeNull();
    }
    expect(wasMemberBeforeStart("member@example.test", START, new Map(Object.entries(p)))).toBe(true);
    expect(wasMemberBeforeStart("member@example.test", START, new Map([["member@example.test", "2026-12-18T18:00:00Z"]]))).toBe(false);
    expect(wasMemberBeforeStart("nobody@example.test", START, new Map(Object.entries(p)))).toBe(false);
    // Flagged wins over member, so each skipped person is counted once.
    expect(skipReasonForRegistration(reg({ email: "member@example.test", flagged: true }), ctx(p))).toBe("flagged");
    const plan = planWebinarKitChanges(
      [reg({ email: "member@example.test", ...clicked }), reg({ email: "member@example.test", flagged: true }), reg()],
      new Map(),
      ctx(p),
    );
    expect(plan).toMatchObject({ alreadyMembers: 1, flaggedSkipped: 1 });
    expect(plan.changes).toHaveLength(1);
    expect(plan.segments).toEqual({ bought: 0, clicked_offer: 0, reached_offer: 0, left_early: 0, no_show: 1 });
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

  it("keeps the tag names in one map", () => {
    expect(WEBINAR_KIT_TAG_NAMES).toEqual({
      bought: "SP Bought",
      clicked_offer: "SP Clicked offer",
      reached_offer: "SP Reached offer",
      left_early: "SP Left early",
      no_show: "SP No-show",
    });
  });
});

describe("switch and window", () => {
  it("is on only for 'on' (trimmed, any case)", () => {
    expect(isWebinarKitTagsEnabled("on")).toBe(true);
    expect(isWebinarKitTagsEnabled("  ON ")).toBe(true);
    for (const v of [undefined, "", "off", "true", "1", "onn"]) expect(isWebinarKitTagsEnabled(v)).toBe(false);
  });

  it("runs from start + 2 hours until start + 14 days", () => {
    expect(getWebinarKitTagWindow(SECOND_PAYCHECK_WEBINAR)).toEqual({
      opensAtMs: Date.parse("2026-12-18T19:00:00Z"),
      closesAtMs: Date.parse("2027-01-01T17:00:00Z"),
    });
    expect(isInWebinarKitTagWindow(CONFIG, new Date("2026-12-18T18:59:59Z"))).toBe(false);
    expect(isInWebinarKitTagWindow(CONFIG, new Date("2026-12-18T19:00:00Z"))).toBe(true);
    expect(isInWebinarKitTagWindow(CONFIG, new Date("2027-01-01T16:59:59Z"))).toBe(true);
    expect(isInWebinarKitTagWindow(CONFIG, new Date("2027-01-01T17:00:00Z"))).toBe(false);
    expect(isInWebinarKitTagWindow({ startsAtIso: null }, IN_WINDOW)).toBe(false);
  });

  it("does nothing before start + 2 hours or after start + 14 days", async () => {
    for (const when of ["2026-12-18T18:30:00Z", "2027-01-02T00:00:00Z"]) {
      const { store, counters } = memoryStore([reg(), reg(clicked)]);
      const kit = fakeKit();
      const result = await runAt(new Date(when), { store, kit: kit.client });
      expect(result.stopped).toBe("outside_window");
      expect(result.inWindow).toBe(false);
      expect(kit.calls).toHaveLength(0);
      expect(counters.loads).toBe(0);
      expect(counters.claims).toBe(0);
    }
  });
});

describe("dry run", () => {
  it("counts segments and changes, claims nobody and calls Kit never", async () => {
    const rows = [reg(), reg(), reg(watched), reg(reached), reg(clicked), reg({ email: "buy@example.test" }), reg({ flagged: true })];
    const { store, table, counters } = memoryStore(rows, { "buy@example.test": ["2026-12-18T18:10:00Z"] });
    const kit = fakeKit();
    const result = await runAt(IN_WINDOW, { store, kit: kit.client, dry: true });
    expect(result).toMatchObject({
      inWindow: true,
      offerTimeSet: true,
      segments: { bought: 1, clicked_offer: 1, reached_offer: 1, left_early: 1, no_show: 2 },
      flaggedSkipped: 1,
      due: 6,
      remaining: 6,
      newSubscribers: 6,
      done: 0,
      kitCalls: 0,
      moves: { "none>bought": 1, "none>clicked_offer": 1, "none>reached_offer": 1, "none>left_early": 1, "none>no_show": 2 },
    });
    expect(kit.calls).toHaveLength(0);
    expect(counters.claims).toBe(0);
    expect(table.size).toBe(0);
    expect(JSON.stringify(result)).not.toMatch(/@|Person/);
  });

  it("still previews outside the window", async () => {
    const { store } = memoryStore([reg()]);
    const result = await runAt(new Date("2026-12-17T12:00:00Z"), { store, kit: fakeKit().client, dry: true });
    expect(result.inWindow).toBe(false);
    expect(result.segments.no_show).toBe(1);
    expect(result.due).toBe(1);
  });
});

describe("live run", () => {
  it("first time: upserts the subscriber with the first name, then adds the tag", async () => {
    const person = reg({ first_name: "Alice", email: "alice@example.test" });
    const { store, table } = memoryStore([person]);
    const kit = fakeKit({ tags: [{ id: 7, name: "SP No-show" }] });
    const result = await runAt(IN_WINDOW, { store, kit: kit.client });
    expect(kit.calls.map((c) => `${c.op}${c.tag ? `:${c.tag}` : ""}`)).toEqual(["list", "upsert", "tag:SP No-show"]);
    expect(kit.subscribers.get("alice@example.test")).toBe("Alice");
    expect(kit.tagsOf("alice@example.test")).toEqual(["SP No-show"]);
    expect(table.get(person.id)).toMatchObject({ segment: "no_show", claimId: null, failures: 0 });
    expect(table.get(person.id)?.subscriberSyncedAt).toBeTruthy();
    expect(result).toMatchObject({ done: 1, failed: 0, remaining: 0, kitCalls: 3, stopped: null });
  });

  it("creates a missing tag once per run", async () => {
    const { store } = memoryStore([reg(), reg()]);
    const kit = fakeKit();
    await runAt(IN_WINDOW, { store, kit: kit.client });
    expect(kit.calls.filter((c) => c.op === "create").map((c) => c.tag)).toEqual(["SP No-show"]);
    expect(kit.calls.filter((c) => c.op === "list")).toHaveLength(1);
  });

  it("makes zero Kit calls for people whose segment did not change", async () => {
    const rows = [reg(), reg(watched), reg(clicked)];
    const { store } = memoryStore(rows);
    const kit = fakeKit();
    await runAt(IN_WINDOW, { store, kit: kit.client });
    const before = kit.calls.length;
    const again = await runAt(new Date(IN_WINDOW.getTime() + 30 * 60 * 1000), { store, kit: kit.client });
    expect(kit.calls.length).toBe(before);
    expect(again).toMatchObject({ due: 0, unchanged: 3, kitCalls: 0, done: 0 });
  });

  it("moves a no-show who watches later: adds the new tag, then removes the old one", async () => {
    const person = reg({ email: "late@example.test" });
    const rows = [person];
    const { store, table } = memoryStore(rows);
    const kit = fakeKit();
    await runAt(IN_WINDOW, { store, kit: kit.client });
    expect(kit.tagsOf("late@example.test")).toEqual(["SP No-show"]);

    rows[0] = { ...person, ...watched };
    kit.calls.length = 0;
    const result = await runAt(new Date(IN_WINDOW.getTime() + HOUR), { store, kit: kit.client });
    expect(kit.calls.map((c) => `${c.op}:${c.tag ?? ""}`)).toEqual(["list:", "create:SP Left early", "tag:SP Left early", "untag:SP No-show"]);
    expect(kit.tagsOf("late@example.test")).toEqual(["SP Left early"]);
    expect(table.get(person.id)?.segment).toBe("left_early");
    expect(result.moves).toEqual({ "no_show>left_early": 1 });
    // No second subscriber upsert for someone already sent.
    expect(kit.calls.some((c) => c.op === "upsert")).toBe(false);
  });

  it("keeps Bought: a buyer whose purchase later drops out is not moved back", async () => {
    const person = reg({ ...clicked, email: "buyer@example.test" });
    const purchases: Record<string, string[]> = { "buyer@example.test": ["2026-12-18T18:30:00Z"] };
    const { store, table } = memoryStore([person], purchases);
    const kit = fakeKit();
    await runAt(IN_WINDOW, { store, kit: kit.client });
    expect(table.get(person.id)?.segment).toBe("bought");

    delete purchases["buyer@example.test"]; // e.g. refunded
    kit.calls.length = 0;
    const result = await runAt(new Date(IN_WINDOW.getTime() + HOUR), { store, kit: kit.client });
    expect(kit.calls).toHaveLength(0);
    expect(result).toMatchObject({ due: 0, unchanged: 1 });
    expect(result.segments.clicked_offer).toBe(1);
    expect(table.get(person.id)?.segment).toBe("bought");
  });

  it("moves a clicker who buys to Bought, removing the click tag", async () => {
    const person = reg({ ...clicked, email: "c@example.test" });
    const purchases: Record<string, string[]> = {};
    const { store } = memoryStore([person], purchases);
    const kit = fakeKit();
    await runAt(IN_WINDOW, { store, kit: kit.client });
    purchases["c@example.test"] = ["2026-12-19T10:00:00Z"];
    kit.calls.length = 0;
    await runAt(new Date("2026-12-19T11:00:00Z"), { store, kit: kit.client });
    expect(kit.calls.map((c) => `${c.op}:${c.tag ?? ""}`)).toEqual(["list:", "create:SP Bought", "tag:SP Bought", "untag:SP Clicked offer"]);
    expect(kit.tagsOf("c@example.test")).toEqual(["SP Bought"]);
  });

  it("makes no Kit call for someone who was already a member before the start", async () => {
    const member = reg({ ...clicked, email: "old-member@example.test" });
    const { store, table } = memoryStore([member], { "old-member@example.test": ["2026-03-01T12:00:00Z"] });
    const kit = fakeKit();
    const result = await runAt(IN_WINDOW, { store, kit: kit.client });
    expect(result).toMatchObject({ alreadyMembers: 1, due: 0, done: 0, kitCalls: 0 });
    expect(kit.calls).toHaveLength(0);
    expect(table.has(member.id)).toBe(false);
  });

  it("tags buyers first", async () => {
    const rows = [reg(), reg(watched), reg({ email: "buyer2@example.test" })];
    const { store } = memoryStore(rows, { "buyer2@example.test": ["2026-12-18T18:00:00Z"] });
    const kit = fakeKit();
    await runAt(IN_WINDOW, { store, kit: kit.client });
    expect(kit.calls.filter((c) => c.op === "tag").map((c) => c.tag)).toEqual(["SP Bought", "SP Left early", "SP No-show"]);
  });

  it("stops the whole run on a 429 and leaves the rest for the next run", async () => {
    const rows = [reg(), reg(), reg(), reg()];
    const { store, table } = memoryStore(rows);
    let tagCalls = 0;
    const kit = fakeKit({
      tags: [{ id: 1, name: "SP No-show" }],
      respond: (call) => (call.op === "tag" && ++tagCalls === 2 ? 429 : null),
    });
    const result = await runAt(IN_WINDOW, { store, kit: kit.client });
    expect(result).toMatchObject({ stopped: "rate_limited", done: 1, failed: 0, remaining: 3 });
    // Nobody after the 429 was claimed or sent to Kit.
    expect(table.has(rows[2].id)).toBe(false);
    expect(table.has(rows[3].id)).toBe(false);
    // The 429 person is released with the error but no failure counted.
    expect(table.get(rows[1].id)).toMatchObject({ segment: null, claimId: null, failures: 0, lastError: "kit_429_tag" });

    const next = await runAt(new Date(IN_WINDOW.getTime() + 30 * 60 * 1000), { store, kit: kit.client });
    expect(next).toMatchObject({ done: 3, stopped: null, remaining: 0 });
    for (const row of rows) expect(table.get(row.id)?.segment).toBe("no_show");
  });

  it("keeps the old tag on record when removing it fails, so the next run retries", async () => {
    const person = reg({ email: "r@example.test" });
    const rows = [person];
    const { store, table } = memoryStore(rows);
    let failUntag = true;
    const kit = fakeKit({ respond: (call) => (call.op === "untag" && failUntag ? 500 : null) });
    await runAt(IN_WINDOW, { store, kit: kit.client });
    rows[0] = { ...person, ...watched };
    const failedRun = await runAt(new Date(IN_WINDOW.getTime() + HOUR), { store, kit: kit.client });
    expect(failedRun).toMatchObject({ failed: 1, done: 0 });
    expect(table.get(person.id)).toMatchObject({ segment: "no_show", failures: 1, lastError: "kit_500_untag", claimId: null });

    failUntag = false;
    const retry = await runAt(new Date(IN_WINDOW.getTime() + 2 * HOUR), { store, kit: kit.client });
    expect(retry.done).toBe(1);
    expect(kit.tagsOf("r@example.test")).toEqual(["SP Left early"]);
    expect(table.get(person.id)).toMatchObject({ segment: "left_early", failures: 0, lastError: null });
  });

  it("does not tag someone Kit could not create, and leaves a person alone after repeated failures", async () => {
    const person = reg();
    const { store, table } = memoryStore([person]);
    const kit = fakeKit({ respond: (call) => (call.op === "upsert" ? 422 : null) });
    for (let i = 0; i < KIT_MAX_FAILURES_PER_PERSON; i++) {
      await runAt(new Date(IN_WINDOW.getTime() + i * HOUR), { store, kit: kit.client });
    }
    expect(kit.calls.some((c) => c.op === "tag")).toBe(false);
    expect(table.get(person.id)).toMatchObject({ failures: KIT_MAX_FAILURES_PER_PERSON, lastError: "kit_422_upsert" });
    const callsBefore = kit.calls.length;
    const result = await runAt(new Date(IN_WINDOW.getTime() + 10 * HOUR), { store, kit: kit.client });
    expect(result).toMatchObject({ stuck: 1, due: 0 });
    expect(kit.calls.length).toBe(callsBefore);
  });

  it("stops after three failed people in a row", async () => {
    const rows = [reg(), reg(), reg(), reg(), reg()];
    const { store } = memoryStore(rows);
    const kit = fakeKit({ respond: (call) => (call.op === "upsert" ? 500 : null) });
    const result = await runAt(IN_WINDOW, { store, kit: kit.client });
    expect(result).toMatchObject({ stopped: "failures", failed: 3, remaining: 2 });
  });

  it("tags nobody while the offer time is not set", async () => {
    const { store, counters } = memoryStore([reg(), reg(reached)]);
    const kit = fakeKit();
    const result = await runAt(IN_WINDOW, { store, kit: kit.client, offerAtSeconds: null });
    expect(result).toMatchObject({ stopped: "offer_time_not_set", offerTimeSet: false, due: 2 });
    expect(kit.calls).toHaveLength(0);
    expect(counters.claims).toBe(0);
  });

  it("tags nobody without a Kit client", async () => {
    const { store, counters } = memoryStore([reg()]);
    const result = await runAt(IN_WINDOW, { store, kit: null });
    expect(result.stopped).toBe("kit_not_configured");
    expect(counters.claims).toBe(0);
  });
});

describe("claims", () => {
  it("skips a person another run holds, and takes over a claim older than 15 minutes", async () => {
    const [a, b] = [reg(), reg()];
    const { store, table } = memoryStore([a, b]);
    table.set(a.id, { segment: null, subscriberSyncedAt: null, failures: 0, claimId: "other-run", claimedAt: new Date(IN_WINDOW.getTime() - 5 * 60 * 1000).toISOString(), lastError: null });
    table.set(b.id, { segment: null, subscriberSyncedAt: null, failures: 0, claimId: "crashed-run", claimedAt: new Date(IN_WINDOW.getTime() - 16 * 60 * 1000).toISOString(), lastError: null });
    const kit = fakeKit();
    const result = await runAt(IN_WINDOW, { store, kit: kit.client });
    expect(result).toMatchObject({ skippedClaimed: 1, done: 1 });
    expect(kit.calls.filter((c) => c.op === "tag").map((c) => c.email)).toEqual([b.email]);
    expect(table.get(a.id)?.claimId).toBe("other-run");
  });

  it("two overlapping runs tag each person once", async () => {
    const rows = Array.from({ length: 6 }, () => reg());
    const { store } = memoryStore(rows);
    const kit = fakeKit({ tags: [{ id: 1, name: "SP No-show" }], delay: () => new Promise((r) => setTimeout(r, 1)) });
    const [one, two] = await Promise.all([
      runAt(IN_WINDOW, { store, kit: kit.client }),
      runAt(IN_WINDOW, { store, kit: kit.client }),
    ]);
    expect(one.done + two.done).toBe(6);
    expect(one.skippedClaimed + two.skippedClaimed).toBe(6);
    const tagged = kit.calls.filter((c) => c.op === "tag").map((c) => c.email);
    expect(tagged).toHaveLength(6);
    expect(new Set(tagged).size).toBe(6);
    expect(kit.calls.filter((c) => c.op === "upsert")).toHaveLength(6);
  });

  it("a person whose tag on record changed since it was read is not claimed", async () => {
    const person = reg();
    const { store, table } = memoryStore([person]);
    expect(await store.claim(person.id, null, "c1", IN_WINDOW.toISOString())).toBe(true);
    await store.finish(person.id, "c1", "no_show", IN_WINDOW.toISOString());
    expect(await store.claim(person.id, null, "c2", IN_WINDOW.toISOString())).toBe(false);
    expect(await store.claim(person.id, "no_show", "c3", IN_WINDOW.toISOString())).toBe(true);
    expect(table.get(person.id)?.claimId).toBe("c3");
  });
});

describe("pacing", () => {
  it("pauses before every Kit request but the first", async () => {
    const { store } = memoryStore([reg(), reg(), reg()]);
    const kit = fakeKit();
    const sleeps: number[] = [];
    const result = await runAt(IN_WINDOW, { store, kit: kit.client, pauseMs: 750, sleep: async (ms) => void sleeps.push(ms) });
    // list + create + 3 x (upsert + tag)
    expect(result.kitCalls).toBe(8);
    expect(kit.calls).toHaveLength(8);
    expect(sleeps).toEqual(Array(7).fill(750));
  });

  it("defaults to a pace well under 120 requests a minute", async () => {
    const { store } = memoryStore([reg(), reg()]);
    const sleeps: number[] = [];
    await runWebinarKitTags({ config: CONFIG, offerAtSeconds: OFFER_AT, store, kit: fakeKit().client, now: () => IN_WINDOW, sleep: async (ms) => void sleeps.push(ms) });
    expect(sleeps.length).toBeGreaterThan(0);
    for (const ms of sleeps) expect(60_000 / ms).toBeLessThanOrEqual(80);
  });

  it("stops at the request budget without starting a person it cannot finish", async () => {
    const rows = Array.from({ length: 10 }, () => reg());
    const { store, table } = memoryStore(rows);
    const kit = fakeKit({ tags: [{ id: 1, name: "SP No-show" }] });
    const result = await runAt(IN_WINDOW, { store, kit: kit.client, maxCallsPerRun: 9 });
    // list + 3 people x (upsert + tag) = 7; a fourth person could need 4 more, past 9.
    expect(result.kitCalls).toBeLessThanOrEqual(9);
    expect(result).toMatchObject({ stopped: "budget", done: 3, remaining: 7 });
    expect([...table.values()].every((row) => row.claimId === null)).toBe(true);
  });

  it("stops at the time budget", async () => {
    const rows = Array.from({ length: 5 }, () => reg());
    const { store } = memoryStore(rows);
    let clock = IN_WINDOW.getTime();
    const kit = fakeKit();
    const result = await runWebinarKitTags({
      config: CONFIG,
      offerAtSeconds: OFFER_AT,
      store,
      kit: kit.client,
      now: () => new Date(clock),
      pauseMs: 750,
      maxRuntimeMs: 60_000,
      sleep: async (ms) => {
        clock += ms + 5_000;
      },
    });
    expect(result.stopped).toBe("budget");
    expect(result.done).toBeLessThan(5);
    expect(result.done + result.remaining).toBe(5);
  });
});

describe("errors stay short and personal-data free", () => {
  it("sanitizes stored error text", () => {
    expect(sanitizeKitError("kit_422_tag")).toBe("kit_422_tag");
    expect(sanitizeKitError("failed for alice@example.test now")).not.toContain("@");
    expect(sanitizeKitError("failed for alice@example.test now")).not.toContain("alice");
    expect(sanitizeKitError("x".repeat(200)).length).toBeLessThanOrEqual(60);
    expect(sanitizeKitError("")).toBe("kit_failed");
  });
});

describe("kitHttpClient", () => {
  function recordingFetch(responses: Array<{ status: number; body?: unknown }>) {
    const requests: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      requests.push({
        url,
        method: String(init.method),
        headers: init.headers as Record<string, string>,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      const next = responses.shift() ?? { status: 200, body: {} };
      return new Response(next.status === 204 ? null : JSON.stringify(next.body ?? {}), { status: next.status });
    });
    return { requests, fetchImpl };
  }

  it("sends the five Kit v4 requests with the API key header", async () => {
    const { requests, fetchImpl } = recordingFetch([
      { status: 201 },
      { status: 200, body: { tags: [{ id: 5, name: "SP No-show" }], pagination: { has_next_page: true, end_cursor: "abc" } } },
      { status: 201, body: { tag: { id: 9, name: "SP Bought" } } },
      { status: 201 },
      { status: 204 },
    ]);
    const kit = kitHttpClient("kit_synthetic_key", fetchImpl);
    expect(await kit.upsertSubscriber("a@example.test", "Alice")).toEqual({ ok: true, value: null });
    expect(await kit.listTags("cur")).toEqual({ ok: true, value: { tags: [{ id: 5, name: "SP No-show" }], nextCursor: "abc" } });
    expect(await kit.createTag("SP Bought")).toEqual({ ok: true, value: { id: 9, name: "SP Bought" } });
    expect(await kit.tagSubscriber(9, "a@example.test")).toEqual({ ok: true, value: null });
    expect(await kit.untagSubscriber(5, "a@example.test")).toEqual({ ok: true, value: null });

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "POST https://api.kit.com/v4/subscribers",
      "GET https://api.kit.com/v4/tags?per_page=1000&after=cur",
      "POST https://api.kit.com/v4/tags",
      "POST https://api.kit.com/v4/tags/9/subscribers",
      "DELETE https://api.kit.com/v4/tags/5/subscribers",
    ]);
    expect(requests.map((r) => r.body)).toEqual([
      { email_address: "a@example.test", first_name: "Alice" },
      undefined,
      { name: "SP Bought" },
      { email_address: "a@example.test" },
      { email_address: "a@example.test" },
    ]);
    for (const r of requests) expect(r.headers["X-Kit-Api-Key"]).toBe("kit_synthetic_key");
  });

  it("returns short error codes without the email, treats a missing tag on removal as done", async () => {
    const { fetchImpl } = recordingFetch([{ status: 429 }, { status: 422 }, { status: 404 }]);
    const kit = kitHttpClient("k", fetchImpl);
    expect(await kit.tagSubscriber(1, "secret@example.test")).toEqual({ ok: false, status: 429, error: "kit_429_tag" });
    expect(await kit.upsertSubscriber("secret@example.test", "S")).toEqual({ ok: false, status: 422, error: "kit_422_subscriber" });
    expect(await kit.untagSubscriber(1, "secret@example.test")).toEqual({ ok: true, value: null });
    const broken = kitHttpClient("k", async () => {
      throw new Error("connect failed for secret@example.test");
    });
    expect(await broken.tagSubscriber(1, "secret@example.test")).toEqual({ ok: false, status: 0, error: "kit_network_tag" });
  });
});

describe("supabaseWebinarKitTagStore", () => {
  it("claims through webinar_kit_tag_claim and only finishes its own claim", async () => {
    const rpc = vi.fn(async () => ({ data: true, error: null }));
    const updates: Array<{ patch: Record<string, unknown>; filters: Array<[string, unknown]> }> = [];
    const db = {
      rpc,
      from: () => ({
        update: (patch: Record<string, unknown>) => {
          const entry = { patch, filters: [] as Array<[string, unknown]> };
          updates.push(entry);
          const chain = {
            eq: (col: string, val: unknown) => {
              entry.filters.push([col, val]);
              return entry.filters.length >= 2 ? Promise.resolve({ error: null }) : chain;
            },
          };
          return chain;
        },
      }),
    } as unknown as SupabaseClient;
    const store = supabaseWebinarKitTagStore(db);
    expect(await store.claim("reg-1", "no_show", "claim-1", "2026-12-18T20:00:00.000Z")).toBe(true);
    expect(rpc).toHaveBeenCalledWith("webinar_kit_tag_claim", {
      p_registration_id: "reg-1",
      p_expected_segment: "no_show",
      p_claim_id: "claim-1",
      p_now: "2026-12-18T20:00:00.000Z",
    });
    await store.finish("reg-1", "claim-1", "left_early", "2026-12-18T20:00:01.000Z");
    await store.fail("reg-2", "claim-2", "kit_500_tag for bob@example.test", 2, "2026-12-18T20:00:02.000Z");
    expect(updates[0].patch).toMatchObject({ segment: "left_early", claim_id: null, failures: 0, last_error: null });
    expect(updates[0].filters).toEqual([["registration_id", "reg-1"], ["claim_id", "claim-1"]]);
    expect(updates[1].patch).toMatchObject({ claim_id: null, failures: 2 });
    expect(String(updates[1].patch.last_error)).not.toContain("@");
    expect(updates[1].filters).toEqual([["registration_id", "reg-2"], ["claim_id", "claim-2"]]);
  });
});

describe("GET /api/cron/webinar-kit-tags", () => {
  const SECRET = "synthetic-kit-cron-secret";
  const cron = (query = "", auth?: string) =>
    GET_CRON(new NextRequest(`https://chat.robbooker.com/api/cron/webinar-kit-tags${query}`, { headers: auth ? { authorization: auth } : {} }));

  type KitHttpCall = { method: string; path: string; body: unknown };
  function setup(now: string, rows: WebinarRegistrationRow[]) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(now));
    vi.stubEnv("CRON_SECRET", SECRET);
    vi.stubEnv("WEBINAR_KIT_TAGS", "off");
    vi.stubEnv("KIT_API_KEY", "kit_synthetic_key");
    hoisted.authResult = { ok: false, status: 401, error: "unauthenticated" };
    const memory = memoryStore(rows, { "buyer@example.test": ["2026-12-18T18:00:00Z"] });
    hoisted.store = memory.store;
    const kitCalls: KitHttpCall[] = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url);
      if (!href.startsWith("https://api.kit.com/v4/")) throw new Error(`Unexpected network fetch in test: ${href}`);
      const path = href.slice("https://api.kit.com/v4".length);
      kitCalls.push({ method: String(init?.method), path, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (path.startsWith("/tags?")) return Response.json({ tags: [], pagination: { has_next_page: false } });
      if (path === "/tags") return Response.json({ tag: { id: 77, name: (kitCalls.at(-1)!.body as { name: string }).name } }, { status: 201 });
      return Response.json({}, { status: 201 });
    });
    return { memory, kitCalls };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    hoisted.store = null;
    hoisted.offerAt = undefined;
  });

  it("refuses without the cron secret; an admin may only dry run", async () => {
    const { kitCalls } = setup("2026-12-18T20:00:00Z", [reg()]);
    vi.stubEnv("WEBINAR_KIT_TAGS", "on");
    expect((await cron("")).status).toBe(401);
    expect((await cron("", "Bearer wrong")).status).toBe(401);
    expect((await cron("?dry=1")).status).toBe(401);
    hoisted.authResult = { ok: true, user: { id: "admin-1", email: "admin@example.test", role: "admin" } };
    expect((await cron("")).status).toBe(401);
    const dry = await cron("?dry=1");
    expect(dry.status).toBe(200);
    expect((await dry.json()).dry).toBe(true);
    vi.stubEnv("CRON_SECRET", "");
    expect((await cron("", "Bearer ")).status).toBe(401);
    expect(kitCalls).toHaveLength(0);
  });

  it("sends nothing while the switch is off", async () => {
    const { kitCalls, memory } = setup("2026-12-18T20:00:00Z", [reg()]);
    const res = await cron("", `Bearer ${SECRET}`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, sending: false });
    expect(kitCalls).toHaveLength(0);
    expect(memory.counters.loads).toBe(0);
  });

  it("dry run works with the switch off and answers with counts only", async () => {
    const rows = [
      reg({ first_name: "Zelda", email: "zelda@example.test" }),
      reg({ ...watched, first_name: "Yuri", email: "yuri@example.test" }),
      reg({ first_name: "Buyer", email: "buyer@example.test" }),
      reg({ flagged: true }),
    ];
    const { kitCalls, memory } = setup("2026-12-18T20:00:00Z", rows);
    const res = await cron("?dry=1", `Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      sending: false,
      dry: true,
      inWindow: true,
      segments: { bought: 1, clicked_offer: 0, left_early: 1, no_show: 1 },
      flaggedSkipped: 1,
      due: 3,
      kitCalls: 0,
    });
    const text = JSON.stringify(body);
    expect(text).not.toContain("@");
    for (const name of ["Zelda", "Yuri", "Buyer", "reg-"]) expect(text).not.toContain(name);
    expect(kitCalls).toHaveLength(0);
    expect(memory.counters.claims).toBe(0);
    expect(memory.table.size).toBe(0);
  });

  it("does nothing outside the window even when on", async () => {
    const { kitCalls, memory } = setup("2026-12-18T18:00:00Z", [reg()]);
    vi.stubEnv("WEBINAR_KIT_TAGS", " ON ");
    expect(await (await cron("", `Bearer ${SECRET}`)).json()).toEqual({ ok: true, sending: true, inWindow: false });
    vi.setSystemTime(new Date("2027-01-02T00:00:00Z"));
    expect(await (await cron("", `Bearer ${SECRET}`)).json()).toEqual({ ok: true, sending: true, inWindow: false });
    expect(kitCalls).toHaveLength(0);
    expect(memory.counters.loads).toBe(0);
  });

  it("stops before claiming anyone when the Kit key is missing", async () => {
    const { memory } = setup("2026-12-18T20:00:00Z", [reg()]);
    vi.stubEnv("WEBINAR_KIT_TAGS", "on");
    vi.stubEnv("KIT_API_KEY", "");
    const res = await cron("", `Bearer ${SECRET}`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, sending: true, error: "kit_not_configured" });
    expect(memory.counters.claims).toBe(0);
  });

  it("while the offer time is not set it tags nobody and says so", async () => {
    // SECOND_PAYCHECK_MEDIA.offerAtSeconds is still null in the config.
    const { kitCalls, memory } = setup("2026-12-18T20:00:00Z", [reg(), reg()]);
    vi.stubEnv("WEBINAR_KIT_TAGS", "on");
    const body = await (await cron("", `Bearer ${SECRET}`)).json();
    expect(body).toMatchObject({ ok: false, stopped: "offer_time_not_set", offerTimeSet: false, due: 2 });
    expect(kitCalls).toHaveLength(0);
    expect(memory.counters.claims).toBe(0);
  });

  it("when on and in the window, tags through Kit's API and answers with counts only", async () => {
    const person = reg({ first_name: "Wanda", email: "wanda@example.test" });
    const { kitCalls, memory } = setup("2026-12-18T20:00:00Z", [person]);
    vi.stubEnv("WEBINAR_KIT_TAGS", "on");
    hoisted.offerAt = OFFER_AT;
    const res = await cron("", `Bearer ${SECRET}`);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, sending: true, dry: false, done: 1, failed: 0, kitCalls: 4, stopped: null });
    expect(JSON.stringify(body)).not.toMatch(/@|Wanda/);
    expect(kitCalls.map((c) => `${c.method} ${c.path.split("?")[0]}`)).toEqual([
      "GET /tags",
      "POST /subscribers",
      "POST /tags",
      "POST /tags/77/subscribers",
    ]);
    expect(kitCalls[1].body).toEqual({ email_address: "wanda@example.test", first_name: "Wanda" });
    expect(kitCalls[2].body).toEqual({ name: "SP No-show" });
    expect(memory.table.get(person.id)?.segment).toBe("no_show");

    // The next run finds nothing to change and calls Kit zero times.
    kitCalls.length = 0;
    const again = await (await cron("", `Bearer ${SECRET}`)).json();
    expect(again).toMatchObject({ due: 0, unchanged: 1, kitCalls: 0 });
    expect(kitCalls).toHaveLength(0);
  });
});
