"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { pinSiteHref, samePin, type ChatPin as Pin, type PinTarget, type SidebarPins } from "@/lib/chatFavorite";
import { useSharedChatActivity } from "./ChatActivityContext";
import { roomBadgeCounts } from "@/lib/chatRoomNotify";
import styles from "./ChatPins.module.css";
import ChatIcon from "./ChatIcon";
import { FoldHeading, useSidebarFolds } from "./SidebarFold";
import { countOf, roomHasMention, sumCounts } from "@/lib/chatSidebarFold";
const changed = "chat-pins-changed";
// Keep the latest server-read pins in memory per member so switching rooms (which mounts a fresh
// RoomNav/ChatPins) does not flash the Pinned section out and drop an immediate click while the
// background re-read is in flight. Every mount and click still revalidates against /api/chat/pins.
const cachedPins = new Map<string, Pin[]>();
// Members whose pins the browser has asked for itself: from then on the page's own copy is old.
const asked = new Set<string>();
const keyFor = (pin: PinTarget) =>
  pin.kind === "room" ? `room:${pin.room}` : pin.kind === "page" ? `page:${pin.page}` : `dm:${pin.conversationId}`;

type Props = { memberId: string; initial?: SidebarPins; target?: PinTarget; label?: string; onNavigate?: (pin: Pin) => void; onShown?: (shown: boolean) => void };
export default function ChatPins({ memberId, initial, target, label, onNavigate, onShown }: Props) {
  const activity = useSharedChatActivity(),
    badgeId = useId();
  // The page brings the pins it was drawn with, so the section is there from the first drawing and
  // nothing below it moves when the browser's own read answers.
  const given = initial?.memberId === memberId && !asked.has(memberId) ? initial.pins : undefined;
  const [pins, setPins] = useState<Pin[]>(() => cachedPins.get(memberId) ?? given ?? []),
    [ready, setReady] = useState(() => cachedPins.has(memberId) || !!given);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const generation = useRef(0),
    operation = useRef(false);
  // D-324: the sidebar's Pinned section folds like the other groups.
  const { folded: folds, setFolded } = useSidebarFolds(memberId);
  const invalidate = useCallback(() => {
    generation.current++;
  }, []);
  const read = useCallback(async () => {
    const response = await fetch("/api/chat/pins", { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Pins could not load.");
    return body.pins as Pin[];
  }, []);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (operation.current) return;
      const version = ++generation.current;
      try {
        const next = await read().finally(() => asked.add(memberId));
        if (alive && version === generation.current) {
          cachedPins.set(memberId, next);
          setPins(next);
          setReady(true);
          setError("");
        }
      } catch {
        if (alive && version === generation.current) {
          cachedPins.delete(memberId);
          setPins([]);
          setReady(false);
          setError("Pins could not load. Try again.");
        }
      }
    };
    void load();
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener(changed, refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      alive = false;
      invalidate();
      window.removeEventListener(changed, refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [memberId, read, invalidate]);
  const selected = !!target && pins.some((pin) => samePin(pin, target));
  async function save(pin: PinTarget, remove: boolean) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError("");
    asked.add(memberId);
    const version = ++generation.current;
    try {
      const response = await fetch("/api/chat/pins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: remove ? "unpin" : "pin", target: pin }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Pin could not save.");
      if (version === generation.current) {
        cachedPins.set(memberId, body.pins);
        setPins(body.pins);
        setReady(true);
        window.dispatchEvent(new Event(changed));
        window.dispatchEvent(new Event("chat-activity-refresh"));
      }
    } catch (e) {
      if (version === generation.current) setError(e instanceof Error ? e.message : "Pin could not save.");
    } finally {
      operation.current = false;
      if (version === generation.current) setBusy(false);
    }
  }
  async function navigate(pin: Pin) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError("");
    const version = ++generation.current;
    try {
      const next = await read();
      if (version !== generation.current) return;
      cachedPins.set(memberId, next);
      setPins(next);
      const current = next.find((item) => samePin(item, pin));
      if (current) onNavigate?.(current);
      else
        setError(
          pin.kind === "page"
            ? "This pinned page is no longer available."
            : "This pinned conversation is no longer available.",
        );
    } catch (e) {
      if (version === generation.current) {
        cachedPins.delete(memberId);
        setPins([]);
        setError(e instanceof Error ? e.message : "Pin could not open.");
      }
    } finally {
      operation.current = false;
      if (version === generation.current) setBusy(false);
    }
  }
  // #663: the Arrange panel lists Pinned only while the section draws something.
  const sectionShown = !target && (!!error || pins.length > 0);
  useEffect(() => {
    if (!target) onShown?.(sectionShown);
  }, [onShown, sectionShown, target]);
  // An empty Pinned section is noise in the sidebar; it appears with the first pin. Nothing shows
  // while they load: a "Loading pins" block that vanished moved every row under a reader's finger,
  // and each room a phone keeps has its own list, so a tap could open the room next to the one meant.
  if (!target && !error && pins.length === 0) return null;
  const unreadFor = (pin: Pin) => {
    const count = activity.error
      ? undefined
      : pin.kind === "room"
        ? roomBadgeCounts(activity.data)?.[pin.room]
        : pin.kind === "dm"
          ? activity.data.pinnedDmUnread?.[pin.conversationId]
          : undefined;
    return countOf(count) || undefined;
  };
  const folded = !target && folds.has("pinned");
  return (
    <div className={styles.pins} data-chat-pins={target ? "option" : "sidebar"}>
      {target ? (
        <button
          type="button"
          disabled={!ready || busy}
          aria-pressed={selected}
          onClick={() => void save(target, selected)}
        >
          <ChatIcon name="pin" filled={selected} />
          <span>
            {selected ? "Unpin" : "Pin"} {label}
          </span>
        </button>
      ) : (
        <section aria-label="Pinned conversations">
          <h2>
            <FoldHeading
              group="pinned"
              label="Pinned"
              folded={folded}
              onToggle={(value) => setFolded("pinned", value)}
              unread={sumCounts(pins.map(unreadFor))}
              mention={
                !activity.error &&
                pins.some(
                  (pin) =>
                    pin.kind === "room" &&
                    roomHasMention(pin.room, roomBadgeCounts(activity.data), activity.data.roomCounts),
                )
              }
            />
          </h2>
          {(folded ? [] : pins).map((pin) => {
            const unread = unreadFor(pin);
            const description = `${badgeId}-${keyFor(pin)}`;
            // A pinned app that is a site of its own is the same new-tab link as its Apps row.
            const site = pinSiteHref(pin);
            return (
              <div className={styles.row} key={keyFor(pin)}>
                {site ? (
                  <a className={styles.open} href={site} target="_blank" rel="noopener" aria-label={`Open pinned ${pin.label}`}>
                    <ChatIcon name="pin" size={14} />
                    <span className={styles.label}>{pin.label}</span>
                  </a>
                ) : (
                <button
                  className={styles.open}
                  type="button"
                  disabled={busy}
                  onClick={() => void navigate(pin)}
                  aria-label={`Open pinned ${pin.label}`}
                  aria-describedby={unread ? description : undefined}
                >
                  <ChatIcon name="pin" size={14} />
                  <span className={styles.label}>{pin.label}</span>
                  {unread && (
                    <>
                      <span className={styles.unread} data-pin-unread={unread} aria-hidden="true">
                        {unread > 99 ? "99+" : unread}
                      </span>
                      <span className={styles.srOnly} id={description}>
                        {unread} unread messages
                      </span>
                    </>
                  )}
                </button>
                )}
                <button
                  className={styles.remove}
                  type="button"
                  disabled={busy}
                  aria-label={`Unpin ${pin.label}`}
                  title={`Unpin ${pin.label}`}
                  onClick={() => void save(pin, true)}
                >
                  ×
                </button>
              </div>
            );
          })}
        </section>
      )}
      {error && (
        <div>
          <p role="status">{error}</p>
          <button type="button" disabled={busy} onClick={() => window.dispatchEvent(new Event(changed))}>
            Retry loading pins
          </button>
        </div>
      )}
    </div>
  );
}
