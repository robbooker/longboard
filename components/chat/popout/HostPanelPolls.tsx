"use client";
// #573 Pop-out host panel: Poll tool (admin only).
// Reuses the existing ChatPollComposer modal to create polls into the room chat and lists the
// room's currently open polls from this broadcast with live tallies and the existing Close action.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatPoll } from "@/lib/chatPollsHost";
import { isPollBody } from "@/lib/chatPollsText";
import { CHAT_POLL_EVENT, type ChatPollEventDetail, type RoomEventDetail } from "@/lib/chatRealtimeChannels";
import { CHAT_STAGE_EVENT, type ChatStageEventDetail } from "@/lib/chatStageLive";
import type { ChatRoom } from "@/lib/publicChat";
import { ChatPollComposer } from "../ChatPoll";
import styles from "./HostPanelWindow.module.css";

function HostPollCard({
  room,
  poll,
  onClosed,
}: {
  room: ChatRoom;
  poll: ChatPoll;
  onClosed: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const closePoll = async () => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/chat/polls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "close", room, messageId: poll.messageId }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message || "Couldn’t close the poll.");
      }
      setConfirming(false);
      window.dispatchEvent(new CustomEvent(CHAT_POLL_EVENT, { detail: { room, messageId: poll.messageId } }));
      onClosed();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t close the poll.");
    } finally {
      setBusy(false);
    }
  };

  const total = poll.total ?? 0;
  const kind = [
    poll.anonymous ? "Anonymous" : "Visible votes",
    poll.multi ? "Several answers" : "One answer",
  ].join(" · ");

  return (
    <article className={styles.pollCard} data-host-poll-card={poll.messageId}>
      <p className={styles.pollKind}>{kind}</p>
      <h3 className={styles.pollQuestion}>{poll.question}</h3>
      <ol className={styles.pollOptions} aria-label="Live poll tally">
        {poll.options.map((option) => {
          const votes = option.votes ?? 0;
          const percent = option.percent ?? 0;
          return (
            <li key={option.id} data-host-poll-option={option.id}>
              <div className={styles.pollOptionLine}>
                <span className={styles.pollOptionLabel}>{option.label}</span>
                <span className={styles.pollOptionStat} data-host-poll-tally>
                  {percent}% · {votes} {votes === 1 ? "vote" : "votes"}
                </span>
              </div>
              <span className={styles.pollBar} aria-hidden="true">
                <span style={{ width: `${percent}%` }} />
              </span>
              {option.people && option.people.length > 0 && (
                <p className={styles.pollPeople}>{option.people.map((p) => p.name).join(", ")}</p>
              )}
            </li>
          );
        })}
      </ol>
      <div className={styles.pollFooter}>
        <span className={styles.pollTotal} data-host-poll-total>
          {total} {total === 1 ? "person" : "people"} voted
        </span>
        {poll.canClose &&
          (confirming ? (
            <span className={styles.pollConfirm} role="group" aria-label="Close this poll?">
              <span>Close it?</span>
              <button
                type="button"
                className={styles.launchButton}
                data-host-poll-confirm-close
                disabled={busy}
                onClick={() => void closePoll()}
              >
                Close poll
              </button>
              <button type="button" className={styles.pollCloseBtn} disabled={busy} onClick={() => setConfirming(false)}>
                Keep open
              </button>
            </span>
          ) : (
            <button
              type="button"
              className={styles.pollCloseBtn}
              data-host-poll-close
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              Close poll…
            </button>
          ))}
      </div>
      {error && (
        <p className={styles.pollError} role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

export default function HostPanelPolls({
  room,
  canCreate,
}: {
  room: ChatRoom;
  canCreate: boolean;
}) {
  const [polls, setPolls] = useState<ChatPoll[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [composerOpen, setComposerOpen] = useState(false);
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);

  const loadPolls = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch(`/api/chat/stage/polls?room=${encodeURIComponent(room)}`, {
          cache: "no-store",
          signal,
        });
        if (!res.ok) throw new Error("failed");
        const body = (await res.json()) as { polls?: ChatPoll[] };
        if (signal?.aborted) return;
        setPolls(Array.isArray(body.polls) ? body.polls : []);
        setError("");
      } catch {
        if (!signal?.aborted) setError("Couldn’t load polls.");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [room],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadPolls(controller.signal);
    const schedule = () => {
      clearTimeout(debounce.current);
      debounce.current = setTimeout(() => void loadPolls(controller.signal), 120);
    };
    const onPoll = (event: Event) => {
      const detail = (event as CustomEvent<ChatPollEventDetail>).detail;
      if (detail?.room === room) schedule();
    };
    const onRoomMsg = (event: Event) => {
      const detail = (event as CustomEvent<RoomEventDetail>).detail;
      const row = detail?.new;
      if (row && row.room_slug === room && typeof row.body === "string" && isPollBody(row.body)) {
        schedule();
      }
    };
    const onStage = (event: Event) => {
      const detail = (event as CustomEvent<ChatStageEventDetail>).detail;
      if (detail?.room === room && !detail.onScreen && !detail.attendees && !detail.hands) schedule();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") schedule();
    };
    window.addEventListener(CHAT_POLL_EVENT, onPoll);
    window.addEventListener("chat-room-event", onRoomMsg);
    window.addEventListener(CHAT_STAGE_EVENT, onStage);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(debounce.current);
      controller.abort();
      window.removeEventListener(CHAT_POLL_EVENT, onPoll);
      window.removeEventListener("chat-room-event", onRoomMsg);
      window.removeEventListener(CHAT_STAGE_EVENT, onStage);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [room, loadPolls]);

  return (
    <section className={`${styles.pollSection} ${styles.sectionDivider}`} aria-label="Poll" data-host-panel-polls>
      <div className={styles.pollHead}>
        <h2 className={styles.sectionLabel}>Poll</h2>
        {canCreate && (
          <button
            type="button"
            className={styles.launchButton}
            data-host-poll-launch
            onClick={() => setComposerOpen(true)}
          >
            Launch a poll
          </button>
        )}
      </div>

      {polls.length > 0 ? (
        polls.map((poll) => (
          <HostPollCard key={poll.messageId} room={room} poll={poll} onClosed={() => void loadPolls()} />
        ))
      ) : (
        <p className={styles.pollEmpty}>
          {loading ? "Loading polls…" : "No open polls yet. Launch one and viewers can vote right in the chat."}
        </p>
      )}

      {error && (
        <p className={styles.pollError} role="alert">
          {error}
        </p>
      )}

      {canCreate && composerOpen && (
        <ChatPollComposer
          room={room}
          open
          onClose={() => setComposerOpen(false)}
          onCreated={() => void loadPolls()}
        />
      )}
    </section>
  );
}
