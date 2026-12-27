"use client";
import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { UNREAD_STORAGE_PREFIX, unreadBadgeText, yourAiChatHref, type YourAiStatus } from "@/lib/bringAi/yourAiState";
import inbox from "../DirectInbox.module.css";
import { postYourAi } from "./request";
import styles from "./YourAiDmRow.module.css";

type Row = { name: string; unread: number };

// One answer for the page: a multi-card view can show several lists of direct messages at once.
const listeners = new Set<() => void>();
let account = "";
let row: Row | null = null;
let checkedAt = 0;
let loading = false;

const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const CHECK_MS = 60_000;

async function check(accountId: string) {
  if (account !== accountId) {
    account = accountId;
    row = null;
    checkedAt = 0;
    loading = false;
    emit();
  }
  if (loading || Date.now() - checkedAt < CHECK_MS - 5_000) return;
  loading = true;
  checkedAt = Date.now();
  const res = await postYourAi<YourAiStatus>("/api/ai/settings", {});
  if (account !== accountId) return;
  loading = false;
  // A failed check says nothing about the AI: keep what is on screen.
  if (res.kind === "error") return;
  row =
    res.kind === "ok" && res.data.connected
      ? { name: res.data.name?.trim() || "Your AI", unread: Math.max(0, Number(res.data.unread) || 0) }
      : null;
  try {
    if (row) window.sessionStorage.setItem(UNREAD_STORAGE_PREFIX + accountId, String(row.unread));
  } catch {
    // Private windows can refuse storage; the row still works.
  }
  emit();
}

/** The member's own AI as the first row of their direct messages. Nothing until one is connected. */
export default function YourAiDmRow({ accountId }: { accountId?: string | null }) {
  const pathname = usePathname();
  const current = useSyncExternalStore(
    subscribe,
    () => row,
    () => null,
  );
  useEffect(() => {
    if (!accountId) return;
    const run = () => {
      if (document.visibilityState === "visible") void check(accountId);
    };
    run();
    // Without a connected AI only coming back to the page asks again.
    const timer = setInterval(() => row && run(), CHECK_MS);
    document.addEventListener("visibilitychange", run);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", run);
    };
  }, [accountId]);
  if (!accountId || !current || account !== accountId) return null;
  const unread = unreadBadgeText(current.unread);
  return (
    <a href={yourAiChatHref(pathname)} className={`${inbox.item} ${styles.row}`} data-your-ai-dm="">
      <span className={inbox.itemName}>
        <span className={inbox.itemWho}>
          <span className={inbox.itemFace} aria-hidden="true">
            <span className={styles.tile}>{Array.from(current.name)[0]?.toUpperCase()}</span>
          </span>
          <span className={inbox.itemText}>{current.name}</span>
          <span className={inbox.itemBot}>
            <span className={styles.mark}>AI</span>
          </span>
        </span>
        {unread && (
          <span className={inbox.badge} aria-label={`${unread} unread messages`} data-your-ai-dm-unread="">
            {unread}
          </span>
        )}
      </span>
      <span className={inbox.preview}>Private chat with your AI</span>
    </a>
  );
}
