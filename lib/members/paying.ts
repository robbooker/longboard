import { accessLabel, productLabel } from "./labels";
import type { OtherProduct } from "./otherProducts";
import { purchaseAccess } from "./stripeEvents";
import type { MemberEntitlement, MemberPerson, MemberProduct, MemberPurchase } from "./types";

export type Buyer = Pick<MemberPerson, "id" | "email" | "name">;
export type Product = Pick<MemberProduct, "key" | "name" | "access_days">;
export type Grant = Pick<MemberEntitlement, "purchase_id" | "entitlement_key" | "ends_at" | "revoked_at" | "revoked_by">;

const central = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric",
});
const date = (at: string) => central.format(new Date(at));
const club = "booker-stock-club";
const inner = "bsc-inner-circle";

export function payingMembers(purchases: MemberPurchase[], people: Buyer[], products: Product[], grants: Grant[], now: Date, others: ReadonlyMap<string, OtherProduct[]> = new Map()) {
  const catalog = new Map(products.map(p => [p.key, p]));
  const byPurchase = new Map<string, Grant[]>();
  for (const grant of grants) {
    if (!grant.purchase_id) continue;
    const group = byPurchase.get(grant.purchase_id) ?? [];
    group.push(grant);
    byPurchase.set(grant.purchase_id, group);
  }

  const today = now.getTime();
  function describe(p: MemberPurchase, key: string) {
    const product = catalog.get(key);
    const access = purchaseAccess(p, product ?? { access_days: null }, now);
    const rows = byPurchase.get(p.id) ?? [];
    const manual = rows.filter(r => r.revoked_by === "admin" && r.revoked_at);
    const removed = manual.length > 0 && rows.every(r => r.revoked_at);
    let end = access.endsAt;
    // A failed invoice can cap the grant before the new Stripe period ends.
    for (const r of rows) {
      if (!r.revoked_at && r.ends_at && (!end || Date.parse(r.ends_at) < Date.parse(end))) end = r.ends_at;
    }
    const live = access.active && !removed && (!end || Date.parse(end) > today);
    const yearly = p.kind === "subscription";
    const failed = p.status === "past_due";
    const cancel = p.cancel_at_period_end;
    const renewal = live && yearly && !cancel && !failed && p.current_period_end && Date.parse(p.current_period_end) >= today
      ? Date.parse(p.current_period_end) : null;
    let state;
    if (p.refunded) state = "Refunded";
    else if (p.dispute_hold) state = "Chargeback";
    else if (removed) state = "Removed by hand";
    else if (!live) {
      const ended = end ?? p.canceled_at ?? rows.find(r => r.revoked_at)?.revoked_at ?? p.current_period_end ?? p.last_event_at;
      state = ended ? `Ended ${date(ended)}` : "Ended";
    } else if (failed && end) state = `Payment failed, open until ${date(end)}`;
    else if ((cancel || !yearly) && end) state = `Ends ${date(end)}`;
    else if (!yearly) state = "For good";
    else state = renewal === null ? "Renewal pending" : `Renews ${central.format(renewal)}`;

    return {
      key, name: key === inner ? "Inner Circle" : key === club ? "Booker Stock Club" : product?.name || productLabel(key),
      yearly, amount: p.amount, currency: p.currency, since: date(p.created_at), state,
      removedAccess: removed ? [] : manual.map(r => accessLabel(r.entitlement_key)),
      // An open chargeback needs an answer whatever else the person has; a lost one is over.
      live, attention: !p.refunded && (p.dispute_hold === "open" || (live && (failed || cancel))),
      renewal, created: Date.parse(p.created_at),
    };
  }

  type Item = ReturnType<typeof describe>;
  const groups = new Map<string, Map<string, Item>>();
  for (const p of purchases) {
    if (!p.livemode || !p.product_key) continue;
    const items = groups.get(p.person_id) ?? new Map<string, Item>();
    const item = describe(p, p.product_key);
    const prior = items.get(item.key);
    if (!prior || (item.live !== prior.live ? item.live : item.created > prior.created)) items.set(item.key, item);
    groups.set(p.person_id, items);
  }

  const counts = { club: 0, inner: 0, yearly: 0, soon: 0, attention: 0 };
  const members = people.flatMap(person => {
    const group = groups.get(person.id);
    if (!group) return [];
    const items = [...group.values()];
    const active = items.filter(i => i.live);
    const other = others.get(person.id) ?? [];
    const next = Math.min(...active.map(i => i.renewal ?? Infinity));
    const flags = {
      club: !!group.get(club)?.live,
      inner: !!group.get(inner)?.live,
      yearly: active.some(i => i.yearly),
      soon: next <= today + 30 * 86400000,
      attention: items.some(i => i.attention),
      once: active.some(i => !i.yearly),
      ended: !active.length,
      other: other.length > 0,
      onlyClub: active.length > 0 && other.length === 0,
      mastermind: other.includes("Mastermind"),
      longboard: other.includes("Longboard"),
      mastermindAndLongboard: other.includes("Mastermind") && other.includes("Longboard"),
    };
    for (const key of Object.keys(counts) as (keyof typeof counts)[]) if (flags[key]) counts[key]++;
    return [{
      memberKey: `mp:${person.id}`, name: person.name, email: person.email, flags, items, other,
      next, newest: Math.max(...items.map(i => i.created)),
    }];
  });
  members.sort((a, b) => Number(b.flags.attention) - Number(a.flags.attention) || a.next - b.next || b.newest - a.newest);
  return { counts, members: members.map(({ next: _next, newest: _newest, ...member }) => member) };
}

export type PayingList = ReturnType<typeof payingMembers>;
