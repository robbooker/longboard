"use client";
import { useEffect, useState, type RefObject } from "react";
import type { PubSubClient, TokenDetails, TokenRequest } from "@ably/pubsub-device";
import type { ChatUpdateCoordinator } from "@/lib/chatUpdateCoordinator";
import {
  ablyRoomEventActions,
  CHAT_POLL_EVENT,
  CHAT_REACTION_EVENT,
  chatRoomChannel,
  chatRoomFromChannel,
  type RoomStreamState,
} from "@/lib/chatRealtimeChannels";
import {
  ChatEventStream,
  chatEventStreamKilled,
  liveEventNumbers,
  type ChatStreamEvent,
} from "@/lib/chatEventStream";
import type { ChatRoom } from "@/lib/publicChat";
import { CHAT_DM_SIGNAL_EVENT, chatDmSignalChannelOf, parseChatDmSignal, type ChatDmLink } from "@/lib/chatRealtimeDm";
import { CHAT_STAGE_EVENT } from "@/lib/chatStageLive";
import type { AblyRoomLink } from "@/lib/chatPostgresWatch";
import { noteChatTypingToken, releaseChatTypingClient, setChatTypingClient } from "./chatTypingTransport";
import {
  chatTimingCatchUpDone,
  chatTimingRealtimeConnected,
  chatTimingRealtimeStage,
  setChatTimingStreamProbe,
} from "../room/useChatTimings";
import {
  CHAT_REALTIME_TOKEN_URL,
  chatRealtimeAccount,
  chatRealtimeTokenKeeper,
  forgetChatRealtimeToken,
  forgetOtherAccountsChatRealtimeToken,
  readChatRealtimeToken,
  takeChatRealtimeEarly,
  type ChatRealtimeExpectation,
} from "@/lib/chatRealtimeToken";

async function chatToken(): Promise<TokenRequest | null> {
  const response = await fetch(CHAT_REALTIME_TOKEN_URL, { cache: "no-store" });
  return response.ok ? ((await response.json()) as TokenRequest) : null;
}

const isTokenRequest = (value: unknown): value is TokenRequest =>
  !!value && typeof value === "object" && typeof (value as TokenRequest).mac === "string" && typeof (value as TokenRequest).capability === "string";

/** An early token request answered longer ago than this is not used (Ably wants a recent one). */
const EARLY_TOKEN_MAX_AGE_MS = 60_000;

/** The Ably library, loaded once per page (and started alongside the token, not after it). */
let ablyLibrary: Promise<typeof import("@ably/pubsub-device")> | null = null;
const loadAbly = () => (ablyLibrary ??= import("@ably/pubsub-device"));

/**
 * #652: how this window's first connection gets its token, fastest first: a stored token whose
 * rights still match what the page's server says this account has (no request at all), the
 * request the page's early script already started, or a request made now. Every later token
 * (renewal, re-authorization, a rejected token) is always a fresh request.
 */
type FirstToken = { stored: TokenDetails | null; request: Promise<TokenRequest | null> | null; expect: ChatRealtimeExpectation | null };
function firstToken(accountId: string | undefined): FirstToken {
  const { expect, early } = takeChatRealtimeEarly(accountId);
  const stored = readChatRealtimeToken(expect) as TokenDetails | null;
  if (stored) {
    chatTimingRealtimeStage("token");
    return { stored, request: null, expect };
  }
  if (early?.token) {
    if (early.sentAt !== undefined) chatTimingRealtimeStage("tokenStart", early.sentAt);
    const request = early.token.then(
      (token) => (isTokenRequest(token) ? token : null),
      () => null,
    );
    return {
      stored: null,
      request: request.then((token) => {
        // A signed request that waited long (a page kept hidden) is not used: ask again.
        if (token && early.answeredAt !== undefined && performance.now() - early.answeredAt > EARLY_TOKEN_MAX_AGE_MS)
          return requestToken();
        if (token && early.answeredAt !== undefined) chatTimingRealtimeStage("token", early.answeredAt);
        // Refused (rollout off, signed out) or failed: as a request of our own would have been.
        return token;
      }),
      expect,
    };
  }
  return { stored: null, request: requestToken(), expect };
}

