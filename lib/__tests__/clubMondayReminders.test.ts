import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  MONDAY_DEFAULT_COPY,
  approvalRequestDue,
  approve,
  buildMondayEmail,
  change,
  copyWarnings,
  defaultSendTimes,
  defaultSessionFor,
  displayStatus,
  emptyCounts,
  filledCopy,
  isMondayReminderSendingOn,
  mondayClickUrl,
  runMondayReminders,
  skip,
  weekOfFor,
  type MondayEmailKey,
  type MondayRecipient,
  type MondayReminderStore,
  type MondaySendRow,
  type MondaySession,
} from "@/lib/club/mondayReminders";
import { applyMondayAction, loadMondayAdminView, parseMondayAction, sendMondayTest } from "@/lib/club/mondayReminderAdmin";
import type { Mail } from "@/lib/members/welcome";

// ---------- an in-memory store with the table's rules (one row per week, one claim per (session, email, person)) ----------

function memoryStore(people: MondayRecipient[]) {
  const sessions: MondaySession[] = [];
  const sends: (MondaySendRow & { click_id: string; error: string | null })[] = [];
  const store: MondayReminderStore & { sessions: typeof sessions; rows: typeof sends; people: MondayRecipient[] } = {
    sessions,
    rows: sends,
    people,
    async sessionByWeek(weekOf) {
      return structuredClone(sessions.find((s) => s.week_of === weekOf) ?? null);
    },
    async ensureSession(insert) {
      if (!sessions.some((s) => s.week_of === insert.week_of)) {
        const at = new Date().toISOString();
        sessions.push({ id: randomUUID(), ...insert, copy: {}, status: "waiting", version: 1, approved_version: null, approved_at: null, approved_by: null, skipped_at: null, skipped_by: null, changed_at: null, changed_by: null, approval_requested_at: null, created_at: at, updated_at: at });
      }
      return structuredClone(sessions.find((s) => s.week_of === insert.week_of)!);
    },
    async session(id) {
      return structuredClone(sessions.find((s) => s.id === id) ?? null);
    },
    async sessionsBetween(from, to) {
      return structuredClone(sessions.filter((s) => s.session_date >= from && s.session_date <= to).sort((a, b) => a.session_date.localeCompare(b.session_date)));
    },
    async recentSessions(limit) {
      return structuredClone([...sessions].sort((a, b) => b.week_of.localeCompare(a.week_of)).slice(0, limit));
    },
    async updateSession(id, version, patch) {
      const s = sessions.find((x) => x.id === id && x.version === version);
      if (!s) return null;
      Object.assign(s, patch);
      if (s.status === "approved" && s.approved_version !== s.version) throw new Error("check constraint");
      return structuredClone(s);
    },
    async claimApprovalRequest(id, at) {
      const s = sessions.find((x) => x.id === id);
      if (!s || s.approval_requested_at) return false;
      s.approval_requested_at = at;
      return true;
    },
    async audience() {
      return structuredClone(people);
    },
    async sends(ids) {
      return sends.filter((r) => ids.includes(r.session_id)).map((r) => ({ ...r }));
    },
    async claimSend(sessionId, key, personId) {
      if (sends.some((r) => r.session_id === sessionId && r.email_key === key && r.person_id === personId)) return null;
      const row = { session_id: sessionId, email_key: key, person_id: personId, status: "pending" as const, clicked_at: null, click_id: randomUUID(), error: null };
      sends.push(row);
      return { clickId: row.click_id };
    },
    async finishSend(sessionId, key, personId, status, error) {
      const r = sends.find((x) => x.session_id === sessionId && x.email_key === key && x.person_id === personId)!;
      r.status = status;
      r.error = error;
    },
    async releaseSend(sessionId, key, personId) {
      const i = sends.findIndex((x) => x.session_id === sessionId && x.email_key === key && x.person_id === personId && x.status === "pending");
      if (i >= 0) sends.splice(i, 1);
    },
    async recordClick(clickId, at) {
      const r = sends.find((x) => x.click_id === clickId);
      if (!r) return false;
      r.clicked_at ??= at;
      return true;
    },
  };
  return store;
}

const people = (n: number): MondayRecipient[] => Array.from({ length: n }, (_, i) => ({ person_id: randomUUID(), email: `member${i}@example.test`, name: `Member ${i}` }));

