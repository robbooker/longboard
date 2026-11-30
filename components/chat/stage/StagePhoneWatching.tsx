"use client";
// #570 Webinar attendees: admin-only phone watching sheet (dynamically imported when an admin taps
// the watching count on StagePhone; members never download it).
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatRoom } from "@/lib/publicChat";
import type { StageAttendeesLiveResponse } from "@/lib/chatStageAttendees";
import { CHAT_STAGE_EVENT, type ChatStageEventDetail } from "@/lib/chatStageLive";
import styles from "./StageAttendees.module.css";

export default function StagePhoneWatching({
  room,
  viewers,
}: {
  room: ChatRoom;
  viewers: number | null;
}) {
  const [data, setData] = useState<StageAttendeesLiveResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch(`/api/chat/stage/attendees?room=${encodeURIComponent(room)}`, {
          cache: "no-store",
          signal,
        });
        if (!res.ok) throw new Error("failed");
        const body = (await res.json()) as StageAttendeesLiveResponse;
        if (!signal?.aborted) {
          setData(body);
          setError("");
        }
      } catch {
        if (!signal?.aborted) setError("Couldn’t load viewers.");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [room],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, viewers]);

  useEffect(() => {
    const controller = new AbortController();
    const onStage = (event: Event) => {
      const detail = (event as CustomEvent<ChatStageEventDetail>).detail;
      if (detail?.room !== room || detail.onScreen) return;
      clearTimeout(debounce.current);
      debounce.current = setTimeout(() => void load(controller.signal), 200);
    };
    window.addEventListener(CHAT_STAGE_EVENT, onStage);
    return () => {
      clearTimeout(debounce.current);
      controller.abort();
      window.removeEventListener(CHAT_STAGE_EVENT, onStage);
    };
  }, [room, load]);

  const watching = data?.live?.watching ?? [];
  return (
    <section className={styles.panel} aria-label="Watching" data-stage-watching={watching.length}>
      <div className={styles.head}>
        <h2 className={styles.title} aria-live="polite">
          Watching{watching.length > 0 ? ` · ${watching.length}` : ""}
        </h2>
      </div>
      {watching.length > 0 ? (
        <ul className={styles.list} aria-label={`${watching.length} watching`}>
          {watching.map((person) => (
            <li key={person.key} className={styles.row} data-stage-watching-row>
              <span className={styles.who}>
                <span className={styles.name} data-stage-watching-name>
                  {person.name}
                </span>
                {person.isAdmin && (
                  <span className={styles.adminBadge} data-stage-watching-admin>
                    Admin
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.empty}>{loading ? "Loading viewers…" : "Nobody is watching yet."}</p>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
