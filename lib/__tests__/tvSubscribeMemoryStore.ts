// In-memory stand-ins for the TV subscriber tables, following the SQL functions in
// supabase/migrations/20270113120000_tv_subscribers.sql (tv_subscribe_request, _release, _confirm,
// tv_unsubscribe, tv_claim_episode_send, tv_finish_episode_send).
import type { TvEpisodeSendStore, TvRecipient } from "@/lib/tv/newEpisodeEmail";
import type { TvSubscriberStore } from "@/lib/tv/subscribe";

export type MemorySubscriber = {
  id: string;
  email: string;
  status: "pending" | "confirmed" | "unsubscribed";
  confirm_token_hash: string | null;
  confirm_sent_at: string | null;
  confirmed_at: string | null;
  unsubscribe_token_hash: string | null;
  unsubscribed_at: string | null;
  source: string | null;
};
export type MemorySend = { subscriber_id: string; episode_slug: string; status: "sending" | "sent" | "failed"; error: string | null };

export function memoryTvDb(clock: { now: number } = { now: Date.parse("2027-01-13T12:00:00Z") }) {
  const rows: MemorySubscriber[] = [];
  const sends: MemorySend[] = [];
  const iso = () => new Date(clock.now).toISOString();

  const store: TvSubscriberStore = {
    async request({ email, source, newId, unsubscribeHash, confirmHash, cooldownMs }) {
      let row = rows.find((r) => r.email === email);
      if (!row) {
        row = { id: newId, email, status: "pending", confirm_token_hash: null, confirm_sent_at: null, confirmed_at: null, unsubscribe_token_hash: unsubscribeHash, unsubscribed_at: null, source };
        rows.push(row);
      }
      const recent = row.confirm_sent_at !== null && Date.parse(row.confirm_sent_at) > clock.now - cooldownMs;
      if (row.status === "confirmed" || recent)
        return { id: row.id, send: false, sentAt: null, previousSentAt: row.confirm_sent_at, unsubscribeTokenHash: row.unsubscribe_token_hash };
      const previous = row.confirm_sent_at;
      row.status = "pending";
      row.confirm_token_hash = confirmHash;
      row.confirm_sent_at = iso();
      return { id: row.id, send: true, sentAt: row.confirm_sent_at, previousSentAt: previous, unsubscribeTokenHash: row.unsubscribe_token_hash };
    },
    async release(id, sentAt, previousSentAt) {
      const row = rows.find((r) => r.id === id);
      if (row && row.confirm_sent_at === sentAt && row.status === "pending") row.confirm_sent_at = previousSentAt;
    },
    async countConfirmsSince(sinceIso) {
      return rows.filter((r) => r.confirm_sent_at !== null && r.confirm_sent_at > sinceIso).length;
    },
    async setUnsubscribeHash(id, hash) {
      const row = rows.find((r) => r.id === id);
      if (row) row.unsubscribe_token_hash = hash;
    },
    async confirm(hash, ttlMs) {
      const row = rows.find((r) => r.confirm_token_hash === hash);
      if (!row || row.status === "unsubscribed") return "invalid";
      if (row.status === "confirmed") return "confirmed";
      if (!row.confirm_sent_at || Date.parse(row.confirm_sent_at) <= clock.now - ttlMs) return "expired";
      row.status = "confirmed";
      row.confirmed_at = iso();
      return "confirmed";
    },
    async unsubscribe(hash) {
      const row = rows.find((r) => r.unsubscribe_token_hash === hash);
      if (!row) return "not_found";
      if (row.status === "unsubscribed") return "already";
      row.status = "unsubscribed";
      row.unsubscribed_at = iso();
      row.confirm_token_hash = null;
      return "unsubscribed";
    },
  };

  const sendStore: TvEpisodeSendStore = {
    async recipients(slug) {
      const done = new Set(sends.filter((s) => s.episode_slug === slug && s.status !== "failed").map((s) => s.subscriber_id));
      return rows
        .filter((r) => r.status === "confirmed" && !done.has(r.id))
        .map((r): TvRecipient => ({ id: r.id, email: r.email, unsubscribeTokenHash: r.unsubscribe_token_hash }));
    },
    async claim(subscriberId, slug) {
      if (!rows.some((r) => r.id === subscriberId && r.status === "confirmed")) return false;
      const existing = sends.find((s) => s.subscriber_id === subscriberId && s.episode_slug === slug);
      if (!existing) {
        sends.push({ subscriber_id: subscriberId, episode_slug: slug, status: "sending", error: null });
        return true;
      }
      if (existing.status !== "failed") return false;
      existing.status = "sending";
      existing.error = null;
      return true;
    },
    async finish(subscriberId, slug, ok, error) {
      const existing = sends.find((s) => s.subscriber_id === subscriberId && s.episode_slug === slug && s.status === "sending");
      if (!existing) return;
      existing.status = ok ? "sent" : "failed";
      existing.error = ok ? null : error;
    },
    setUnsubscribeHash: store.setUnsubscribeHash,
  };

  return { rows, sends, store, sendStore, clock };
}
