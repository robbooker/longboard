"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  formatSeriesSchedulePlain,
  formatTime12h,
  parseDateParts,
  type WebinarDateRecord,
  type WebinarSeriesRecord,
} from "@/lib/webinarCalendar/ics";
import type { StageRoomOption } from "@/lib/webinarCalendar/validate";
import styles from "./WebinarScheduleAdmin.module.css";

const WEEKDAY_BUTTONS: readonly { day: number; label: string }[] = [
  { day: 1, label: "Mon" },
  { day: 2, label: "Tue" },
  { day: 3, label: "Wed" },
  { day: 4, label: "Thu" },
  { day: 5, label: "Fri" },
  { day: 6, label: "Sat" },
  { day: 7, label: "Sun" },
];

const PLAIN_DATE_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});

function formatPlainDate(dateStr: string): string {
  try {
    const { year, month, day } = parseDateParts(dateStr);
    return PLAIN_DATE_FMT.format(new Date(Date.UTC(year, month - 1, day)));
  } catch {
    return dateStr;
  }
}

function toTimeInputValue(timeStr: string): string {
  return timeStr.slice(0, 5);
}

type SeriesDraft = {
  room_slug: string;
  title: string;
  weekdays: number[];
  start_time: string;
  duration_minutes: string;
  starts_on: string;
  ends_on: string;
};

type ExtraDraft = {
  room_slug: string;
  title: string;
  on_date: string;
  start_time: string;
  duration_minutes: string;
  note: string;
};

type CancelDraft = {
  series_id: string;
  on_date: string;
  note: string;
};