function harness(n = 3) {
  const store = memoryStore(people(n));
  const mails: Mail[] = [];
  let clock = new Date("2026-12-18T20:00:00Z");
  const mailer = vi.fn(async (mail: Mail) => {
    mails.push(mail);
    return { ok: true };
  });
  const notify = vi.fn(async (_text: string, _session: MondaySession) => ({ sent: 1, failed: 0 }));
  const run = (extra: Partial<Parameters<typeof runMondayReminders>[0]> = {}) =>
    runMondayReminders({
      store,
      mailer,
      notify,
      adminUrl: "https://longboardai.com/admin/club-monday-reminders",
      linkFor: async (_person, clickId) => ({ link: mondayClickUrl("https://chat.example.test", clickId, "t".repeat(43)), oneTap: true, unsubscribeOneClickUrl: "https://chat.example.test/api/members/unsubscribe?t=x" }),
      now: () => clock,
      pauseMs: 0,
      ...extra,
    });
  return {
    store,
    mails,
    mailer,
    notify,
    run,
    at: (iso: string) => {
      clock = new Date(iso);
    },
    now: () => clock,
  };
}

const ET_SUN_6PM = "2026-12-20T23:00:00.000Z";
const ET_MON_745 = "2026-12-21T12:45:00.000Z";

// ---------- the copy ----------

describe("Liz's copy and the schedule", () => {
  const dec21 = { copy: {}, session_date: "2026-12-21", session_time: "08:00", ...defaultSendTimes("2026-12-21", "08:00") };

  it("defaults: Monday 8 AM Eastern, Reminder 01 Sunday 6 PM, Reminder 02 Monday 7:45 AM", () => {
    expect(defaultSendTimes("2026-12-21", "08:00")).toEqual({ day_before_at: ET_SUN_6PM, morning_of_at: ET_MON_745 });
    // Summer time: the same wall clock.
    expect(defaultSendTimes("2027-06-07", "08:00")).toEqual({ day_before_at: "2027-06-06T22:00:00.000Z", morning_of_at: "2027-06-07T11:45:00.000Z" });
    expect(defaultSessionFor("2026-12-21")).toMatchObject({ session_date: "2026-12-21", session_time: "08:00" });
  });

  it("the default session's emails are Liz's words exactly", () => {
    const straight = (s: string) => s.replace(/’/g, "'");
    // Liz's revised copy (12-19).
    const one = filledCopy(dec21, "day_before");
    expect(one.subject).toBe("Before the opening bell tomorrow.");
    expect(straight(one.preview)).toBe("Let's get a head start on the trading week.");
    expect(one.paragraphs.map(straight)).toEqual([
      "Let's get a little head start on the trading week tomorrow.",
      "I'll show you the stocks I'm watching, why I'm watching them, and what I'd want to see before taking a trade.",
      "I'll be live in the Booker Stock Club room tomorrow at 8 AM Eastern.",
    ]);
    expect(one.button).toBe("Open the Booker Stock Club →");
    expect(one.after).toEqual(["See you in the morning!"]);
    const two = filledCopy(dec21, "morning_of");
    expect(two.subject).toBe("I’ll be live in 15 minutes!");
    expect(straight(two.preview)).toBe("Let's get ready for the trading week.");
    expect(two.paragraphs.map(straight)).toEqual([
      "Good morning!",
      "Before the stock market opens, let's take a look at what's moving, what I'm watching, and why.",
      "I'll be live in the Booker Stock Club room at 8 AM Eastern.",
      "Come on in!",
    ]);
    expect(two.button).toBe("Join me live →");
    expect(two.after).toBeUndefined();
    expect(copyWarnings(dec21)).toEqual([]);
  });

  it("the email: from Booker Stock Club, the club heading and no promotional headline, the tracked button, sign-off, footer, one-click unsubscribe header", () => {
    const link = mondayClickUrl("https://chat.example.test", "11111111-1111-4111-8111-111111111111", "a".repeat(43));
    const mail = buildMondayEmail(dec21, "day_before", { link, oneTap: true, unsubscribeOneClickUrl: "https://chat.example.test/u" });
    expect(mail.fromName).toBe("Booker Stock Club");
    expect(mail.subject).toBe("Before the opening bell tomorrow.");
    expect(mail.html).toContain(">Booker Stock Club</p>");
    expect(mail.html).not.toMatch(/See you Monday morning!|Live in 15 minutes\./);
    // The order: Rob's lines, the button, "See you in the morning!", then the sign-off.
    const order = ["tomorrow at 8 AM Eastern.", "Open the Booker Stock Club &rarr;", "See you in the morning!", "I love the heck out of you,<br><br>Rob", "If the button doesn&rsquo;t work"].map((t) => mail.html.indexOf(t));
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1]))).toBe(true);
    expect(mail.text.indexOf("See you in the morning!")).toBeGreaterThan(mail.text.indexOf("Open the Booker Stock Club: "));
    expect(mail.html).toContain("Trading involves substantial risk of loss");
    expect(mail.html).toContain(`href="${link.replace(/&/g, "&amp;")}"`);
    expect(link).toBe(`https://chat.example.test/api/club/monday-reminders/click?c=11111111-1111-4111-8111-111111111111&t=${"a".repeat(43)}`);
    expect(buildMondayEmail(dec21, "morning_of", { link }).html).toContain("Join me live &rarr;");
    expect(mail.html).toContain("I love the heck out of you,<br><br>Rob");
    expect(mail.text).toContain("I’ll be live in the Booker Stock Club room tomorrow at 8 AM Eastern.");
    expect(mail.text).toContain("support@robbooker.com");
    expect(mail.headers).toEqual({ "List-Unsubscribe": "<https://chat.example.test/u>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    expect(mail.tag).toBe("club-monday-day-before");
    expect(buildMondayEmail(dec21, "morning_of", { link }).headers).toBeUndefined();
  });

  it("the next session's week: this Monday until Monday noon Eastern, then the following Monday", () => {
    expect(weekOfFor(new Date("2026-12-18T17:00:00Z"))).toBe("2026-12-21"); // Friday noon ET
    expect(weekOfFor(new Date("2026-12-20T23:30:00Z"))).toBe("2026-12-21"); // Sunday evening
    expect(weekOfFor(new Date("2026-12-21T12:00:00Z"))).toBe("2026-12-21"); // Monday 7 AM
    expect(weekOfFor(new Date("2026-12-21T18:00:00Z"))).toBe("2026-12-28"); // Monday 1 PM
  });

  it("the gate is off unless CLUB_MONDAY_REMINDERS is exactly on", () => {
    expect(isMondayReminderSendingOn({})).toBe(false);
    expect(isMondayReminderSendingOn({ CLUB_MONDAY_REMINDERS: "true" })).toBe(false);
    expect(isMondayReminderSendingOn({ CLUB_MONDAY_REMINDERS: "on" })).toBe(true);
  });
});

