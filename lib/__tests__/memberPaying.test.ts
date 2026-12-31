import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { OTHER_PRODUCTS, otherProducts, type OtherProduct } from "@/lib/members/otherProducts";
import { payingMembers, type Grant } from "@/lib/members/paying";
import type { MemberPurchase } from "@/lib/members/types";
import { GET } from "@/app/api/admin/members/paying/route";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), client: vi.fn() }));
vi.mock("@/lib/memberManagerAuth", () => ({ requireMemberManager: mocks.auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: mocks.client }));

const now = new Date("2028-01-01T12:00:00Z");
const buyer = (id: string) => ({ id, name: null, email: `buyer${id}@example.test` });
const club = "booker-stock-club";
const inner = "bsc-inner-circle";
const purchase = (patch: Partial<MemberPurchase> = {}): MemberPurchase => ({
  id: "main", person_id: "1", product_key: club, kind: "subscription", status: "active",
  livemode: true, amount: 9900, currency: "usd", created_at: "2027-01-05T01:00:00Z",
  current_period_end: "2028-01-05T01:00:00Z", cancel_at_period_end: false, refunded: false,
  ...patch,
} as MemberPurchase);
const once = purchase({ kind: "one_time", status: "paid", current_period_end: null, amount: 100 });
const addon = purchase({ id: "extra", parent_purchase_id: "main", product_key: inner, amount: 29900 });
const grant = { entitlement_key: "club-room", purchase_id: "main", revoked_at: null, revoked_by: null, ends_at: "2028-01-07T12:00:00Z" };
const list = (rows: MemberPurchase[], grants: Grant[] = []) =>
  payingMembers(rows, [...new Set(rows.map(r => r.person_id))].map(buyer), [], grants, now);

describe("paying members", () => {
  it.each([
    [once, "For good"],
    [purchase(), "Renews Jan 4, 2028"],
    [purchase({ cancel_at_period_end: true }), "Ends Jan 4, 2028"],
    [purchase({ status: "canceled", canceled_at: "2027-03-02T14:00:00Z" }), "Ended Mar 2, 2027"],
    [purchase({ refunded: true }), "Refunded"],
    [purchase({ dispute_hold: "open" }), "Chargeback"],
    [purchase({ dispute_hold: "lost" }), "Chargeback"],
  ] as const)("shows %s as %s", (row, state) => {
    expect(list([row]).members[0].items[0].state).toBe(state);
  });

  it("honors the failed renewal cap, expiration and a manual removal", () => {
    const row = purchase({ status: "past_due", current_period_end: "2029-01-04T12:00:00Z" });
    const failed = list([row], [grant]);
    expect(failed.members[0].items[0].state).toBe("Payment failed, open until Jan 7, 2028");
    expect(failed.counts).toMatchObject({ attention: 1, soon: 0, yearly: 1 });
    const expired = list([row], [{ ...grant, ends_at: "2027-12-30T12:00:00Z" }]);
    expect(expired.members[0].items[0].state).toBe("Ended Dec 30, 2027");
    expect(expired.counts).toMatchObject({ attention: 0, yearly: 0, club: 0 });
    const removed = list([once], [{ ...grant, revoked_at: now.toISOString(), revoked_by: "admin" }]);
    expect(removed.members[0].items[0].state).toBe("Removed by hand");
    expect(removed.members[0].flags.ended).toBe(true);
    const partial = list([once], [
      { ...grant, revoked_at: now.toISOString(), revoked_by: "admin" },
      { ...grant, entitlement_key: "gainers", ends_at: null },
    ]);
    expect(partial.members[0].items[0].removedAccess).toHaveLength(1);
    expect(partial.counts.club).toBe(1);
  });

  it("counts a checkout once and keeps the club after an add-on refund or chargeback", () => {
    expect(list([purchase(), addon]).counts).toEqual({ club: 1, inner: 1, yearly: 1, soon: 1, attention: 0 });
    const refund = list([purchase(), { ...addon, refunded: true }]);
    expect(refund.counts).toMatchObject({ club: 1, inner: 0 });
    expect(refund.members[0].items.map(i => i.state)).toEqual(["Renews Jan 4, 2028", "Refunded"]);
    expect(list([purchase(), { ...addon, dispute_hold: "open" }]).counts.attention).toBe(1);
    // With nothing else live, an open chargeback still needs an answer; a lost one is over.
    expect(list([purchase({ dispute_hold: "open" })]).counts).toMatchObject({ club: 0, attention: 1 });
    expect(list([purchase({ dispute_hold: "lost" })]).counts).toMatchObject({ club: 0, attention: 0 });
  });

  it("keeps separate renewals and a $1 club alongside a $299 yearly purchase", () => {
    const separate = { ...addon, parent_purchase_id: null, current_period_end: "2028-04-02T12:00:00Z" };
    expect(list([purchase(), separate]).members[0].items.map(i => i.state))
      .toEqual(["Renews Jan 4, 2028", "Renews Apr 2, 2028"]);
    const mixed = list([once, separate]);
    expect(mixed.members[0].items.map(i => i.amount)).toEqual([100, 29900]);
    expect(mixed.members[0].flags).toMatchObject({ yearly: true, once: true, soon: false });
  });

  it("prefers live access, ignores test and unmapped rows, and respects limited access", () => {
    const old = purchase({ id: "later", status: "canceled", created_at: "2027-12-01T12:00:00Z" });
    const rows = list([old, once, purchase({ product_key: null }), { ...addon, livemode: false }]);
    expect(rows.members[0].items.map(i => i.state)).toEqual(["For good"]);
    const other = payingMembers([{ ...once, product_key: "pass" }], [buyer("1")],
      [{ key: "pass", name: "Day pass", access_days: 1 }], [], now);
    expect(other.members[0].items[0]).toMatchObject({ name: "Day pass", state: "Ended Jan 5, 2027" });
  });

  it("sorts attention, next renewal across products, then newest", () => {
    const rows = list([
      once, purchase({ person_id: "2", current_period_end: "2028-02-02T12:00:00Z" }),
      purchase({ person_id: "3", cancel_at_period_end: true }),
      { ...once, person_id: "4", created_at: "2027-10-10T12:00:00Z" },
      purchase({ person_id: "5", current_period_end: "2028-06-01T12:00:00Z" }),
      { ...addon, person_id: "5", parent_purchase_id: null },
    ]);
    expect(rows.members.map(m => m.memberKey)).toEqual(["mp:3", "mp:5", "mp:2", "mp:4", "mp:1"]);
    expect(rows.counts).toEqual({ club: 5, inner: 1, yearly: 3, soon: 1, attention: 1 });
  });
});

