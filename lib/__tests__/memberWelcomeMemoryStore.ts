import { randomUUID } from "node:crypto";
import type { MemberPerson } from "@/lib/members/types";
import type { RedeemResult, WelcomeStore, WelcomeToken } from "@/lib/members/welcome";
import type { memoryMemberStore } from "./memberMemoryStore";

/**
 * #390 tests: the welcome tables in memory, over a memoryMemberStore's people, with the rules of
 * supabase/migrations/20261109130000_member_welcome.sql (claims, one retry, single-use tokens,
 * one sign-in per checkout session) and member_open_chat_session.
 */
export function memoryWelcomeStore(mem: ReturnType<typeof memoryMemberStore>, opts: { now?: () => Date; longboardEmails?: string[] } = {}) {
  const now = () => opts.now?.() ?? new Date();
  const tokens: WelcomeToken[] = [];
  const sessions: { hash: string; account: string }[] = [];
  const longboard = new Set(opts.longboardEmails ?? []);
  const members = new Set<string>();
  /** Emails with a webinar unsubscribe (webinar_registrations.unsubscribed_at). */
  const optedOut = new Set<string>();
  const row = (id: string) => mem.people.find((p) => p.id === id);
  const claimRow = (p: MemberPerson) => {
    Object.assign(p, { welcome_status: "pending", welcome_attempts: (p.welcome_attempts ?? 0) + 1, welcome_error: null, welcome_updated_at: now().toISOString() });
    return { ...p };
  };
  const ago = (p: MemberPerson) => now().getTime() - Date.parse(p.welcome_updated_at ?? "1970-01-01");
  const store: WelcomeStore = {
    async claim(id, mode) {
      const p = row(id);
      if (!p || (mode === "first" && p.welcome_status)) return null;
      return claimRow(p);
    },
    async claimRetries(limit) {
      return mem.people
        .filter(
          (p) =>
            (p.welcome_attempts ?? 0) < 2 &&
            !p.chat_account_id &&
            ((p.welcome_status === "failed" && ago(p) > 120_000) || (p.welcome_status === "pending" && ago(p) > 600_000)),
        )
        .slice(0, limit)
        .map(claimRow);
    },
    async claimResends(limit) {
      // No attempts bump: the supabase-js claim is a plain update (status, error, stamp).
      return mem.people
        .filter((p) => p.welcome_status === "failed" && p.welcome_error === "resend_requested")
        .slice(0, limit)
        .map((p) => {
          Object.assign(p, { welcome_status: "pending", welcome_error: null, welcome_updated_at: now().toISOString() });
          return { ...p };
        });
    },
    async finish(id, fields) {
      Object.assign(row(id)!, fields, { welcome_updated_at: now().toISOString() });
    },
    async person(id) {
      const p = row(id);
      return p ? { ...p } : null;
    },
    async hasAccess(email) {
      return mem.activeKeys(email, now()).length > 0;
    },
    async accessKeys(email) {
      return mem.activeKeys(email, now());
    },
    async isLongboardEmail(email) {
      return longboard.has(email);
    },
    async insertToken(t) {
      if (tokens.some((x) => x.token_hash === t.token_hash)) throw new Error("duplicate token");
      tokens.push({ ...t, id: randomUUID(), created_at: now().toISOString(), consumed_at: null });
    },
    async tokenByHash(hash) {
      const t = tokens.find((x) => x.token_hash === hash);
      return t ? { ...t } : null;
    },
    async countTokens(by, purpose, since) {
      return tokens.filter(
        (t) => t.purpose === purpose && Date.parse(t.created_at) > since.getTime() && ("personId" in by ? t.person_id === by.personId : t.checkout_session_id === by.sessionId),
      ).length;
    },
    async checkoutPurchase(sessionId) {
      const p = mem.purchases.find((x) => x.stripe_checkout_session_id === sessionId);
      return p ? { person_id: p.person_id, created_at: p.created_at } : null;
    },
    async promoOptedOut(email) {
      return optedOut.has(email) || mem.people.some((p) => p.email === email && Boolean(p.promo_opted_out_at));
    },
    async claimUpgradeEmail(purchaseId) {
      const purchase = mem.purchases.find((p) => p.id === purchaseId);
      if (!purchase || purchase.upgrade_email_status) return null;
      Object.assign(purchase, { upgrade_email_status: "pending", upgrade_email_at: now().toISOString() });
      const p = row(purchase.person_id);
      return p ? { ...p } : null;
    },
    async claimStuckUpgradeEmails(limit, before) {
      return mem.purchases
        .filter((p) => p.upgrade_email_status === "pending" && Date.parse(p.upgrade_email_at ?? "") < before.getTime())
        .slice(0, limit)
        .flatMap((p) => {
          p.upgrade_email_at = now().toISOString();
          const person = row(p.person_id);
          return person ? [{ purchaseId: p.id, person: { ...person } }] : [];
        });
    },
    async finishUpgradeEmail(purchaseId, status) {
      Object.assign(mem.purchases.find((p) => p.id === purchaseId)!, { upgrade_email_status: status, upgrade_email_at: now().toISOString() });
    },
    async claimPurchaseWelcome(purchaseId) {
      const purchase = mem.purchases.find((p) => p.id === purchaseId);
      if (!purchase || purchase.welcome_email_status !== "due") return null;
      Object.assign(purchase, { welcome_email_status: "pending", welcome_email_attempts: 1, welcome_email_at: now().toISOString() });
      return purchase.person_id;
    },
    async claimPurchaseWelcomeRetries(limit, at) {
      const age = (p: { welcome_email_at?: string | null }) => at.getTime() - Date.parse(p.welcome_email_at ?? "1970-01-01");
      return mem.purchases
        .filter(
          (p) =>
            (p.welcome_email_attempts ?? 0) < 2 &&
            ((p.welcome_email_status === "failed" && age(p) > 120_000) || (p.welcome_email_status === "pending" && age(p) > 600_000)),
        )
        .slice(0, limit)
        .map((p) => {
          const taken = { purchaseId: p.id, personId: p.person_id, was: p.welcome_email_status as "failed" | "pending", since: p.welcome_email_at ?? null };
          Object.assign(p, { welcome_email_status: "pending", welcome_email_attempts: (p.welcome_email_attempts ?? 0) + 1, welcome_email_at: now().toISOString() });
          return taken;
        });
    },
    async finishPurchaseWelcome(purchaseId, status) {
      Object.assign(mem.purchases.find((p) => p.id === purchaseId)!, { welcome_email_status: status, welcome_email_at: now().toISOString() });
    },
    async purchaseAddonKeys(purchaseId) {
      return mem.purchases.filter((p) => p.parent_purchase_id === purchaseId && p.product_key && !p.refunded).map((p) => p.product_key as string);
    },
    async billing(personId, purchaseId) {
      const rows = mem.purchases.filter((p) => (purchaseId ? p.id === purchaseId : p.person_id === personId && p.product_key === "booker-stock-club" && !p.refunded));
      return rows.length > 0 && rows.every((p) => p.kind === "subscription") ? "yearly" : "one_time";
    },
    async latestPurchaseWelcome(personId) {
      const row = mem.purchases
        .filter((p) => p.person_id === personId && ["pending", "sent", "failed", "not_needed"].includes(p.welcome_email_status ?? ""))
        .sort((a, b) => Date.parse(b.welcome_email_at ?? "1970-01-01") - Date.parse(a.welcome_email_at ?? "1970-01-01"))[0];
      return row ? { status: row.welcome_email_status as "pending" | "sent" | "failed" | "not_needed", attempts: row.welcome_email_attempts ?? 0, at: row.welcome_email_at ?? null } : null;
    },
    async claimDuePurchaseWelcomes(limit, at) {
      const age = (p: { created_at: string }) => at.getTime() - Date.parse(p.created_at);
      return mem.purchases
        .filter((p) => p.welcome_email_status === "due" && age(p) > 300_000 && age(p) < 86_400_000)
        .filter((p) => mem.events.get(p.event_ids.at(-1) ?? "")?.processed === true)
        .filter((p) => mem.entitlements.some((e) => e.purchase_id === p.id && !e.revoked_at))
        .slice(0, limit)
        .map((p) => {
          Object.assign(p, { welcome_email_status: "pending", welcome_email_attempts: 1, welcome_email_at: now().toISOString() });
          return { purchaseId: p.id, personId: p.person_id, createdAt: p.created_at };
        });
    },
    async checkoutSessionUsed(sessionId) {
      return tokens.some((t) => t.checkout_session_id === sessionId && t.consumed_at);
    },
    async redeem(tokenHash, sessionHash): Promise<RedeemResult> {
      const t = tokens.find((x) => x.token_hash === tokenHash);
      if (!t) return { status: "invalid" };
      if (t.consumed_at) return { status: "used" };
      if (Date.parse(t.expires_at) <= now().getTime()) return { status: "expired" };
      if (t.checkout_session_id && tokens.some((x) => x.checkout_session_id === t.checkout_session_id && x.consumed_at)) return { status: "session_used" };
      const p = row(t.person_id);
      if (!p || p.email !== t.email) return { status: "invalid" };
      if (longboard.has(p.email)) return { status: "longboard_account" };
      if (!mem.activeKeys(p.email, now()).length) return { status: "no_access" };
      p.chat_account_id ??= randomUUID();
      sessions.push({ hash: sessionHash, account: p.chat_account_id });
      t.consumed_at = now().toISOString();
      return { status: "ok", account: p.chat_account_id, member: members.has(p.chat_account_id), name: p.name };
    },
  };
  return { store, tokens, sessions, members, longboard, optedOut };
}
