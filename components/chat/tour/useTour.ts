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

export function useTour(account: string | null, auto: boolean, list: boolean, showList: (open: boolean) => void) {
  const [session, setSession] = useState<{ account: string; trigger: HTMLElement | null; list: boolean; auto: boolean } | null>(null);
  const offered = useRef("");
  const manual = useRef(false);
  // The newest list state, read when the tour starts. begin must not change when the phone moves between
  // its list and a room: that would cancel a claim already sent to the server, and the tour, claimed, would never open.
  const listNow = useRef(list);
  listNow.current = list;
  const begin = useCallback((trigger?: HTMLElement, automatic = false) => {
    if (!account) return;
    offered.current = account;
    manual.current = !automatic;
    const focus = trigger ?? document.activeElement;
    setSession({ account, trigger: focus instanceof HTMLElement ? focus : null, list: listNow.current, auto: automatic });
  }, [account]);
  useEffect(() => {
    if (!account || !auto || offered.current === account || localResult(account)) return;
    // Let the delayed Big News card and stage settle. Wait out any other open surface.
    let cancelled = false;
    const check = async () => {
      if (cancelled || offered.current === account || localResult(account)) return;
      if (tourBlocked()) {
        timer = window.setTimeout(check, 750);
        return;
      }
      offered.current = account;
      manual.current = false;
      try {
        const response = await fetch("/api/chat/tour", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ result: "shown" }),
        });
        if (!response.ok || (await response.json())?.first !== true || cancelled || manual.current) return;
        begin(undefined, true);
      } catch {
        // An uncertain claim must never produce a duplicate invitation.
      }
    };
    let timer = window.setTimeout(check, 4000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [auto, account, begin]);

  return {
    launch: account ? begin : undefined,
    session: session?.account === account ? session : null,
    close() {
      if (!session) return;
      showList(session.list);
      setSession(null);
      requestAnimationFrame(() => session.trigger?.focus({ preventScroll: true }));
    },
  };
}
