"use client";
import { useEffect, useSyncExternalStore } from "react";
import { UNREAD_STORAGE_PREFIX, YOUR_AI_CHAT_HREF, unreadBadgeText, type YourAiStatus } from "@/lib/bringAi/yourAiState";
import DirectAiFace from "./DirectAiFace";
import inbox from "./DirectInbox.module.css";
import { postYourAi } from "./yourAi/request";
import styles from "./DirectAiRow.module.css";

type Row = { name: string; unread: number };

// One answer for the page: a multi-card view can show several lists of direct messages at once.
const listeners = new Set<() => void>();
let account = "";
let row: Row | null = null;
let checkedAt = 0;
let loading = false;
// The server said there is no AI here. An unanswered check is not that, and is tried again.
let none = false;

const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const CHECK_MS = 60_000;

function storeUnread(accountId: string, unread: number) {
  try {
    window.sessionStorage.setItem(UNREAD_STORAGE_PREFIX + accountId, String(unread));
  } catch {
    // Private windows can refuse storage; the row still works.
  }
}

/** The open conversation knows first what is still unread. */
export function setDirectAiUnread(accountId: string, unread: number) {
  const count = Math.max(0, unread);
  storeUnread(accountId, count);
  if (account !== accountId || !row || row.unread === count) return;
  row = { ...row, unread: count };
  emit();
}

async function check(accountId: string) {
  if (account !== accountId) {
    account = accountId;
    row = null;
    checkedAt = 0;
    loading = false;
    none = false;
    emit();
  }
  if (loading || Date.now() - checkedAt < CHECK_MS - 5_000) return;
  loading = true;
  checkedAt = Date.now();
  const res = await postYourAi<YourAiStatus>("/api/ai/settings", { status: true });
  if (account !== accountId) return;
  loading = false;
  // A failed check says nothing about the AI: keep what is on screen.
  if (res.kind === "error") return;
  const next =
    res.kind === "ok" && res.data.connected
      ? { name: res.data.name?.trim() || "Your Bot", unread: Math.max(0, Number(res.data.unread) || 0) }
      : null;
  none = !next;
  if (next) storeUnread(accountId, next.unread);
  if (next?.name === row?.name && next?.unread === row?.unread) return;
  row = next;
  emit();
}

/** The member's connected AI with its unread answers, or null. Checked while the page is on screen. */
export function useDirectAi(accountId?: string | null): Row | null {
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
    const timer = setInterval(() => !none && run(), CHECK_MS);
    document.addEventListener("visibilitychange", run);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", run);
    };
  }, [accountId]);
  return accountId && account === accountId ? current : null;
}

type RowProps = {
  accountId?: string | null;
  /** The conversation is on screen. */
  active?: boolean;
  /** Opens the conversation here. Without it, or in a new tab, the row is a link to it. */
  onOpen?: () => void;
};

/** The member's own bot as the first row of their direct messages. Nothing until one is connected. */
export default function DirectAiRow({ accountId, active = false, onOpen }: RowProps) {
  const current = useDirectAi(accountId);
  if (!current) return null;
  const unread = active ? null : unreadBadgeText(current.unread);
  return (
    <a
      href={YOUR_AI_CHAT_HREF}
      className={`${inbox.item} ${styles.row}`}
      data-your-ai-dm=""
      data-active={active}
      aria-current={active ? "page" : undefined}
      onClick={(event) => {
        if (!onOpen || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpen();
      }}
    >
      <span className={inbox.itemName}>
        <span className={inbox.itemWho}>
          <span className={inbox.itemFace} aria-hidden="true">
            <DirectAiFace px={22} />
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
      <span className={inbox.preview}>Private chat with your bot</span>
    </a>
  );
}
