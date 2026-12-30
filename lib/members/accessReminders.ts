import type { SupabaseClient } from "@supabase/supabase-js";
import type { MemberPerson } from "@/lib/members/types";
import { WELCOME_TTL_MS, longboardSignInLink, newWelcomeToken, resendMailer, supabaseWelcomeStore, welcomeLink, welcomeTokenHash, type Mail, type Mailer, type WelcomeKind, type WelcomeStore } from "@/lib/members/welcome";
import { isFollowupQuietHours } from "@/lib/webinar/quietHours";

/**
 * Booker Stock Club member access reminders (Liz, 12-16, ticket #640). A club buyer who has not
 * opened the club since buying gets:
 *   01 "Here's your key to the Booker Stock Club." 24 hours after the purchase;
 *   02 "Need a little help getting in?" 48 hours after the purchase, if still not in.
 * Each carries the sign-in link the welcome email gives that person: a fresh one-tap link
 * (member_welcome_tokens, once, seven days; it signs an existing chat account in, never makes a
 * second one), or for a Rob Booker (Longboard) account the "sign in with your account" link. The
 * visit is checked again right before each send; the sequence stops as soon as they open the club;
 * at most two per member (member_access_reminders, primary key person + key).
 *
 * Who: a live, paid, not refunded, not canceled Booker Stock Club purchase (the main purchase, not
 * an add-on), whose buyer has not opened the club since that purchase, whether or not they had a
 * chat account before. "Opened the club" = the chat's own usage log has a Booker Stock Club room
 * open (chat_feature_usage_daily 'room:club') on one of their accounts at or after the purchase
 * time (member_club_last_visits; a visit before the purchase does not count). That log keeps the
 * last counted open per half hour, so an open within 30 minutes of an earlier one is not a new time.
 *
 * Only purchases at or after ACCESS_REMINDERS_START_ISO (the launch) qualify.
 *
 * Timing (simplest safe rule): 01 only for purchases at most 7 days old, so turning this on
 * never reaches old buyers. 02 only once 01 went out at least 24 hours before (and at most 3 days
 * before), so a buyer already past 48 hours when this goes live gets 01 now and 02 a day later,
 * never both at once. Nothing is sent 9 PM to 8 AM Eastern (the webinar follow-ups' quiet hours);
 * a reminder held overnight goes at 8 AM.
 *
 * Off unless MEMBER_ACCESS_REMINDERS is "on". The cron's ?dry=1 counts who would get each one now
 * without sending or writing anything.
 */

export type AccessReminderKey = "access_1" | "access_2";
export const ACCESS_REMINDER_KEYS: readonly AccessReminderKey[] = ["access_1", "access_2"];
export const CLUB_PRODUCT_KEY = "booker-stock-club";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/**
 * Liz, 12-18: only buyers from the launch on (the premiere, noon Eastern 12-18) and future buyers.
 * A purchase before this never qualifies, so earlier members are never reminded.
 */
export const ACCESS_REMINDERS_START_ISO = "2026-12-18T17:00:00Z";
const ACCESS_REMINDERS_START_MS = Date.parse(ACCESS_REMINDERS_START_ISO);
/** Reminder 01: this long after the purchase. */
export const REMINDER_1_AFTER_MS = DAY_MS;
/** Reminder 02: this long after the purchase. */
export const REMINDER_2_AFTER_MS = 2 * DAY_MS;
/** Reminder 01 never goes to a purchase older than this (no backlog to old buyers). */
export const REMINDER_1_MAX_AGE_MS = 7 * DAY_MS;
/** Reminder 02 waits at least this long after 01 went out. */
export const REMINDER_2_MIN_GAP_MS = DAY_MS;
/** ...and is not sent once 01 is older than this. */
export const REMINDER_2_MAX_GAP_MS = 3 * DAY_MS;
/** Purchases read per run: 01's window plus room for 02. */
export const CANDIDATE_WINDOW_MS = REMINDER_1_MAX_AGE_MS + REMINDER_2_MAX_GAP_MS;
/** Sends per cron run (every 15 minutes). */
export const ACCESS_REMINDER_BATCH = 25;

export const ACCESS_REMINDER_FROM_NAME = "Booker Stock Club";
export const SUPPORT_EMAIL = "support@robbooker.com";

