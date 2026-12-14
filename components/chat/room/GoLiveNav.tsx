"use client";
import { chatAvatarColor } from "@/lib/chatAvatar";
import {
  CHAT_STAGE_EVENT,
  parseStageState,
  type ChatStageEventDetail,
  type StageState,
} from "@/lib/chatStageLive";
import {
  WEBINAR_ROOM_SLUGS,
  chicagoWeekday,
  orderedWebinars,
  webinarGoLiveHref,
  webinarRunsToday,
  webinarStatusMark,
  webinarWhenLabel,
} from "@/lib/chatWebinarSchedule";
import type { ChatRoom } from "@/lib/publicChat";
import { isStudioRoom } from "@/lib/studio";
import { useEffect, useMemo, useRef, useState } from "react";
import { FoldHeading, useSidebarFolds } from "../SidebarFold";
import styles from "../PublicChat.module.css";

/** After mount: let the room's own reads start first. */
const AFTER_OPEN_MS = 250;
/** After a stage signal burst, check once more once servers clear short memory. */
const SETTLE_MS = 5_000;
/** Re-read when the tab returns after at least this long. */
const STALE_MS = 30_000;
/** Signals arriving closer than this belong to one change (matching useStageStatus). */
const SIGNAL_BURST_MS = 1_000;

const WEBINAR_ROOM_SET = new Set<string>(WEBINAR_ROOM_SLUGS);
const ROOMS_QUERY = WEBINAR_ROOM_SLUGS.join(",");

function webinarInitials(name: string) {
  const words = name
    .replace(/\([^)]*\)/g, "")
    .replace(/[^a-z0-9\s]/gi, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "W";
  if (words[0].length <= 3 && words[0] === words[0].toUpperCase()) return words[0];
  return ((words[0]?.[0] ?? "") + (words[1]?.[0] ?? "")).toUpperCase() || "W";
}

function parseStates(raw: unknown): Partial<Record<ChatRoom, StageState>> | null {
  if (!raw || typeof raw !== "object") return null;
  const result: Partial<Record<ChatRoom, StageState>> = {};
  const entries = raw as Record<string, unknown>;
  for (const slug of WEBINAR_ROOM_SLUGS) {
    if (entries[slug] !== undefined) result[slug] = parseStageState(entries[slug]);
  }
  return result;
}

/**
 * #563: admin-only "Go live" webinar list at the very top of the left sidebar.
 * Loaded with next/dynamic only for admins so members download no code or data for it.
 */
export default function GoLiveNav({
  memberId,
  stageVideo,
  studioHost = false,
  studioMemberRooms,
  allowedRooms,
}: {
  memberId: string | null | undefined;
  stageVideo: boolean;
  /** Server-verified chat owner who may open the browser Studio. */
  studioHost?: boolean;
  /** Rooms whose members can watch the Studio; a webinar in any other room goes live the usual way. */
  studioMemberRooms?: readonly ChatRoom[];
  /** Rooms this signed-in account can access (matches the Studio host page's room check). */
  allowedRooms?: readonly ChatRoom[];
}) {
  const { folded, setFolded } = useSidebarFolds(memberId);
  const isFolded = folded.has("golive");
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [states, setStates] = useState<Partial<Record<ChatRoom, StageState>> | null>(null);
  const [studioLive, setStudioLive] = useState<ReadonlySet<string>>(() => new Set());
  const checkedAtRef = useRef(0);

  const items = useMemo(() => orderedWebinars(clockNow), [clockNow]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      setClockNow((prev) => (chicagoWeekday(prev) === chicagoWeekday(now) ? prev : now));
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  useEffect(() => {
    if (!stageVideo || isFolded) return;
    const controller = new AbortController();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (run: () => void, ms: number) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        run();
      }, ms);
      timers.add(timer);
      return timer;
    };
    const check = (fresh: boolean) => {
      checkedAtRef.current = Date.now();
      fetch(`/api/chat/stage/status?rooms=${encodeURIComponent(ROOMS_QUERY)}${fresh ? "&fresh=1" : ""}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((response) => (response.ok ? response.json() : null))
        .then((body: { states?: unknown; studio?: unknown; video?: unknown } | null) => {
          if (controller.signal.aborted || !body || body.video === false) return;
          const next = parseStates(body.states);
          if (next) setStates(next);
          setStudioLive(
            new Set(
              Array.isArray(body.studio) ? body.studio.filter((slug): slug is string => typeof slug === "string") : [],
            ),
          );
        })
        .catch(() => undefined);
    };

    const elapsed = Date.now() - checkedAtRef.current;
    if (checkedAtRef.current === 0) {
      later(() => check(false), AFTER_OPEN_MS);
    } else if (elapsed > STALE_MS) {
      later(() => check(true), AFTER_OPEN_MS);
    }

    let signalledAt = 0;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const onSignal = (event: Event) => {
      const detail = (event as CustomEvent<ChatStageEventDetail>).detail;
      if (!detail?.room || !WEBINAR_ROOM_SET.has(detail.room)) return;
      if (detail.onScreen) return;
      const now = Date.now();
      if (now - signalledAt > SIGNAL_BURST_MS) check(true);
      signalledAt = now;
      if (settle) {
        clearTimeout(settle);
        timers.delete(settle);
      }
      settle = later(() => check(true), SETTLE_MS);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - checkedAtRef.current > STALE_MS) {
        check(true);
      }
    };
    window.addEventListener(CHAT_STAGE_EVENT, onSignal);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort();
      timers.forEach(clearTimeout);
      window.removeEventListener(CHAT_STAGE_EVENT, onSignal);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [stageVideo, isFolded]);

  return (
    <>
      <div className={styles.navHeading} data-sidebar-group="golive">
        <FoldHeading
          group="golive"
          label="Go live"
          folded={isFolded}
          onToggle={(value) => setFolded("golive", value)}
        />
      </div>
      {!isFolded &&
        items.map((item, index) => {
          const todayRun = webinarRunsToday(item, clockNow);
          const when = webinarWhenLabel(item, clockNow);
          const studio =
            studioHost &&
            isStudioRoom(item.slug) &&
            !!allowedRooms?.includes(item.slug) &&
            !!studioMemberRooms?.includes(item.slug);
          const rawMark =
            stageVideo && states ? webinarStatusMark(studioLive.has(item.slug) ? "live" : states[item.slug]) : null;
          // The Studio needs no stream key, so a StreamYard "set up" note would mislead the owner.
          const mark = studio && rawMark?.kind === "setup" ? null : rawMark;
          return (
            <a
              key={item.slug}
              href={webinarGoLiveHref(item.slug, { studio })}
              title={item.name}
              className={styles.goLiveRow}
              data-golive-row={item.slug}
              data-golive-today={todayRun ? "true" : undefined}
              data-golive-status={mark?.kind}
              data-golive-last={index === items.length - 1 ? "true" : undefined}
            >
              <span
                className={styles.roomMark}
                aria-hidden="true"
                data-initials={webinarInitials(item.name)}
                style={{ background: chatAvatarColor(item.slug) }}
              />
              <span className={styles.roomRowText}>
                <span className={styles.goLiveName}>{item.name}</span>
                {(when || mark) && (
                  <small className={styles.goLiveMeta}>
                    {when && (
                      <time className={styles.goLiveWhen} data-today={todayRun ? "true" : undefined}>
                        {when}
                      </time>
                    )}
                    {mark && (
                      <em className={styles.goLiveStatus} data-status={mark.kind}>
                        {mark.label}
                      </em>
                    )}
                  </small>
                )}
              </span>
            </a>
          );
        })}
    </>
  );
}
