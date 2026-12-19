"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { MondayAdminView, MondayEmailView, MondaySessionView } from "@/lib/club/mondayReminderAdmin";
import type { MondayEmailKey } from "@/lib/club/mondayReminders";
import styles from "./ClubMondayRemindersAdmin.module.css";

type CopyDraft = { subject: string; preview: string; body: string; button: string };
type Draft = {
  sessionDate: string;
  sessionTime: string;
  dayBefore: { date: string; time: string };
  morningOf: { date: string; time: string };
  sendTimesTouched: boolean;
  copy: Record<MondayEmailKey, CopyDraft>;
};

const KEYS: MondayEmailKey[] = ["day_before", "morning_of"];
const SHORT: Record<MondayEmailKey, string> = { day_before: "Reminder 01", morning_of: "Reminder 02" };

const addDays = (date: string, days: number) => {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
};
/** The default send times for a session (Eastern wall clock): the day before at 6 PM, and 15 minutes before. */
function defaultSends(date: string, time: string) {
  const [h, m] = time.split(":").map(Number);
  let minutes = h * 60 + m - 15;
  let day = date;
  if (minutes < 0) {
    minutes += 24 * 60;
    day = addDays(date, -1);
  }
  return {
    dayBefore: { date: addDays(date, -1), time: "18:00" },
    morningOf: { date: day, time: `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}` },
  };
}

const copyDraft = (e: MondayEmailView): CopyDraft => ({ subject: e.template.subject, preview: e.template.preview, body: e.template.paragraphs.join("\n\n"), button: e.template.button });
const draftFor = (s: MondaySessionView): Draft => ({
  sessionDate: s.sessionDate,
  sessionTime: s.sessionTime,
  dayBefore: s.emails[0].sendAt,
  morningOf: s.emails[1].sendAt,
  sendTimesTouched: false,
  copy: { day_before: copyDraft(s.emails[0]), morning_of: copyDraft(s.emails[1]) },
});

function StatusBadge({ status }: { status: MondaySessionView["displayStatus"] }) {
  return (
    <span className={styles.badge} data-status={status.toLowerCase().replace(/\s+/g, "-")} data-testid="monday-status">
      {status}
    </span>
  );
}

