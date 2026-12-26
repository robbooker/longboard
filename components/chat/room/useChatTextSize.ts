"use client";
import {
  CHAT_TEXT_SIZE_DEFAULT,
  CHAT_TEXT_SIZE_KEY,
  chatTextSizeCookie,
  chatTextSizeFromCookieHeader,
  createChatTextSizeStore,
  parseChatTextSize,
  type ChatTextSize,
} from "@/lib/chatTextSize";
import { useSyncExternalStore } from "react";

function saved(): string | null {
  try {
    return window.localStorage.getItem(CHAT_TEXT_SIZE_KEY);
  } catch {
    return null;
  }
}

function cookie(): ChatTextSize | null {
  try {
    return chatTextSizeFromCookieHeader(document.cookie);
  } catch {
    return null;
  }
}

/** The signed-in account whose saved size this page follows; null when signed out. */
let account: string | null = null;

/** The one text size every chat surface on this page shares (see createChatTextSizeStore). */
const store = createChatTextSizeStore({
  // Fire and forget: the size is already on screen and cached; the account copy is for other devices.
  // A refusal (signed out, or the column not there yet) changes nothing on this device.
  saveAccount: (size) => {
    if (!account) return;
    fetch("/api/chat/text-size", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ textSize: size }),
      keepalive: true,
    }).catch(() => {});
  },
  // Storage first; the cookie stands in when storage was cleared, so the size the server drew stays.
  read: () => parseChatTextSize(saved()) ?? cookie(),
  write: (size) => {
    try {
      window.localStorage.setItem(CHAT_TEXT_SIZE_KEY, size);
    } catch {}
    try {
      document.cookie = chatTextSizeCookie(size);
    } catch {
      // A page that may not keep cookies still shows the size; only the first paint goes without it.
    }
  },
});

function subscribe(listener: () => void) {
  const stop = store.subscribe(listener);
  const onStorage = (event: StorageEvent) => {
    // Nothing saved any more (storage was cleared) keeps what is shown.
    if (event.key === CHAT_TEXT_SIZE_KEY) store.sync(event.newValue);
  };
  window.addEventListener("storage", onStorage);
  // A reload or leaving the page right after a pick must not lose it (the save waits a moment).
  window.addEventListener("pagehide", store.saveWaiting);
  return () => {
    stop();
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pagehide", store.saveWaiting);
  };
}

/** The size on screen now. For code outside React (the Helper's actions). */
export const getChatTextSize = store.get;
/** Change the size everywhere at once, and save it. */
export const setChatTextSize = store.set;

/**
 * Keeps the first-paint cookie in step with this device's stored choice (a cookie can expire or be
 * cleared on its own). Nothing is written when the member never chose a size.
 */
export function keepChatTextSizeCookie() {
  const size = parseChatTextSize(saved());
  if (!size || size === cookie()) return;
  try {
    document.cookie = chatTextSizeCookie(size);
  } catch {}
}

/**
 * Once per page and account: read the size saved on the account. It wins over this device's copy.
 * Any failure (signed out, offline, the column not there yet) keeps the device's size.
 */
export function followChatTextSizeAccount(accountId: string | null | undefined) {
  if (!accountId || account === accountId) return;
  account = accountId;
  fetch("/api/chat/text-size", { cache: "no-store" })
    .then((response) => (response.ok ? response.json() : null))
    .then((body: { textSize?: unknown } | null) => {
      if (body && account === accountId) store.adoptAccount(body.textSize);
    })
    .catch(() => {});
}

/**
 * The chat's text size. initial is the server's copy (the cookie), drawn until the browser's own
 * is read. Every caller shares one store, so a change shows everywhere at once.
 */
export function useChatTextSize(initial?: ChatTextSize | null) {
  const textSize = useSyncExternalStore(subscribe, store.get, () => initial ?? CHAT_TEXT_SIZE_DEFAULT);
  return { textSize, setTextSize: store.set };
}