// ---------- approval ----------

async function weekRow(h: ReturnType<typeof harness>, weekOf = "2026-12-21") {
  return h.store.ensureSession(defaultSessionFor(weekOf));
}
async function act(h: ReturnType<typeof harness>, fn: (s: MondaySession) => ReturnType<typeof approve>) {
  const s = (await h.store.sessionByWeek("2026-12-21"))!;
  const r = fn(s);
  if (!r.ok) throw new Error(r.error);
  return (await h.store.updateSession(s.id, s.version, r.patch))!;
}

describe("the approval gate", () => {
  it("not approved: nothing is sent at either send time", async () => {
    const h = harness();
    await weekRow(h);
    h.at(ET_SUN_6PM);
    expect((await h.run()).emails).toEqual([]);
    h.at(ET_MON_745);
    await h.run();
    expect(h.mails).toEqual([]);
  });

  it("approved (this weekend, after Friday noon): each email goes once to each member, at its time", async () => {
    const h = harness(3);
    await weekRow(h);
    h.at("2026-12-19T16:00:00Z"); // Saturday
    await act(h, (s) => approve(s, s.version, "liz@example.test", h.now()));
    await h.run();
    expect(h.mails).toEqual([]); // not time yet
    h.at(ET_SUN_6PM);
    const first = await h.run();
    expect(first.emails).toEqual([expect.objectContaining({ key: "day_before", due: 3, sent: 3, failed: 0, remaining: 0 })]);
    h.at("2026-12-20T23:05:00Z");
    await h.run();
    expect(h.mails.filter((m) => m.tag === "club-monday-day-before")).toHaveLength(3); // no duplicates
    h.at(ET_MON_745);
    await h.run();
    h.at("2026-12-21T12:50:00Z");
    await h.run();
    expect(h.mails.filter((m) => m.tag === "club-monday-morning-of")).toHaveLength(3);
    expect(new Set(h.mails.map((m) => `${m.tag}:${m.to}`)).size).toBe(6);
    expect(h.mails.every((m) => m.idempotencyKey?.startsWith("club-monday-"))).toBe(true);
  });

  it("an approval that comes after the send time sends at once (Reminder 01 up to 3 hours late), never after the session starts", async () => {
    const h = harness(2);
    await weekRow(h);
    h.at("2026-12-20T23:40:00Z");
    await act(h, (s) => approve(s, s.version, "liz", h.now()));
    await h.run();
    expect(h.mails).toHaveLength(2);
    const late = harness(2);
    await weekRow(late);
    late.at("2026-12-21T02:30:00Z"); // 3.5 hours after Sunday 6 PM
    await act(late, (s) => approve(s, s.version, "liz", late.now()));
    await late.run();
    expect(late.mails).toEqual([]);
    late.at("2026-12-21T13:01:00Z"); // the session has started
    await late.run();
    expect(late.mails).toEqual([]);
  });

  it("approving a version someone has since changed is refused", async () => {
    const h = harness();
    const s = await weekRow(h);
    expect(approve(s, s.version + 1, "liz", h.now())).toEqual({ ok: false, error: "stale" });
    const outcome = await applyMondayAction(h.store, { action: "approve", sessionId: s.id, version: 99 }, "liz", h.now());
    expect(outcome).toMatchObject({ ok: false, status: 409, error: "stale" });
  });
});

