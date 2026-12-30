"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatPage, ChatPageSuggestion, ChatSidebarPages } from "@/lib/chatPages";

// LB-PAGES (#321): the sidebar's page list, read once per member (and again after an admin adds
// or removes a page). Guests and signed-out visitors never ask.
// #329: also the member's own suggestions and, for admins, the waiting list. Coming back to the tab
// reads them again (at most once a minute), so a count or a decision shows without a reload.
// The first chat page hands in the list it was drawn with (`initial`, read on the server for this
// member), so the Calendar of Events row and the Pages group are there from the first paint and no
// row moves when the browser's own read answers. That read still runs, as the refresh.

/** The page on screen, tied to the room selection it was opened at: any other room, DM or
 * search selection moves roomSelection on, which closes the page without extra wiring. */
export type OpenChatPage = { id: string; at: number };

/** The "add a page" (admin) or "suggest a page" (member) form shows in the page area under this id. */
export const NEW_CHAT_PAGE = "new";
/** The admins' list of suggestions waiting for approval shows in the page area under this id. */
export const WAITING_CHAT_PAGES = "waiting";
/** #332: the FAQ page, directly under What's New; not a row in chat_pages. */
export const FAQ_CHAT_PAGE = "faq";
/** #411: the hash of a link to one FAQ question (/chat?page=faq#faq-<id>), read when the chat's script
 * first runs, before a phone's history steps can rewrite the address. The FAQ page takes it once. */
let linkedFaqHash =
  typeof window !== "undefined" && window.location.hash.startsWith("#faq-") ? window.location.hash : "";
export function takeLinkedFaqHash() {
  const hash = linkedFaqHash;
  linkedFaqHash = "";
  return hash;
}
/** #371: the Gainers Table, directly under the Gainers room; a table, not a row in chat_pages. */
export const GAINERS_TABLE_PAGE = "gainers-table";
/** #383: the News Feed, directly under the Gainers Table, for the same members; not a row in chat_pages. */
export const NEWS_FEED_PAGE = "news-feed";
/** #385: the Reader's library (books for club members), under the News Feed; not a row in chat_pages. */
export const READER_PAGE = "reader";
/** #468: the Trading Desk app (whoever the server lists it for); its page id is its app id. */
export const TRADING_DESK_PAGE = "trading-desk";
/** Tasks app (whoever the server lists it for); its page id is its app id. */
export const TASKS_PAGE = "tasks";
/** Live Chart app (whoever the server lists it for); its page id is its app id. */
export const LIVE_CHART_PAGE = "live-chart";
/** #528: the Gainer Balloons app (members with the Gainers room); its page id is its app id. */
export const BALLOONS_PAGE = "balloons";
/** Superstar Shorts app (every member); its page id is its app id. */
export const SUPERSTAR_PAGE = "superstar";
/** Weekly Crossword app; its page id is its app id. */
export const CROSSWORD_PAGE = "crossword";
/** Booker Stock Club apps (lib/clubApps.ts); each page id is its app id. */
export const CLUB_APP_PAGES = ["free-willy", "project-5k", "big-trades"] as const;

const REREAD_AFTER_MS = 60_000;
/** #388: waits before each new try of a failed first read (after the last, a tab return re-reads). */
const FIRST_READ_RETRY_MS = [2_000, 5_000, 15_000];
type PagesState = { pages: ChatPage[] | null; canManage: boolean; suggestions: ChatPageSuggestion[]; waiting: ChatPageSuggestion[] };
const EMPTY: PagesState = { pages: null, canManage: false, suggestions: [], waiting: [] };

export function useChatPages(enabled: boolean, memberId: string | undefined, initial?: ChatSidebarPages | null) {
  // Only for the member it was read for: anyone else starts empty and asks, as before.
  const [state, setState] = useState<PagesState>(() =>
    enabled && initial && initial.memberId === memberId
      ? { pages: initial.pages, canManage: initial.canManage, suggestions: initial.suggestions, waiting: initial.waiting }
      : EMPTY,
  );
  const [version, setVersion] = useState(0);
  const drawnFor = useRef(enabled && initial && initial.memberId === memberId ? memberId : undefined);
  useEffect(() => {
    if (!enabled || !memberId) {
      drawnFor.current = undefined;
      setState(EMPTY);
      return;
    }
    // With the list already drawn, the first read is a re-read: if it fails, what is on screen stays.
    const drawn = drawnFor.current === memberId && version === 0;
    const controller = new AbortController();
    let readAt = Date.now();
    let retry: ReturnType<typeof setTimeout> | undefined;
    // #388: the first read decides whether Pages shows at all, so a passing failure (the network,
    // or a busy server: 5xx or 429) is tried again a few times instead of leaving a member's Pages
    // hidden until a reload. A refusal (4xx, e.g. no chat name yet) is an answer and is not retried.
    // The refresh of a list the page was drawn with (`drawn`) gets one more try after a passing
    // failure, the rows staying as they are, so a fresh list does not wait for a tab return.
    const read = (again: boolean, attempt = 0, tries = again ? 0 : FIRST_READ_RETRY_MS.length) => {
      readAt = Date.now();
      const retryFirst = () => {
        if (controller.signal.aborted || attempt >= tries) return false;
        retry = setTimeout(() => read(again, attempt + 1, tries), FIRST_READ_RETRY_MS[attempt]);
        return true;
      };
      fetch("/api/chat/pages", { cache: "no-store", signal: controller.signal })
        .then((response) => {
          if (response.ok) return response.json();
          return (response.status >= 500 || response.status === 429) && retryFirst() ? undefined : null;
        })
        .then((body: Partial<PagesState> | null | undefined) => {
          if (controller.signal.aborted || body === undefined) return;
          // A failed re-read keeps what is on screen; only the first read can leave Pages hidden.
          if (again && !Array.isArray(body?.pages)) return;
          const next: PagesState = {
            pages: Array.isArray(body?.pages) ? body.pages : null,
            canManage: body?.canManage === true,
            suggestions: Array.isArray(body?.suggestions) ? body.suggestions : [],
            waiting: Array.isArray(body?.waiting) ? body.waiting : [],
          };
          // Nothing changed: keep the same objects, so the chat doesn't redraw for a re-read.
          setState((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
        })
        .catch(() => {
          retryFirst();
        });
    };
    read(drawn, 0, drawn ? 1 : FIRST_READ_RETRY_MS.length);
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - readAt >= REREAD_AFTER_MS) read(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort();
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, memberId, version]);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  return { ...state, reload };
}
