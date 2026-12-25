import type { SupabaseClient } from "@supabase/supabase-js";
import { findBookerBotMemberId, sendBotDms } from "@/lib/chatBotDm";
import { isLongboardEmail } from "@/lib/longboardEmail";
import { chatUrl, resendMailer, type Mailer } from "@/lib/mail/mailer";
import { issueWelcomeToken, promoUnsubscribeLinks, supabaseWelcomeStore } from "@/lib/members/oneTapLinks";
import {
  MONDAY_ADMIN_PATH,
  MONDAY_FROM_NAME,
  mondayClickUrl,
  type MondayLinkMaker,
  type MondayNotifier,
  type MondayRecipient,
  type MondayReminderStore,
  type MondaySendRow,
  type MondaySession,
} from "@/lib/club/mondayReminders";

/** The Supabase side of lib/club/mondayReminders.ts (service-role client). */

const PAGE = 1000;
const SESSION_COLUMNS =
  "id,week_of,session_date,session_time,day_before_at,morning_of_at,copy,status,version,approved_version,approved_at,approved_by,skipped_at,skipped_by,changed_at,changed_by,approval_requested_at,created_at,updated_at";

const fail = (what: string, error: { message?: string } | null) => {
  if (error) throw new Error(`${what}: ${error.message ?? "failed"}`);
};
const row = (data: unknown) => (data ? (normalize(data as MondaySession) as MondaySession) : null);
function normalize(s: MondaySession): MondaySession {
  return {
    ...s,
    week_of: String(s.week_of).slice(0, 10),
    session_date: String(s.session_date).slice(0, 10),
    day_before_at: new Date(s.day_before_at).toISOString(),
    morning_of_at: new Date(s.morning_of_at).toISOString(),
    copy: s.copy && typeof s.copy === "object" ? s.copy : typeof s.copy === "string" ? JSON.parse(s.copy) : {},
  };
}

export function supabaseMondayStore(db: SupabaseClient): MondayReminderStore {
  return {
    async sessionByWeek(weekOf) {
      const { data, error } = await db.from("club_monday_sessions").select(SESSION_COLUMNS).eq("week_of", weekOf).maybeSingle();
      fail("monday_session_read", error);
      return row(data);
    },
    async ensureSession(insert) {
      const { error } = await db.from("club_monday_sessions").upsert(insert, { onConflict: "week_of", ignoreDuplicates: true }).select("id");
      fail("monday_session_insert", error);
      const found = await this.sessionByWeek(insert.week_of);
      if (!found) throw new Error("monday_session_missing");
      return found;
    },
    async session(id) {
      const { data, error } = await db.from("club_monday_sessions").select(SESSION_COLUMNS).eq("id", id).maybeSingle();
      fail("monday_session_read", error);
      return row(data);
    },
    async sessionsBetween(fromDate, toDate) {
      const { data, error } = await db
        .from("club_monday_sessions")
        .select(SESSION_COLUMNS)
        .gte("session_date", fromDate)
        .lte("session_date", toDate)
        .order("session_date", { ascending: true });
      fail("monday_sessions_read", error);
      return ((data ?? []) as MondaySession[]).map(normalize);
    },
    async recentSessions(limit) {
      const { data, error } = await db.from("club_monday_sessions").select(SESSION_COLUMNS).order("week_of", { ascending: false }).limit(limit);
      fail("monday_sessions_read", error);
      return ((data ?? []) as MondaySession[]).map(normalize);
    },
    async updateSession(id, version, patch) {
      const { data, error } = await db.from("club_monday_sessions").update(patch).eq("id", id).eq("version", version).select(SESSION_COLUMNS);
      fail("monday_session_update", error);
      return row((data ?? [])[0]);
    },
    async claimApprovalRequest(id, atIso) {
      const { data, error } = await db.from("club_monday_sessions").update({ approval_requested_at: atIso }).eq("id", id).is("approval_requested_at", null).select("id");
      fail("monday_request_claim", error);
      return (data ?? []).length > 0;
    },
    async audience() {
      const people: MondayRecipient[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db.rpc("club_monday_reminder_audience").range(from, from + PAGE - 1);
        fail("monday_audience_read", error);
        const page = (data ?? []) as MondayRecipient[];
        people.push(...page);
        if (page.length < PAGE) break;
      }
      // One email per member, whatever the function returns.
      const seen = new Set<string>();
      return people.filter((p) => p.email && !seen.has(p.person_id) && seen.add(p.person_id));
    },
    async sends(sessionIds) {
      if (!sessionIds.length) return [];
      const rows: MondaySendRow[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db
          .from("club_monday_reminder_sends")
          .select("session_id,email_key,person_id,status,clicked_at")
          .in("session_id", [...sessionIds])
          .order("claimed_at", { ascending: true })
          .range(from, from + PAGE - 1);
        fail("monday_sends_read", error);
        const page = (data ?? []) as MondaySendRow[];
        rows.push(...page);
        if (page.length < PAGE) break;
      }
      return rows;
    },
    async claimSend(sessionId, key, personId) {
      const { data, error } = await db
        .from("club_monday_reminder_sends")
        .upsert({ session_id: sessionId, email_key: key, person_id: personId, status: "pending" }, { onConflict: "session_id,email_key,person_id", ignoreDuplicates: true })
        .select("click_id");
      fail("monday_send_claim", error);
      const clickId = ((data ?? [])[0] as { click_id?: string } | undefined)?.click_id;
      return clickId ? { clickId } : null;
    },
    async finishSend(sessionId, key, personId, status, errorText, atIso) {
      const { error } = await db
        .from("club_monday_reminder_sends")
        .update({ status, error: errorText, sent_at: status === "sent" ? atIso : null })
        .eq("session_id", sessionId)
        .eq("email_key", key)
        .eq("person_id", personId);
      fail("monday_send_finish", error);
    },
    async releaseSend(sessionId, key, personId) {
      const { error } = await db
        .from("club_monday_reminder_sends")
        .delete()
        .eq("session_id", sessionId)
        .eq("email_key", key)
        .eq("person_id", personId)
        .eq("status", "pending");
      fail("monday_send_release", error);
    },
    async recordClick(clickId, atIso) {
      const first = await db.from("club_monday_reminder_sends").update({ clicked_at: atIso }).eq("click_id", clickId).is("clicked_at", null).select("click_id");
      fail("monday_click", first.error);
      if ((first.data ?? []).length) return true;
      const known = await db.from("club_monday_reminder_sends").select("click_id").eq("click_id", clickId).limit(1);
      fail("monday_click_read", known.error);
      return (known.data ?? []).length > 0;
    },
  };
}

