// Rob Booker TV: the "new episode" email to confirmed subscribers. Server and scripts only.
// Nothing here runs by itself: scripts/tv/send-new-episode.ts sends it, by hand, with an explicit
// confirmation (see that script).
import type { SupabaseClient } from "@supabase/supabase-js";
import { TV_SERIES, type TvEpisode } from "@/content/tv/financialTomfoolery";
import type { Mail, Mailer } from "@/lib/members/welcome";
import { tvThumbnailUrl } from "@/lib/tv/stream";
import {
  TV_MAIL_NOTE,
  TV_MAIL_TAG_EPISODE,
  tvMailFooter,
  tvSiteUrl,
  tvTokenHash,
  tvUnsubscribeHeaders,
  tvUnsubscribeToken,
  tvUnsubscribeUrl,
  type TvMailSite,
} from "@/lib/tv/subscribe";
import { escapeHtml, renderWebinarEmailHtml, WEBINAR_EMAIL_FROM_NAME } from "@/lib/webinar/register";

export const tvNewEpisodeSubject = (episode: Pick<TvEpisode, "title">): string => `New on Rob Booker TV: ${episode.title}`;

/** The email for one subscriber (their own unsubscribe link and headers). */
export function buildTvNewEpisodeEmail(episode: TvEpisode, site: TvMailSite, unsubscribeToken: string): Omit<Mail, "to"> {
  const watchUrl = tvSiteUrl(site, episode.slug);
  const unsubscribeUrl = tvUnsubscribeUrl(site, unsubscribeToken);
  const still = tvThumbnailUrl(episode.streamUid, episode.posterTime, 1080);
  const intro = `Episode ${episode.number} of ${TV_SERIES.title} is out.`;
  const footer = tvMailFooter("You're getting this because you subscribed to new episodes of Rob Booker TV.", unsubscribeUrl);
  const font = "font-family:Helvetica,Arial,sans-serif";
  const bodyHtml = [
    `<p style="margin:0 0 16px"><a href="${escapeHtml(watchUrl)}"><img src="${escapeHtml(still)}" width="492" alt="${escapeHtml(episode.title)}" style="display:block;width:100%;max-width:492px;height:auto;border:0;border-radius:4px"></a></p>`,
    `<p style="margin:0 0 6px;font-size:15px;line-height:1.5;color:#4b5651;${font}">${escapeHtml(intro)}</p>`,
    `<h1 style="margin:0 0 10px;font-size:24px;line-height:1.25;font-weight:600">${escapeHtml(episode.title)}</h1>`,
    `<p style="margin:0 0 20px;font-size:16px;line-height:1.6;${font}">${escapeHtml(episode.shortDescription)}</p>`,
  ].join("\n");
  const html = renderWebinarEmailHtml({
    title: episode.title,
    firstName: "",
    greeting: "",
    preheader: episode.shortDescription,
    bodyHtml,
    buttonUrl: watchUrl,
    buttonLabel: "Watch now",
    calendar: null,
    signOff: "Rob",
    style: "note",
    noteRiskText: TV_MAIL_NOTE,
    footerHtml: footer.html,
  });
  const text = [intro, "", episode.title, "", episode.shortDescription, "", `Watch now (${episode.runtime}): ${watchUrl}`, "", "Rob", "", TV_MAIL_NOTE, "", footer.text].join("\n");
  return {
    subject: tvNewEpisodeSubject(episode),
    text,
    html,
    tag: TV_MAIL_TAG_EPISODE,
    fromName: WEBINAR_EMAIL_FROM_NAME,
    headers: tvUnsubscribeHeaders(site, unsubscribeToken),
  };
}

export type TvRecipient = { id: string; email: string; unsubscribeTokenHash: string | null };

/** What the sending reads and writes. Supabase (service role) in the script, memory in tests. */
export interface TvEpisodeSendStore {
  /** Confirmed subscribers with no 'sending' or 'sent' record for this episode. */
  recipients(slug: string): Promise<TvRecipient[]>;
  /** Claim before sending; false when someone already has it (or is no longer confirmed). */
  claim(subscriberId: string, slug: string): Promise<boolean>;
  finish(subscriberId: string, slug: string, ok: boolean, error: string | null): Promise<void>;
  setUnsubscribeHash(subscriberId: string, hash: string): Promise<void>;
  /** Sends for this episode still 'sending' after this long (a run that stopped mid-send). */
  stuckSends(slug: string, olderThanMs: number): Promise<number>;
}

/** A send still 'sending' after this long is stuck (a run stopped between claim and finish). */
export const TV_STUCK_SEND_MS = 15 * 60 * 1000;

/** The Resend Idempotency-Key for one subscriber's email about one episode. */
export const tvEpisodeIdempotencyKey = (subscriberId: string, slug: string): string => `tv-${subscriberId}-${slug}`;

