import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { YEARLY_RENEWAL_LINE, clubPricing } from "@/lib/members/clubPricing";
import type { Mail } from "@/lib/members/welcome";
import {
  buildAdminRows,
  loadClubPurchaseEmails,
  matchRegistrationBoughtAt,
  registrationPurchaseKey,
  summarizeWebinar,
  type WebinarRegistrationRow,
} from "@/lib/webinar/adminStats";
import { buildWebinarFollowupEmail, runWebinarFollowups, type FollowupPerson, type WebinarFollowupStore } from "@/lib/webinar/followupEngine";
import type { WebinarFollowupDefinition } from "@/lib/webinar/followups";
import { offerUrlForRegistration } from "@/lib/webinar/offerLink";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";
import { segmentForRegistration, skipReasonForRegistration } from "@/lib/webinar/segments";
import { buildWatchMediaPayload } from "@/lib/webinar/watch";

// Buyers who pay with another email: the offer link carries the registration's id
// (client_reference_id), the Stripe webhook links the purchase to it, and "bought" matches on it
// as well as on the email. The webhook side is in memberStripeWebhook.test.ts.

const REG = "3f2b6c1e-8a4d-4c7e-9b1a-2d5e6f7a8b9c";
const STRIPE_LINK = "https://buy.stripe.com/4gMeVd8iF3Vjdie0yy4Vy07";
const START = "2026-12-18T17:00:00Z";
const OFFER_AT = 3000;