/**
 * Each member's button: the tracked click link, carrying a fresh one-tap sign-in (the welcome
 * email's token, once, seven days) so a signed-out member gets straight into the club room. A
 * member signed in already goes straight to the room (the welcome page sends them there). A
 * Rob Booker (Longboard) account has no one-tap link: the click goes to its sign-in, then the room.
 */
export function supabaseMondayLinkMaker(db: SupabaseClient): MondayLinkMaker {
  const welcome = supabaseWelcomeStore(db);
  return async (person, clickId) => {
    const longboard = await isLongboardEmail(db, person.email);
    const token = longboard ? null : await issueWelcomeToken(welcome, { id: person.person_id, email: person.email }, "email");
    return { link: mondayClickUrl(chatUrl(), clickId, token), oneTap: Boolean(token), unsubscribeOneClickUrl: promoUnsubscribeLinks(person.person_id)?.oneClickUrl ?? null };
  };
}

/** Where the admin page lives (the site the admin pages are on). */
export const mondayAdminUrl = () => `${(process.env.NEXT_PUBLIC_SITE_URL ?? "https://longboardai.com").replace(/\/+$/, "")}${MONDAY_ADMIN_PATH}`;

const splitList = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * The Friday approval request: a Booker Bot DM in the chat to each member id in
 * CLUB_MONDAY_APPROVER_MEMBER_IDS (Liz), and an email (from Booker Stock Club) to each address in
 * CLUB_MONDAY_APPROVER_EMAILS. Both link to the admin page, where she acts.
 */
export function supabaseMondayNotifier(db: SupabaseClient, mailer: Mailer = resendMailer, env: Record<string, string | undefined> = process.env): MondayNotifier {
  return async (text, session) => {
    let sent = 0;
    let failed = 0;
    const memberIds = splitList(env.CLUB_MONDAY_APPROVER_MEMBER_IDS);
    if (memberIds.length) {
      try {
        const bot = await findBookerBotMemberId(db);
        if (!bot) throw new Error("bot_missing");
        const results = await sendBotDms(db, bot, { recipients: memberIds, body: text, clientId: `club-monday-approval-${session.week_of}-v${session.version}` });
        for (const r of results) r.status === "sent" || r.status === "duplicate" ? (sent += 1) : (failed += 1);
      } catch (error) {
        failed += memberIds.length;
        console.error(`monday reminder approval DM failed: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
      }
    }
    for (const to of splitList(env.CLUB_MONDAY_APPROVER_EMAILS)) {
      const html = `<!doctype html><html><body style="font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#17211f">${text
        .split("\n\n")
        .map((p) => `<p>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</p>`)
        .join("")}</body></html>`;
      const result = await mailer({ to, subject: `Please confirm the Monday session (${session.session_date})`, text, html, tag: "club-monday-approval", fromName: MONDAY_FROM_NAME }).catch(() => ({ ok: false }));
      result.ok ? (sent += 1) : (failed += 1);
    }
    if (!memberIds.length && !splitList(env.CLUB_MONDAY_APPROVER_EMAILS).length) console.warn("monday reminder approval request: no approver set (CLUB_MONDAY_APPROVER_MEMBER_IDS / CLUB_MONDAY_APPROVER_EMAILS)");
    return { sent, failed };
  };
}
