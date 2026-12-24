"use client";
import { ChatReadRecovery } from "@/lib/chatReadRecovery";
import { realtimeRoomMessage } from "@/lib/chatRealtimeRoom";
import { reconcileRoomMessages } from "@/lib/chatMessageIdentity";
import {
  mergeReaction,
  mergeRoomMessage,
  type ChatRoom,
  type PublicChatMessage,
  type PublicChatReaction,
} from "@/lib/publicChat";
import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { useChatUpdates } from "../ChatUpdates";
import type { useChatScrollOwner } from "../hooks/useChatScrollOwner";

type Setter<T> = Dispatch<SetStateAction<T>>;

/**
 * Loads the room's history (on start, on "history" invalidations and every minute, or every five
 * while the room's event stream is in step) and applies
 * realtime room messages and reactions. The scroll/opening state it reads stays owned by PublicChat.
 */
export function useRoomHistory({
  updates,
  room,
  inlineDm,
  loginHref,
  shortScoutRoom,
  scrollOwner,
  clearSession,
  setMessages,
  setReactions,
  messageVersion,
  knownMessageIds,
  openingAnchor,
  historyWindow,
  resumeLive,
  serverRendered,
  loadedRoom,
  setConnectionIssue,
  setLoading,
  setAccessDenied,
  setHistoryPage,
  onServerTruth,
  newestPageRead,
}: {
  updates: NonNullable<ReturnType<typeof useChatUpdates>>;
  room: ChatRoom;
  inlineDm: boolean;
  loginHref: string;
  shortScoutRoom: boolean;
  scrollOwner: ReturnType<typeof useChatScrollOwner>;
  clearSession: () => void;
  setMessages: Setter<PublicChatMessage[]>;
  setReactions: Setter<PublicChatReaction[]>;
  messageVersion: RefObject<number>;
  knownMessageIds: RefObject<string>;
  openingAnchor: RefObject<string | null>;
  historyWindow: RefObject<string | null>;
  resumeLive: RefObject<boolean>;
  serverRendered: RefObject<boolean>;
  loadedRoom: RefObject<ChatRoom | null>;
  setConnectionIssue: Setter<{ room: ChatRoom; message: string } | null>;
  setLoading: Setter<boolean>;
  setAccessDenied: Setter<boolean>;
  setHistoryPage: Setter<{ hasMore: boolean; hasNewer: boolean }>;
  /**
   * The list now holds the server's copy (replacing anything drawn from the device). `newestPage`:
   * the rows of that answer when it was the room's newest page, read with no window and no kept
   * message; null for any other read.
   */
  onServerTruth?: (newestPage: PublicChatMessage[] | null) => void;
  /**
   * Set while a read of the room's newest page (no window, no kept message) is out; it settles,
   * never rejects, once that read has been applied, dropped or has failed, after onServerTruth.
   */
  newestPageRead?: RefObject<Promise<void> | null>;
}) {
  useEffect(() => {
    if (inlineDm) return;
    let cancelled = false;
    const recovery = new ChatReadRecovery((message) => setConnectionIssue({ room, message }));
    setConnectionIssue(null);
    if (loadedRoom.current !== room) setLoading(true);
    const load = async (why: string) => {
      if (why === "start" && serverRendered.current) {
        serverRendered.current = false;
        setLoading(false);
        return;
      }
      serverRendered.current = false;
      let settled: (() => void) | undefined;
      try {
        const version = messageVersion.current;
        const requestedAnchor = openingAnchor.current,
          requestedWindow = historyWindow.current;
        if (newestPageRead && !requestedWindow && !requestedAnchor) {
          const read = new Promise<void>((done) => {
            settled = () => {
              if (newestPageRead.current === read) newestPageRead.current = null;
              done();
            };
          });
          newestPageRead.current = read;
        }
        const response = await updates.read(
          `/api/chat/history?room=${room}&${knownMessageIds.current}${requestedWindow ? `&range=${requestedWindow}` : requestedAnchor ? `&anchor=${requestedAnchor}` : ""}`,
        );
        const result = await response.json();
        if (cancelled) return;
        if (response.status === 401) {
          clearSession();
          setMessages([]);
          setReactions([]);
          window.location.replace(loginHref);
          return;
        }
        if (
          response.status === 403 ||
          (response.status === 503 && result.error === "chat_unavailable" && shortScoutRoom)
        ) {
          setAccessDenied(true);
          setMessages([]);
          setReactions([]);
          setLoading(false);
          return;
        }
        if (!response.ok) throw new Error("Chat history did not load. Please try again.");
        if (
          version !== messageVersion.current ||
          requestedAnchor !== openingAnchor.current ||
          requestedWindow !== historyWindow.current
        ) {
          updates.invalidate("history");
          return;
        }
        loadedRoom.current = room;
        setAccessDenied(false);
        // Do not drop pending local sends while a reconciliation is in flight.
        if (requestedWindow) {
          setHistoryPage({ hasMore: !!result.hasMore, hasNewer: !!result.hasNewer });
          // Only a deliberate tail return plus a current no-gap response releases a fixed window.
          if (resumeLive.current && scrollOwner.following() && !result.hasNewer) {
            historyWindow.current = null;
            openingAnchor.current = null;
            resumeLive.current = false;
            updates.invalidate("history");
          }
        } else {
          // The latest page: offer older messages when the room has more than this page holds.
          const hasMore = !!result.hasMore;
          setHistoryPage((page) =>
            page.hasMore === hasMore && !page.hasNewer ? page : { hasMore, hasNewer: false },
          );
        }
        setMessages((current) => reconcileRoomMessages(current, result.messages));
        setReactions(result.reactions);
        setLoading(false);
        onServerTruth?.(requestedWindow || requestedAnchor ? null : result.messages);
        recovery.success();
      } catch (e) {
        if (!cancelled) {
          recovery.failure(e);
          setLoading(false);
        }
      } finally {
        settled?.();
      }
    };
    // EVENT-STREAM: while this room's numbered events are in step the minute timer relaxes to
    // five minutes (see ChatUpdateCoordinator.setStreamRoom); otherwise unchanged.
    const stop = updates.watch(load, ["history"], true, 60000, undefined, "rooms", room);
    const message = (event: Event) => {
      const payload = (event as CustomEvent).detail;
      if (payload.eventType === "DELETE")
        setMessages((current) => current.filter((m) => m.id !== payload.old.id));
      else if (payload.new.room_slug === room) {
        // Trust the realtime row; reload history only when no loaded message can supply its badges.
        setMessages((current) => {
          const range = historyWindow.current?.split(",").map(Number);
          const { message: incoming, needsProjection } = realtimeRoomMessage(current, payload.new);
          if (
            range &&
            !incoming.removed &&
            !current.some((row) => row.id === incoming.id) &&
            ((incoming.unread_seq ?? 0) < range[0] || (incoming.unread_seq ?? 0) > range[1])
          )
            return current;
          if (needsProjection) queueMicrotask(() => updates.invalidate("history"));
          return mergeRoomMessage(current, incoming);
        });
      }
    };
    const reaction = (event: Event) => {
      const payload = (event as CustomEvent).detail;
      if (payload.new?.message_id)
        setReactions((current) => mergeReaction(current, payload.new as PublicChatReaction));
    };
    window.addEventListener("chat-room-event", message);
    window.addEventListener("chat-reaction-event", reaction);
    return () => {
      cancelled = true;
      stop();
      window.removeEventListener("chat-room-event", message);
      window.removeEventListener("chat-reaction-event", reaction);
    };
  }, [
    updates,
    room,
    inlineDm,
    loginHref,
    setMessages,
    setReactions,
    clearSession,
    shortScoutRoom,
    scrollOwner,
    messageVersion,
    knownMessageIds,
    openingAnchor,
    historyWindow,
    resumeLive,
    serverRendered,
    loadedRoom,
    setConnectionIssue,
    setLoading,
    setAccessDenied,
    setHistoryPage,
    onServerTruth,
    newestPageRead,
  ]);
}