describe("changes and re-approval", () => {
  it("a new time shifts both send times and the copy's times, and needs approval again", async () => {
    const h = harness();
    const s = await weekRow(h);
    const r = change(s, s.version, { sessionTime: "09:00" }, "liz", h.now());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.patch).toMatchObject({ status: "waiting", version: 2, approved_version: null, morning_of_at: "2026-12-21T13:45:00.000Z", day_before_at: ET_SUN_6PM });
    const moved = { ...s, ...r.patch } as MondaySession;
    expect(filledCopy(moved, "day_before").paragraphs[2]).toBe("I’ll be live in the Booker Stock Club room tomorrow at 9 AM Eastern.");
    expect(filledCopy(moved, "morning_of").paragraphs[2]).toBe("I’ll be live in the Booker Stock Club room at 9 AM Eastern.");
    expect(filledCopy(moved, "morning_of").subject).toBe("I’ll be live in 15 minutes!");
  });

  it("a new day changes the subject's weekday and moves Reminder 01 to the evening before", async () => {
    const h = harness();
    const s = await weekRow(h);
    const r = change(s, s.version, { sessionDate: "2026-12-22", sessionTime: "08:30" }, "liz", h.now());
    if (!r.ok) throw new Error(r.error);
    const moved = { ...s, ...r.patch } as MondaySession;
    expect(moved.day_before_at).toBe("2026-12-21T23:00:00.000Z");
    expect(moved.morning_of_at).toBe("2026-12-22T13:15:00.000Z");
    expect(filledCopy(moved, "day_before").subject).toBe("Before the opening bell tomorrow.");
    expect(filledCopy(moved, "day_before").paragraphs[2]).toBe("I’ll be live in the Booker Stock Club room tomorrow at 8:30 AM Eastern.");
    expect(copyWarnings(moved)).toEqual([expect.stringContaining("Tuesday")]);
  });

  it("Reminder 01's time Liz sets herself: 'tomorrow' follows it; Reminder 02 always goes 15 minutes before the start", async () => {
    const h = harness();
    const s = await weekRow(h);
    const r = change(s, s.version, { dayBeforeAt: "2026-12-21T11:00:00Z" }, "liz", h.now());
    if (!r.ok) throw new Error(r.error);
    const moved = { ...s, ...r.patch } as MondaySession;
    expect(moved.morning_of_at).toBe(ET_MON_745);
    expect(filledCopy(moved, "day_before").subject).toBe("Before the opening bell today.");
    expect(filledCopy(moved, "day_before").paragraphs[2]).toBe("I’ll be live in the Booker Stock Club room today at 8 AM Eastern.");
    expect(filledCopy(moved, "morning_of").subject).toBe("I’ll be live in 15 minutes!");
    // A Reminder 02 time can't be set: a 10:30 session sends it at 10:15.
    const later = change(s, s.version, { sessionTime: "10:30", morningOfAt: "2026-12-21T12:30:00Z" } as never, "liz", h.now());
    if (!later.ok) throw new Error(later.error);
    expect(later.patch.morning_of_at).toBe("2026-12-21T15:15:00.000Z");
    expect(change(s, s.version, { dayBeforeAt: "2026-12-21T12:50:00Z" }, "liz", h.now())).toEqual({ ok: false, error: "invalid_send_times" });
    expect(change(s, s.version, { sessionDate: "2027-01-05" }, "liz", h.now())).toEqual({ ok: false, error: "invalid_date" });
  });

  it("edited copy is kept per week, checked, and Liz's template can be put back", async () => {
    const h = harness();
    const s = await weekRow(h);
    const r = change(s, s.version, { copy: { morning_of: { subject: "Rise and shine!", preview: "Live in {countdown}.", paragraphs: ["Coffee's on.", "I'll be live in {countdown}."], button: "Come on in →" } } }, "liz", h.now());
    if (!r.ok) throw new Error(r.error);
    const edited = { ...s, ...r.patch } as MondaySession;
    expect(filledCopy(edited, "morning_of")).toEqual({ subject: "Rise and shine!", preview: "Live in 15 minutes.", paragraphs: ["Coffee's on.", "I'll be live in 15 minutes."], button: "Come on in →" });
    expect(filledCopy(edited, "day_before")).toEqual(filledCopy(s, "day_before"));
    expect(change(s, s.version, { copy: { day_before: { subject: "", preview: "x", paragraphs: ["x"], button: "x" } } }, "liz", h.now())).toEqual({ ok: false, error: "invalid_copy" });
    const back = change(edited, edited.version, { copy: { morning_of: null } }, "liz", h.now());
    if (!back.ok) throw new Error(back.error);
    expect(back.patch.copy).toEqual({});
    expect(change(s, s.version, {}, "liz", h.now())).toEqual({ ok: false, error: "no_change" });
  });

  it("a change after approval stops the remaining email until it is approved again; nobody gets one twice", async () => {
    const h = harness(3);
    await weekRow(h);
    await act(h, (s) => approve(s, s.version, "liz", h.now()));
    h.at(ET_SUN_6PM);
    await h.run();
    expect(h.mails).toHaveLength(3);
    h.at("2026-12-21T02:00:00Z");
    await act(h, (s) => change(s, s.version, { sessionTime: "08:30" }, "liz", h.now()));
    const changed = (await h.store.sessionByWeek("2026-12-21"))!;
    expect(displayStatus(changed, emptyCounts(), h.now())).toBe("Waiting for approval");
    h.at("2026-12-21T13:15:00Z"); // the new Reminder 02 time
    await h.run();
    expect(h.mails).toHaveLength(3);
    await act(h, (s) => approve(s, s.version, "liz", h.now()));
    await h.run();
    expect(h.mails).toHaveLength(6);
    expect(h.mails.slice(3).every((m) => m.tag === "club-monday-morning-of" && m.subject === "I’ll be live in 15 minutes!" && m.text.includes("room at 8:30 AM Eastern."))).toBe(true);
    // Reminder 01 is not sent again after re-approval.
    expect(h.mails.filter((m) => m.tag === "club-monday-day-before")).toHaveLength(3);
  });

  it("a change while a send is running stops the rest of it", async () => {
    const h = harness(10);
    await weekRow(h);
    await act(h, (s) => approve(s, s.version, "liz", h.now()));
    h.at(ET_SUN_6PM);
    h.mailer.mockImplementation(async (mail: Mail) => {
      h.mails.push(mail);
      if (h.mails.length === 4) await act(h, (s) => change(s, s.version, { sessionTime: "08:15" }, "liz", h.now()));
      return { ok: true };
    });
    const result = await h.run({ recheckEvery: 5 });
    expect(result.emails[0]).toMatchObject({ sent: 5, stopped: "changed" });
    expect(h.mails).toHaveLength(5);
  });
});

