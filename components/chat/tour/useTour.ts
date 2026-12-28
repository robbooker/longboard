"use client";

import { createContext, useCallback, useEffect, useRef, useState } from "react";
import { localResult } from "@/lib/chatTour";

export const TourLauncher = createContext<((trigger?: HTMLElement) => void) | undefined>(undefined);

export function tourBlocked() {
  return document.hidden || document.activeElement?.matches("input,textarea,[contenteditable=true]") || !document.querySelector("main[data-tour-ready]") ||
    Array.from(document.querySelectorAll(
      'dialog[open],[role="dialog"],[role="alertdialog"],[role="menu"],[aria-label="Big news"],main[data-stage],[data-stage-video-state="live"],[data-studio-live="true"],header [aria-expanded="true"]:not([aria-controls="chat-room-navigation"]),[data-tour="settings"][aria-expanded="true"],[data-tour="bell"][aria-expanded="true"],[role="combobox"][aria-expanded="true"]',
    )).some(node => node.getClientRects().length);
}

// An initially free screen needs no additional delay. After a blocker, require an
// uninterrupted quiet interval, even if another menu opens and closes during it.
// A short poll, not a watch on every change to the page: a busy room changes many times a
// second, and this can stay alive for as long as a Big News card sits unanswered.
export function watchTourAvailability() {
  let quiet = true;
  let blockedAt = 0;
  let waiting: (() => void) | undefined;
  function check() {
    if (tourBlocked()) {
      quiet = false;
      blockedAt = Date.now();
      return;
    }
    if (!quiet && Date.now() - blockedAt >= 3000) quiet = true;
    if (quiet && waiting) {
      const ready = waiting;
      waiting = undefined;
      ready();
    }
  }
  const poll = window.setInterval(check, 500);
  document.addEventListener("focusin", check);
  document.addEventListener("visibilitychange", check);
  return {
    whenFree(ready: () => void) {
      waiting = ready;
      check();
    },
    stop() {
      waiting = undefined;
      clearInterval(poll);
      document.removeEventListener("focusin", check);
      document.removeEventListener("visibilitychange", check);
    },
  };
}

type Session = { account: string; trigger: HTMLElement | null; list: boolean; auto: boolean; opened: boolean };

export function useTour(account: string | null, auto: boolean, list: boolean, showList: (open: boolean) => void) {
  const [session, setSession] = useState<Session | null>(null);
  const offered = useRef("");
  // Keep begin stable while the member moves between the list and a room.
  const listNow = useRef(list);
  listNow.current = list;
  const begin = useCallback((trigger?: HTMLElement, automatic = false) => {
    if (!account) return;
    offered.current = account;
    const focus = trigger ?? document.activeElement;
    setSession({ account, trigger: focus instanceof HTMLElement ? focus : null, list: listNow.current, auto: automatic, opened: false });
  }, [account]);
  const opened = useCallback((previous: HTMLElement | null) => {
    const currentList = listNow.current;
    setSession(current => current && {
      ...current, opened: true, list: currentList, trigger: current.auto ? previous : current.trigger,
    });
  }, []);
  useEffect(() => {
    if (!account || !auto || offered.current === account || localResult(account)) return;
    let watcher: ReturnType<typeof watchTourAvailability> | undefined;
    const timer = window.setTimeout(() => {
      watcher = watchTourAvailability();
      watcher.whenFree(() => {
        watcher?.stop();
        if (offered.current !== account && !localResult(account)) begin(undefined, true);
      });
    }, 4000);
    return () => {
      clearTimeout(timer);
      watcher?.stop();
    };
  }, [auto, account, begin, session]);

  return {
    launch: account ? begin : undefined,
    session: session?.account === account ? session : null,
    opened,
    close() {
      setSession(null);
      if (!session?.opened) return;
      showList(session.list);
      requestAnimationFrame(() => session.trigger?.focus({ preventScroll: true }));
    },
  };
}