/** A database that answers select/eq/is/in from plain rows. */
function rowsDb(tables: Record<string, Record<string, unknown>[]>, sizes: number[] = []) {
  return {
    from(table: string) {
      let rows = tables[table] ?? [];
      const query = {
        select() { return query; }, neq() { return query; }, order() { return query; },
        eq(column: string, value: unknown) { rows = rows.filter(r => !(column in r) || r[column] === value); return query; },
        is(column: string, value: unknown) { rows = rows.filter(r => (r[column] ?? null) === value); return query; },
        in(column: string, values: string[]) {
          sizes.push(values.length);
          rows = rows.filter(r => values.includes(String(r[column])));
          return query;
        },
        range(start: number, end: number) { return { data: rows.slice(start, Math.min(start + 1000, end + 1)), error: null }; },
        then(done: (read: { data: unknown[]; error: null }) => unknown) { return Promise.resolve({ data: rows.slice(0, 1000), error: null }).then(done); },
      };
      return query;
    },
  };
}

describe("a buyer's other products", () => {
  const person = (id: string, chat_account_id: string | null = null) => ({ ...buyer(id), chat_account_id });
  const access = (person_id: string, entitlement_key: string, more = {}) => ({ person_id, entitlement_key, ends_at: null, revoked_at: null, ...more });
  const link = (lb_account_id: string, subject: string, revoked_at: string | null = null) => ({ lb_account_id, subject, revoked_at });

  it("knows Longboard and Mastermind by the buyer's email, the team's list or their chat account, and the rest from access given by hand", async () => {
    const people = [person("new", "club-1"), person("lb"), person("lb-chat", "club-2"), person("mm-link"), person("mm-direct", "club-3"), person("hand"), person("over"), person("lapsed"), person("plain"), person("mm-list"), person("lb-list")];
    const db = rowsDb({
      profiles: [["p-lb", "lb"], ["p-mm", "mm-link"], ["p-lapsed", "lapsed"], ["p-plain", "plain"], ["p-lb", "lb-list"]].map(([id, who]) => ({ id, email: buyer(who).email })),
      chat_accounts: [{ id: "club-1", longboard_user_id: null }, { id: "club-2", longboard_user_id: "p-other" }, { id: "club-3", longboard_user_id: null }],
      user_tags: [{ user_id: "p-lb", tag: "boardroom-cohort-1" }, { user_id: "p-other", tag: "boardroom-cohort-2" }, { user_id: "p-plain", tag: "beta" }],
      chat_provider_identities: [{ account_id: "club-3", subject: "s-direct", provider: "shortscout" }],
      chat_shortscout_membership_links: [link("p-mm", "s-mm"), link("p-lapsed", "s-lapsed"), link("p-plain", "s-mm", "2027-01-01")],
      chat_shortscout_authorization: [
        { subject: "s-mm", decision: "allow", membership_level: "mastermind" }, { subject: "s-direct", decision: "allow", membership_level: "mastermind" },
        { subject: "s-lapsed", decision: "deny", membership_level: null },
      ],
      member_product_lists: [{ product: "ss-mastermind", email: buyer("mm-list").email }, { product: "ss-mastermind", email: buyer("lb-list").email }, { product: "ss-mastermind", email: "someone-else@example.test" }, { product: "another", email: buyer("plain").email }],
    });
    const grants = [
      access("hand", "ss-mastermind"), access("hand", "ic"), access("hand", "rockwell"), access("hand", "gainers"),
      access("over", "ic", { revoked_at: "2027-06-01T00:00:00Z" }), access("over", "rockwell", { ends_at: "2027-12-31T00:00:00Z" }), access("lb", "rockwell", { ends_at: "2028-02-01T00:00:00Z" }),
      access("nobody", "ic"),
    ];
    const found = await otherProducts(db as unknown as SupabaseClient, people, grants, now);
    expect(Object.fromEntries(found)).toEqual({
      new: [], lb: ["Longboard", "Rockwell"], "lb-chat": ["Longboard"], "mm-link": ["Mastermind"], "mm-direct": ["Mastermind"],
      hand: ["Mastermind", "IC Short Sellers", "Rockwell"], over: [], lapsed: [], plain: [], "mm-list": ["Mastermind"], "lb-list": ["Longboard", "Mastermind"],
    });
  });

  it("fails rather than leave a tag out when a read fails", async () => {
    const db = { from: () => ({ select() { return this; }, eq() { return this; }, in: () => ({ data: null, error: { message: "down" } }) }) };
    await expect(otherProducts(db as unknown as SupabaseClient, [person("1")], [], now)).rejects.toThrow("members_unavailable");
  });

  it("puts the tags on the row, and separates people with other products from people with only the club", () => {
    const rows = [once, purchase({ id: "b", person_id: "2" }), purchase({ id: "c", person_id: "3", refunded: true })];
    const { members } = payingMembers(rows, ["1", "2", "3"].map(buyer), [], [], now, new Map([["1", ["Longboard"]], ["2", []], ["3", []]]));
    const flags = Object.fromEntries(members.map(m => [m.memberKey, [m.other, m.flags.other, m.flags.onlyClub]]));
    // Someone refunded, with nothing else, is neither.
    expect(flags).toEqual({ "mp:1": [["Longboard"], true, false], "mp:2": [[], false, true], "mp:3": [[], false, false] });
  });

  it("finds people with Mastermind, with Longboard, and with both", () => {
    const has = { 1: ["Longboard"], 2: ["Mastermind", "Rockwell"], 3: ["Longboard", "Mastermind"], 4: ["Rockwell"], 5: [] } as Record<string, OtherProduct[]>;
    const ids = Object.keys(has);
    const { members } = payingMembers(ids.map((id) => purchase({ id: `x${id}`, person_id: id })), ids.map(buyer), [], [], now, new Map(Object.entries(has)));
    const found = (flag: "mastermind" | "longboard" | "mastermindAndLongboard") => members.filter((m) => m.flags[flag]).map((m) => m.memberKey).sort();
    expect([found("mastermind"), found("longboard"), found("mastermindAndLongboard")]).toEqual([["mp:2", "mp:3"], ["mp:1", "mp:3"], ["mp:3"]]);
  });
});

