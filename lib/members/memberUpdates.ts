import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isLongboardEmail } from "@/lib/members/join";
import { chatUrl, issueWelcomeToken, longboardSignInLinkTo, parseWelcomeNext, promoUnsubscribeLinks, renderLetter, supabaseWelcomeStore, welcomeLinkTo, PROMO_OPT_OUT_LINK, type Block, type Mail, type Mailer } from "@/lib/members/welcome";

/**
 * One-time member updates: an email from Rob to every active Booker Stock Club member, sent by hand
 * with scripts/members/send-member-update.ts (no cron). Each update has a key; a member gets an
 * update at most once (member_update_sends, primary key update + person, and unique per address).
 *
 * The first: 'free-willy-2026-12' (Liz, 12-21), "My trading indicator is ready for you." Two
 * versions: Booker Stock Club, and BSC Inner Circle (two more dates, the gold Inner Circle label).
 *
 * Who: an ACTIVE Booker Stock Club membership (member_update_club_candidates: an active 'club-room'
 * entitlement from a live 'booker-stock-club' purchase that is not refunded, canceled or disputed),
 * whatever the join date. The Inner Circle version for those who also hold an active
 * 'bsc-inner-circle'. One email per person and per address (case ignored); the Inner Circle
 * version wins.
 *
 * Category: promotional. A member who opted out of promotional email (their own "Unsubscribe from
 * promotional emails" link, member_people.promo_opted_out_at, or a webinar email's unsubscribe on
 * the same address, webinar_registrations.unsubscribed_at) is left out, on any people row of that
 * address. Every email carries the member's opt-out link (footer line and List-Unsubscribe); without
 * a link (server secret missing) nothing is sent.
 *
 * The button: a tracked click link that signs the member in with one tap (the welcome email's
 * token: once, seven days) and lands on the update's page; a Rob Booker (Longboard) account goes
 * through its own sign-in and returns to the same page.
 *
 * Nothing here touches welcome emails, webinar reminders, sign-in reminders, briefing follow-ups or
 * anyone's access.
 */

export type MemberUpdateVersion = "club" | "inner-circle";
export const MEMBER_UPDATE_FROM_NAME = "Booker Stock Club";
export const MEMBER_UPDATE_KEY_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const CLICK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type MemberUpdate = {
  key: string;
  subject: string;
  preheader: string;
  /** The page the button opens (an allowed one-tap landing, parseWelcomeNext). */
  path: string;
  button: { label: string; textLabel: string };
  top: Block[];
  /** After the button, before the sign-off. */
  body: (version: MemberUpdateVersion) => Block[];
};

export const FREE_WILLY_UPDATE_KEY = "free-willy-2026-12";
export const TV_URL = "https://tv.robbooker.com";

/** Liz's copy (12-21), word for word; a colon after each date (no long dashes in member text; "January 30–31" is a date range, as in the welcome). */
const FREE_WILLY_UPDATE: MemberUpdate = {
  key: FREE_WILLY_UPDATE_KEY,
  subject: "My trading indicator is ready for you.",
  preheader: "And a few updates on what I’ve got planned for January.",
  path: "/chat?page=free-willy",
  button: { label: "Get the Free Willy Indicator →", textLabel: "Get the Free Willy Indicator" },
  top: [
    { p: ["I’ve got something for you today."] },
    { p: ["The indicator I use to help plan my trades is now available inside the Booker App."] },
    { p: ["I call it Free Willy."] },
    { p: ["You’ll find the indicator, step-by-step instructions for adding it to your TradingView chart, and an explanation of what each of the signals means."] },
  ],
  body: (version) => {
    const ic = version === "inner-circle";
    return [
      { p: ["While we’re at it, here are a few other things to put on your calendar:"] },
      { p: [{ b: "January 1: The Training Library." }, " I’ll start sharing training videos on ", { a: "Rob Booker TV", href: TV_URL }, " covering how I find stocks, plan my trades, manage risk and decide when to get out."] },
      ...(ic ? [{ p: [{ b: "January 1: Big Trades." }, " You’ll get the first issue of my monthly research newsletter, where I’ll share the stocks I’m researching for potentially significant moves and explain why I’m interested in them."] } as Block] : []),
      { p: [{ b: "January 10: The $5,000 Project." }, " I’m going to trade a real $5,000 account, and you get to follow along. The wins, the losses, the mistakes. All of it."] },
      ...(ic ? [{ p: [{ b: "January 16: Inner Circle Q&A." }, " Join me live on Saturday at 10 AM Eastern for our first monthly members-only Q&A. Bring your trading questions, and we’ll work through them together. We’ll send you the link a week before."] } as Block] : []),
      { p: [{ b: "January 30–31: Live Trading Workshop." }, " Spend two days with me online as I teach you my trading systems and give you a first look at some new ones I’m working on. If you can’t make it live, you’ll get the recording. I’ll share more details in January."] },
      { p: ["I’m excited to get these things into your hands and spend some more time trading together in 2027."] },
    ];
  },
};