export function isAccessRemindersEnabled(envValue: string | undefined = process.env.MEMBER_ACCESS_REMINDERS): boolean {
  return typeof envValue === "string" && envValue.trim().toLowerCase() === "on";
}

/** One qualifying club purchase and its buyer, as the store reads them. */
export type AccessCandidate = {
  purchaseId: string;
  purchasedAt: string;
  person: Pick<MemberPerson, "id" | "email" | "name" | "chat_account_id">;
};
export type AccessReminderRow = { person_id: string; reminder_key: AccessReminderKey; sent_at: string; status: "sent" | "failed" };

export type AccessDecision =
  | { due: AccessReminderKey }
  | { due: null; reason: "before_launch" | "visited" | "too_new" | "too_old" | "done" | "waiting" };

/** Did they open the club at or after the purchase? (A visit before it does not count.) */
export const visitedSincePurchase = (lastClubAtMs: number | null | undefined, purchasedAtMs: number) =>
  typeof lastClubAtMs === "number" && Number.isFinite(lastClubAtMs) && lastClubAtMs >= purchasedAtMs;

/**
 * Which reminder (if any) is due for one buyer. purchasedAtMs: the buyer's earliest qualifying
 * purchase in the window. lastClubAtMs: their latest club room open on record (null: none).
 * rows: their reminder rows (any status).
 */
export function decideAccessReminder(input: { purchasedAtMs: number; lastClubAtMs: number | null; rows: Pick<AccessReminderRow, "reminder_key" | "sent_at">[] }, nowMs: number): AccessDecision {
  if (!(input.purchasedAtMs >= ACCESS_REMINDERS_START_MS)) return { due: null, reason: "before_launch" };
  if (visitedSincePurchase(input.lastClubAtMs, input.purchasedAtMs)) return { due: null, reason: "visited" };
  const age = nowMs - input.purchasedAtMs;
  const first = input.rows.find((r) => r.reminder_key === "access_1");
  const second = input.rows.find((r) => r.reminder_key === "access_2");
  if (second) return { due: null, reason: "done" };
  if (!first) {
    if (age < REMINDER_1_AFTER_MS) return { due: null, reason: "too_new" };
    if (age > REMINDER_1_MAX_AGE_MS) return { due: null, reason: "too_old" };
    return { due: "access_1" };
  }
  // 01 was tried (sent or failed): 02 at 48 hours, a day after 01 at the earliest.
  const sinceFirst = nowMs - Date.parse(first.sent_at);
  if (!Number.isFinite(sinceFirst) || sinceFirst > REMINDER_2_MAX_GAP_MS) return { due: null, reason: "too_old" };
  if (age < REMINDER_2_AFTER_MS || sinceFirst < REMINDER_2_MIN_GAP_MS) return { due: null, reason: "waiting" };
  return { due: "access_2" };
}

// ---- The emails (Liz's copy, 12-16, word for word) ----

type Rich = (string | { b: string })[];
type ReminderCopy = { subject: string; preheader: string; top: Rich[]; body: Rich[] };

const BUTTON_LABEL = "Open the Booker Stock Club →";
const BUTTON_TEXT_LABEL = "Open the Booker Stock Club";
const LOVE = "I love the heck out of you,";
const SIGNATURE = "Rob";

export const ACCESS_REMINDER_COPY: Record<AccessReminderKey, ReminderCopy> = {
  access_1: {
    subject: "Here’s your key to the Booker Stock Club.",
    preheader: "I’ve got a few cool things waiting for you inside.",
    top: [["I’m excited to have you in the ", { b: "Booker Stock Club!" }], ["Here’s a link that’ll take you right in."]],
    body: [["I’d start with the Booker Stock Club room. That’s where I post the #1 stock I’m watching every trading morning."]],
  },
  access_2: {
    subject: "Need a little help getting in?",
    preheader: "Here’s a fresh link to the Booker Stock Club.",
    top: [["I want to make sure you can get into the ", { b: "Booker Stock Club" }, " without any trouble."], ["Here’s a fresh link that’ll take you right in."]],
    body: [[`If you’re having any trouble getting in, just send an email to ${SUPPORT_EMAIL} and we’ll help you out.`]],
  },
};