describe("the offer link carries the registration id, never personal data", () => {
  it("adds client_reference_id=<registration id> to a Stripe Payment Link", () => {
    const url = offerUrlForRegistration(STRIPE_LINK, REG);
    expect(url).toBe(`${STRIPE_LINK}?client_reference_id=${REG}`);
    expect(new URL(url!).searchParams.get("client_reference_id")).toBe(REG);
  });

  it("keeps the link's own parameters and replaces a stale reference", () => {
    const url = new URL(offerUrlForRegistration(`${STRIPE_LINK}?prefilled_promo_code=CLUB&utm_source=briefing&client_reference_id=old`, REG.toUpperCase())!);
    expect(url.searchParams.get("prefilled_promo_code")).toBe("CLUB");
    expect(url.searchParams.get("utm_source")).toBe("briefing");
    expect(url.searchParams.getAll("client_reference_id")).toEqual([REG]);
  });

  it("leaves the link alone for anything that is not a registration UUID (an email included) or not a Stripe link", () => {
    for (const bad of [undefined, null, "", "buyer@example.test", "not-a-uuid", `${REG}0`, "../../etc"]) expect(offerUrlForRegistration(STRIPE_LINK, bad)).toBe(STRIPE_LINK);
    expect(offerUrlForRegistration("https://club.example.test/offer", REG)).toBe("https://club.example.test/offer");
    expect(offerUrlForRegistration("http://buy.stripe.com/abc", REG)).toBe("http://buy.stripe.com/abc");
    expect(offerUrlForRegistration(null, REG)).toBeNull();
    expect(offerUrlForRegistration(undefined, REG)).toBeNull();
  });

  it("is within Stripe's limits: at most 200 characters of letters, digits and dashes", () => {
    const ref = new URL(offerUrlForRegistration(SECOND_PAYCHECK_MEDIA.offerUrl, REG)!).searchParams.get("client_reference_id")!;
    expect(ref.length).toBeLessThanOrEqual(200);
    expect(ref).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("the briefing page's offer button gets the viewer's own registration id and no email", () => {
    const payload = buildWatchMediaPayload(SECOND_PAYCHECK_MEDIA, { id: REG, maxPositionSeconds: 0 });
    expect(SECOND_PAYCHECK_MEDIA.offerUrl).toMatch(/^https:\/\/buy\.stripe\.com\//);
    expect(payload.offerUrl).toBe(`${SECOND_PAYCHECK_MEDIA.offerUrl}?client_reference_id=${REG}`);
    expect(payload.offerUrl).not.toContain("@");
    // Without a registration (older callers) the link is the plain one, as before.
    expect(buildWatchMediaPayload(SECOND_PAYCHECK_MEDIA, { maxPositionSeconds: 0 }).offerUrl).toBe(SECOND_PAYCHECK_MEDIA.offerUrl);
  });

  it("once the $1 price has ended, the same video says so when Rob names it, and sells at the yearly price with its terms (Liz, 12-30)", () => {
    const { clubLink, clubPrice, upgradePrice } = clubPricing(new Date(SECOND_PAYCHECK_WEBINAR.offerEndsAtIso!));
    const before = buildWatchMediaPayload(SECOND_PAYCHECK_MEDIA, { id: REG, maxPositionSeconds: 0 });
    const after = buildWatchMediaPayload(SECOND_PAYCHECK_MEDIA, { id: REG, maxPositionSeconds: 0 }, 0);
    // A page opened before then knows when to stop selling the old price.
    expect(buildWatchMediaPayload(SECOND_PAYCHECK_MEDIA, { id: REG, maxPositionSeconds: 0 }, 90_000)).toEqual({ ...before, offerEndsInMs: 90_000 });
    expect([before.offerEndsInMs, after.offerEndsInMs]).toEqual([null, null]);
    expect(before.offerNotice).toBeNull();
    expect(after).toMatchObject({ mainVideoUrl: before.mainVideoUrl, captions: before.captions, offerUrl: `${clubLink}?client_reference_id=${REG}`, offerLabel: `Join for ${clubPrice}` });
    expect(after.offerNotice).toEqual({
      teaser: "Keep watching. The new pricing comes up in a moment.",
      title: "The special pricing in this video ended on 12/31/2026",
      text: `The Booker Stock Club is now ${clubPrice}. You can add the Inner Circle for ${upgradePrice}.`,
      terms: YEARLY_RENEWAL_LINE,
    });
    // The note is up before Rob says "One dollar." The old button waits for 6:36.
    const [, minutes, seconds] = readFileSync("public/captions/second-paycheck/en.vtt", "utf8").match(/00:([0-9]{2}):([0-9]{2})[.][0-9]{3} --> [^ ]*One dollar[.]/)!;
    expect(after.offerAtSeconds).toBeLessThan(Number(minutes) * 60 + Number(seconds));
    expect([after.offerAtSeconds, after.offerAtSecondsVertical, before.offerAtSeconds]).toEqual([301, 301, 396]);
  });

  it("a follow-up email's offer button carries the recipient's registration id, the email address never", () => {
    const definition: WebinarFollowupDefinition = {
      key: "test_offer",
      label: "Test",
      segments: ["clicked_offer"],
      sendAtIso: "2026-12-18T23:00:00Z",
      subject: "Your seat",
      preview: "Preview",
      greeting: "Hi {firstName},",
      body: ["Copy."],
      buttonLabel: "Join the club",
      buttonTarget: "offer",
      afterButton: [],
      signOff: "Rob",
    };
    const input = { firstName: "Alex", watchToken: "a".repeat(64), unsubscribeToken: "TOKEN", config: { title: "Briefing" }, offerUrl: STRIPE_LINK, siteUrl: () => "https://chat.example.test" };
    const mail = buildWebinarFollowupEmail(definition, { ...input, registrationId: REG });
    expect(mail.text).toContain(`${STRIPE_LINK}?client_reference_id=${REG}`);
    expect(mail.html).toContain(`client_reference_id=${REG}`);
    expect(buildWebinarFollowupEmail(definition, input).text).not.toContain("client_reference_id");
  });
});

describe("bought = same email OR linked through checkout", () => {
  const linked = (id: string, at: string) => new Map([[registrationPurchaseKey(id), [at]]]);
  const ctx = (purchases: Map<string, string[]>) => ({ startsAtIso: START, offerThreshold: OFFER_AT, purchases });
  const row = { id: REG, email: "registered@example.test", flagged: false, first_watched_at: "2026-12-18T17:01:00Z", max_position_seconds: OFFER_AT, offer_clicked_at: "2026-12-18T17:52:00Z" };

  it("a registration linked to a purchase made with another email is bought", () => {
    expect(segmentForRegistration(row, ctx(new Map()))).toBe("clicked_offer");
    expect(segmentForRegistration(row, ctx(linked(REG, "2026-12-18T18:00:00Z")))).toBe("bought");
    // Someone else's link changes nothing for this registration.
    expect(segmentForRegistration(row, ctx(linked("9c8b7a6f-5e4d-4c3b-8a2f-1e0d9c8b7a6f", "2026-12-18T18:00:00Z")))).toBe("clicked_offer");
    // The email rule still works on its own.
    expect(segmentForRegistration(row, ctx(new Map([["registered@example.test", ["2026-12-18T18:00:00Z"]]])))).toBe("bought");
  });

  it("a linked purchase never makes someone an earlier member (that stays by email)", () => {
    expect(skipReasonForRegistration(row, ctx(linked(REG, "2026-12-01T00:00:00Z")))).toBeNull();
  });

  it("takes the earliest of the two matches", () => {
    const both = new Map([
      ["registered@example.test", ["2026-12-19T10:00:00Z"]],
      [registrationPurchaseKey(REG), ["2026-12-18T18:00:00Z"]],
    ]);
    expect(matchRegistrationBoughtAt(row, START, both)).toBe("2026-12-18T18:00:00Z");
    expect(matchRegistrationBoughtAt({ email: "registered@example.test" }, START, both)).toBe("2026-12-19T10:00:00Z");
    expect(matchRegistrationBoughtAt({ id: REG, email: "nobody@example.test" }, START, new Map())).toBeNull();
  });

  it("the admin page counts and shows the linked buyer", () => {
    const reg: WebinarRegistrationRow = {
      id: REG,
      webinar_slug: "second-paycheck",
      first_name: "Alex",
      email: "registered@example.test",
      utm_source: null,
      utm_medium: null,
      utm_campaign: null,
      utm_content: null,
      utm_term: null,
      referrer: null,
      flagged: false,
      confirmation_sent_at: null,
      created_at: "2026-12-10T12:00:00Z",
      updated_at: "2026-12-10T12:00:00Z",
      first_watched_at: "2026-12-18T17:01:00Z",
      last_watched_at: "2026-12-18T17:55:00Z",
      max_position_seconds: OFFER_AT,
      offer_clicked_at: "2026-12-18T17:52:00Z",
    };
    const purchases = linked(REG, "2026-12-18T18:00:00Z");
    expect(summarizeWebinar([reg], purchases, { offerAtSeconds: OFFER_AT }).totals.bought).toBe(1);
    expect(summarizeWebinar([reg], new Map(), { offerAtSeconds: OFFER_AT }).totals.bought).toBe(0);
    expect(buildAdminRows([reg], purchases)[0].boughtAt).toBe("2026-12-18T18:00:00Z");

    // Liz 12-17: with the premiere known, the summary leaves out test and pre-launch purchases
    // (linked or same-email); the per-person list still shows them.
    const PREMIERE = "2026-12-18T17:00:00Z";
    const early = linked(REG, "2026-12-17T17:59:00Z");
    expect(summarizeWebinar([reg], early, { offerAtSeconds: OFFER_AT, premiereIso: PREMIERE }).totals.bought).toBe(0);
    expect(summarizeWebinar([reg], purchases, { offerAtSeconds: OFFER_AT, premiereIso: PREMIERE }).totals.bought).toBe(1);
    expect(buildAdminRows([reg], early)[0].boughtAt).toBe("2026-12-17T17:59:00Z");
    const byEmailEarly: Map<string, string[]> = new Map([["registered@example.test", ["2026-12-15T10:00:00Z"]]]);
    expect(summarizeWebinar([reg], byEmailEarly, { offerAtSeconds: OFFER_AT, premiereIso: PREMIERE }).totals.bought).toBe(0);
    const byEmailLate: Map<string, string[]> = new Map([["registered@example.test", ["2026-12-15T10:00:00Z", "2026-12-19T10:00:00Z"]]]);
    expect(summarizeWebinar([reg], byEmailLate, { offerAtSeconds: OFFER_AT, premiereIso: PREMIERE }).totals.bought).toBe(1);
  });
});

describe("the follow-up engine stops sales emails for a linked buyer with a different email", () => {
  const tokenFor = (seed: string) => createHash("sha256").update(`bm:${seed}`).digest("hex");
  const person = (n: number, email: string): FollowupPerson => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    first_name: `Person${n}`,
    email,
    watch_token: tokenFor(String(n)),
    flagged: false,
    created_at: "2026-12-10T12:00:00Z",
    first_watched_at: "2026-12-18T17:01:00Z",
    last_watched_at: "2026-12-18T17:55:00Z",
    max_position_seconds: OFFER_AT,
    offer_clicked_at: "2026-12-18T17:52:00Z",
    unsubscribed_at: null,
  });
  const def = (o: Partial<WebinarFollowupDefinition>): WebinarFollowupDefinition => ({
    key: "sale",
    label: "Sale",
    segments: ["clicked_offer"],
    sendAtIso: "2026-12-18T23:00:00Z",
    subject: "Sale",
    preview: "Preview",
    greeting: "Hi {firstName},",
    body: ["Copy."],
    buttonLabel: "Join",
    buttonTarget: "offer",
    afterButton: [],
    signOff: "Rob",
    ...o,
  });

  it("the linked buyer gets only the buyers' email; the other clicker gets the sale with their own id in the link", async () => {
    const buyer = person(1, "registered@example.test");
    const other = person(2, "other@example.test");
    // The buyer paid as paid-with@example.test: nothing matches by email, only the link.
    const purchases = new Map([
      ["paid-with@example.test", ["2026-12-18T18:30:00Z"]],
      [registrationPurchaseKey(buyer.id), ["2026-12-18T18:30:00Z"]],
    ]);
    const claimed = new Set<string>();
    const store: WebinarFollowupStore = {
      loadPeople: async () => [buyer, other].map((p) => ({ ...p })),
      loadPurchases: async () => purchases,
      loadReceived: async () => [],
      claimSend: async (id, key) => !claimed.has(`${id}|${key}`) && Boolean(claimed.add(`${id}|${key}`)),
      markSendFailed: async () => {},
    };
    const outbox: Mail[] = [];
    await runWebinarFollowups({
      config: { slug: "second-paycheck", title: "Briefing", startsAtIso: START },
      definitions: [def({}), def({ key: "thanks", segments: ["bought"], subject: "Thanks", buttonTarget: "briefing" })],
      offerAtSeconds: OFFER_AT,
      offerUrl: STRIPE_LINK,
      store,
      mailer: async (mail) => {
        outbox.push(mail);
        return { ok: true };
      },
      siteUrl: () => "https://chat.example.test",
      unsubscribeSecret: "synthetic-secret-never-a-real-one",
      sleep: async () => {},
      now: () => new Date("2026-12-18T23:01:00Z"),
    });
    expect(outbox.filter((m) => m.to === buyer.email).map((m) => m.subject)).toEqual(["Thanks"]);
    const sale = outbox.filter((m) => m.to === other.email);
    expect(sale.map((m) => m.subject)).toEqual(["Sale"]);
    expect(sale[0].text).toContain(`client_reference_id=${other.id}`);
    expect(sale[0].text).not.toContain(buyer.id);
  });
});

describe("loading purchases with their registration link", () => {
  type Row = Record<string, unknown>;
  function fakeDb(tables: { member_purchases: Row[]; member_people: Row[] }, opts: { linkColumnMissing?: boolean } = {}) {
    const selects: string[] = [];
    const db = {
      from(table: "member_purchases" | "member_people") {
        return {
          select(columns: string) {
            selects.push(`${table}:${columns}`);
            const filters: Array<(r: Row) => boolean> = [];
            const run = () => {
              if (opts.linkColumnMissing && columns.includes("webinar_registration_id"))
                return { data: null, error: { code: "42703", message: "column member_purchases.webinar_registration_id does not exist" } };
              const cols = columns.split(",");
              return { data: tables[table].filter((r) => filters.every((f) => f(r))).map((r) => Object.fromEntries(cols.map((c) => [c, r[c]]))), error: null };
            };
            const b = {
              eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
              in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), b),
              gte: (c: string, v: string) => (filters.push((r) => String(r[c]) >= v), b),
              order: () => b,
              range: () => b,
              then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
            };
            return b;
          },
        };
      },
    };
    return { db: db as never, selects };
  }
  const purchase = (o: Row): Row => ({ product_key: "booker-stock-club", status: "active", refunded: false, livemode: true, created_at: "2026-12-18T18:30:00Z", webinar_registration_id: null, ...o });
  const tables = {
    member_people: [
      { id: "p1", email: "Paid-With@Example.test" },
      { id: "p2", email: "refunded@example.test" },
      { id: "p3", email: "testmode@example.test" },
    ],
    member_purchases: [
      purchase({ id: "pur-1", person_id: "p1", webinar_registration_id: REG }),
      purchase({ id: "pur-2", person_id: "p2", refunded: true, webinar_registration_id: "9c8b7a6f-5e4d-4c3b-8a2f-1e0d9c8b7a6f" }),
      purchase({ id: "pur-3", person_id: "p3", livemode: false, webinar_registration_id: "11111111-2222-4333-8444-555555555555" }),
    ],
  };

  it("lists a qualifying purchase under its email and under its registration; non-qualifying ones under neither", async () => {
    const map = await loadClubPurchaseEmails(fakeDb(tables).db, "2026-12-01T00:00:00Z");
    expect(Array.from(map.entries())).toEqual([
      ["paid-with@example.test", ["2026-12-18T18:30:00Z"]],
      [registrationPurchaseKey(REG), ["2026-12-18T18:30:00Z"]],
    ]);
  });

  it("before the migration is applied (no link column) it still matches by email instead of failing", async () => {
    const fake = fakeDb(tables, { linkColumnMissing: true });
    const map = await loadClubPurchaseEmails(fake.db, "2026-12-01T00:00:00Z");
    expect(Array.from(map.entries())).toEqual([["paid-with@example.test", ["2026-12-18T18:30:00Z"]]]);
    expect(fake.selects.filter((s) => s.startsWith("member_purchases:"))).toEqual([
      "member_purchases:id,person_id,created_at,webinar_registration_id",
      "member_purchases:id,person_id,created_at",
    ]);
  });
});
