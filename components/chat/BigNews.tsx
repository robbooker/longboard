"use client";

import { useEffect, useRef, useState } from "react";
import type { NewsItem } from "@/lib/chatBigNews";
import styles from "./BigNews.module.css";

type Action = "open" | "close";
export function NewsCard({
  item,
  onAction,
}: {
  item: Omit<NewsItem, "id">;
  onAction?: (action: Action) => void;
}) {
  const [animate, setAnimate] = useState(false);
  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setAnimate(!query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return (
    <div
      className={styles.card}
      role="region"
      aria-label="Big news"
      onKeyDown={(e) => {
        if (e.key === "Escape" && onAction) {
          e.stopPropagation();
          e.preventDefault();
          onAction("close");
        }
      }}
    >
      {item.media &&
        (item.media.endsWith(".mp4") ? (
          <video
            key={String(animate)}
            className={styles.picture}
            src={item.media}
            muted
            playsInline
            autoPlay={animate}
            loop={animate}
            preload="auto"
            aria-hidden="true"
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img className={styles.picture} src={item.media} alt="" />
        ))}
      <div className={styles.copy}>
        <strong>{item.title}</strong>
        <div>{item.line}</div>
      </div>
      <button type="button" className={styles.open} disabled={!onAction} onClick={() => onAction?.("open")}>
        {item.button}
      </button>
      <button
        type="button"
        className={styles.close}
        disabled={!onAction}
        aria-label="Close big news"
        onClick={() => onAction?.("close")}
      >
        ×
      </button>
    </div>
  );
}

const endpoint = "/api/chat/big-news";
type Place = { top: number; left: number; width: number };
const samePlace = (a: Place | null, b: Place | null) =>
  !!a && !!b && a.top === b.top && a.left === b.left && a.width === b.width;

/** Under the chat's header, or null while no header is on the screen (a room is changing, a phone shows its list). */
function headerPlace(): Place | null {
  const header = Array.from(document.querySelectorAll("[data-news-header], [data-news-conversation] header")).find(
    (h) => h.getClientRects().length,
  );
  if (!header) return null;
  const { bottom, left, width } = header.getBoundingClientRect();
  return { top: bottom, left, width };
}
function typing() {
  const el = document.activeElement;
  if ((el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && el.value.length) return true;
  return el instanceof HTMLElement && el.isContentEditable && !!el.textContent;
}
/** Something is open: a dialog, a menu, the bell's list or a live webinar. The card stays out of its way. */
function covered() {
  return Array.from(
    document.querySelectorAll(
      'dialog[open],[role="dialog"],[role="alertdialog"],[role="menu"],[data-news-header] [aria-expanded="true"],[data-news-conversation] header [aria-expanded="true"],[data-news-conversation] details[open],[data-stage-video-state="live"],[data-studio-live="true"]',
    ),
  ).some((node) => node.getClientRects().length);
}
async function readNews(): Promise<NewsItem | null> {
  const response = await fetch(endpoint, { cache: "no-store" });
  if (!response.ok) throw new Error("Big news could not be read.");
  return (await response.json()).item ?? null;
}

export type BigNewsProps = {
  blocked?: boolean;
  /** Opens a page inside the chat that is already on the screen; false when it cannot. */
  openPage?: (name: string) => boolean;
  /** Asked before the whole page is left: false while something unsent would be lost. */
  mayLeave?: () => boolean;
};
export function BigNews({ blocked = false, openPage, mayLeave }: BigNewsProps) {
  const [item, setItem] = useState<NewsItem | null>(null);
  const [position, setPosition] = useState<Place | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const acted = useRef(false);
  const readAt = useRef(0);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      readNews()
        .then((news) => {
          if (cancelled || !news) return;
          readAt.current = Date.now();
          setItem(news);
        })
        .catch(() => {});
    const idle = typeof window.requestIdleCallback === "function" ? requestIdleCallback(load, { timeout: 1000 }) : void load();
    return () => {
      cancelled = true;
      if (idle !== undefined) cancelIdleCallback(idle);
    };
  }, []);

  useEffect(() => {
    if (!item || blocked) return;
    let timer: number | undefined;
    let stopped = false;
    let visible = false;
    let away = false;
    let last: Place | null = null;
    // Runs only while there is an item to show: once a second while the card waits, and four times
    // a second around showing it, so it follows a header that moves, changes or goes away.
    const look = async () => {
      let wait = 250;
      const place = headerPlace();
      const free = !!place && !covered() && (visible || !typing());
      if (document.hidden) {
        away = true;
        wait = 1000;
      } else if (away || (!visible && free && Date.now() - readAt.current > 10_000)) {
        // Back in this tab, or after a long wait: it may have been opened or closed somewhere else,
        // or stopped. Then once more round, because a member can start writing in the meantime.
        const now = await readNews().catch(() => undefined);
        if (stopped) return;
        if (now === undefined) wait = 5000;
        else {
          away = false;
          readAt.current = Date.now();
          if (now?.id !== item.id) return setItem(now);
        }
      } else if (!free) {
        if (visible) setPosition(null);
        visible = false;
        wait = 1000;
      } else if (visible) {
        if (!samePlace(place, last)) setPosition(place);
      } else if (samePlace(place, last)) {
        // The same place twice in a row: a phone's conversation has finished sliding in.
        visible = true;
        setPosition(place);
        // Opening and returning from the phone list must not announce the same title again.
        setAnnouncement(item.title);
      }
      last = place;
      timer = window.setTimeout(look, wait);
    };
    void look();
    return () => {
      stopped = true;
      clearTimeout(timer);
      setPosition(null);
    };
  }, [item, blocked]);

  function act(action: Action) {
    if (!item || acted.current) return;
    const url = new URL(item.href, location.origin);
    const page = action === "open" && url.pathname === "/chat" ? url.searchParams.get("page") : null;
    const inPlace = !!page && !!openPage?.(page);
    if (action === "open" && !inPlace && mayLeave && !mayLeave()) return;
    acted.current = true;
    setItem(null);
    void fetch(endpoint, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: item.id, action }),
    }).catch(() => {});
    if (action === "open" && !inPlace) window.location.assign(item.href);
  }
  const shown = item && position && !blocked;
  return (
    <>
      <span className={styles.announce} aria-live="polite" aria-atomic="true">
        {item ? announcement : ""}
      </span>
      {shown && (
        <div className={styles.overlay} style={position}>
          <NewsCard item={item} onAction={act} />
        </div>
      )}
    </>
  );
}
