// NEON-595: Tiny client-side feature usage reporter.
// The browser decides nothing about what counts. It only merges repeats of the same key inside one
// batch (a few seconds), then sends. The database alone decides whether an open counts (once per
// member per feature per half hour, in record_chat_feature_usage), so a failed send or a reload can
// never suppress a later open. No browser storage is used.
//
// Visibility rules:
// - Opens noted WHILE VISIBLE are sent on the normal 5-second batch (or up to 10 keys) or, if the
//   tab is hidden or the page is left first, flushed immediately via navigator.sendBeacon (with
//   fetch keepalive fallback) so they are not lost.
// - Opens noted WHILE HIDDEN stay queued until the tab becomes visible, and a tab that never
//   becomes visible sends nothing.
// Never throws.
import {
  CHAT_USAGE_BATCH_MS,
  CHAT_USAGE_ENDPOINT,
  CHAT_USAGE_MAX_BATCH,
  type ChatUsageFeatureKey,
} from "@/lib/chatUsageKeys";

export type ChatUsageTransport = {
  sendBeacon?: (url: string, data: BodyInit) => boolean;
  fetch?: (url: string, init: RequestInit) => Promise<unknown>;
  isHidden?: () => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
};

export type ChatUsageTracker = {
  note: (key: ChatUsageFeatureKey | string | null | undefined) => void;
  onVisible: () => void;
  flush: () => void;
  reset: () => void;
};

export function createChatUsageTracker(transport: ChatUsageTransport = {}): ChatUsageTracker {
  const hiddenPending = new Set<string>();
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const isHidden = () => {
    try {
      if (transport.isHidden) return transport.isHidden();
      if (typeof document === "undefined") return true;
      return document.hidden || document.visibilityState === "hidden";
    } catch {
      return true;
    }
  };
  const schedule = (fn: () => void, ms: number) =>
    transport.setTimer ? transport.setTimer(fn, ms) : setTimeout(fn, ms);
  const cancel = (id: ReturnType<typeof setTimeout>) =>
    transport.clearTimer ? transport.clearTimer(id) : clearTimeout(id);

  function sendChunk(features: string[]) {
    if (!features.length) return;
    try {
      const payload = JSON.stringify({ features });
      const blob =
        typeof Blob !== "undefined"
          ? new Blob([payload], { type: "text/plain;charset=UTF-8" })
          : payload;
      const beacon =
        transport.sendBeacon ??
        (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function"
          ? navigator.sendBeacon.bind(navigator)
          : undefined);
      if (beacon) {
        const queued = beacon(CHAT_USAGE_ENDPOINT, blob);
        if (queued !== false) return;
      }
      const doFetch = transport.fetch ?? (typeof fetch === "function" ? fetch : undefined);
      if (doFetch) {
        void Promise.resolve(
          doFetch(CHAT_USAGE_ENDPOINT, {
            method: "POST",
            body: blob,
            keepalive: true,
          }),
        ).catch(() => undefined);
      }
    } catch {}
  }

  function flush() {
    try {
      if (timer !== null) {
        cancel(timer);
        timer = null;
      }
      if (!pending.size) return;
      const batch = [...pending];
      pending.clear();
      for (let i = 0; i < batch.length; i += CHAT_USAGE_MAX_BATCH) {
        sendChunk(batch.slice(i, i + CHAT_USAGE_MAX_BATCH));
      }
    } catch {}
  }

  function enqueueVisible(keys: readonly string[]) {
    if (!keys.length) return;
    // A Set: the same key noted twice before the batch goes out is sent once.
    for (const key of keys) pending.add(key);

    if (pending.size >= CHAT_USAGE_MAX_BATCH) {
      flush();
      return;
    }
    if (timer === null) {
      timer = schedule(flush, CHAT_USAGE_BATCH_MS);
    }
  }

  function note(key: ChatUsageFeatureKey | string | null | undefined) {
    try {
      if (!key || typeof key !== "string") return;
      if (isHidden()) {
        // Queue without sending; drained once the tab becomes visible.
        if (hiddenPending.size < 64) hiddenPending.add(key);
        return;
      }
      enqueueVisible([key]);
    } catch {}
  }

  function onVisible() {
    try {
      if (isHidden() || !hiddenPending.size) return;
      const queued = [...hiddenPending];
      hiddenPending.clear();
      enqueueVisible(queued);
    } catch {}
  }

  function reset() {
    try {
      if (timer !== null) {
        cancel(timer);
        timer = null;
      }
      pending.clear();
      hiddenPending.clear();
    } catch {}
  }

  return { note, onVisible, flush, reset };
}

let sharedTracker: ChatUsageTracker | null = null;
let listenersBound = false;

function getTracker(): ChatUsageTracker {
  if (!sharedTracker) {
    sharedTracker = createChatUsageTracker();
  }
  if (!listenersBound && typeof window !== "undefined" && typeof document !== "undefined") {
    listenersBound = true;
    try {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") sharedTracker?.flush();
        else if (document.visibilityState === "visible") sharedTracker?.onVisible();
      });
      window.addEventListener("pagehide", () => {
        sharedTracker?.flush();
      });
    } catch {}
  }
  return sharedTracker;
}

/** Records one feature open (in-memory page-load de-dup, batched up to 5 s). Never throws. */
export function noteFeature(key: ChatUsageFeatureKey | string | null | undefined): void {
  try {
    if (typeof window === "undefined") return;
    getTracker().note(key);
  } catch {}
}

/** Flushes any queued visible feature keys immediately (safe no-op if none). Never throws. */
export function flushFeatureUsage(): void {
  try {
    if (typeof window === "undefined") return;
    sharedTracker?.flush();
  } catch {}
}