const MEMBER_UPDATES: Record<string, MemberUpdate> = { [FREE_WILLY_UPDATE.key]: FREE_WILLY_UPDATE };
export const memberUpdateKeys = () => Object.keys(MEMBER_UPDATES);
export const isMemberUpdateKey = (key: unknown): key is string => typeof key === "string" && Object.hasOwn(MEMBER_UPDATES, key);
/** The page an update's button opens (e.g. "/chat?page=free-willy"), or null for an unknown key. */
export const memberUpdatePath = (key: unknown) => (isMemberUpdateKey(key) ? MEMBER_UPDATES[key].path : null);

/** The small footer line (promotional opt-out) on every update. */
export const UPDATE_OPT_OUT_LINE = "Don’t want emails like this?";

export type MemberUpdateEmailOptions = {
  /** The button's address. */
  link: string;
  /** The link carries a one-tap sign-in (adds the welcome's seven-day line). */
  oneTap?: boolean;
  /** The member's promotional opt-out links (footer line + List-Unsubscribe). */
  unsubscribe: { url: string; oneClickUrl: string } | null;
};

/** One update for one member, in the welcome emails' design (lib/members/welcome.ts renderLetter). */
export function memberUpdateEmail(key: string, version: MemberUpdateVersion, opts: MemberUpdateEmailOptions): Omit<Mail, "to"> {
  if (!isMemberUpdateKey(key)) throw new Error("unknown_member_update");
  const update = MEMBER_UPDATES[key];
  const { text, html } = renderLetter({
    preheader: update.preheader,
    innerCircle: version === "inner-circle",
    top: update.top,
    button: { ...update.button, href: opts.link },
    body: [...update.body(version), { signOff: true }],
    linkNote: opts.oneTap === true,
    notYou: null,
    footerOptOut: opts.unsubscribe ? { line: UPDATE_OPT_OUT_LINE, link: PROMO_OPT_OUT_LINK, href: opts.unsubscribe.url } : null,
  });
  const headers = opts.unsubscribe ? { "List-Unsubscribe": `<${opts.unsubscribe.oneClickUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : undefined;
  return { subject: update.subject, text, html, tag: `member-update-${key}-${version}`, fromName: MEMBER_UPDATE_FROM_NAME, ...(headers ? { headers } : {}) };
}

// ---- Who gets it ----

/** One active club member's people row, as member_update_club_candidates() returns it. */
export type MemberUpdateCandidate = { person_id: string; email: string; name: string | null; inner_circle: boolean; opted_out: boolean };
export type MemberUpdateRecipient = { person_id: string; email: string; version: MemberUpdateVersion };
export type MemberUpdateAudience = {
  recipients: MemberUpdateRecipient[];
  /** People rows read (active club members). */
  candidates: number;
  /** Addresses left out because they opted out of promotional email. */
  optedOut: number;
  /** Extra rows folded into another (the same person twice, or two people rows with one address). */
  duplicates: number;
  /** Rows with no usable address. */
  noEmail: number;
};

const normalEmail = (email: unknown) => (typeof email === "string" ? email.trim().toLowerCase() : "");
export const memberUpdateEmailHash = (email: string) => createHash("sha256").update(normalEmail(email)).digest("hex");

/**
 * One recipient per address (case ignored): Inner Circle if any of the address's rows holds it;
 * left out if any of its rows opted out. The row kept is an Inner Circle one when there is one,
 * else the lowest id (the same on every run).
 */
export function buildMemberUpdateAudience(rows: readonly MemberUpdateCandidate[]): MemberUpdateAudience {
  const byEmail = new Map<string, MemberUpdateCandidate[]>();
  let noEmail = 0;
  for (const row of rows) {
    const email = normalEmail(row.email);
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) {
      noEmail += 1;
      continue;
    }
    byEmail.set(email, [...(byEmail.get(email) ?? []), row]);
  }
  const recipients: MemberUpdateRecipient[] = [];
  let optedOut = 0;
  let duplicates = 0;
  for (const group of byEmail.values()) {
    duplicates += group.length - 1;
    if (group.some((row) => row.opted_out)) {
      optedOut += 1;
      continue;
    }
    const ic = group.some((row) => row.inner_circle);
    const kept = [...group].sort((a, b) => Number(b.inner_circle) - Number(a.inner_circle) || a.person_id.localeCompare(b.person_id))[0];
    recipients.push({ person_id: kept.person_id, email: kept.email.trim(), version: ic ? "inner-circle" : "club" });
  }
  recipients.sort((a, b) => a.person_id.localeCompare(b.person_id));
  return { recipients, candidates: rows.length, optedOut, duplicates, noEmail };
}

// ---- The run ----

export type MemberUpdateSendRow = { person_id: string; email_hash: string; status: "pending" | "sent" | "failed" };
export interface MemberUpdateStore {
  candidates(): Promise<MemberUpdateCandidate[]>;
  /** Every send row of this update. */
  sends(key: string): Promise<MemberUpdateSendRow[]>;
  /**
   * Claim one send: a new 'pending' row, or this person's 'failed' row taken back to 'pending'.
   * null when the person or the address already has a row that is pending or sent (or another run won).
   */
  claim(row: { update_key: string; person_id: string; email_hash: string; version: MemberUpdateVersion }): Promise<{ clickId: string } | null>;
  finish(key: string, personId: string, status: "sent" | "failed", error: string | null, atIso: string): Promise<void>;
  /** Undo a claim that was never sent (rate limited): the next run takes it again. */
  release(key: string, personId: string): Promise<void>;
  /** First click on a button: true when the click id is known. */
  recordClick(clickId: string, atIso: string): Promise<boolean>;
}

export type MemberUpdateLinkMaker = (key: string, person: MemberUpdateRecipient, clickId: string) => Promise<{ link: string; oneTap: boolean; unsubscribe: { url: string; oneClickUrl: string } | null }>;

/** The button's tracked address: records the click, then opens the update's page (through a one-tap sign-in when there is one). */
export function memberUpdateClickUrl(chatBase: string, key: string, clickId: string, token: string | null): string {
  return `${chatBase.replace(/\/+$/, "")}/api/members/updates/click?u=${encodeURIComponent(key)}&c=${encodeURIComponent(clickId)}${token ? `&t=${encodeURIComponent(token)}` : ""}`;
}

export const memberUpdateIdempotencyKey = (key: string, personId: string) => `member-update-${key}-${personId}`;
/** Counts only: never an address or a name. */
export type MemberUpdateResult = {
  key: string;
  dry: boolean;
  /** Recipients by version (everyone who should have it, sent already or not). */
  club: number;
  innerCircle: number;
  total: number;
  excluded: { optedOut: number; duplicates: number; noEmail: number };
  /** Already sent or in flight ('pending') before this run. */
  alreadySent: number;
  pending: number;
  /** Still to send at the start of this run (new, or failed before). */
  due: number;
  sent: number;
  failed: number;
  skipped: number;
  stopped: null | "rate_limited" | "failures";
};

export const MEMBER_UPDATE_PAUSE_MS = 600;
export const MEMBER_UPDATE_MAX_CONSECUTIVE_FAILURES = 5;
const cleanError = (error: string) => error.replace(/[^\s@]+@[^\s@]+/g, "[email]").slice(0, 300);

/**
 * Send (or with dry, only count) one update. Safe to run again: people with a 'sent' or 'pending'
 * row are skipped, 'failed' rows are retried, and each send carries a Resend Idempotency-Key per
 * (update, person). A real send needs confirm === key, exactly; without it this throws before
 * anything is read or written.
 */
export async function runMemberUpdate(deps: { key: string; store: MemberUpdateStore; mailer: Mailer; linkFor: MemberUpdateLinkMaker; dry?: boolean; confirm?: string | null; now?: () => Date; pauseMs?: number; sleep?: (ms: number) => Promise<void> }): Promise<MemberUpdateResult> {
  const { key, store } = deps;
  if (!isMemberUpdateKey(key)) throw new Error("unknown_member_update");
  const dry = deps.dry === true;
  if (!dry && deps.confirm !== key) throw new Error("send_not_confirmed");
  const now = deps.now ?? (() => new Date());
  const pauseMs = deps.pauseMs ?? MEMBER_UPDATE_PAUSE_MS;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const audience = buildMemberUpdateAudience(await store.candidates());
  const rows = await store.sends(key);
  // Settled by person or by address: sent, or in flight.
  const settled = rows.filter((row) => row.status !== "failed");
  const donePeople = new Set(settled.map((row) => row.person_id));
  const doneEmails = new Set(settled.map((row) => row.email_hash));
  const due = audience.recipients.filter((person) => !donePeople.has(person.person_id) && !doneEmails.has(memberUpdateEmailHash(person.email)));
  const result: MemberUpdateResult = {
    key,
    dry,
    club: audience.recipients.filter((r) => r.version === "club").length,
    innerCircle: audience.recipients.filter((r) => r.version === "inner-circle").length,
    total: audience.recipients.length,
    excluded: { optedOut: audience.optedOut, duplicates: audience.duplicates, noEmail: audience.noEmail },
    alreadySent: rows.filter((row) => row.status === "sent").length,
    pending: rows.filter((row) => row.status === "pending").length,
    due: due.length,
    sent: 0,
    failed: 0,
    skipped: 0,
    stopped: null,
  };
  if (dry) return result;

  let failuresInARow = 0;
  for (let i = 0; i < due.length; i++) {
    const person = due[i];
    const claim = await store.claim({ update_key: key, person_id: person.person_id, email_hash: memberUpdateEmailHash(person.email), version: person.version });
    if (!claim) {
      result.skipped += 1;
      continue;
    }
    let ok = false;
    let error: string | null = null;
    try {
      const made = await deps.linkFor(key, person, claim.clickId);
      // Never a promotional email without its opt-out.
      if (!made.unsubscribe) throw new Error("unsubscribe_link_not_configured");
      const mail = memberUpdateEmail(key, person.version, made);
      const sent = await deps.mailer({ to: person.email, ...mail, idempotencyKey: memberUpdateIdempotencyKey(key, person.person_id) });
      ok = sent.ok;
      error = sent.ok ? null : (sent.error ?? "send_failed");
    } catch (err) {
      error = err instanceof Error ? err.message : "send_failed";
    }
    if (!ok && error === "resend_429") {
      await store.release(key, person.person_id).catch(() => {});
      result.stopped = "rate_limited";
      break;
    }
    await store.finish(key, person.person_id, ok ? "sent" : "failed", ok ? null : cleanError(error ?? "failed"), now().toISOString()).catch(() => {});
    if (ok) {
      result.sent += 1;
      failuresInARow = 0;
    } else {
      result.failed += 1;
      failuresInARow += 1;
      if (failuresInARow >= MEMBER_UPDATE_MAX_CONSECUTIVE_FAILURES) {
        result.stopped = "failures";
        break;
      }
    }
    if (pauseMs > 0 && i < due.length - 1) await sleep(pauseMs);
  }
  return result;
}

// ---- The command line (scripts/members/send-member-update.ts) ----

export type MemberUpdateCommand =
  | { ok: true; key: string; mode: "dry-run" }
  | { ok: true; key: string; mode: "test-to-liz"; label: string | null }
  | { ok: true; key: string; mode: "send"; confirm: string }
  | { ok: false; error: string };

/**
 * <key> [--dry-run] | --test-to-liz [--test-label v2] | --send --confirm-send <key>. No mode means
 * --dry-run. --send is refused unless --confirm-send names the same update, exactly. --test-label
 * (letters and digits) marks a later round of test copies in their subjects.
 */
export function parseMemberUpdateArgs(argv: readonly string[]): MemberUpdateCommand {
  const confirmAt = argv.indexOf("--confirm-send");
  const confirm = confirmAt >= 0 ? argv[confirmAt + 1] : undefined;
  const labelAt = argv.indexOf("--test-label");
  const label = labelAt >= 0 ? argv[labelAt + 1] : undefined;
  const key = argv.find((value, i) => !value.startsWith("--") && !(confirmAt >= 0 && i === confirmAt + 1) && !(labelAt >= 0 && i === labelAt + 1));
  const known = ["--dry-run", "--test-to-liz", "--send", "--confirm-send", "--test-label"];
  const unknown = argv.find((value) => value.startsWith("--") && !known.includes(value));
  if (unknown) return { ok: false, error: `unknown option ${unknown}` };
  if (!key || !isMemberUpdateKey(key)) return { ok: false, error: `unknown update "${key ?? ""}" (known: ${memberUpdateKeys().join(", ")})` };
  const modes = ["--dry-run", "--test-to-liz", "--send"].filter((flag) => argv.includes(flag));
  if (modes.length > 1) return { ok: false, error: "choose one of --dry-run, --test-to-liz, --send" };
  if (labelAt >= 0 && (modes[0] !== "--test-to-liz" || !label || !/^[A-Za-z0-9]{1,12}$/.test(label))) return { ok: false, error: "--test-label <letters or digits> only goes with --test-to-liz (nothing sent)" };
  if (modes[0] === "--send") {
    if (confirm !== key) return { ok: false, error: `--send needs --confirm-send ${key} (nothing sent)` };
    return { ok: true, key, mode: "send", confirm };
  }
  if (confirmAt >= 0) return { ok: false, error: "--confirm-send only goes with --send (nothing sent)" };
  return modes[0] === "--test-to-liz" ? { ok: true, key, mode: "test-to-liz", label: label ?? null } : { ok: true, key, mode: "dry-run" };
}

/** Liz's chat member id (longboard_chat_members.id): the only person --test-to-liz writes to. */
export const TEST_REVIEWER_MEMBER_ID = "007f4568-9cf0-4e66-9993-503c82a68e00";
export const MEMBER_UPDATE_TEST_VERSIONS: readonly { version: MemberUpdateVersion; n: number; name: string }[] = [
  { version: "club", n: 1, name: "Booker Stock Club" },
  { version: "inner-circle", n: 2, name: "Inner Circle" },
];
/** "[TEST 1 of 2: Booker Stock Club] ", or with a round label "[TEST 1 of 2, v2: Booker Stock Club] ". */
export const memberUpdateTestPrefix = (n: number, name: string, label: string | null = null) => `[TEST ${n} of ${MEMBER_UPDATE_TEST_VERSIONS.length}${label ? `, ${label}` : ""}: ${name}] `;

/**
 * The two test copies (Booker Stock Club, then Inner Circle) to one reviewer address. Nothing is
 * written anywhere: no send rows, no sign-in token, no click tracking. The button signs in with the
 * Rob Booker account and returns to the update's page; the unsubscribe link is a sample that works
 * for nobody.
 */
export async function sendMemberUpdateTests(key: string, to: string, mailer: Mailer, label: string | null = null): Promise<{ version: MemberUpdateVersion; ok: boolean; error?: string }[]> {
  const path = memberUpdatePath(key);
  if (!path) throw new Error("unknown_member_update");
  const sample = promoUnsubscribeLinks("00000000-0000-4000-8000-000000000000", "preview-only");
  const results: { version: MemberUpdateVersion; ok: boolean; error?: string }[] = [];
  for (const { version, n, name } of MEMBER_UPDATE_TEST_VERSIONS) {
    const prefix = memberUpdateTestPrefix(n, name, label);
    const mail = memberUpdateEmail(key, version, { link: longboardSignInLinkTo(path), oneTap: false, unsubscribe: sample });
    // No List-Unsubscribe on a test: its sample link is nobody's.
    const sent = await mailer({ to, subject: `${prefix}${mail.subject}`, text: mail.text, html: mail.html, tag: `${mail.tag}-test`, fromName: mail.fromName });
    results.push({ version, ok: sent.ok, ...(sent.ok ? {} : { error: sent.error ?? "send_failed" }) });
  }
  return results;
}

// ---- Supabase (service-role client) ----

const PAGE = 1000;
const fail = (what: string, error: { message?: string } | null) => {
  if (error) throw new Error(`${what}: ${error.message ?? "failed"}`);
};

export function supabaseMemberUpdateStore(db: SupabaseClient): MemberUpdateStore {
  return {
    async candidates() {
      const rows: MemberUpdateCandidate[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db.rpc("member_update_club_candidates").order("person_id", { ascending: true }).range(from, from + PAGE - 1);
        fail("member_update_candidates_read", error);
        const page = (data ?? []) as MemberUpdateCandidate[];
        rows.push(...page);
        if (page.length < PAGE) break;
      }
      return rows;
    },
    async sends(key) {
      const rows: MemberUpdateSendRow[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db.from("member_update_sends").select("person_id,email_hash,status").eq("update_key", key).order("person_id", { ascending: true }).range(from, from + PAGE - 1);
        fail("member_update_sends_read", error);
        const page = (data ?? []) as MemberUpdateSendRow[];
        rows.push(...page);
        if (page.length < PAGE) break;
      }
      return rows;
    },
    async claim(row) {
      const inserted = await db.from("member_update_sends").insert({ ...row, status: "pending" }).select("click_id");
      if (!inserted.error) {
        const clickId = ((inserted.data ?? [])[0] as { click_id?: string } | undefined)?.click_id;
        return clickId ? { clickId } : null;
      }
      // 23505: this person (or this address) already has a row for the update.
      if (inserted.error.code !== "23505") fail("member_update_claim", inserted.error);
      const stamp = new Date().toISOString();
      const existing = await db.from("member_update_sends").select("attempts").eq("update_key", row.update_key).eq("person_id", row.person_id).eq("status", "failed").maybeSingle();
      fail("member_update_claim_read", existing.error);
      const attempts = (existing.data as { attempts: number } | null)?.attempts;
      if (typeof attempts !== "number") return null;
      // Only the run whose update still sees the row 'failed' with that count takes it.
      const retried = await db
        .from("member_update_sends")
        .update({ status: "pending", error: null, attempts: attempts + 1, version: row.version, claimed_at: stamp })
        .eq("update_key", row.update_key)
        .eq("person_id", row.person_id)
        .eq("status", "failed")
        .eq("attempts", attempts)
        .select("click_id");
      fail("member_update_reclaim", retried.error);
      const clickId = ((retried.data ?? [])[0] as { click_id?: string } | undefined)?.click_id;
      return clickId ? { clickId } : null;
    },
    async finish(key, personId, status, error, atIso) {
      const { error: updateError } = await db.from("member_update_sends").update({ status, error, sent_at: status === "sent" ? atIso : null }).eq("update_key", key).eq("person_id", personId);
      fail("member_update_finish", updateError);
    },
    async release(key, personId) {
      const { error } = await db.from("member_update_sends").delete().eq("update_key", key).eq("person_id", personId).eq("status", "pending");
      fail("member_update_release", error);
    },
    async recordClick(clickId, atIso) {
      const first = await db.from("member_update_sends").update({ clicked_at: atIso }).eq("click_id", clickId).is("clicked_at", null).select("click_id");
      fail("member_update_click", first.error);
      if ((first.data ?? []).length) return true;
      const known = await db.from("member_update_sends").select("click_id").eq("click_id", clickId).limit(1);
      fail("member_update_click_read", known.error);
      return (known.data ?? []).length > 0;
    },
  };
}

/**
 * Each member's button: the tracked click link, carrying a fresh one-tap sign-in (the welcome
 * email's token) so a signed-out member lands on the update's page after one tap. A Rob Booker
 * (Longboard) account has no one-tap link: the click goes to its sign-in, then the page.
 */
export function supabaseMemberUpdateLinkMaker(db: SupabaseClient): MemberUpdateLinkMaker {
  const welcome = supabaseWelcomeStore(db);
  return async (key, person, clickId) => {
    const longboard = await isLongboardEmail(db, person.email);
    const token = longboard ? null : await issueWelcomeToken(welcome, { id: person.person_id, email: person.email }, "email");
    return { link: memberUpdateClickUrl(chatUrl(), key, clickId, token), oneTap: Boolean(token), unsubscribe: promoUnsubscribeLinks(person.person_id) };
  };
}

/** Where a click goes: the one-tap page (then the update's page), the Rob Booker sign-in (no token), or the page itself. */
export function memberUpdateClickTarget(key: unknown, token: string | null, validToken: (value: unknown) => value is string): string {
  const path = parseWelcomeNext(memberUpdatePath(key));
  if (!path) return `${chatUrl()}/chat?room=club`;
  if (validToken(token)) return welcomeLinkTo(token, path);
  return token === null ? longboardSignInLinkTo(path) : `${chatUrl()}${path}`;
}

/** The reviewer's address for --test-to-liz, read by chat member id. Never log it. */
export async function testReviewerEmail(db: SupabaseClient, memberId: string = TEST_REVIEWER_MEMBER_ID): Promise<string | null> {
  const member = await db.from("longboard_chat_members").select("user_id").eq("id", memberId).maybeSingle();
  fail("reviewer_read", member.error);
  const userId = (member.data as { user_id: string | null } | null)?.user_id;
  if (!userId) return null;
  const profile = await db.from("profiles").select("email").eq("id", userId).maybeSingle();
  fail("reviewer_read", profile.error);
  const email = (profile.data as { email: string | null } | null)?.email;
  return email && /^[^@\s]+@[^@\s]+$/.test(email) ? email : null;
}
