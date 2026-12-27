"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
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
function busy() {
  const el = document.activeElement;
  if ((el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && el.value.length) return true;
  if (el instanceof HTMLElement && el.isContentEditable && el.textContent) return true;
  return (
    document.hidden ||
    Array.from(
      document.querySelectorAll(
        'dialog[open],[role="dialog"],[role="alertdialog"],[data-stage-video-state="live"],[data-studio-live="true"]',
      ),
    ).some((node) => node.getClientRects().length)
  );
}

export function BigNews({
  blocked = false,
  openPage,
}: {
  blocked?: boolean;
  openPage?: (name: string) => boolean;
}) {
  const router = useRouter();
  const [item, setItem] = useState<NewsItem | null>(null);
  const [position, setPosition] = useState<{ top: number; left: number; width: number } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const acted = useRef(false);
  useEffect(() => {
    let cancelled = false;
    let idle: number | undefined;
    const load = () =>
      fetch(endpoint, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled && data?.item) setItem(data.item);
        })
        .catch(() => {});
    const timer = setTimeout(() => {
      if (typeof window.requestIdleCallback === "function") idle = requestIdleCallback(load, { timeout: 1000 });
      else void load();
    }, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (idle !== undefined) cancelIdleCallback(idle);
    };
  }, []);

  useEffect(() => {
    if (!item || blocked) return;
    let timer: number;
    let observer: ResizeObserver | undefined;
    const controller = new AbortController();
    const show = () => {
      const header = Array.from(
        document.querySelectorAll("[data-news-header], [data-news-conversation] header"),
      ).find((h) => h.getClientRects().length);
      if (!header || busy()) {
        timer = window.setTimeout(show, 1000);
        return;
      }
      const place = () => {
        const { bottom, left, width } = header.getBoundingClientRect();
        setPosition({ top: bottom, left, width });
      };
      place();
      // Opening and returning from the phone list must not announce the same title again.
      setAnnouncement(item.title);
      observer = new ResizeObserver(place);
      observer.observe(header);
      window.addEventListener("resize", place, { signal: controller.signal });
    };
    show();
    return () => {
      clearTimeout(timer);
      observer?.disconnect();
      controller.abort();
      setPosition(null);
    };
  }, [item, blocked]);

  function act(action: Action) {
    if (!item || acted.current) return;
    acted.current = true;
    setItem(null);
    void fetch(endpoint, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: item.id, action }),
    }).catch(() => {});
    if (action === "open") {
      const url = new URL(item.href, location.origin);
      const page = url.pathname === "/chat" && url.searchParams.get("page");
      if (page) {
        if (!openPage?.(page)) router.push(item.href);
      } else window.location.assign(item.href);
    }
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
