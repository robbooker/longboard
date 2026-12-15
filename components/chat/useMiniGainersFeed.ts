"use client";
// Shared client feed for compact Gainers panels (Studio host mini table + Trading Desk Gainers).
// Zero network activity when no panel is mounted; one shared 15-second visible-tab poll across
// all mounted panels; pauses while the tab is hidden and reads immediately when visible again.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { GainersTableData, GainersTableRow } from "@/lib/chatGainersFacts";
import {
  STUDIO_GAINERS_FAILURES_BEFORE_HIDE,
  STUDIO_GAINERS_HIGHLIGHT_MS,
  STUDIO_GAINERS_POLL_MS,
  advanceGainersSeen,
  mergeFreshHighlights,
  nextHighlightExpiryMs,
  orderMiniGainersRows,
  parseCollapsedPreference,
  pruneFreshHighlights,
  resolveInitialCollapsed,
  type FreshHighlightState,
  type GainersSeen,
} from "@/lib/studioGainersMini";

export const MINI_GAINERS_NARROW_QUERY = "(max-width: 699px)";

export type MiniGainersFeedSnapshot = {
  /** Authorized rows sorted newest alert first, or null before the first authorized read, on 401/403, or after repeated failures. */
  rows: GainersTableRow[] | null;
  freshHighlights: FreshHighlightState;
  headerFresh: boolean;
  headerPulseSeq: number;
};

const IDLE_SNAPSHOT: MiniGainersFeedSnapshot = {
  rows: null,
  freshHighlights: {},
  headerFresh: false,
  headerPulseSeq: 0,
};

type Listener = () => void;

const listeners = new Set<Listener>();
let snapshot: MiniGainersFeedSnapshot = IDLE_SNAPSHOT;
let rawRowsJson: string | null = null;
let seen: GainersSeen | null = null;
let freshHighlights: FreshHighlightState = {};
let headerFreshUntil: number | null = null;
let headerPulseSeq = 0;
let failures = 0;
let reading = false;
let active = false;
let controller: AbortController | null = null;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let highlightTimer: ReturnType<typeof setTimeout> | undefined;

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function updateSnapshot(nextRows: GainersTableRow[] | null): void {
  const nextHeaderFresh = headerFreshUntil !== null;
  if (
    snapshot.rows === nextRows &&
    snapshot.freshHighlights === freshHighlights &&
    snapshot.headerFresh === nextHeaderFresh &&
    snapshot.headerPulseSeq === headerPulseSeq
  ) {
    return;
  }
  snapshot = {
    rows: nextRows,
    freshHighlights,
    headerFresh: nextHeaderFresh,
    headerPulseSeq,
  };
  emit();
}

function scheduleHighlightExpiry(): void {
  clearTimeout(highlightTimer);
  highlightTimer = undefined;
  if (!active) return;

  const now = Date.now();
  const rowWait = nextHighlightExpiryMs(freshHighlights, now);
  const headerWait = headerFreshUntil !== null ? Math.max(0, headerFreshUntil - now) : null;
  const waits = [rowWait, headerWait].filter((w): w is number => w !== null);
  if (waits.length === 0) return;

  const waitMs = Math.min(...waits) + 25;
  highlightTimer = setTimeout(() => {
    highlightTimer = undefined;
    if (!active) return;
    const tick = Date.now();
    const pruned = pruneFreshHighlights(freshHighlights, tick);
    const headerExpired = headerFreshUntil !== null && headerFreshUntil <= tick;
    let changed = false;
    if (pruned !== freshHighlights) {
      freshHighlights = pruned;
      changed = true;
    }
    if (headerExpired) {
      headerFreshUntil = null;
      changed = true;
    }
    if (changed) {
      updateSnapshot(snapshot.rows);
    }
    scheduleHighlightExpiry();
  }, waitMs);
}