/** The welcome emails' footer lines (lib/members/welcome.ts), so the reminders read as the same family. */
const LINK_NOTE = "Your personal sign-in link is valid for seven days and can be used once. You can request a new link if needed.";
const FALLBACK = "If the button doesn’t work, copy this address into your browser:";
const NOT_YOU = "If you did not make this purchase, you can disregard this email.";
const RISK_DISCLOSURE =
  "Trading involves substantial risk of loss and is not suitable for all investors. Past performance is not indicative of future results. All information provided is for educational and informational purposes only and should not be construed as investment advice.";
const BURGUNDY = "#9b2c26";
const PREHEADER_PADDING = "&zwnj;&nbsp;".repeat(90);

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ent = (value: string) => escapeHtml(value).replace(/’/g, "&rsquo;").replace(/→/g, "&rarr;").replace(/–/g, "&ndash;");
const mailto = (html: string) => html.replace(SUPPORT_EMAIL, `<a href="mailto:${SUPPORT_EMAIL}" style="color:${BURGUNDY}">${SUPPORT_EMAIL}</a>`);
const plain = (line: Rich) => line.map((part) => (typeof part === "string" ? part : part.b)).join("");
const richHtml = (line: Rich) => mailto(line.map((part) => (typeof part === "string" ? ent(part) : `<strong>${ent(part.b)}</strong>`)).join(""));
const P = '<p style="margin:0 0 14px;font-size:16px;line-height:1.55">';

/**
 * One reminder for one member: Rob's note in the welcome emails' cream card with the burgundy
 * "Booker Stock Club" title and button, no headline. link: their sign-in link; kind 'club' (a
 * one-tap link, with its seven-day note) or 'longboard' (sign in with the Rob Booker account).
 */
