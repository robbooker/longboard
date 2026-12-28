"use client";

import { createContext, useCallback, useEffect, useRef, useState } from "react";
import { localResult } from "@/lib/chatTour";

export const TourLauncher = createContext<((trigger?: HTMLElement) => void) | undefined>(undefined);

export function tourBlocked() {
  return document.hidden || !document.querySelector("main[data-tour-ready]") ||
    Array.from(document.querySelectorAll(
      'dialog[open],[role="dialog"],[role="alertdialog"],[role="menu"],[aria-label="Big news"],main[data-stage],[data-stage-video-state="live"],[data-studio-live="true"],header [aria-expanded="true"]:not([aria-controls="chat-room-navigation"]),[data-tour="settings"][aria-expanded="true"],[data-tour="bell"][aria-expanded="true"],[role="combobox"][aria-expanded="true"]',
    )).some(node => node.getClientRects().length);
}

export function useTour(account: string | null, auto: boolean, list: boolean, showList: (open: boolean) => void) {
  const [session, setSession] = useState<{ account: string; trigger: HTMLElement | null; list: boolean; auto: boolean } | null>(null);
  const offered = useRef("");
  const begin = useCallback((trigger?: HTMLElement, automatic = false) => {
    if (!account) return;
    offered.current = account;
    const focus = trigger ?? document.activeElement;
    setSession({ account, trigger: focus instanceof HTMLElement ? focus : null, list, auto: automatic });
  }, [account, list]);
  useEffect(() => {
    if (!account || !auto || offered.current === account || localResult(account)) return;
    // Let the delayed Big News card and stage settle. Wait out any other open surface.
    const check = () => {
      if (offered.current === account || localResult(account)) return;
      if (tourBlocked() || document.activeElement?.matches("input,textarea,[contenteditable=true]")) {
        timer = window.setTimeout(check, 750);
      } else begin(undefined, true);
    };
    let timer = window.setTimeout(check, 4000);
    return () => clearTimeout(timer);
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
