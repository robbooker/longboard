import { randomUUID } from "node:crypto";
import type { MemberDispute, MemberEntitlement, MemberPerson, MemberProduct, MemberPurchase, MemberStore } from "@/lib/members/types";

/** #384 tests: the members tables in memory, with the same uniqueness rules as the migration. */
export function memoryMemberStore() {
  /** Webinar registration ids that exist (linkWebinarRegistration only links to these). */
  const webinarRegistrations = new Set<string>();
  const events = new Map<string, { type: string; processed: boolean; error?: string; outcome?: string; attempts: number }>();
  const people: MemberPerson[] = [];
  const purchases: MemberPurchase[] = [];
  const entitlements: MemberEntitlement[] = [];
  const disputes: MemberDispute[] = [];
  const products = new Map<string, MemberProduct>([
    ["booker-stock-club", { key: "booker-stock-club", name: "Booker Stock Club", access_days: null, active: true, entitlements: ["club-room", "gainers", "reader"] }],
    ["one-month-pass", { key: "one-month-pass", name: "One month", access_days: 30, active: true, entitlements: ["gainers"] }],
    ["bsc-inner-circle", { key: "bsc-inner-circle", name: "BSC Inner Circle", access_days: null, active: true, entitlements: ["bsc-inner-circle"] }],
  ]);
  const stripeIds = new Map<string, string>([["price_club_monthly", "booker-stock-club"], ["price_month_pass", "one-month-pass"], ["price_1UnuYfHlkIPey37seHhHzE46", "bsc-inner-circle"]]);
  let clock = 0;
  const stamp = () => new Date(Date.UTC(2026, 10, 1) + ++clock * 1000).toISOString();
  const store: MemberStore & { failNext?: string } = {
    async claimEvent(e) {
      const row = events.get(e.id);
      if (row?.processed) return "duplicate";
      if (row) row.attempts++;
      else events.set(e.id, { type: e.type, processed: false, attempts: 1 });
      return "new";
    },
    async finishEvent(id, result) {
      const row = events.get(id)!;
      if (result.error) row.error = result.error;
      else Object.assign(row, { processed: true, outcome: result.outcome, error: undefined });
    },
    async personByEmail(email) {
      return people.find((p) => p.email === email) ?? null;
    },
    async personById(id) {
      const person = people.find((p) => p.id === id);
      return person ? { ...person } : null;
    },
    async personByCustomer(id) {
      return people.find((p) => p.stripe_customer_id === id) ?? null;
    },
    async upsertPerson(email, fields) {
      let person = people.find((p) => p.email === email);
      if (!person) {
        person = { id: randomUUID(), email, name: fields.name ?? null, stripe_customer_id: fields.stripe_customer_id ?? null, chat_account_id: null };
        people.push(person);
      } else {
        if (fields.name && !person.name) person.name = fields.name;
        if (fields.stripe_customer_id) person.stripe_customer_id = fields.stripe_customer_id;
      }
      return { ...person };
    },
    async purchaseBy(field, value) {
      const row = [...purchases].reverse().find((p) => p[field] === value);
      return row ? { ...row } : null;
    },
    async insertPurchase(row) {
      if (store.failNext === "insertPurchase" || (store.failNext === "insertAddonPurchase" && row.parent_purchase_id)) {
        store.failNext = undefined;
        throw new Error("purchase_insert: connection reset");
      }
      for (const key of ["stripe_checkout_session_id", "stripe_subscription_id"] as const)
        if (row[key] && purchases.some((p) => p[key] === row[key])) throw new Error(`duplicate ${key}`);
      if (row.parent_purchase_id && purchases.some((p) => p.parent_purchase_id === row.parent_purchase_id && p.product_key === row.product_key))
        throw new Error("duplicate add-on");
      // No default on welcome_email_status: only a row that sets it has one.
      const made = { welcome_email_status: null, welcome_email_attempts: 0, ...row, id: randomUUID(), created_at: stamp() } as MemberPurchase;
      purchases.push(made);
      return { ...made };
    },
    async updatePurchase(id, patch) {
      const row = purchases.find((p) => p.id === id)!;
      Object.assign(row, patch);
      return { ...row };
    },
    async purchaseById(id) {
      const row = purchases.find((p) => p.id === id);
      return row ? { ...row } : null;
    },
    async addonPurchases(parentId) {
      return purchases.filter((p) => p.parent_purchase_id === parentId).map((p) => ({ ...p }));
    },
    async productForStripeIds(ids) {
      for (const id of ids) if (stripeIds.has(id)) return stripeIds.get(id)!;
      return null;
    },
    async product(key) {
      return products.get(key) ?? null;
    },
    async purchaseEntitlements(purchaseId) {
      return entitlements.filter((e) => e.purchase_id === purchaseId).map((e) => ({ ...e }));
    },
    async personEntitlementKeys(personId) {
      const email = people.find((p) => p.id === personId)?.email;
      return email ? activeKeys(email) : [];
    },
    async insertEntitlement(row) {
      if (row.purchase_id && entitlements.some((e) => e.purchase_id === row.purchase_id && e.entitlement_key === row.entitlement_key))
        throw new Error("duplicate entitlement");
      const made = { ...row, id: randomUUID() } as MemberEntitlement;
      entitlements.push(made);
      return { ...made };
    },
    async updateEntitlement(id, patch) {
      Object.assign(entitlements.find((e) => e.id === id)!, patch);
    },
    async linkWebinarRegistration(purchaseId, registrationId) {
      if (store.failNext === "linkWebinarRegistration") {
        store.failNext = undefined;
        throw new Error("purchase_webinar_link: connection reset");
      }
      if (!webinarRegistrations.has(registrationId)) return "unknown_registration";
      purchases.find((p) => p.id === purchaseId)!.webinar_registration_id = registrationId;
      return "linked";
    },
    async purchaseDisputes(purchaseId) {
      return disputes.filter((d) => d.purchase_id === purchaseId).map((d) => ({ ...d }));
    },
    async saveDispute(row) {
      const at = stamp();
      const existing = disputes.find((d) => d.dispute_id === row.dispute_id && d.purchase_id === row.purchase_id);
      if (existing) Object.assign(existing, row, { updated_at: at });
      else disputes.push({ ...row, created_at: at, updated_at: at });
      return { ...(existing ?? disputes.at(-1)!) };
    },
  };
  /** Active keys of an email at a moment, the way member_email_entitlements decides. */
  const activeKeys = (email: string, at = new Date()) => {
    const person = people.find((p) => p.email === email);
    if (!person) return [];
    return [
      ...new Set(
        entitlements
          .filter((e) => e.person_id === person.id && !e.revoked_at && Date.parse(e.starts_at) <= at.getTime() && (!e.ends_at || Date.parse(e.ends_at) > at.getTime()))
          .map((e) => e.entitlement_key),
      ),
    ].sort();
  };
  return { store, events, people, purchases, entitlements, disputes, products, stripeIds, activeKeys, webinarRegistrations };
}