describe("skip", () => {
  it("skipping cancels whatever has not gone yet; it can be brought back by a change and approval", async () => {
    const h = harness(2);
    await weekRow(h);
    await act(h, (s) => approve(s, s.version, "liz", h.now()));
    h.at(ET_SUN_6PM);
    await h.run();
    await act(h, (s) => skip(s, s.version, "liz", h.now()));
    const skipped = (await h.store.sessionByWeek("2026-12-21"))!;
    expect(skipped).toMatchObject({ status: "skipped", approved_version: null });
    expect(displayStatus(skipped, emptyCounts(), h.now())).toBe("Skipped");
    expect(approve(skipped, skipped.version, "liz", h.now())).toEqual({ ok: false, error: "skipped" });
    h.at(ET_MON_745);
    await h.run();
    expect(h.mails.filter((m) => m.tag === "club-monday-morning-of")).toEqual([]);
    // Bring it back: a change with nothing else is allowed from skipped, then approve.
    await act(h, (s) => change(s, s.version, {}, "liz", h.now()));
    await act(h, (s) => approve(s, s.version, "liz", h.now()));
    await h.run();
    expect(h.mails.filter((m) => m.tag === "club-monday-morning-of")).toHaveLength(2);
  });

  it("a session whose emails are over can't be changed, skipped or approved; it shows Sent or Not sent", async () => {
    const h = harness(1);
    const s = await weekRow(h);
    h.at("2026-12-21T13:00:00Z");
    expect(approve(s, s.version, "liz", h.now())).toEqual({ ok: false, error: "finished" });
    expect(skip(s, s.version, "liz", h.now())).toEqual({ ok: false, error: "finished" });
    expect(change(s, s.version, { sessionTime: "09:00" }, "liz", h.now())).toEqual({ ok: false, error: "finished" });
    expect(displayStatus(s, emptyCounts(), h.now())).toBe("Not sent");
    const counts = emptyCounts();
    counts.day_before.sent = 1;
    expect(displayStatus({ ...s, status: "approved", approved_version: 1 }, counts, h.now())).toBe("Sent");
  });
});