export function accessReminderEmail(key: AccessReminderKey, link: string, kind: WelcomeKind = "club"): Omit<Mail, "to"> {
  const copy = ACCESS_REMINDER_COPY[key];
  const linkNote = kind === "club";
  const text = [
    ...copy.top.map(plain),
    `${BUTTON_TEXT_LABEL}: ${link}`,
    ...copy.body.map(plain),
    `${LOVE}\n\n${SIGNATURE}`,
    "---",
    ...(linkNote ? [LINK_NOTE] : []),
    `${FALLBACK} ${link}`,
    `Need help? Contact ${SUPPORT_EMAIL}.`,
    NOT_YOU,
    RISK_DISCLOSURE,
  ].join("\n\n");
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#fff4e8">
<span style="display:none !important;visibility:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#fff4e8;max-height:0;max-width:0;opacity:0;overflow:hidden">${ent(copy.preheader)}${PREHEADER_PADDING}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff4e8;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fffaf3;border:1px solid #dbc4b4;border-radius:4px">
<tr><td style="padding:32px 32px 8px;font-family:Georgia,serif;color:#17211f">
<p style="margin:0 0 18px;text-align:center;font-size:26px;line-height:1.2;font-weight:700;letter-spacing:0.5px;color:${BURGUNDY}">Booker Stock Club</p>
<hr style="border:none;border-top:1px solid #dbc4b4;margin:0 0 24px">
${copy.top.map((line) => `${P}${richHtml(line)}</p>`).join("\n")}
</td></tr>
<tr><td style="padding:10px 32px 28px">
<a href="${escapeHtml(link)}" style="display:inline-block;background:${BURGUNDY};color:#ffffff;font-family:Helvetica,Arial,sans-serif;font-size:16px;font-weight:700;text-decoration:none;padding:14px 26px;border-radius:8px">${ent(BUTTON_LABEL)}</a>
</td></tr>
<tr><td style="padding:0 32px 14px;font-family:Georgia,serif;color:#17211f">
${copy.body.map((line) => `${P}${richHtml(line)}</p>`).join("\n")}
${P}${ent(LOVE)}<br><br>${ent(SIGNATURE)}</p>
</td></tr>
<tr><td style="padding:0 32px 28px;font-family:Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;color:#53605a">
<hr style="border:none;border-top:1px solid #dbc4b4;margin:0 0 18px">
${linkNote ? `<em>${ent(LINK_NOTE)}</em><br><br>\n` : ""}${ent(FALLBACK)}<br><a href="${escapeHtml(link)}" style="color:#53605a;word-break:break-all">${escapeHtml(link)}</a><br><br>
Need help? Contact <a href="mailto:${SUPPORT_EMAIL}" style="color:#53605a">${SUPPORT_EMAIL}</a>.<br><br>
${ent(NOT_YOU)}<br><br>
<em style="font-size:12px">${ent(RISK_DISCLOSURE)}</em>
</td></tr></table></td></tr></table></body></html>`;
  return { subject: copy.subject, text, html, tag: key === "access_1" ? "access-reminder-1" : "access-reminder-2", fromName: ACCESS_REMINDER_FROM_NAME };
}

/** Resend's Idempotency-Key: the same reminder to the same member is delivered once even if sent twice within a day. */
export const accessReminderIdempotencyKey = (key: AccessReminderKey, personId: string) => `access-reminder-${key}-${personId}`;

// ---- The run ----

export interface AccessReminderStore {
  /** Qualifying club purchases (live, paid, not refunded or canceled, main purchase) made since `since`, with their buyers. */
  candidates(since: Date): Promise<AccessCandidate[]>;
  /** Every reminder row of these people. */
  reminders(personIds: string[]): Promise<AccessReminderRow[]>;
  /** The person as they are now. */
  person(id: string): Promise<Pick<MemberPerson, "id" | "email" | "name" | "chat_account_id"> | null>;
  /** Each person's latest club room open at or after `since` (people with none are left out). */
  clubVisits(personIds: string[], since: Date): Promise<Map<string, string>>;
  /** Is this purchase still live, paid, not refunded and not canceled? */
  purchaseQualifies(purchaseId: string): Promise<boolean>;
  isLongboardEmail(email: string): Promise<boolean>;
  hasAccess(email: string): Promise<boolean>;
  /** Insert the reminder's row ('sent'); false when it already exists (another run has it). */
  claim(row: { person_id: string; reminder_key: AccessReminderKey; purchase_id: string; token_hash: string | null; sent_at: string }): Promise<boolean>;
  markFailed(personId: string, key: AccessReminderKey, error: string): Promise<void>;
  insertToken: WelcomeStore["insertToken"];
}

export type AccessReminderResult = {
  dry: boolean;
  quietHours: boolean;
  /** Never-signed-in buyers each reminder is due for now (before quiet hours). */
  due: Record<AccessReminderKey, number>;
  /** Buyers in the window who opened the club after buying (no reminder). */
  visited: number;
  sent: Record<AccessReminderKey, number>;
  failed: number;
  /** Stopped qualifying between the list and the send (opened the club, refunded, access ended, another run took it). */
  skipped: number;
  /** Due but left for the next run (batch size). */
  leftForNextRun: number;
};

type Due = { key: AccessReminderKey; candidate: AccessCandidate };

/** Who is due what now: one entry per buyer not in the club since buying, from their earliest qualifying purchase in the window. */
export async function listDueAccessReminders(store: AccessReminderStore, now: Date): Promise<{ due: Due[]; visited: number }> {
  const since = new Date(now.getTime() - CANDIDATE_WINDOW_MS);
  const candidates = await store.candidates(since);
  const byPerson = new Map<string, AccessCandidate>();
  for (const c of candidates) {
    // Purchases before the launch never qualify (and never set the timing).
    if (!(Date.parse(c.purchasedAt) >= ACCESS_REMINDERS_START_MS)) continue;
    const seen = byPerson.get(c.person.id);
    if (!seen || Date.parse(c.purchasedAt) < Date.parse(seen.purchasedAt)) byPerson.set(c.person.id, c);
  }
  const ids = [...byPerson.keys()];
  const rows = ids.length ? await store.reminders(ids) : [];
  const visits = ids.length ? await store.clubVisits(ids, since) : new Map<string, string>();
  const due: Due[] = [];
  let visited = 0;
  for (const candidate of byPerson.values()) {
    const last = visits.get(candidate.person.id);
    const decision = decideAccessReminder(
      { purchasedAtMs: Date.parse(candidate.purchasedAt), lastClubAtMs: last ? Date.parse(last) : null, rows: rows.filter((r) => r.person_id === candidate.person.id) },
      now.getTime(),
    );
    if (decision.due) due.push({ key: decision.due, candidate });
    else if (decision.reason === "visited") visited += 1;
  }
  due.sort((a, b) => Date.parse(a.candidate.purchasedAt) - Date.parse(b.candidate.purchasedAt));
  return { due, visited };
}

/** The checks right before a send: still no club visit since the purchase, still a paying member with access. */
async function stillQualifies(store: AccessReminderStore, candidate: AccessCandidate): Promise<Pick<MemberPerson, "id" | "email" | "name" | "chat_account_id"> | null> {
  const purchasedAt = new Date(candidate.purchasedAt);
  const last = (await store.clubVisits([candidate.person.id], purchasedAt)).get(candidate.person.id);
  if (visitedSincePurchase(last ? Date.parse(last) : null, purchasedAt.getTime())) return null;
  const person = await store.person(candidate.person.id);
  if (!person) return null;
  if (!(await store.purchaseQualifies(candidate.purchaseId))) return null;
  return (await store.hasAccess(person.email)) ? person : null;
}

export async function runAccessReminders(opts: { store: AccessReminderStore; mailer?: Mailer; now?: () => Date; dry?: boolean; limit?: number }): Promise<AccessReminderResult> {
  const nowFn = opts.now ?? (() => new Date());
  const now = nowFn();
  const dry = opts.dry === true;
  const quietHours = isFollowupQuietHours(now.getTime());
  const result: AccessReminderResult = { dry, quietHours, due: { access_1: 0, access_2: 0 }, visited: 0, sent: { access_1: 0, access_2: 0 }, failed: 0, skipped: 0, leftForNextRun: 0 };
  // Quiet hours: a live run does nothing (a dry run still counts who is waiting).
  if (quietHours && !dry) return result;
  const { due, visited } = await listDueAccessReminders(opts.store, now);
  result.visited = visited;
  for (const d of due) result.due[d.key] += 1;
  if (dry) return result;

  const limit = Math.max(0, Math.trunc(opts.limit ?? ACCESS_REMINDER_BATCH));
  const mailer = opts.mailer ?? resendMailer;
  let attempted = 0;
  for (const { key, candidate } of due) {
    if (attempted >= limit) {
      result.leftForNextRun += 1;
      continue;
    }
    // Quiet hours began during the run: stop.
    if (isFollowupQuietHours(nowFn().getTime())) {
      result.leftForNextRun += 1;
      continue;
    }
    try {
      const person = await stillQualifies(opts.store, candidate);
      if (!person) {
        result.skipped += 1;
        continue;
      }
      // The welcome's link for this person: a Rob Booker account signs in with it; anyone else gets
      // a one-tap link (it signs their existing chat account in, or makes their first one).
      const kind: WelcomeKind = (await opts.store.isLongboardEmail(person.email)) ? "longboard" : "club";
      const sendAt = nowFn();
      const token = kind === "club" ? newWelcomeToken() : null;
      const tokenHash = token ? welcomeTokenHash(token) : null;
      // Claim first (primary key person + reminder): a second run, or a repeat, sends nothing.
      if (!(await opts.store.claim({ person_id: candidate.person.id, reminder_key: key, purchase_id: candidate.purchaseId, token_hash: tokenHash, sent_at: sendAt.toISOString() }))) {
        result.skipped += 1;
        continue;
      }
      attempted += 1;
      try {
        if (token && tokenHash) {
          await opts.store.insertToken({
            person_id: person.id,
            email: person.email,
            token_hash: tokenHash,
            purpose: "email",
            checkout_session_id: null,
            expires_at: new Date(sendAt.getTime() + WELCOME_TTL_MS).toISOString(),
          });
        }
        const link = token ? welcomeLink(token) : longboardSignInLink();
        const sent = await mailer({ to: person.email, ...accessReminderEmail(key, link, kind), idempotencyKey: accessReminderIdempotencyKey(key, person.id) });
        if (sent.ok) result.sent[key] += 1;
        else {
          result.failed += 1;
          await opts.store.markFailed(candidate.person.id, key, sent.error ?? "send_failed").catch(() => {});
          console.error(`access reminder ${key} for person ${candidate.person.id} failed: ${sent.error ?? "send_failed"}`);
        }
      } catch (error) {
        result.failed += 1;
        const message = error instanceof Error ? error.message : "failed";
        await opts.store.markFailed(candidate.person.id, key, message).catch(() => {});
        console.error(`access reminder ${key} for person ${candidate.person.id} failed: ${message.slice(0, 200)}`);
      }
    } catch (error) {
      // A read failed before the claim: nothing was written, the next run tries again.
      result.skipped += 1;
      console.error(`access reminder ${key} for person ${candidate.person.id} not sent: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
    }
  }
  return result;
}