function requestToken() {
  chatTimingRealtimeStage("tokenStart");
  return chatToken().then((token) => {
    if (token) chatTimingRealtimeStage("token");
    return token;
  });
}

/** Token errors (40140-40149): expired, revoked or otherwise refused by Ably. */
const tokenError = (code: unknown) => typeof code === "number" && code >= 40140 && code < 40150;
/** Ably's TokenDetails for the connection's current token (not part of the typed API: read defensively). */
const currentTokenDetails = (client: PubSubClient): unknown =>
  (client.auth as unknown as { tokenDetails?: unknown }).tokenDetails ?? null;

/** A missed message is "new" for the page (timings, typing) only if it is recent and untouched. */
const caughtUpType = (row: Record<string, unknown>) =>
  !row.revision &&
  !row.edited_at &&
  !row.deleted_at &&
  !row.removed &&
  Date.now() - Date.parse(String(row.created_at)) < 120_000
    ? "INSERT"
    : "UPDATE";

/**
 * Subscribe to every room this account may read over Ably, when the server grants a
 * token. Returns how the connection stands ("live" only while connected); callers keep polling
 * while it is not live, and #496 watches the room tables over Postgres while it is "off" or "down".
 *
 * EVENT-STREAM (docs/chat-event-stream.md): for the rooms whose history is on screen it also
 * keeps a numbered cursor; a gap or a re-attach asks for "everything after N", and while the
 * cursor is in step the room's history reader relaxes to every five minutes.
 *
 * Step 2: while in step, room events carry `numbered` and no "room" reload: the open thread,
 * reply counts and pins apply the rows (and relax to five minutes as well). A reconnect or the
 * tab coming back catches up from the cursor instead of re-reading every reader.
 *
 * Step 3: a numbered reaction change re-reads just that message's reactions (live or caught up),
 * a caught-up pause/reopen re-reads the room's status, and both readers relax to five minutes.
 *
 * Live DMs (lib/chatRealtimeDm.ts): the same connection also listens on this member's own DM
 * signal channel, when the token carries one. A signal holds no content; it only makes the DM
 * readers and the bell read again (updates.directSignal). `direct` says how that stands, so the
 * DM readers relax their timers only while it is "live".
 */