describe("sending safety", () => {
  it("a rate-limited send is released and tried by the next run; three failures in a row stop the run", async () => {
    const h = harness(5);
    await weekRow(h);
    await act(h, (s) => approve(s, s.version, "liz", h.now()));
    h.at(ET_SUN_6PM);
    h.mailer.mockImplementationOnce(async () => ({ ok: false, error: "resend_429" }));
    const limited = await h.run();
    expect(limited.emails[0]).toMatchObject({ stopped: "rate_limited", sent: 0 });
    expect(h.store.rows).toHaveLength(0);
    h.mailer.mockImplementation(async () => ({ ok: false, error: "resend_500" }));
    const failing = await h.run();
    expect(failing.emails[0]).toMatchObject({ failed: 3, stopped: "failures" });
    // Failed sends are recorded and never retried (no second email to anyone).
    expect(h.store.rows.filter((r) => r.status === "failed")).toHaveLength(3);
  });

  it("dry run: counts only, nothing claimed, nothing sent, no request", async () => {
    const h = harness(4);
    await weekRow(h);
    await act(h, (s) => approve(s, s.version, "liz", h.now()));
    h.at(ET_SUN_6PM);
    const result = await h.run({ dry: true });
    expect(result.emails[0]).toMatchObject({ due: 4, sent: 0 });
    expect(h.mails).toEqual([]);
    expect(h.store.rows).toEqual([]);
  });

  it("clicks: the first click on a member's button is recorded", async () => {
    const h = harness(1);
    await weekRow(h);
    await act(h, (s) => approve(s, s.version, "liz", h.now()));
    h.at(ET_SUN_6PM);
    await h.run();
    const clickId = new URL(h.mails[0].html.match(/href="([^"]+monday-reminders\/click[^"]+)"/)![1].replace(/&amp;/g, "&")).searchParams.get("c")!;
    expect(await h.store.recordClick(clickId, "2026-12-20T23:10:00Z")).toBe(true);
    expect(await h.store.recordClick(clickId, "2026-12-20T23:20:00Z")).toBe(true);
    expect(h.store.rows[0].clicked_at).toBe("2026-12-20T23:10:00Z");
    expect(await h.store.recordClick(randomUUID(), "2026-12-20T23:10:00Z")).toBe(false);
  });
});

describe("the Friday approval request", () => {
  it("goes once, from Friday noon Eastern, only while the week waits for approval", async () => {
    const h = harness();
    h.at("2026-12-18T16:59:00Z"); // Friday 11:59 AM ET
    expect((await h.run()).approvalRequested).toBe(false);
    h.at("2026-12-18T17:00:00Z");
    const first = await h.run();
    expect(first).toMatchObject({ weekOf: "2026-12-21", approvalRequested: true, approvalNotified: { sent: 1, failed: 0 } });
    expect(h.notify).toHaveBeenCalledTimes(1);
    const [text] = h.notify.mock.calls[0] as unknown as [string];
    expect(text).toContain("Monday, December 21 at 8 AM Eastern");
    expect(text).toContain("Sunday, December 20, 6 PM Eastern");
    expect(text).toContain("Monday, December 21, 7:45 AM Eastern");
    expect(text).toContain("https://longboardai.com/admin/club-monday-reminders");
    h.at("2026-12-19T15:00:00Z");
    await h.run();
    expect(h.notify).toHaveBeenCalledTimes(1);
  });

  it("this week: a request still goes out on Saturday if Friday noon was missed; an approved week gets none", async () => {
    const h = harness();
    h.at("2026-12-19T15:00:00Z");
    await h.run();
    expect(h.notify).toHaveBeenCalledTimes(1);
    const approved = harness();
    await weekRow(approved, "2026-12-28");
    approved.at("2026-12-22T15:00:00Z");
    const s = (await approved.store.sessionByWeek("2026-12-28"))!;
    await approved.store.updateSession(s.id, s.version, approve(s, s.version, "liz", approved.now()).ok ? { status: "approved", approved_version: 1 } : {});
    approved.at("2026-12-25T17:30:00Z");
    await approved.run();
    expect(approved.notify).not.toHaveBeenCalled();
    expect(approvalRequestDue(new Date("2026-12-21T13:00:00Z"), { week_of: "2026-12-21", session_date: "2026-12-21", session_time: "08:00" })).toBe(false);
  });
});

