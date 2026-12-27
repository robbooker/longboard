"use client";
import { useEffect, useRef } from "react";
import { readChatDraft, saveChatDraft } from "@/lib/chatRefreshDrafts";
import { joinDraftTwins } from "@/lib/chatDraftTwins";
/**
 * Only text drafts are persisted, never received messages or file objects.
 * The same conversation on two panes (card stacks) shares one draft: lib/chatDraftTwins.ts.
 */
export function useChatRefreshGuard(
  owner: string | undefined,
  scope: string | null,
  text: string,
  setText: (text: string) => void,
  busy: boolean,
  beforeRefresh?: () => void,
  /** Sets the text to exactly what a twin composer holds. Needed when `setText` merges instead. */
  mirror: (text: string) => void = setText,
) {
  const latest = useRef({ owner, scope, text, setText, busy, beforeRefresh, mirror });
  latest.current = { owner, scope, text, setText, busy, beforeRefresh, mirror };
  const restored = useRef("");
  const twins = useRef<ReturnType<typeof joinDraftTwins> | null>(null);
  useEffect(() => {
    if (!owner || !scope) return;
    const joined = joinDraftTwins(`${owner}:${scope}`, (next) => {
      if (latest.current.text !== next) latest.current.mirror(next);
    });
    twins.current = joined;
    return () => {
      joined.leave();
      if (twins.current === joined) twins.current = null;
    };
  }, [owner, scope]);
  useEffect(() => {
    const token = owner && scope ? `${owner}:${scope}` : "";
    if (!token) {
      restored.current = "";
      return;
    }
    if (restored.current !== token) {
      restored.current = token;
      let saved = "";
      try {
        saved = readChatDraft(window.sessionStorage, owner!, scope!);
      } catch {
        /* Disabled storage */
      }
      if (saved && !latest.current.text) {
        latest.current.setText(saved);
        return;
      }
    }
    try {
      saveChatDraft(window.sessionStorage, owner!, scope!, latest.current.text);
    } catch {
      /* Refresh guard reports persistence failure. */
    }
    twins.current?.publish(latest.current.text);
  }, [owner, scope, text]);
  useEffect(() => {
    const guard = (event: Event) => {
      const value = latest.current;
      if (value.busy) {
        event.preventDefault();
        return;
      }
      try {
        if (
          value.scope &&
          !saveChatDraft(window.sessionStorage, value.owner ?? "", value.scope, value.text)
        ) {
          event.preventDefault();
          return;
        }
      } catch {
        if (value.text) {
          event.preventDefault();
          return;
        }
      }
      value.beforeRefresh?.();
    };
    window.addEventListener("chat-before-refresh", guard);
    return () => window.removeEventListener("chat-before-refresh", guard);
  }, []);
}