/**
 * The one-line SQL that marks this episode's stuck sends 'failed', so the next --send retries them.
 * Only for after checking (in Resend's log) that those emails really did not go.
 */
export function tvStuckSendsResetSql(slug: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug)) throw new Error("tv_bad_episode");
  return `update public.tv_subscriber_sends set status = 'failed', error = 'reset_by_hand' where episode_slug = '${slug}' and status = 'sending' and created_at < now() - interval '15 minutes';`;
}

const PAGE = 1000;

export function supabaseTvEpisodeSendStore(db: SupabaseClient): TvEpisodeSendStore {
  return {
    async recipients(slug) {
      const done = new Set<string>();
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db.from("tv_subscriber_sends").select("subscriber_id").eq("episode_slug", slug).in("status", ["sending", "sent"]).order("id").range(from, from + PAGE - 1);
        if (error) throw new Error("tv_sends_read_failed");
        for (const row of data ?? []) done.add(String(row.subscriber_id));
        if (!data || data.length < PAGE) break;
      }
      const out: TvRecipient[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db.from("tv_subscribers").select("id, email, unsubscribe_token_hash").eq("status", "confirmed").order("created_at").order("id").range(from, from + PAGE - 1);
        if (error) throw new Error("tv_subscribers_read_failed");
        for (const row of data ?? []) {
          if (!done.has(String(row.id))) out.push({ id: String(row.id), email: String(row.email), unsubscribeTokenHash: typeof row.unsubscribe_token_hash === "string" ? row.unsubscribe_token_hash : null });
        }
        if (!data || data.length < PAGE) break;
      }
      return out;
    },
    async claim(subscriberId, slug) {
      const { data, error } = await db.rpc("tv_claim_episode_send", { p_subscriber: subscriberId, p_slug: slug });
      if (error) throw new Error("tv_claim_failed");
      return data === true;
    },
    async finish(subscriberId, slug, ok, errorText) {
      const { error } = await db.rpc("tv_finish_episode_send", { p_subscriber: subscriberId, p_slug: slug, p_ok: ok, p_error: errorText });
      if (error) throw new Error("tv_finish_failed");
    },
    async setUnsubscribeHash(subscriberId, hash) {
      const { error } = await db.from("tv_subscribers").update({ unsubscribe_token_hash: hash, updated_at: new Date().toISOString() }).eq("id", subscriberId);
      if (error) throw new Error("tv_subscribe_hash_failed");
    },
    async stuckSends(slug, olderThanMs) {
      const before = new Date(Date.now() - olderThanMs).toISOString();
      const { count, error } = await db.from("tv_subscriber_sends").select("id", { count: "exact", head: true }).eq("episode_slug", slug).eq("status", "sending").lt("created_at", before);
      if (error) throw new Error("tv_sends_read_failed");
      return count ?? 0;
    },
  };
}

export type TvSendSummary = { recipients: number; sent: number; failed: number; skipped: number };

/**
 * Email one episode to every confirmed subscriber who has not had it. Each send is claimed first
 * (tv_claim_episode_send), so a second run, or two at once, never sends anyone the same episode
 * twice. delayMs paces the sends for the mail provider.
 */
export async function sendTvNewEpisode(
  episode: TvEpisode,
  deps: { store: TvEpisodeSendStore; mailer: Mailer; site: TvMailSite; secret: string; delayMs?: number; log?: (line: string) => void },
): Promise<TvSendSummary> {
  const recipients = await deps.store.recipients(episode.slug);
  const summary: TvSendSummary = { recipients: recipients.length, sent: 0, failed: 0, skipped: 0 };
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  for (const [index, person] of recipients.entries()) {
    const token = tvUnsubscribeToken(person.id, deps.secret);
    if (!token) throw new Error("tv_secret_missing");
    if (!(await deps.store.claim(person.id, episode.slug))) {
      summary.skipped += 1;
      continue;
    }
    if (person.unsubscribeTokenHash !== tvTokenHash(token)) await deps.store.setUnsubscribeHash(person.id, tvTokenHash(token));
    const mail = { to: person.email, ...buildTvNewEpisodeEmail(episode, deps.site, token), idempotencyKey: tvEpisodeIdempotencyKey(person.id, episode.slug) };
    const result = await deps.mailer(mail).catch(() => ({ ok: false, error: "mailer_threw" }));
    await deps.store.finish(person.id, episode.slug, result.ok, result.ok ? null : (result.error ?? "failed"));
    if (result.ok) summary.sent += 1;
    else summary.failed += 1;
    deps.log?.(`${index + 1}/${recipients.length} ${result.ok ? "sent" : `failed (${result.error ?? "failed"})`}`);
    if (deps.delayMs && index < recipients.length - 1) await wait(deps.delayMs);
  }
  return summary;
}
