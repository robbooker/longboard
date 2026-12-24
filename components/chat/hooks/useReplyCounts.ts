"use client";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  parseReplyThreads,
  readReplyThreads,
  replyCountIds,
  shareReplyThreads,
  type ReplyCounts,
  type ReplyThreads,
} from "@/lib/chatReplyCounts";
import { mergeReplySummaries, numberedReplyConversation } from "@/lib/chatEventStreamRows";
import { useChatIdentity, useChatUpdates } from "../ChatUpdates";
type Scope = { accountId?: string; memberId?: string; threadId?: string };
export function useReplyCounts(room: string, ids: string, initial?: ReplyCounts, scope?: Scope) {
  return useReplyThreads(room, ids, initial, scope).counts;
}
const NO_THREADS: ReplyThreads = {};
/** Reply counts plus, per thread, the latest repliers and last reply time (one read for both). */
export function useReplyThreads(
  room: string,
  ids: string,
  initial?: ReplyCounts,
  scope?: Scope,
  initialThreads?: ReplyThreads,
) {
  const updates = useChatUpdates();
  const identity = useChatIdentity();
  const requested = replyCountIds(ids).join(",");
  // Whose counts these are, apart from which messages are listed.
  const place = JSON.stringify([
    scope?.accountId ?? identity?.accountId ?? "",
    scope ? (scope.memberId ?? "") : (identity?.member?.id ?? ""),
    room,
    scope?.threadId ?? "",
  ]);
  const owner = JSON.stringify([place, requested]);
  const instance = useId();
  // `visit` counts the changes of account, member, room or thread: coming back to an earlier one
  // is a new visit, so nothing from the first stay is shown again.
  const generation = useRef({ owner, number: 0, place, visit: 0 });
  if (generation.current.owner !== owner)
    generation.current = {
      owner,
      number: generation.current.number + 1,
      place,
      visit: generation.current.visit + (generation.current.place === place ? 0 : 1),
    };
  const visit = `${instance}-v${generation.current.visit}`;
  // The coordinator deduplicates by URL. A new scope must not join an old read,
  // even when the same IDs return after navigating away or replacing identity.
  const view = `${instance}-${generation.current.number}`;
  const key = JSON.stringify([owner, view]);
  const current = useRef(key);
  current.current = key;
  const [snapshot, setSnapshot] = useState(() => ({
    key,
    visit,
    counts: Object.fromEntries(
      replyCountIds(ids)
        .filter((id) => initial?.[id] !== undefined)
        .map((id) => [id, initial![id]]),
    ) as ReplyCounts,
    threads: Object.fromEntries(
      replyCountIds(ids)
        .filter((id) => initialThreads?.[id] !== undefined)
        .map((id) => [id, initialThreads![id]]),
    ) as ReplyThreads,
  }));
  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    // Counts full reads applied, so a partial read can tell one landed while it was out.
    let fullReads = 0;
    const load = async () => {
      try {
        const { counts, threads } = await readReplyThreads(
          room,
          requested.split(","),
          (path) =>
            updates ? updates.read(path) : fetch(path, { cache: "no-store", signal: controller.signal }),
          view,
        );
        if (!controller.signal.aborted && current.current === key) {
          fullReads++;
          setSnapshot((previous) => ({
            key,
            visit,
            counts,
            threads: shareReplyThreads(previous.key === key ? previous.threads : NO_THREADS, threads),
          }));
        }
      } catch {
        /* Keep the last complete snapshot only within this exact scope. */
      }
    };
    // EVENT-STREAM step 2: re-read just the conversations a numbered row touched and merge their
    // summaries. A change that lands during a read is read again afterwards (never joined to the
    // read already in flight), so the last change is always covered.
    const touched = new Set<string>();
    let draining = false,
      partial = 0;
    const drain = async () => {
      if (draining) return;
      draining = true;
      try {
        while (touched.size && !controller.signal.aborted) {
          const ids = [...touched].sort();
          touched.clear();
          const before = fullReads;
          try {
            const read = await readReplyThreads(
              room,
              ids,
              (path) => updates!.read(path),
              `${view}.${++partial}`,
            );
            if (controller.signal.aborted || current.current !== key) return;
            // A full read landed meanwhile and may predate the change: read these again.
            if (before !== fullReads) {
              ids.forEach((id) => touched.add(id));
              continue;
            }
            setSnapshot((previous) => {
              if (previous.key !== key) return previous;
              const merged = mergeReplySummaries(previous, ids, read);
              return {
                key,
                visit,
                counts: merged.counts,
                threads: shareReplyThreads(previous.threads, merged.threads),
              };
            });
          } catch {
            // The full read repairs it (its timer, or the next numbered change).
            updates?.refresh(load, "row");
          }
        }
      } finally {
        draining = false;
      }
    };
    // EVENT-STREAM step 2: while the room is in step its numbered rows say which conversations
    // changed, so only that conversation's summary is re-read, and the timer relaxes to five minutes.
    const stop = updates?.watch(load, ["room"], true, 10000, 60000, "rooms", room);
    if (!updates) void load();
    const ids = new Set(requested.split(","));
    const row = (event: Event) => {
      const conversation = numberedReplyConversation((event as CustomEvent).detail, room, ids);
      if (!conversation || !updates) return;
      if (conversation === "all") return updates.refresh(load, "row");
      touched.add(conversation);
      void drain();
    };
    window.addEventListener("chat-room-event", row);
    return () => {
      controller.abort();
      stop?.();
      window.removeEventListener("chat-room-event", row);
    };
  }, [room, requested, key, view, visit, updates]);
  // SWITCH-FAST: the room's opening answer carries the reply counts of the page it lands on
  // (lib/chatRoomSwitch.ts): what this hook's own read for those messages is about to return.
  // They are taken in with the page, so its rows are drawn at their full height at once. `answer`
  // is /api/chat/thread-counts' answer for `ids`; anything else is ignored (the hook's read follows).
  const visitNow = useRef(visit);
  visitNow.current = visit;
  const seed = useCallback((ids: string[], answer: unknown) => {
    let read: ReturnType<typeof parseReplyThreads>;
    try {
      read = parseReplyThreads(ids, answer);
    } catch {
      return;
    }
    setSnapshot((previous) => {
      const same = previous.visit === visitNow.current;
      const counts = { ...(same ? previous.counts : {}) },
        threads = { ...(same ? previous.threads : {}) };
      for (const id of ids) {
        // As a full read: a message the answer leaves out has no count, one without replies no summary.
        delete counts[id];
        delete threads[id];
        if (read.counts[id] !== undefined) counts[id] = read.counts[id];
        if (read.threads[id]) threads[id] = read.threads[id];
      }
      return {
        key: previous.key,
        visit: visitNow.current,
        counts,
        threads: shareReplyThreads(same ? previous.threads : NO_THREADS, threads),
      };
    });
  }, []);
  // Hide a previous account, member, room or thread immediately, before effect cleanup. When only
  // the list of messages changed (one arrived, or older ones were loaded), the messages still listed
  // keep the counts they had until the read for the new list lands: blanking them took every reply
  // link off the room for the length of that read and moved the messages under the reader twice.
  const shown = useMemo(() => {
    if (snapshot.key === key) return snapshot;
    if (snapshot.visit !== visit) return { key, visit, counts: {} as ReplyCounts, threads: NO_THREADS };
    const kept = requested.split(",").filter((id) => snapshot.counts[id] !== undefined);
    return {
      key,
      visit,
      counts: Object.fromEntries(kept.map((id) => [id, snapshot.counts[id]])) as ReplyCounts,
      threads: Object.fromEntries(
        kept.filter((id) => snapshot.threads[id] !== undefined).map((id) => [id, snapshot.threads[id]]),
      ) as ReplyThreads,
    };
  }, [snapshot, key, visit, requested]);
  return useMemo(() => ({ ...shown, seed }), [shown, seed]);
}