describe("the admin page's data and actions", () => {
  it("shows the next session, both previews, status and counts; approve / change / skip work on the seen version", async () => {
    const h = harness(2);
    h.at("2026-12-19T15:00:00Z");
    const view = await loadMondayAdminView(h.store, h.now());
    expect(view.next).toMatchObject({ weekOf: "2026-12-21", sessionLabel: "Monday, December 21 at 8 AM Eastern", displayStatus: "Waiting for approval", version: 1 });
    expect(view.audienceCount).toBe(2);
    expect(view.next.emails.map((e) => [e.key, e.sendAtLabel])).toEqual([
      ["day_before", "Sunday, December 20, 6 PM Eastern"],
      ["morning_of", "Monday, December 21, 7:45 AM Eastern"],
    ]);
    const parsed = parseMondayAction({ action: "change", sessionId: view.next.id, version: 1, change: { sessionTime: "09:00", dayBefore: { date: "2026-12-20", time: "19:00" } } });
    expect(parsed).toEqual({ action: "change", sessionId: view.next.id, version: 1, change: { sessionTime: "09:00", dayBeforeAt: "2026-12-21T00:00:00.000Z" } });
    expect(await applyMondayAction(h.store, parsed as never, "liz@example.test", h.now())).toMatchObject({ ok: true });
    const after = await loadMondayAdminView(h.store, h.now());
    expect(after.next).toMatchObject({ version: 2, displayStatus: "Waiting for approval", sessionLabel: "Monday, December 21 at 9 AM Eastern" });
    expect(after.next.emails[1].subject).toBe("I’ll be live in 15 minutes!");
    expect(after.next.emails[1].sendAtLabel).toBe("Monday, December 21, 8:45 AM Eastern");
    expect(after.next.emails[0].sendAtLabel).toBe("Sunday, December 20, 7 PM Eastern");
    expect(after.next.emails[1].html).toContain("room at 9 AM Eastern.");
    expect(await applyMondayAction(h.store, { action: "approve", sessionId: after.next.id, version: 2 }, "liz@example.test", h.now())).toMatchObject({ ok: true });
    expect((await loadMondayAdminView(h.store, h.now())).next).toMatchObject({ displayStatus: "Approved", approvedBy: "liz@example.test" });
    expect(parseMondayAction({ action: "change", sessionId: "x", version: 1, change: { sessionTime: "9am" } })).toBeNull();
    expect(parseMondayAction({ action: "approve", sessionId: "x" })).toBeNull();
  });

  it("send a test to me: both emails, [TEST] in the subject, nothing recorded", async () => {
    const h = harness(2);
    const results = await sendMondayTest(h.store, h.mailer, "liz@example.test", {}, new Date("2026-12-19T15:00:00Z"));
    expect(results).toEqual([
      { key: "day_before", ok: true },
      { key: "morning_of", ok: true },
    ]);
    expect(h.mails.map((m) => [m.to, m.subject])).toEqual([
      ["liz@example.test", "[TEST] Before the opening bell tomorrow."],
      ["liz@example.test", "[TEST] I’ll be live in 15 minutes!"],
    ]);
    expect(h.store.rows).toEqual([]);
  });
});

// ---------- the migration on a real Postgres: the audience, the dedupe key and this week's row ----------

