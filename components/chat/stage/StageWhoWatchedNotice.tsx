"use client";
// #570: admin-only "Who watched" button and inline list under an ended live-video notice.
// Dynamically imported in RoomMessageRow only when isAdmin is true; members never download it.
import { useEffect, useRef, useState } from "react";
import {
  attendeeCopyText,
  formatMinutesWatched,
  type StageBroadcastAttendeesResponse,
} from "@/lib/chatStageAttendees";
import { chatTimestamp, chatTimestampTitle } from "@/lib/chatTimestamp";
import { useChatTimeZone } from "../ChatUpdates";
import styles from "./StageAttendees.module.css";

export default function StageWhoWatchedNotice({ room, messageId }: { room: string; messageId: string }) {
  const timeZone = useChatTimeZone();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<StageBroadcastAttendeesResponse | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const toggle = async () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    setLoading(true);
    setError("");
    try {
      const res = await fetch(
        `/api/chat/stage/attendees?room=${encodeURIComponent(room)}&broadcast=${encodeURIComponent(messageId)}`,
        { cache: "no-store" },
      );
      if (!res.ok) throw new Error("failed");
      setReport((await res.json()) as StageBroadcastAttendeesResponse);
    } catch {
      setError("Couldn’t load who watched this broadcast.");
    } finally {
      setLoading(false);
    }
  };

  const copy = () => {
    if (!report || report.attendees.length === 0) return;
    void navigator.clipboard
      ?.writeText(attendeeCopyText(report.attendees))
      .then(() => {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => undefined);
  };

  return (
    <div className={styles.noticeWrap} data-stage-who-watched-control>
      <button
        type="button"
        className={styles.button}
        aria-expanded={open}
        data-stage-who-watched-button
        onClick={() => void toggle()}
      >
        Who watched
      </button>
      {open && (
        <div className={styles.noticeCard} data-stage-who-watched-card>
          <div className={styles.head}>
            <h3 className={styles.title} data-stage-who-watched-count>
              Who watched{report ? ` · ${report.totalCount}` : ""}
            </h3>
            <div className={styles.actions}>
              {report && report.attendees.length > 0 && (
                <button type="button" className={styles.button} data-stage-who-watched-copy onClick={copy}>
                  <span aria-live="polite">{copied ? "Copied" : "Copy list"}</span>
                </button>
              )}
              <button type="button" className={styles.button} onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
          </div>
          {loading ? (
            <p className={styles.empty}>Loading…</p>
          ) : error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : report && report.attendees.length > 0 ? (
            <ul className={styles.list} aria-label={`${report.totalCount} watched`}>
              {report.attendees.map((person) => (
                <li key={person.key} className={styles.row} data-stage-who-watched-row>
                  <span className={styles.who}>
                    <span className={styles.name} data-stage-who-watched-name>
                      {person.name}
                    </span>
                    {person.isAdmin && (
                      <span className={styles.adminBadge} data-stage-who-watched-admin>
                        Admin
                      </span>
                    )}
                  </span>
                  <span className={styles.meta}>
                    <time dateTime={person.firstJoinedAt} title={chatTimestampTitle(person.firstJoinedAt, timeZone)}>
                      {chatTimestamp(person.firstJoinedAt, undefined, timeZone ? { timeZone } : undefined)}
                    </time>
                    <span data-stage-who-watched-minutes>{formatMinutesWatched(person.secondsWatched)}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.empty}>No viewers recorded for this broadcast.</p>
          )}
        </div>
      )}
    </div>
  );
}