function readNow(): void {
  clearTimeout(pollTimer);
  pollTimer = undefined;
  // One read at a time: a late answer can never be taken for a newer one.
  if (!active || reading || !controller || controller.signal.aborted) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;

  const currentController = controller;
  reading = true;
  let status = 0;

  fetch("/api/chat/gainers/table", { cache: "no-store", signal: currentController.signal })
    .then((response) => {
      status = response.status;
      return response.ok ? response.json() : Promise.reject(new Error(String(response.status)));
    })
    .then((body: GainersTableData) => {
      if (!active || currentController.signal.aborted) return;
      if (!Array.isArray(body?.rows)) throw new Error("rows");
      const nextRaw = body.rows.filter((row) => row && typeof row.sym === "string" && row.sym !== "");
      const result = advanceGainersSeen(seen, String(body.day ?? ""), nextRaw);
      seen = result.seen;
      failures = 0;

      if (result.fresh.length > 0) {
        const now = Date.now();
        freshHighlights = mergeFreshHighlights(freshHighlights, result.fresh, now, STUDIO_GAINERS_HIGHLIGHT_MS);
        headerFreshUntil = now + STUDIO_GAINERS_HIGHLIGHT_MS;
        headerPulseSeq += 1;
        scheduleHighlightExpiry();
      }

      const nextJson = JSON.stringify(nextRaw);
      const nextRows = nextJson === rawRowsJson && snapshot.rows !== null ? snapshot.rows : orderMiniGainersRows(nextRaw);
      rawRowsJson = nextJson;
      updateSnapshot(nextRows);
    })
    .catch(() => {
      if (!active || currentController.signal.aborted) return;
      // Not allowed: leave the panel out at once. A passing failure keeps what is on screen for a
      // couple of reads so layout does not jump, then hides until a read succeeds.
      failures += 1;
      if (status === 401 || status === 403 || failures >= STUDIO_GAINERS_FAILURES_BEFORE_HIDE) {
        rawRowsJson = null;
        updateSnapshot(null);
      }
    })
    .finally(() => {
      // A read that belonged to an earlier subscription must not release the newer one's turn.
      if (controller !== currentController) return;
      reading = false;
      if (
        active &&
        !currentController.signal.aborted &&
        (typeof document === "undefined" || document.visibilityState === "visible")
      ) {
        clearTimeout(pollTimer);
        pollTimer = setTimeout(readNow, STUDIO_GAINERS_POLL_MS);
      }
    });
}

function handleVisibilityChange(): void {
  if (!active) return;
  if (document.visibilityState === "visible") {
    readNow();
  } else {
    clearTimeout(pollTimer);
    pollTimer = undefined;
  }
}

function startStore(): void {
  if (active) return;
  active = true;
  failures = 0;
  reading = false;
  controller = new AbortController();
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }
  // Deferred a tick so React StrictMode's mount -> unmount -> mount in development reads once.
  pollTimer = setTimeout(readNow, 0);
}

function stopStore(): void {
  if (!active) return;
  active = false;
  clearTimeout(pollTimer);
  pollTimer = undefined;
  clearTimeout(highlightTimer);
  highlightTimer = undefined;
  controller?.abort();
  controller = null;
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", handleVisibilityChange);
  }
  seen = null;
  rawRowsJson = null;
  freshHighlights = {};
  headerFreshUntil = null;
  headerPulseSeq = 0;
  failures = 0;
  reading = false;
  snapshot = IDLE_SNAPSHOT;
}

function subscribeFeed(listener: Listener): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    startStore();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopStore();
    }
  };
}

function subscribeNoop(): () => void {
  return () => {};
}

function getFeedSnapshot(): MiniGainersFeedSnapshot {
  return snapshot;
}

function getIdleSnapshot(): MiniGainersFeedSnapshot {
  return IDLE_SNAPSHOT;
}

/**
 * Subscribes to the shared compact Gainers feed (`/api/chat/gainers/table`, 15 s visible-tab poll).
 * Pass `enabled = false` to add zero listeners and zero network requests.
 */
export function useMiniGainersFeed(enabled = true): MiniGainersFeedSnapshot {
  return useSyncExternalStore(
    enabled ? subscribeFeed : subscribeNoop,
    enabled ? getFeedSnapshot : getIdleSnapshot,
    getIdleSnapshot,
  );
}

function readCollapsedPreference(storageKey: string): boolean | null {
  try {
    return parseCollapsedPreference(window.localStorage.getItem(storageKey));
  } catch {
    return null;
  }
}

function writeCollapsedPreference(storageKey: string, collapsed: boolean): void {
  try {
    window.localStorage.setItem(storageKey, collapsed ? "1" : "0");
  } catch {
    // Blocked or unavailable storage: keep working in memory without failing.
  }
}

/**
 * Remembers collapse/expand state per storage key on this device; defaults to collapsed
 * on narrow screens (< 700px) when no preference has been saved yet.
 */
export function useMiniGainersCollapsed(
  storageKey: string,
  forceNarrow = false,
): { collapsed: boolean; toggle: () => void } {
  const [collapsed, setCollapsed] = useState(false);
  const userChosenRef = useRef(false);

  useEffect(() => {
    userChosenRef.current = false;
    const saved = readCollapsedPreference(storageKey);
    if (saved !== null) {
      userChosenRef.current = true;
      setCollapsed(saved);
      return;
    }

    const media = typeof window.matchMedia === "function" ? window.matchMedia(MINI_GAINERS_NARROW_QUERY) : null;
    const syncNarrow = () => {
      if (userChosenRef.current) return;
      const narrow = forceNarrow || Boolean(media?.matches);
      setCollapsed(resolveInitialCollapsed(null, narrow));
    };
    syncNarrow();

    if (!media) return;
    media.addEventListener("change", syncNarrow);
    return () => media.removeEventListener("change", syncNarrow);
  }, [storageKey, forceNarrow]);

  const toggle = useCallback(() => {
    userChosenRef.current = true;
    setCollapsed((current) => {
      const next = !current;
      writeCollapsedPreference(storageKey, next);
      return next;
    });
  }, [storageKey]);

  return { collapsed, toggle };
}