describe("migration (PGlite)", () => {
  let pg: PGlite;
  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.member_people(id uuid primary key default gen_random_uuid(), email text not null unique, name text, chat_account_id uuid, promo_opted_out_at timestamptz);
      create table public.member_purchases(id uuid primary key default gen_random_uuid(), person_id uuid not null references public.member_people(id), product_key text, status text not null, refunded boolean not null default false, livemode boolean not null default true);
      create table public.member_entitlements(id uuid primary key default gen_random_uuid(), person_id uuid not null references public.member_people(id), entitlement_key text not null, product_key text, purchase_id uuid references public.member_purchases(id), starts_at timestamptz not null default now(), ends_at timestamptz, granted_by text not null default 'stripe', revoked_at timestamptz);
    `);
    for (const file of ["20270122120000_club_monday_reminders.sql", "20270123120000_club_monday_reminders_v2.sql"]) await pg.exec(readFileSync(join(process.cwd(), "supabase/migrations", file), "utf8"));
  }, 60_000);
  afterAll(async () => {
    await pg?.close();
  });

  const member = async (email: string, opts: { refunded?: boolean; status?: string; revoked?: boolean; ended?: boolean; key?: string; keys?: string[]; optedOut?: boolean; admin?: boolean; twice?: boolean; testMode?: boolean } = {}) => {
    const person = (await pg.query<{ id: string }>(`insert into member_people(email, name, promo_opted_out_at) values ($1, 'X', $2) returning id`, [email, opts.optedOut ? new Date().toISOString() : null])).rows[0].id;
    for (let i = 0; i < (opts.twice ? 2 : 1); i++) {
      const purchase = opts.admin
        ? null
        : (await pg.query<{ id: string }>(`insert into member_purchases(person_id, product_key, status, refunded, livemode) values ($1, 'booker-stock-club', $2, $3, $4) returning id`, [person, opts.status ?? "paid", opts.refunded ?? false, !opts.testMode])).rows[0].id;
      for (const key of opts.keys ?? [opts.key ?? "club-room"])
        await pg.query(`insert into member_entitlements(person_id, entitlement_key, product_key, purchase_id, granted_by, revoked_at, ends_at) values ($1, $2, $3, $4, $5, $6, $7)`, [
          person,
          key,
          opts.admin ? null : key === "bsc-inner-circle" ? "bsc-inner-circle" : "booker-stock-club",
          purchase,
          opts.admin ? "admin" : "stripe",
          opts.revoked ? new Date().toISOString() : null,
          opts.ended ? "2020-01-01T00:00:00Z" : null,
        ]);
    }
    return person;
  };

  it("audience: active club and Inner Circle members, once each; test-mode, refunded, disputed, revoked, ended and opted-out members are left out", async () => {
    await member("active@example.test");
    await member("twice@example.test", { twice: true });
    await member("granted@example.test", { admin: true });
    await member("refunded@example.test", { refunded: true, status: "refunded" });
    await member("disputed@example.test", { status: "disputed" });
    await member("revoked@example.test", { revoked: true });
    await member("ended@example.test", { ended: true });
    await member("gainers-only@example.test", { key: "gainers" });
    await member("optout@example.test", { optedOut: true });
    await member("both@example.test", { keys: ["club-room", "gainers", "bsc-inner-circle"] });
    await member("ic-only@example.test", { key: "bsc-inner-circle" });
    await member("test-mode@example.test", { testMode: true });
    await member("ic-test-mode@example.test", { key: "bsc-inner-circle", testMode: true });
    const rows = (await pg.query<{ email: string }>(`select email from public.club_monday_reminder_audience() order by email`)).rows.map((r) => r.email);
    expect(rows).toEqual(["active@example.test", "both@example.test", "granted@example.test", "ic-only@example.test", "twice@example.test"]);
  });

  it("one send row per (session, email, person); this week's session is recorded as approved by Liz", async () => {
    const week = (await pg.query<MondaySession>(`select * from club_monday_sessions where week_of = '2026-12-21'`)).rows[0];
    expect(week).toMatchObject({ session_time: "08:00", status: "approved", version: 1, approved_version: 1, approved_by: "Liz (confirmed 12-19)" });
    expect(new Date(week.day_before_at).toISOString()).toBe(ET_SUN_6PM);
    expect(new Date(week.morning_of_at).toISOString()).toBe(ET_MON_745);
    const person = (await pg.query<{ id: string }>(`select id from member_people where email = 'active@example.test'`)).rows[0].id;
    const insert = `insert into club_monday_reminder_sends(session_id, email_key, person_id) values ($1, $2, $3) on conflict do nothing returning click_id`;
    expect((await pg.query(insert, [week.id, "day_before", person])).rows).toHaveLength(1);
    expect((await pg.query(insert, [week.id, "day_before", person])).rows).toHaveLength(0);
    expect((await pg.query(insert, [week.id, "morning_of", person])).rows).toHaveLength(1);
    await expect(pg.query(`update club_monday_sessions set version = 2 where id = $1`, [week.id])).rejects.toThrow(/check/);
  });

  it("the seeded week's emails, as the sender will build them, are Liz's default copy", async () => {
    const week = (await pg.query<MondaySession>(`select * from club_monday_sessions where week_of = '2026-12-21'`)).rows[0];
    const s = { ...week, session_date: "2026-12-21", day_before_at: new Date(week.day_before_at).toISOString(), morning_of_at: new Date(week.morning_of_at).toISOString() } as MondaySession;
    for (const key of ["day_before", "morning_of"] as MondayEmailKey[]) {
      const d = MONDAY_DEFAULT_COPY[key];
      expect(filledCopy(s, key).subject).toBe(d.subject.replace("{when}", "tomorrow").replace("{countdown}", "15 minutes"));
    }
    expect(copyWarnings(s)).toEqual([]);
  });
});