describe("GET paying members", () => {
  const request = new NextRequest("https://example.test/api/admin/members/paying");
  it.each([[401, "unauthenticated"], [403, "member_manager_only"]] as const)("rejects %i", async (status, error) => {
    mocks.auth.mockResolvedValue({ ok: false, status, error });
    const response = await GET(request);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.client).not.toHaveBeenCalled();
  });

  it("pages purchases and grants, and splits long lists of people", async () => {
    mocks.auth.mockResolvedValue({ ok: true });
    const people = Array.from({ length: 1001 }, (_, i) => buyer(String(i)));
    const tables: Record<string, Record<string, unknown>[]> = {
      member_people: people, member_products: [],
      member_purchases: people.map(p => ({ ...once, id: p.id, person_id: p.id })),
      member_entitlements: people.map(p => ({
        person_id: p.id, entitlement_key: "club-room", purchase_id: p.id, revoked_at: p.id === "1000" ? now.toISOString() : null,
        revoked_by: p.id === "1000" ? "admin" : null, ends_at: null,
      })),
    };
    const sizes: number[] = [];
    tables.profiles = [{ id: "p-7", email: buyer("7").email }];
    tables.user_tags = [{ user_id: "p-7", tag: "boardroom-cohort-1" }];
    mocks.client.mockReturnValue(rowsDb(tables, sizes));
    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const data = await response.json();
    expect(data.members).toHaveLength(1001);
    expect(data.counts.club).toBe(1000);
    expect(data.members.filter((m: { other: string[] }) => m.other.length)).toMatchObject([{ memberKey: "mp:7", other: ["Longboard"] }]);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(60);
  });
});

it("gives every product's tag its own color on the paying members page", () => {
  const css = readFileSync("components/members/PayingMembers.module.css", "utf8");
  const colors = OTHER_PRODUCTS.map((product) => css.match(new RegExp(`\\.tag\\[data-other-product="${product}"\\] \\{ background: (#[0-9a-f]{6}); color: #[0-9a-f]{6}; \\}`))?.[1]);
  expect(colors.every(Boolean)).toBe(true);
  expect(new Set(colors).size).toBe(OTHER_PRODUCTS.length);
});
