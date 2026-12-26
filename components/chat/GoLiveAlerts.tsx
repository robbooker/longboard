"use client";
// #668 Go Live alerts: a red alert at the top of the chat, on a computer, for every webinar that is
// live in a room the member can open and is not looking at. The rules are lib/chatGoLiveAlerts.ts.
//  - It is part of the pop-up alerts' stack: in the single chat ChatToasts draws these cards at the
//    top of its own container; a Dual, Quad or Six view (which has no other pop-ups) uses
//    GoLiveAlertStack, the same cards stacked at the top centre of the page.
//  - What is live comes with the bell's read (`live`, already cut down by the server to the rooms
//    this account may open), which the page re-reads when a webinar's notice is posted or ended.
//  - An alert never times out: it goes when it is clicked, closed with its own X, or the webinar
//    ends. A closed one is remembered on this device, so a reload does not bring it back.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { emptyChatActivity } from "@/lib/chatActivity";
import {
  GO_LIVE_DISMISSED_STORAGE_KEY,
  goLiveAlerts,
  goLiveViewingRooms,
  noteGoLiveDismissed,
  parseLiveBroadcasts,
  publishGoLiveShowing,
  readGoLiveDismissed,
  type GoLiveAlert,
  type GoLiveStorageLike,
  type LiveBroadcast,
} from "@/lib/chatGoLiveAlerts";
import { isStageNoticeStoredAuthor } from "@/lib/chatStageNotice";
import { stageWatchClick, stageWatchLink } from "@/lib/chatStageWindow";
import { resolveToastPreferences } from "@/lib/chatToastsSwitches";
import { useSharedChatActivity } from "./ChatActivityContext";
import styles from "./GoLiveAlerts.module.css";

function browserStorage(): GoLiveStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const NO_BROADCASTS: readonly LiveBroadcast[] = [];
const notHidden = () => false;
const isHidden = () => document.hidden;
const subscribeHidden = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};

export type GoLiveAlertsOptions = {
  memberId?: string;
  accountId?: string;
  /** False where the alert is not offered (a phone): nothing is shown and nothing is remembered. */
  on: boolean;
  /** The rooms on screen now: the open room, or every room on a multi-view card. */
  viewingRooms: readonly string[];
  /** The rooms this account may open, as the server sent them with the page. */
  allowedRooms?: readonly string[];
};

