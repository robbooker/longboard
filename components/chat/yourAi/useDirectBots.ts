"use client";
import { useEffect, useSyncExternalStore } from "react";
import { UNREAD_STORAGE_PREFIX, botRows, pageBotId, type YourAiStatus } from "@/lib/bringAi/yourAiState";
import { postYourAi } from "./request";

export type Row = ReturnType<typeof botRows>[number];

// One answer for the page: a multi-card view can show several lists of direct messages at once.
const listeners = new Set<() => void>();
let account = "";
let rows: Row[] | null = null;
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
export function setDirectAiUnread(accountId: string, unread: number, botId?: string) {
  if (account !== accountId || !rows) return;
  const current = rows.find((row) => row.id === botId);
  const count = Math.max(0, unread);
  if (!current || current.unread === count) return;
  rows = rows.map((row) => (row === current ? { ...row, unread: count } : row));
  storeUnread(
    accountId,
    rows.reduce((sum, row) => sum + row.unread, 0),
  );
  emit();
}

async function check(accountId: string) {
  if (account !== accountId) {
    account = accountId;
    rows = null;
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
  if (res.kind === "error") {
    if (!rows) {
      rows = [];
      emit();
    }
    return;
  }
  const next = res.kind === "ok" ? botRows(res.data) : [];
  none = !next.length;
  storeUnread(
    accountId,
    next.reduce((sum, row) => sum + row.unread, 0),
  );
  if (JSON.stringify(next) === JSON.stringify(rows)) return;
  rows = next;
  emit();
}

export function useDirectBots(accountId?: string | null) {
  const current = useSyncExternalStore(
    subscribe,
    () => rows,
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

export function useDirectAi(accountId?: string | null, page?: string | null) {
  const bots = useDirectBots(accountId);
  const id = pageBotId(page);
  return id ? bots?.find((row) => row.id === id) : bots?.[0];
}
