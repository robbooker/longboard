import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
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
        purchase_id: p.id, revoked_at: p.id === "1000" ? now.toISOString() : null,
        revoked_by: p.id === "1000" ? "admin" : null, ends_at: null,
      })),
    };
    const sizes: number[] = [];
    mocks.client.mockReturnValue({
      from(table: string) {
        const rows = tables[table];
        return {
          select() { return this; }, eq() { return this; }, neq() { return this; }, order() { return this; },
          range(start: number, end: number) { return { data: rows.slice(start, Math.min(start + 1000, end + 1)) }; },
          in(column: string, ids: string[]) {
            sizes.push(ids.length);
            return { data: rows.filter(r => ids.includes(String(r[column]))).slice(0, 1000) };
          },
        };
      },
    });
    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const data = await response.json();
    expect(data.members).toHaveLength(1001);
    expect(data.counts.club).toBe(1000);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(60);
  });
});