export function useGoLiveAlerts({ memberId, accountId, on, viewingRooms, allowedRooms }: GoLiveAlertsOptions) {
  const { data, read } = useSharedChatActivity();
  const scope = accountId || memberId || "";
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const dismissedRef = useRef(dismissed);
  dismissedRef.current = dismissed;
  const [loaded, setLoaded] = useState("");

  // What was closed on this device before (and what another tab closes while this one is open).
  useEffect(() => {
    const read = () => setDismissed(readGoLiveDismissed(browserStorage(), scope));
    read();
    setLoaded(scope);
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(GO_LIVE_DISMISSED_STORAGE_KEY)) read();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [scope]);

  // A read that says nothing about live rooms (an older server, a failed read) changes nothing.
  const lastLive = useRef<{ scope: string; live: readonly LiveBroadcast[] }>({ scope, live: NO_BROADCASTS });
  if (lastLive.current.scope !== scope) lastLive.current = { scope, live: NO_BROADCASTS };
  const told = useMemo(() => parseLiveBroadcasts(data.live), [data.live]);
  if (told) lastLive.current = { scope, live: told };
  const live = lastLive.current.live;

  const ready = Boolean(on && memberId && data !== emptyChatActivity && loaded === scope);
  const enabled = ready && resolveToastPreferences(data.toastPreferences).webinar;
  // #669: a hidden tab shows the member nothing. Its bell still hears of a webinar (the tab's slow
  // read), but a room "on screen" in a tab nobody is looking at has not been seen: it gets its
  // alert (and counts on the tab), and nothing is remembered as seen, until the tab is shown.
  const hidden = useSyncExternalStore(subscribeHidden, isHidden, notHidden);
  const viewingKey = goLiveViewingRooms(viewingRooms, hidden).join(",");
  const allowedKey = (allowedRooms ?? []).join(",");
  const { alerts, seen } = useMemo(
    () =>
      ready
        ? goLiveAlerts(live, {
            enabled,
            viewingRooms: viewingKey ? viewingKey.split(",") : [],
            allowedRooms: allowedKey ? allowedKey.split(",") : [],
            dismissed,
          })
        : { alerts: [] as GoLiveAlert[], seen: [] as string[] },
    [ready, enabled, live, viewingKey, allowedKey, dismissed],
  );

  const remember = useCallback(
    (ids: readonly string[]) => setDismissed(noteGoLiveDismissed(browserStorage(), dismissedRef.current, ids, scope)),
    [scope],
  );
  // A webinar in a room on screen has been seen: no alert for it later either.
  const seenKey = seen.join(",");
  useEffect(() => {
    if (seenKey && !document.hidden) remember(seenKey.split(","));
  }, [seenKey, remember]);

  // #669: the browser tab's count reads how many alerts are showing (lib/chatGoLiveAlerts.ts).
  const showingKey = useRef(Symbol("go-live-alerts"));
  useEffect(() => {
    const key = showingKey.current;
    publishGoLiveShowing(key, alerts.length);
    return () => publishGoLiveShowing(key, null);
  }, [alerts.length]);

  const dismiss = useCallback((id: string) => remember([id]), [remember]);
  // Clicked: the alert goes, and the bell's "live now" entry for that broadcast is marked read
  // (as the short pop-up did), when the bell's list on this page has it.
  const mentionsRef = useRef(data.mentions);
  mentionsRef.current = data.mentions;
  const open = useCallback(
    (id: string) => {
      remember([id]);
      const entry = (mentionsRef.current ?? []).find((item) => item.messageId === id && isStageNoticeStoredAuthor(item.author) && item.read !== true);
      if (entry) void read({ kind: "mention", id: entry.id, mentionThrough: entry.seq }).catch(() => {});
    },
    [remember, read],
  );
  return { alerts, dismiss, open };
}

/** One red alert: the whole card is the room's Watch live link; the X closes this alert only. */
export function GoLiveAlertCard({ alert, onDismiss, onOpen }: { alert: GoLiveAlert; onDismiss: (id: string) => void; onOpen: (id: string) => void }) {
  return (
    <div className={styles.alert} data-go-live-alert={alert.room} data-go-live-id={alert.id}>
      <a
        {...stageWatchLink(alert.room)}
        className={styles.body}
        title="Watch live in a new tab"
        onClick={(event) => {
          stageWatchClick(event, alert.room);
          onOpen(alert.id);
        }}
      >
        <b className={styles.badge} aria-hidden="true">
          <i />
          LIVE
        </b>
        <span className={styles.words}>
          <strong className={styles.title}>{alert.title}</strong>
          <span className={styles.text}>{alert.text}</span>
        </span>
      </a>
      <button
        type="button"
        className={styles.close}
        aria-label={`Close the ${alert.roomName} live alert`}
        onClick={() => onDismiss(alert.id)}
      >
        ×
      </button>
    </div>
  );
}

/** The stack by itself, for a Dual, Quad or Six view: the same cards, at the top centre of the page. */
export function GoLiveAlertStack(props: GoLiveAlertsOptions) {
  const { alerts, dismiss, open } = useGoLiveAlerts(props);
  return (
    <div className={styles.stack} role="status" aria-live="polite" data-go-live-alerts="">
      {alerts.map((alert) => (
        <GoLiveAlertCard key={alert.id} alert={alert} onDismiss={dismiss} onOpen={open} />
      ))}
    </div>
  );
}