export default function WebinarScheduleAdmin({
  initialSeries,
  initialDates,
  rooms,
  todayCentral,
}: {
  initialSeries: WebinarSeriesRecord[];
  initialDates: WebinarDateRecord[];
  rooms: readonly StageRoomOption[];
  todayCentral: string;
}) {
  const [series, setSeries] = useState<WebinarSeriesRecord[]>(initialSeries);
  const [dates, setDates] = useState<WebinarDateRecord[]>(initialDates);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const defaultRoom = rooms[0]?.slug ?? "club";

  // Series add / edit form state.
  const [seriesFormMode, setSeriesFormMode] = useState<"closed" | "add" | "edit">("closed");
  const [editingSeriesId, setEditingSeriesId] = useState<string | null>(null);
  const [seriesDraft, setSeriesDraft] = useState<SeriesDraft>({
    room_slug: defaultRoom,
    title: "",
    weekdays: [1],
    start_time: "07:15",
    duration_minutes: "30",
    starts_on: todayCentral,
    ends_on: "",
  });

  // Delete confirmation per series ID.
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Date exception form state ("closed" | "extra" | "cancelled").
  const [dateFormMode, setDateFormMode] = useState<"closed" | "extra" | "cancelled">("closed");
  const [extraDraft, setExtraDraft] = useState<ExtraDraft>({
    room_slug: defaultRoom,
    title: "",
    on_date: todayCentral,
    start_time: "07:15",
    duration_minutes: "30",
    note: "",
  });
  const [cancelDraft, setCancelDraft] = useState<CancelDraft>({
    series_id: initialSeries[0]?.id ?? "",
    on_date: todayCentral,
    note: "",
  });

  const roomLabelBySlug = useMemo(
    () => Object.fromEntries(rooms.map((r) => [r.slug, r.label])),
    [rooms],
  );
  const seriesById = useMemo(
    () => Object.fromEntries(series.map((s) => [s.id, s])),
    [series],
  );

  async function refreshAll() {
    const res = await fetch("/api/admin/webinar-schedule", { cache: "no-store" });
    if (!res.ok) throw new Error("Could not refresh the schedule.");
    const data = await res.json();
    setSeries(data.series ?? []);
    setDates(data.dates ?? []);
  }

  function openAddSeries() {
    setError(null);
    setNotice(null);
    setEditingSeriesId(null);
    setSeriesDraft({
      room_slug: defaultRoom,
      title: "",
      weekdays: [1],
      start_time: "07:15",
      duration_minutes: "30",
      starts_on: todayCentral,
      ends_on: "",
    });
    setSeriesFormMode("add");
  }

  function openEditSeries(item: WebinarSeriesRecord) {
    setError(null);
    setNotice(null);
    setEditingSeriesId(item.id);
    setSeriesDraft({
      room_slug: item.room_slug,
      title: item.title,
      weekdays: [...item.weekdays],
      start_time: toTimeInputValue(item.start_time),
      duration_minutes: String(item.duration_minutes),
      starts_on: item.starts_on,
      ends_on: item.ends_on ?? "",
    });
    setSeriesFormMode("edit");
  }

  function toggleWeekday(day: number) {
    setSeriesDraft((prev) => {
      const has = prev.weekdays.includes(day);
      const next = has
        ? prev.weekdays.filter((d) => d !== day)
        : [...prev.weekdays, day].sort((a, b) => a - b);
      return { ...prev, weekdays: next };
    });
  }

  async function handleSaveSeries(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const duration = Number.parseInt(seriesDraft.duration_minutes, 10);
    if (!Number.isInteger(duration) || duration < 5 || duration > 480) {
      setError("Length must be between 5 and 480 minutes.");
      return;
    }
    if (seriesDraft.weekdays.length === 0) {
      setError("Pick at least one day of the week.");
      return;
    }

    setBusy(true);
    try {
      const payload = {
        room_slug: seriesDraft.room_slug,
        title: seriesDraft.title.trim(),
        weekdays: seriesDraft.weekdays,
        start_time: seriesDraft.start_time,
        duration_minutes: duration,
        starts_on: seriesDraft.starts_on,
        ends_on: seriesDraft.ends_on.trim() ? seriesDraft.ends_on.trim() : null,
      };
      const isEdit = seriesFormMode === "edit" && editingSeriesId;
      const url = isEdit
        ? `/api/admin/webinar-schedule/series/${editingSeriesId}`
        : "/api/admin/webinar-schedule/series";
      const res = await fetch(url, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.message ?? "Could not save the weekly webinar.");
        return;
      }
      await refreshAll();
      setSeriesFormMode("closed");
      setEditingSeriesId(null);
      setNotice(isEdit ? "Weekly webinar updated." : "Weekly webinar added.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the weekly webinar.");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleActive(item: WebinarSeriesRecord) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/webinar-schedule/series/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: !item.active }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.message ?? "Could not update status.");
        return;
      }
      await refreshAll();
      setNotice(item.active ? `Paused "${item.title}".` : `Resumed "${item.title}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update status.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSeries(item: WebinarSeriesRecord) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/webinar-schedule/series/${item.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.message ?? "Could not delete the weekly webinar.");
        return;
      }
      await refreshAll();
      setConfirmDeleteId(null);
      setNotice(`Deleted "${item.title}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the weekly webinar.");
    } finally {
      setBusy(false);
    }
  }

  function openAddExtra() {
    setError(null);
    setNotice(null);
    setExtraDraft({
      room_slug: defaultRoom,
      title: "",
      on_date: todayCentral,
      start_time: "07:15",
      duration_minutes: "30",
      note: "",
    });
    setDateFormMode("extra");
  }

  function openCancelDate(seriesId?: string) {
    setError(null);
    setNotice(null);
    setCancelDraft({
      series_id: seriesId ?? series[0]?.id ?? "",
      on_date: todayCentral,
      note: "",
    });
    setDateFormMode("cancelled");
  }

  async function handleSaveExtra(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const duration = Number.parseInt(extraDraft.duration_minutes, 10);
    if (!Number.isInteger(duration) || duration < 5 || duration > 480) {
      setError("Length must be between 5 and 480 minutes.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/webinar-schedule/dates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "extra",
          room_slug: extraDraft.room_slug,
          title: extraDraft.title.trim(),
          on_date: extraDraft.on_date,
          start_time: extraDraft.start_time,
          duration_minutes: duration,
          note: extraDraft.note.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.message ?? "Could not add the one-off webinar.");
        return;
      }
      await refreshAll();
      setDateFormMode("closed");
      setNotice("One-off webinar added.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the one-off webinar.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCancel(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!cancelDraft.series_id) {
      setError("Choose a weekly webinar first.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/webinar-schedule/dates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "cancelled",
          series_id: cancelDraft.series_id,
          on_date: cancelDraft.on_date,
          note: cancelDraft.note.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.message ?? "Could not cancel that date.");
        return;
      }
      await refreshAll();
      setDateFormMode("closed");
      setNotice("Date cancelled.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel that date.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUndoDate(row: WebinarDateRecord) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/webinar-schedule/dates/${row.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.message ?? "Could not remove that entry.");
        return;
      }
      await refreshAll();
      setNotice(row.kind === "cancelled" ? "Cancellation undone." : "One-off webinar removed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove that entry.");
    } finally {
      setBusy(false);
    }
  }

  const upcomingDates = useMemo(
    () => dates.filter((d) => d.on_date >= todayCentral),
    [dates, todayCentral],
  );
  const pastDates = useMemo(
    () => dates.filter((d) => d.on_date < todayCentral),
    [dates, todayCentral],
  );

  return (
    <main className={styles.page}>
      <div className={styles.wrap}>
        <nav className={styles.topBar} aria-label="Schedule navigation">
          <Link href="/admin" className={styles.topLink}>
            ← Back to Admin
          </Link>
          <Link href="/chat/calendar" className={styles.topLink}>
            Member calendar page →
          </Link>
        </nav>

        <header className={styles.header}>
          <h1 className={styles.title}>Webinar Schedule</h1>
          <p className={styles.subtitle}>
            Keep the weekly webinar schedule up to date, add one-off sessions, or cancel a single
            date. All times are in US Central time.
          </p>
        </header>

        {error && (
          <div className={`${styles.banner} ${styles.bannerError}`} role="alert">
            <span>{error}</span>
            <button
              type="button"
              className={styles.dismissBtn}
              aria-label="Dismiss error"
              onClick={() => setError(null)}
            >
              ×
            </button>
          </div>
        )}

        {notice && (
          <div className={`${styles.banner} ${styles.bannerOk}`} role="status">
            <span>{notice}</span>
            <button
              type="button"
              className={styles.dismissBtn}
              aria-label="Dismiss notice"
              onClick={() => setNotice(null)}
            >
              ×
            </button>
          </div>
        )}

        <section className={styles.section} aria-labelledby="weekly-heading">
          <div className={styles.sectionHead}>
            <h2 id="weekly-heading" className={styles.sectionTitle}>
              Weekly webinars
            </h2>
            <div className={styles.headActions}>
              <button
                type="button"
                className={styles.primaryBtn}
                disabled={busy}
                onClick={openAddSeries}
              >
                Add weekly webinar
              </button>
            </div>
          </div>

          {seriesFormMode !== "closed" && (
            <form className={styles.formPanel} onSubmit={handleSaveSeries}>
              <h3 className={styles.formTitle}>
                {seriesFormMode === "edit" ? "Edit weekly webinar" : "New weekly webinar"}
              </h3>

              <div className={styles.fieldGrid}>
                <label className={styles.field}>
                  <span className={styles.label}>Room</span>
                  <select
                    className={styles.select}
                    value={seriesDraft.room_slug}
                    onChange={(e) => setSeriesDraft({ ...seriesDraft, room_slug: e.target.value })}
                    required
                  >
                    {rooms.map((room) => (
                      <option key={room.slug} value={room.slug}>
                        {room.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>Title</span>
                  <input
                    type="text"
                    className={styles.input}
                    value={seriesDraft.title}
                    onChange={(e) => setSeriesDraft({ ...seriesDraft, title: e.target.value })}
                    placeholder="e.g. Mastermind Live Trading"
                    minLength={3}
                    maxLength={120}
                    required
                  />
                </label>
              </div>

              <div className={styles.field}>
                <span className={styles.label}>Days of the week</span>
                <div className={styles.weekdayRow} role="group" aria-label="Days of the week">
                  {WEEKDAY_BUTTONS.map(({ day, label }) => {
                    const selected = seriesDraft.weekdays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={selected}
                        className={`${styles.dayBtn} ${selected ? styles.dayBtnActive : ""}`}
                        onClick={() => toggleWeekday(day)}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className={styles.fieldGrid}>
                <label className={styles.field}>
                  <span className={styles.label}>Start time (Central time)</span>
                  <input
                    type="time"
                    className={styles.input}
                    value={seriesDraft.start_time}
                    onChange={(e) => setSeriesDraft({ ...seriesDraft, start_time: e.target.value })}
                    required
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>Length (minutes)</span>
                  <input
                    type="number"
                    className={styles.input}
                    min={5}
                    max={480}
                    value={seriesDraft.duration_minutes}
                    onChange={(e) =>
                      setSeriesDraft({ ...seriesDraft, duration_minutes: e.target.value })
                    }
                    required
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>Starts on</span>
                  <input
                    type="date"
                    className={styles.input}
                    value={seriesDraft.starts_on}
                    onChange={(e) => setSeriesDraft({ ...seriesDraft, starts_on: e.target.value })}
                    required
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>Ends on (optional)</span>
                  <input
                    type="date"
                    className={styles.input}
                    value={seriesDraft.ends_on}
                    onChange={(e) => setSeriesDraft({ ...seriesDraft, ends_on: e.target.value })}
                  />
                  <span className={styles.fieldHint}>Leave blank if it repeats every week.</span>
                </label>
              </div>

              <div className={styles.formActions}>
                <button type="submit" className={styles.primaryBtn} disabled={busy}>
                  {seriesFormMode === "edit" ? "Save changes" : "Save weekly webinar"}
                </button>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  disabled={busy}
                  onClick={() => {
                    setSeriesFormMode("closed");
                    setEditingSeriesId(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {series.length === 0 ? (
            <p className={styles.empty}>No weekly webinars scheduled yet.</p>
          ) : (
            <div className={styles.list}>
              {series.map((item) => (
                <article
                  key={item.id}
                  className={`${styles.card} ${!item.active ? styles.cardPaused : ""}`}
                >
                  <div className={styles.cardTop}>
                    <span className={styles.pill}>
                      {roomLabelBySlug[item.room_slug] ?? item.room_slug}
                    </span>
                    <span
                      className={`${styles.pill} ${
                        item.active ? styles.pillActive : styles.pillPaused
                      }`}
                    >
                      {item.active ? "Active" : "Paused"}
                    </span>
                  </div>

                  <h3 className={styles.cardTitle}>{item.title}</h3>
                  <p className={styles.cardMeta}>
                    {formatSeriesSchedulePlain(item)} · {item.duration_minutes} min
                  </p>
                  <p className={styles.cardMeta}>
                    Starts {formatPlainDate(item.starts_on)}
                    {item.ends_on ? ` · Ends ${formatPlainDate(item.ends_on)}` : ""}
                  </p>

                  <div className={styles.cardActions}>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      disabled={busy}
                      onClick={() => openEditSeries(item)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      disabled={busy}
                      onClick={() => handleToggleActive(item)}
                    >
                      {item.active ? "Pause" : "Resume"}
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      disabled={busy}
                      onClick={() => openCancelDate(item.id)}
                    >
                      Cancel a date
                    </button>
                    {confirmDeleteId === item.id ? (
                      <span className={styles.confirmInline}>
                        <span>Remove permanently?</span>
                        <button
                          type="button"
                          className={styles.dangerBtn}
                          disabled={busy}
                          onClick={() => handleDeleteSeries(item)}
                        >
                          Confirm delete
                        </button>
                        <button
                          type="button"
                          className={styles.secondaryBtn}
                          disabled={busy}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Keep
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className={styles.dangerBtn}
                        disabled={busy}
                        onClick={() => setConfirmDeleteId(item.id)}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className={styles.section} aria-labelledby="dates-heading">
          <div className={styles.sectionHead}>
            <h2 id="dates-heading" className={styles.sectionTitle}>
              One-off webinars &amp; cancelled dates
            </h2>
            <div className={styles.headActions}>
              <button
                type="button"
                className={styles.primaryBtn}
                disabled={busy}
                onClick={openAddExtra}
              >
                Add one-off webinar
              </button>
              <button
                type="button"
                className={styles.secondaryBtn}
                disabled={busy || series.length === 0}
                onClick={() => openCancelDate()}
              >
                Cancel one date
              </button>
            </div>
          </div>

          {dateFormMode === "extra" && (
            <form className={styles.formPanel} onSubmit={handleSaveExtra}>
              <h3 className={styles.formTitle}>New one-off webinar</h3>
              <div className={styles.fieldGrid}>
                <label className={styles.field}>
                  <span className={styles.label}>Room</span>
                  <select
                    className={styles.select}
                    value={extraDraft.room_slug}
                    onChange={(e) => setExtraDraft({ ...extraDraft, room_slug: e.target.value })}
                    required
                  >
                    {rooms.map((room) => (
                      <option key={room.slug} value={room.slug}>
                        {room.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>Title</span>
                  <input
                    type="text"
                    className={styles.input}
                    value={extraDraft.title}
                    onChange={(e) => setExtraDraft({ ...extraDraft, title: e.target.value })}
                    placeholder="e.g. Special Market Q&A"
                    minLength={3}
                    maxLength={120}
                    required
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>Date</span>
                  <input
                    type="date"
                    className={styles.input}
                    value={extraDraft.on_date}
                    onChange={(e) => setExtraDraft({ ...extraDraft, on_date: e.target.value })}
                    required
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>Start time (Central time)</span>
                  <input
                    type="time"
                    className={styles.input}
                    value={extraDraft.start_time}
                    onChange={(e) => setExtraDraft({ ...extraDraft, start_time: e.target.value })}
                    required
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>Length (minutes)</span>
                  <input
                    type="number"
                    className={styles.input}
                    min={5}
                    max={480}
                    value={extraDraft.duration_minutes}
                    onChange={(e) =>
                      setExtraDraft({ ...extraDraft, duration_minutes: e.target.value })
                    }
                    required
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>Note (optional)</span>
                  <input
                    type="text"
                    className={styles.input}
                    value={extraDraft.note}
                    onChange={(e) => setExtraDraft({ ...extraDraft, note: e.target.value })}
                    maxLength={200}
                    placeholder="Shown to admins only"
                  />
                </label>
              </div>

              <div className={styles.formActions}>
                <button type="submit" className={styles.primaryBtn} disabled={busy}>
                  Save one-off webinar
                </button>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  disabled={busy}
                  onClick={() => setDateFormMode("closed")}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {dateFormMode === "cancelled" && (
            <form className={styles.formPanel} onSubmit={handleSaveCancel}>
              <h3 className={styles.formTitle}>Cancel one date of a weekly webinar</h3>
              <div className={styles.fieldGrid}>
                <label className={styles.field}>
                  <span className={styles.label}>Weekly webinar</span>
                  <select
                    className={styles.select}
                    value={cancelDraft.series_id}
                    onChange={(e) => setCancelDraft({ ...cancelDraft, series_id: e.target.value })}
                    required
                  >
                    {series.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title} ({roomLabelBySlug[s.room_slug] ?? s.room_slug})
                      </option>
                    ))}
                  </select>
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>Date to cancel</span>
                  <input
                    type="date"
                    className={styles.input}
                    value={cancelDraft.on_date}
                    onChange={(e) => setCancelDraft({ ...cancelDraft, on_date: e.target.value })}
                    required
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>Reason (optional)</span>
                  <input
                    type="text"
                    className={styles.input}
                    value={cancelDraft.note}
                    onChange={(e) => setCancelDraft({ ...cancelDraft, note: e.target.value })}
                    maxLength={200}
                    placeholder="e.g. Holiday"
                  />
                </label>
              </div>

              <div className={styles.formActions}>
                <button type="submit" className={styles.dangerBtn} disabled={busy}>
                  Cancel this date
                </button>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  disabled={busy}
                  onClick={() => setDateFormMode("closed")}
                >
                  Keep date
                </button>
              </div>
            </form>
          )}

          {upcomingDates.length === 0 ? (
            <p className={styles.empty}>No upcoming one-off webinars or cancelled dates.</p>
          ) : (
            <div className={styles.list}>
              {upcomingDates.map((row) => {
                const parent = row.series_id ? seriesById[row.series_id] : null;
                return (
                  <article key={row.id} className={styles.card}>
                    <div className={styles.cardTop}>
                      <span className={styles.pill}>
                        {roomLabelBySlug[row.room_slug] ?? row.room_slug}
                      </span>
                      <span
                        className={`${styles.pill} ${
                          row.kind === "cancelled" ? styles.pillCancelled : styles.pillActive
                        }`}
                      >
                        {row.kind === "cancelled" ? "Cancelled date" : "One-off webinar"}
                      </span>
                    </div>

                    <h3 className={styles.cardTitle}>
                      {row.kind === "extra"
                        ? row.title
                        : parent
                          ? `${parent.title} — skipped`
                          : "Weekly webinar — skipped"}
                    </h3>

                    <p className={styles.cardMeta}>
                      {formatPlainDate(row.on_date)}
                      {row.kind === "extra" && row.start_time && row.duration_minutes
                        ? ` at ${formatTime12h(row.start_time)} Central · ${row.duration_minutes} min`
                        : ""}
                    </p>

                    {row.note && <p className={styles.cardMeta}>Note: {row.note}</p>}

                    <div className={styles.cardActions}>
                      <button
                        type="button"
                        className={styles.secondaryBtn}
                        disabled={busy}
                        onClick={() => handleUndoDate(row)}
                      >
                        {row.kind === "cancelled" ? "Undo cancellation" : "Remove one-off"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {pastDates.length > 0 && (
            <details>
              <summary className={styles.fieldHint}>
                Past one-off webinars &amp; cancellations ({pastDates.length})
              </summary>
              <div className={styles.list} style={{ marginTop: 10 }}>
                {pastDates.map((row) => {
                  const parent = row.series_id ? seriesById[row.series_id] : null;
                  return (
                    <article key={row.id} className={`${styles.card} ${styles.cardPaused}`}>
                      <div className={styles.cardTop}>
                        <span className={styles.pill}>
                          {roomLabelBySlug[row.room_slug] ?? row.room_slug}
                        </span>
                        <span className={styles.pill}>
                          {row.kind === "cancelled" ? "Past cancellation" : "Past one-off"}
                        </span>
                      </div>
                      <p className={styles.cardMeta}>
                        {row.kind === "extra" ? row.title : parent?.title ?? "Weekly webinar"} ·{" "}
                        {formatPlainDate(row.on_date)}
                      </p>
                      <div className={styles.cardActions}>
                        <button
                          type="button"
                          className={styles.secondaryBtn}
                          disabled={busy}
                          onClick={() => handleUndoDate(row)}
                        >
                          Remove
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </details>
          )}
        </section>
      </div>
    </main>
  );
}