/** The reminder tables through the service-role client. */
export function supabaseAccessReminderStore(db: SupabaseClient): AccessReminderStore {
  const welcome = supabaseWelcomeStore(db);
  const fail = (what: string, error: { message?: string } | null) => {
    if (error) throw new Error(`${what}: ${error.message ?? "failed"}`);
  };
  const qualifying = () =>
    db
      .from("member_purchases")
      .select("id,person_id,created_at")
      .eq("product_key", CLUB_PRODUCT_KEY)
      .eq("livemode", true)
      .in("status", ["paid", "active"])
      .eq("refunded", false)
      .eq("canceled", false)
      .is("parent_purchase_id", null);
  return {
    async candidates(since) {
      const { data, error } = await qualifying().gt("created_at", since.toISOString()).order("created_at", { ascending: true }).limit(2000);
      fail("access_candidates_read", error);
      const purchases = (data ?? []) as { id: string; person_id: string; created_at: string }[];
      if (!purchases.length) return [];
      const ids = [...new Set(purchases.map((p) => p.person_id))];
      const people = new Map<string, AccessCandidate["person"]>();
      for (let i = 0; i < ids.length; i += 200) {
        const { data: rows, error: peopleError } = await db.from("member_people").select("id,email,name,chat_account_id").in("id", ids.slice(i, i + 200));
        fail("access_people_read", peopleError);
        for (const row of (rows ?? []) as AccessCandidate["person"][]) people.set(row.id, row);
      }
      return purchases.flatMap((p) => {
        const person = people.get(p.person_id);
        return person ? [{ purchaseId: p.id, purchasedAt: p.created_at, person }] : [];
      });
    },
    async reminders(personIds) {
      const out: AccessReminderRow[] = [];
      for (let i = 0; i < personIds.length; i += 200) {
        const { data, error } = await db.from("member_access_reminders").select("person_id,reminder_key,sent_at,status").in("person_id", personIds.slice(i, i + 200));
        fail("access_reminders_read", error);
        out.push(...((data ?? []) as AccessReminderRow[]));
      }
      return out;
    },
    async person(id) {
      const { data, error } = await db.from("member_people").select("id,email,name,chat_account_id").eq("id", id).maybeSingle();
      fail("access_person_read", error);
      return (data as AccessCandidate["person"] | null) ?? null;
    },
    async clubVisits(personIds, since) {
      const out = new Map<string, string>();
      for (let i = 0; i < personIds.length; i += 200) {
        const { data, error } = await db.rpc("member_club_last_visits", { p_people: personIds.slice(i, i + 200), p_since: since.toISOString() });
        fail("access_club_visits_read", error);
        for (const row of (data ?? []) as { person_id: string; last_club_at: string | null }[]) if (row.last_club_at) out.set(row.person_id, row.last_club_at);
      }
      return out;
    },
    async purchaseQualifies(purchaseId) {
      const { data, error } = await qualifying().eq("id", purchaseId).limit(1);
      fail("access_purchase_read", error);
      return (data ?? []).length > 0;
    },
    isLongboardEmail: (email) => welcome.isLongboardEmail(email),
    hasAccess: (email) => welcome.hasAccess(email),
    async claim(row) {
      const { data, error } = await db
        .from("member_access_reminders")
        .upsert({ ...row, status: "sent" }, { onConflict: "person_id,reminder_key", ignoreDuplicates: true })
        .select("person_id");
      fail("access_reminder_claim", error);
      return (data ?? []).length === 1;
    },
    async markFailed(personId, key, error) {
      const { error: updateError } = await db
        .from("member_access_reminders")
        .update({ status: "failed", error: error.slice(0, 300) })
        .eq("person_id", personId)
        .eq("reminder_key", key);
      fail("access_reminder_fail", updateError);
    },
    insertToken: (row) => welcome.insertToken(row),
  };
}
