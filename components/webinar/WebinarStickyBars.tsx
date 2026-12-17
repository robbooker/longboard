"use client";

import { useEffect, useState } from "react";
import type { WebinarConfig } from "@/lib/webinar/secondPaycheck";
import { scrollToRegister } from "./ScrollToRegisterButton";
import styles from "./WebinarLanding.module.css";

type Remaining = { days: number; hours: number; minutes: number; seconds: number } | "started" | null;

function remainingUntil(startsAtIso: string | null, nowMs: number): Remaining {
  if (!startsAtIso) return null;
  const start = Date.parse(startsAtIso);
  if (!Number.isFinite(start)) return null;
  const diff = start - nowMs;
  if (diff <= 0) return "started";
  const total = Math.floor(diff / 1000);
  return {
    days: Math.floor(total / 86400),
    hours: Math.floor((total % 86400) / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * The announcement bar at the top (a real countdown to the premiere, nothing invented) and the
 * phone-only "save my seat" bar that appears once the sign-up box has scrolled out of view.
 */
export default function WebinarStickyBars({ config, onDemand = false }: { config: WebinarConfig; onDemand?: boolean }) {
  // Null until mounted so the server and the first client render match.
  const [nowMs, setNowMs] = useState<number | null>(null);
  const [formVisible, setFormVisible] = useState(true);

  useEffect(() => {
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const el = document.getElementById("register");
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setFormVisible(entry.isIntersecting), { threshold: 0.15 });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const remaining = nowMs === null ? null : remainingUntil(config.startsAtIso, nowMs);
  // The server says when the premiere has started (onDemand), so the first render already matches.
  const started = onDemand || remaining === "started";
  const when = config.timeLabel ? `${config.dateLabel} · ${config.timeLabel}` : config.dateLabel;

  return (
    <>
      <div className={styles.topBar} role="region" aria-label="Briefing premiere">
        <div className={styles.topBarInner}>
          <p className={styles.topBarText}>
            <span className={styles.topBarTag}>Free briefing</span>
            <span className={styles.topBarWhen}>
              {started ? "Now showing" : `Premieres ${when}`}
            </span>
          </p>
          {!started && remaining && (
            <p className={styles.countdown} aria-hidden="true">
              <span className={styles.countUnit}>
                <b>{pad(remaining.days)}</b>
                <i>days</i>
              </span>
              <span className={styles.countUnit}>
                <b>{pad(remaining.hours)}</b>
                <i>hrs</i>
              </span>
              <span className={styles.countUnit}>
                <b>{pad(remaining.minutes)}</b>
                <i>min</i>
              </span>
              <span className={styles.countUnit}>
                <b>{pad(remaining.seconds)}</b>
                <i>sec</i>
              </span>
            </p>
          )}
          <button type="button" className={styles.topBarButton} onClick={scrollToRegister}>
            {started ? "Watch free" : "Save my seat"}
          </button>
        </div>
      </div>

      <div className={styles.bottomBar} data-show={!formVisible || undefined} aria-hidden={formVisible || undefined}>
        <button type="button" className={styles.bottomBarButton} onClick={scrollToRegister} tabIndex={formVisible ? -1 : 0}>
          {started ? "Get instant access →" : "Save my free seat →"}
        </button>
      </div>
    </>
  );
}