export function useAblyRoomEvents(
  updates: ChatUpdateCoordinator,
  visibleRooms: RefObject<ChatRoom[]>,
  /** #652: the signed-in account this window is for; without it no stored token is used or kept. */
  accountId?: string,
): { link: AblyRoomLink; direct: ChatDmLink } {
  const [link, setLink] = useState<AblyRoomLink>("pending");
  const [direct, setDirect] = useState<ChatDmLink>("pending");
  useEffect(() => {
    let disposed = false;
    let client: PubSubClient | null = null;
    let wasLive = false;
    setLink("pending");
    setDirect("pending");
    const dispatch = (
      room: ChatRoom,
      name: string,
      data: unknown,
      shown = visibleRooms.current ?? [],
      streamState?: RoomStreamState,
    ) => {
      const { detail, topics, reaction, poll, stage } = ablyRoomEventActions(room, shown, name, data, streamState);
      if (detail) window.dispatchEvent(new CustomEvent("chat-room-event", { detail }));
      if (reaction) window.dispatchEvent(new CustomEvent(CHAT_REACTION_EVENT, { detail: reaction }));
      if (poll) window.dispatchEvent(new CustomEvent(CHAT_POLL_EVENT, { detail: poll }));
      if (stage) window.dispatchEvent(new CustomEvent(CHAT_STAGE_EVENT, { detail: stage }));
      return topics;
    };
    const invalidate = (topics: string[]) => {
      const immediate = topics.filter((topic) => topic !== "activity") as Parameters<
        typeof updates.invalidate
      >;
      if (immediate.length) updates.invalidate(...immediate);
      // Unread badges tolerate a short delay; this keeps the bell query off every message.
      if (topics.includes("activity")) updates.invalidateAtMost("activity", 5000);
    };
    // Caught-up changes take exactly the live path, so every listener treats them alike. They
    // are numbered: the thread, counts and pins apply them instead of reloading.
    const apply = (room: ChatRoom, events: ChatStreamEvent[], changed: { pins: boolean; state: boolean }) => {
      const topics = new Set<string>();
      for (const event of events) {
        if ("reactionsId" in event)
          // Just that message's reactions (MessageReactions re-reads it if it is on screen).
          window.dispatchEvent(
            new CustomEvent(CHAT_REACTION_EVENT, { detail: { room, messageId: event.reactionsId } }),
          );
        else if ("deletedId" in event) {
          window.dispatchEvent(
            new CustomEvent("chat-room-event", {
              detail: {
                eventType: "DELETE",
                new: {},
                old: {
                  id: event.deletedId,
                  ...(event.parentId !== undefined ? { reply_to_id: event.parentId } : {}),
                },
                numbered: true,
                caughtUp: true,
                via: "catchup",
              },
            }),
          );
          topics.add("activity");
        } else
          // The stream follows mounted readers of shown rooms, so its rows are always for a shown room.
          dispatch(
            room,
            "message",
            { kind: "message", eventType: caughtUpType(event.row), row: event.row },
            [room],
            streamState(room, true, true),
          ).forEach((t) => topics.add(t));
      }
      if (changed.pins) topics.add("pins");
      if (changed.state) topics.add("status");
      invalidate([...topics]);
    };
    // Live rows are applied only for rooms on screen, so only those rooms keep a cursor.
    const shownOnly = (rooms: string[]) =>
      rooms.filter((room): room is ChatRoom => (visibleRooms.current ?? []).includes(room as ChatRoom));
    let killed = false;
    try {
      killed = chatEventStreamKilled(window.sessionStorage, window.location.search);
    } catch {}
    const stream = killed
      ? null
      : new ChatEventStream({
          read: (path) => updates.read(path),
          apply,
          // Every reader of the room: the history, the open thread, reply counts, pins, its
          // status and the reactions on screen.
          // #351: a reader whose read already runs after a fresh head is not read twice.
          reconcile: (room, fresh) =>
            updates.reconcileStreamRoom(room, ["history", "room", "pins", "status", "reactions"], fresh),
          ready: (room, inStep) => {
            // CHAT-TIMING open_catchup (#495): in step only ever follows a catch-up that answered.
            if (inStep) chatTimingCatchUpDone(room);
            updates.setStreamRoom(room, inStep, stream?.numbered(room));
          },
          now: () => Date.now(),
        });
    const streamState = (room: ChatRoom, numbered: boolean, caughtUp = false): RoomStreamState => {
      const known = stream?.numbered(room);
      return { numbered, pins: !!known?.pins, state: !!known?.state, ...(caughtUp ? { caughtUp: true } : {}) };
    };
    updates.setStreamCover(stream ? (room, need) => stream.covers(room as ChatRoom, need) : undefined);
    // CHAT-TIMING's stream tag: a sample is "on" while its room's numbered events are in step.
    // A room switch is tagged by the window: the new room's cursor has no answer yet at its paint.
    const stopProbe = setChatTimingStreamProbe(
      (room) => updates.streamInStep(room),
      () => !!stream?.confirmed && updates.streamUsable(),
    );
    // Live events are not applied while the tab is hidden or offline: catch up when it is back.
    const resume = () => {
      if (!document.hidden && navigator.onLine) stream?.resume();
    };
    if (stream) {
      document.addEventListener("visibilitychange", resume);
      window.addEventListener("online", resume);
    }
    const stopRooms = stream
      ? updates.onStreamRooms((rooms) => stream.setRooms(shownOnly(rooms)))
      : undefined;
    stream?.setRooms(shownOnly(updates.streamRoomsWatched()));
    // #652: the token and the library are fetched side by side; with a stored token there is no
    // request at all. A refused token (rollout off, signed out) leaves this window on its existing
    // transport. `useStored` is false for the second try after a stored token failed to connect.
    const start = async (useStored: boolean) => {
      const first0: FirstToken = useStored ? firstToken(accountId) : { stored: null, request: requestToken(), expect: null };
      const stored = first0.stored;
      // The library loads alongside the token only where a token is expected (or stored);
      // elsewhere it waits for the token, so a window without realtime never downloads it.
      const library = stored || first0.expect ? loadAbly() : null;
      library?.then(() => chatTimingRealtimeStage("library")).catch(() => undefined);
      let first: TokenRequest | null = stored ? null : await first0.request;
      if (disposed) return;
      if (!stored && !first) {
        setDirect("off");
        return setLink("off");
      }
      const capability = (stored ?? first)!.capability;
      noteChatTypingToken(capability);
      const rooms = Object.keys(JSON.parse(capability || "{}"))
        .map(chatRoomFromChannel)
        .filter((room): room is ChatRoom => !!room);
      const loaded = library ?? loadAbly();
      if (!library) loaded.then(() => chatTimingRealtimeStage("library")).catch(() => undefined);
      const { createClient } = await loaded;
      if (disposed) return;
      // When this window last handed Ably a token from the server: a token it gets from that is
      // issued no earlier, so its life is never overstated when it is kept for other tabs.
      let handedAt = Date.now();
      const realtime = createClient({
        // A stored token is used for the first connection only; Ably asks authCallback for the next,
        // which is always a fresh request.
        ...(stored ? { tokenDetails: stored } : {}),
        authCallback: (_params, callback) => {
          const pending = first;
          first = null;
          void (pending ? Promise.resolve(pending) : chatToken())
            .then((token) => {
              if (!token) return callback("realtime_unavailable", null);
              noteChatTypingToken(token.capability);
              handedAt = Date.now();
              callback(null, token);
            })
            .catch(() => callback("realtime_unavailable", null));
        },
        closeOnUnload: true,
      });
      client = realtime;
      if (stored) keeper.seen(stored.token);
      setChatTypingClient(realtime);
      // Events from a client this window has since replaced (or after unmount) are ignored.
      const active = () => !disposed && client === realtime;
      const channels = rooms.map((room) => [room, realtime.channels.get(chatRoomChannel(room))] as const);
      // Live DMs: this member's own signal channel, if the first token carries it (a window whose
      // token has none stays on its old DM transport: "off").
      const dmName = chatDmSignalChannelOf(capability);
      const dmChannel = dmName ? realtime.channels.get(dmName) : null;
      let dmWasLive = false;
      let dmAttachedBefore = false;
      const reportDirect = () => {
        if (!active()) return;
        if (!dmChannel) return setDirect("off");
        const state = realtime.connection.state;
        const live = state === "connected" && dmChannel.state === "attached";
        if (live) dmWasLive = true;
        // As for rooms: still starting up until the first connection; after it, not live is down.
        const starting =
          !dmWasLive &&
          dmChannel.state !== "failed" &&
          dmChannel.state !== "suspended" &&
          (state === "initialized" || state === "connecting" || state === "connected");
        setDirect(live ? "live" : starting ? "pending" : "down");
      };
      if (dmChannel) {
        void dmChannel.subscribe("chart-alert", () => {
          if (active()) window.dispatchEvent(new Event("chart-alert"));
        }).catch(() => {});
        dmChannel.on((change) => {
          if (!active()) return;
          // Attached again without Ably's continuity: signals may have been lost, so read again.
          if (change.current === "attached" && dmAttachedBefore && !change.resumed) updates.directSignal();
          if (change.current === "attached") dmAttachedBefore = true;
          reportDirect();
        });
        void dmChannel
          .subscribe(CHAT_DM_SIGNAL_EVENT, (message) => {
            // Anything that is not a DM signal is ignored; a signal is only ever a reason to read
            // again through the signed-in DM routes. A hidden or offline tab reads nothing (the
            // coordinator sends nothing then) and re-reads when it is shown again.
            const signal = active() ? parseChatDmSignal(message.data) : null;
            if (signal) updates.directSignal(signal);
          })
          .then(reportDirect, reportDirect);
      }
      reportDirect();
      // #652: keep each new token for other tabs and reloads (on a page whose server named the
      // account), and drop a stored one Ably refuses.
      realtime.connection.on(["connected", "update"], () => {
        if (active()) keeper.keep(currentTokenDetails(realtime), handedAt);
      });
      let everConnected = false;
      realtime.connection.on((change) => {
        if (change.current === "connected") everConnected = true;
        if (!stored || !active()) return;
        if (tokenError(change.reason?.code)) forgetChatRealtimeToken(stored.token);
        // A stored token that could not connect at all (Ably renews on token errors itself, but
        // not on others): start again with a fresh token, never leaving this window without live updates.
        if (change.current === "failed" && !everConnected) {
          forgetChatRealtimeToken(stored.token);
          releaseChatTypingClient(realtime);
          client = null;
          realtime.close();
          void start(false).catch(failed);
        }
      });
      realtime.connection.on((change) => {
        if (!active()) return;
        const connected = change.current === "connected";
        reportDirect();
        // Before the first connection, "connecting" is still the page starting up; after it (or
        // once a first try has failed) anything but connected means Ably is down.
        if (connected) wasLive = true;
        // A stored token's failed first try is retried at once (above): still starting up.
        const retrying = !!stored && change.current === "failed" && !wasLive;
        setLink(
          connected
            ? "live"
            : !retrying && (wasLive || (change.current !== "initialized" && change.current !== "connecting"))
              ? "down"
              : "pending",
        );
        stream?.setLive(connected);
        // CHAT-TIMING open_ably_connect (#495): the first time only.
        if (connected) chatTimingRealtimeConnected();
        // After a reconnect, catch up each room once its channel is attached again.
        if (connected && stream)
          for (const [room, channel] of channels)
            void channel
              .whenState("attached")
              .then(() => active() && stream.attached(room))
              .catch(() => undefined);
      });
      for (const [room, channel] of channels) {
        if (stream)
          // Re-attached without Ably's continuity (e.g. after a long disconnect): catch up.
          channel.on(["attached", "update"], (change) => {
            if (active() && !change.resumed) stream.attached(room);
          });
        void channel.subscribe((message) => {
          if (!active() || document.hidden || !navigator.onLine) return;
          // A numbered event for a room in step needs no reload: its row is applied as it is, and
          // a numbered "reload" signal (or a gap) is a catch-up of just the changed rows.
          const { seq, head } = liveEventNumbers(message.data);
          const numbered = !!stream?.inStep(room) && (seq !== undefined || head !== undefined);
          // Only a row this window applies may move its cursor.
          if ((visibleRooms.current ?? []).includes(room)) stream?.event(room, message.data, message.name ?? "");
          invalidate(
            dispatch(room, message.name ?? "", message.data, undefined, streamState(room, numbered)),
          );
        });
      }
    };
    const failed = () => {
      // Ably could not start here (token request or library load failed): no Ably for this window.
      if (disposed) return;
      setLink((current) => (current === "pending" ? "off" : "down"));
      setDirect((current) => (current === "pending" || current === "off" ? "off" : "down"));
    };
    // The account this window keeps tokens for: named by the page's server (none: nothing is kept).
    // A token labelled with another account than this window's is deleted, not just ignored.
    forgetOtherAccountsChatRealtimeToken(accountId);
    const keeper = chatRealtimeTokenKeeper(chatRealtimeAccount(accountId), Date.now());
    void start(true).catch(failed);
    return () => {
      disposed = true;
      stopRooms?.();
      stream?.stop();
      updates.setStreamCover(undefined);
      stopProbe();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      releaseChatTypingClient(client);
      client?.close();
    };
  }, [updates, visibleRooms, accountId]);
  return { link, direct };
}