export default function ClubMondayRemindersAdmin({ initialView, fontClassName }: { initialView: MondayAdminView; fontClassName: string }) {
  const [view, setView] = useState(initialView);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => draftFor(initialView.next));
  const s = view.next;
  const canAct = !s.finished;

  async function post(body: Record<string, unknown>, label: string) {
    setBusy(label);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/club-monday-reminders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = (await response.json().catch(() => ({}))) as { ok?: boolean; message?: string; view?: MondayAdminView };
      if (data.view) {
        setView(data.view);
        setDraft(draftFor(data.view.next));
      }
      setNotice({ ok: response.ok && data.ok !== false, text: data.message ?? (response.ok ? "Done." : "Something went wrong. Please try again.") });
      if (response.ok && body.action === "change") setEditing(false);
    } catch {
      setNotice({ ok: false, text: "Something went wrong. Please try again." });
    } finally {
      setBusy(null);
    }
  }

  const changeBody = useMemo(() => {
    const copy: Record<string, unknown> = {};
    for (const key of KEYS) {
      const c = draft.copy[key];
      copy[key] = { subject: c.subject, preview: c.preview, paragraphs: c.body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean), button: c.button };
    }
    return {
      action: "change",
      sessionId: s.id,
      version: s.version,
      change: { sessionDate: draft.sessionDate, sessionTime: draft.sessionTime, dayBefore: draft.dayBefore, morningOf: draft.morningOf, copy },
    };
  }, [draft, s.id, s.version]);

  const setSession = (field: "sessionDate" | "sessionTime", value: string) =>
    setDraft((d) => {
      const next = { ...d, [field]: value };
      if (!d.sendTimesTouched && next.sessionDate && next.sessionTime) Object.assign(next, defaultSends(next.sessionDate, next.sessionTime));
      return next;
    });
  const setSend = (which: "dayBefore" | "morningOf", field: "date" | "time", value: string) => setDraft((d) => ({ ...d, sendTimesTouched: true, [which]: { ...d[which], [field]: value } }));
  const setCopy = (key: MondayEmailKey, field: keyof CopyDraft, value: string) => setDraft((d) => ({ ...d, copy: { ...d.copy, [key]: { ...d.copy[key], [field]: value } } }));

  return (
    <main className={`${styles.page} ${fontClassName}`}>
      <header className={styles.header}>
        <p className={styles.crumbs}>
          <Link href="/admin">Admin</Link> / Monday Session Reminders
        </p>
        <h1>Monday Session Reminders</h1>
        <p className={styles.sub}>
          Two emails from Booker Stock Club to active club members{view.audienceCount === null ? "" : ` (${view.audienceCount} today)`}, each with a button into the Booker Stock Club room. Nothing goes out
          until you approve.
        </p>
      </header>

      {!view.sending && (
        <p className={styles.off} data-testid="monday-switch-off">
          Sending is switched off for now. Your approval is saved, and the emails go at their times once sending is switched on.
        </p>
      )}

      <section className={styles.card} data-testid="monday-session">
        <div className={styles.cardTop}>
          <div>
            <p className={styles.kicker}>Next session</p>
            <h2 data-testid="monday-session-label">{s.sessionLabel}</h2>
            <p className={styles.room}>Booker Stock Club room</p>
          </div>
          <StatusBadge status={s.displayStatus} />
        </div>
        <ul className={styles.meta}>
          {s.approvedBy && (
            <li>
              Approved by {s.approvedBy}
              {s.approvedAtLabel ? ` (${s.approvedAtLabel} Eastern)` : ""}.
            </li>
          )}
          {s.changedAfterApproval && <li className={styles.warn}>Changed since it was approved: please approve again. Emails already sent are not sent again.</li>}
          {s.skippedBy && <li>Skipped by {s.skippedBy}. Nothing more goes out for this session.</li>}
          {s.approvalRequestedLabel && <li>Approval request sent {s.approvalRequestedLabel} Eastern.</li>}
          <li>If you approve after an email&rsquo;s send time, it goes out right away (Reminder 01 up to 3 hours late; Reminder 02 until the session starts).</li>
        </ul>
        {s.warnings.length > 0 && (
          <ul className={styles.warnings} data-testid="monday-warnings">
            {s.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            data-testid="monday-approve"
            disabled={!canAct || busy !== null || s.status !== "waiting"}
            onClick={() => post({ action: "approve", sessionId: s.id, version: s.version }, "approve")}
          >
            {busy === "approve" ? "Approving…" : "Approve both emails"}
          </button>
          <button type="button" data-testid="monday-change" disabled={!canAct || busy !== null} onClick={() => setEditing((v) => !v)}>
            {editing ? "Close changes" : s.status === "skipped" ? "Bring back / change" : "Change"}
          </button>
          <button
            type="button"
            data-testid="monday-skip"
            disabled={!canAct || busy !== null || s.status === "skipped"}
            onClick={() => {
              if (window.confirm("Skip this week? Any email not sent yet will not go out.")) void post({ action: "skip", sessionId: s.id, version: s.version }, "skip");
            }}
          >
            Skip this week
          </button>
          <button type="button" data-testid="monday-test" disabled={busy !== null} onClick={() => post({ action: "test", sessionId: s.id }, "test")}>
            {busy === "test" ? "Sending…" : "Send a test to me"}
          </button>
        </div>
        {notice && (
          <p className={notice.ok ? styles.ok : styles.error} role="status" data-testid="monday-notice">
            {notice.text}
          </p>
        )}

        {editing && (
          <form
            className={styles.form}
            data-testid="monday-form"
            onSubmit={(event) => {
              event.preventDefault();
              void post(changeBody, "change");
            }}
          >
            <fieldset>
              <legend>Session (Eastern)</legend>
              <label>
                Date <input type="date" data-testid="monday-date" value={draft.sessionDate} onChange={(e) => setSession("sessionDate", e.target.value)} required />
              </label>
              <label>
                Time <input type="time" data-testid="monday-time" value={draft.sessionTime} onChange={(e) => setSession("sessionTime", e.target.value)} required />
              </label>
            </fieldset>
            <fieldset>
              <legend>Send times (Eastern)</legend>
              {(["dayBefore", "morningOf"] as const).map((which, i) => (
                <div className={styles.row} key={which}>
                  <span>{SHORT[KEYS[i]]}</span>
                  <input type="date" aria-label={`${SHORT[KEYS[i]]} date`} value={draft[which].date} onChange={(e) => setSend(which, "date", e.target.value)} required />
                  <input type="time" aria-label={`${SHORT[KEYS[i]]} time`} data-testid={`monday-send-${which}`} value={draft[which].time} onChange={(e) => setSend(which, "time", e.target.value)} required />
                </div>
              ))}
              <p className={styles.hint}>These follow the session (the day before at 6 PM, and 15 minutes before) until you change them.</p>
            </fieldset>
            {KEYS.map((key, i) => (
              <fieldset key={key}>
                <legend>{s.emails[i].label}</legend>
                <label>
                  Subject <input value={draft.copy[key].subject} data-testid={`monday-subject-${key}`} onChange={(e) => setCopy(key, "subject", e.target.value)} required />
                </label>
                <label>
                  Preview <input value={draft.copy[key].preview} onChange={(e) => setCopy(key, "preview", e.target.value)} required />
                </label>
                <label>
                  Body (a blank line between paragraphs)
                  <textarea rows={5} value={draft.copy[key].body} onChange={(e) => setCopy(key, "body", e.target.value)} required />
                </label>
                <label>
                  Button <input value={draft.copy[key].button} onChange={(e) => setCopy(key, "button", e.target.value)} required />
                </label>
              </fieldset>
            ))}
            <p className={styles.hint}>Filled in from the session: {view.placeholders}.</p>
            <div className={styles.actions}>
              <button type="submit" className={styles.primary} data-testid="monday-save" disabled={busy !== null}>
                {busy === "change" ? "Saving…" : "Save changes"}
              </button>
              <button type="button" onClick={() => setDraft(draftFor(s))}>
                Undo my edits
              </button>
            </div>
            <p className={styles.hint}>Saving needs your approval again before anything more goes out.</p>
          </form>
        )}
      </section>

      <section className={styles.emails}>
        {s.emails.map((e) => (
          <article className={styles.email} key={e.key} data-testid={`monday-email-${e.key}`}>
            <p className={styles.kicker}>{e.label}</p>
            <p className={styles.when}>{e.sendAtLabel}</p>
            <dl className={styles.fields}>
              <dt>From</dt>
              <dd>Booker Stock Club</dd>
              <dt>Subject</dt>
              <dd data-testid={`monday-preview-subject-${e.key}`}>{e.subject}</dd>
              <dt>Preview</dt>
              <dd>{e.preview}</dd>
            </dl>
            <iframe className={styles.frame} title={`${e.label} preview`} srcDoc={e.html} sandbox="" />
            <p className={styles.counts} data-testid={`monday-counts-${e.key}`}>
              Sent {e.counts.sent} · Failed {e.counts.failed} · Clicked {e.counts.clicked}
            </p>
          </article>
        ))}
      </section>

      {view.recent.length > 0 && (
        <section className={styles.recent}>
          <h2>Earlier weeks</h2>
          <table>
            <thead>
              <tr>
                <th>Session</th>
                <th>Status</th>
                <th>Reminder 01 sent / clicked</th>
                <th>Reminder 02 sent / clicked</th>
              </tr>
            </thead>
            <tbody>
              {view.recent.map((r) => (
                <tr key={r.id}>
                  <td>{r.sessionLabel}</td>
                  <td>
                    <StatusBadge status={r.displayStatus} />
                  </td>
                  <td>
                    {r.emails[0].counts.sent} / {r.emails[0].counts.clicked}
                  </td>
                  <td>
                    {r.emails[1].counts.sent} / {r.emails[1].counts.clicked}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}
