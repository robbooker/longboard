"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { TIME_TBA_LABEL, WEBINAR_RISK_DISCLOSURE } from "@/lib/webinar/secondPaycheck";
import {
  clampSeekTarget,
  type WatchMediaPayload,
  type WatchPageData,
  type WatchStateResponse,
} from "@/lib/webinar/watchShared";
import WebinarCalendarButtons from "./WebinarCalendarButtons";
import styles from "./WebinarWatch.module.css";

type Remaining = { days: number; hours: number; minutes: number; seconds: number } | "zero" | null;
type WatchPhase = "ready" | "intro" | "main" | "ended";
type TrackKind = "intro" | "main";

const PROGRESS_INTERVAL_MS = 30_000;
const STATE_FAST_RETRY_MS = 5_000;
const STATE_FAST_RETRY_MAX = 12;
const STATE_SLOW_RETRY_MS = 30_000;
const OFFER_CLICK_TIMEOUT_MS = 500;
const RESUME_PROMPT_THRESHOLD_SECONDS = 30;
const NEAR_END_THRESHOLD_SECONDS = 15;

function remainingUntil(startsAtIso: string | null, nowMs: number): Remaining {
  if (!startsAtIso) return null;
  const start = Date.parse(startsAtIso);
  if (!Number.isFinite(start)) return null;
  const diff = start - nowMs;
  if (diff <= 0) return "zero";
  const total = Math.floor(diff / 1000);
  return {
    days: Math.floor(total / 86400),
    hours: Math.floor((total % 86400) / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

function positionStorageKey(slug: string, viewerKey: string): string {
  return `wb_watch_pos:${slug}:${viewerKey}`;
}

function finishedStorageKey(slug: string, viewerKey: string): string {
  return `wb_watch_done:${slug}:${viewerKey}`;
}

function readLocalPosition(slug: string, viewerKey: string): number {
  if (!viewerKey) return 0;
  try {
    const raw = window.localStorage.getItem(positionStorageKey(slug, viewerKey));
    if (!raw) return 0;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  } catch {
    return 0;
  }
}

function writeLocalPosition(slug: string, viewerKey: string, seconds: number) {
  if (!viewerKey) return;
  try {
    window.localStorage.setItem(
      positionStorageKey(slug, viewerKey),
      String(Math.max(0, Math.floor(seconds))),
    );
  } catch {
    // Ignore storage errors in private browsing modes.
  }
}

function readLocalFinished(slug: string, viewerKey: string): boolean {
  if (!viewerKey) return false;
  try {
    return window.localStorage.getItem(finishedStorageKey(slug, viewerKey)) === "1";
  } catch {
    return false;
  }
}

function writeLocalFinished(slug: string, viewerKey: string) {
  if (!viewerKey) return;
  try {
    window.localStorage.setItem(finishedStorageKey(slug, viewerKey), "1");
  } catch {
    // Ignore storage errors in private browsing modes.
  }
}

function fireTagEvent(
  gtagEvent: string,
  fbqMethod: "track" | "trackCustom",
  fbqEvent: string,
  googleTagId: string | null,
) {
  if (typeof window === "undefined") return;
  const w = window as unknown as {
    gtag?: (...args: unknown[]) => void;
    fbq?: (...args: unknown[]) => void;
  };
  if (typeof w.gtag === "function") {
    if (googleTagId) w.gtag("event", gtagEvent, { send_to: googleTagId });
    else w.gtag("event", gtagEvent);
  }
  if (typeof w.fbq === "function") {
    w.fbq(fbqMethod, fbqEvent);
  }
}

function sendProgressRequest(position: number, options: { final?: boolean; useBeacon?: boolean } = {}) {
  const payload = JSON.stringify({
    position: Math.max(0, Math.floor(position)),
    ...(options.final ? { final: true } : {}),
  });
  if (
    options.useBeacon &&
    typeof navigator !== "undefined" &&
    typeof navigator.sendBeacon === "function"
  ) {
    const blob = new Blob([payload], { type: "application/json" });
    if (navigator.sendBeacon("/api/webinar/watch/progress", blob)) return;
  }
  void fetch("/api/webinar/watch/progress", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: payload,
    keepalive: Boolean(options.useBeacon || options.final),
  }).catch(() => {});
}

export default function WebinarWatch({
  initialData,
  fontClass = "",
}: {
  initialData: WatchPageData;
  fontClass?: string;
}) {
  const initialPremiered = initialData.access && initialData.premiered;
  const initialServerMax = initialData.access && initialData.premiered ? initialData.resumeSeconds : 0;

  const [premiered, setPremiered] = useState(initialPremiered);
  const [viewerKey, setViewerKey] = useState(initialData.access ? initialData.viewerKey : "");
  const [media, setMedia] = useState<WatchMediaPayload | null>(
    initialData.access && initialData.premiered
      ? {
          introVideoUrl: initialData.introVideoUrl,
          mainVideoUrl: initialData.mainVideoUrl,
          offerAtSeconds: initialData.offerAtSeconds,
          offerUrl: initialData.offerUrl,
          offerLabel: initialData.offerLabel,
          allowSeekAhead: initialData.allowSeekAhead,
          resumeSeconds: initialData.resumeSeconds,
        }
      : null,
  );

  const [phase, setPhase] = useState<WatchPhase>("ready");
  const [nowMs, setNowMs] = useState<number | null>(null);
  const [waitingStatus, setWaitingStatus] = useState<"countdown" | "checking" | "slow">("countdown");

  // Resume position (localStorage-backed) is kept separate from furthestRef (server + watched in session).
  const [resumePosition, setResumePosition] = useState(initialServerMax);
  const [alreadyFinished, setAlreadyFinished] = useState(false);
  const [needsTapToPlay, setNeedsTapToPlay] = useState(false);
  const [videoError, setVideoError] = useState(false);
  const [offerVisible, setOfferVisible] = useState(
    Boolean(
      initialData.access &&
        initialData.premiered &&
        initialData.offerUrl &&
        initialData.offerAtSeconds !== null &&
        initialData.resumeSeconds >= initialData.offerAtSeconds,
    ),
  );
  const [offerBusy, setOfferBusy] = useState(false);

  const clockOffsetRef = useRef(0);
  const serverMaxRef = useRef(initialServerMax);
  const watchedInSessionRef = useRef(0);
  const furthestRef = useRef(initialServerMax);
  const lastPlaybackTimeRef = useRef<number | null>(null);
  const currentMainTimeRef = useRef(initialServerMax);
  const durationRef = useRef<number | null>(null);
  const activeTrackRef = useRef<TrackKind>("main");
  const pendingSeekRef = useRef<number | null>(null);
  const retryPositionRef = useRef(0);
  const playingRef = useRef(false);
  const joinFiredRef = useRef(false);
  const offerViewFiredRef = useRef(false);
  const prevPremieredRef = useRef(initialPremiered);
  const prevPhaseRef = useRef<WatchPhase>("ready");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const readyPrimaryBtnRef = useRef<HTMLButtonElement | null>(null);
  const notReadyHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const endedHeadingRef = useRef<HTMLHeadingElement | null>(null);

  const access = initialData.access;
  const slug = access ? initialData.slug : "";
  const googleTagId = access ? initialData.googleTagId : null;
  const startsAtIso = access ? initialData.startsAtIso : null;
  const serverNowIso = access ? initialData.serverNowIso : null;

  // Hydrate localStorage resume position (never raising furthestRef above serverMax).
  useEffect(() => {
    if (!access || !media || !viewerKey) return;
    serverMaxRef.current = media.resumeSeconds;
    furthestRef.current = Math.max(furthestRef.current, media.resumeSeconds);

    const localPos = readLocalPosition(slug, viewerKey);
    const localDone = readLocalFinished(slug, viewerKey);
    const combinedResume = Math.max(media.resumeSeconds, localPos);
    const cappedResume =
      durationRef.current !== null ? Math.min(combinedResume, durationRef.current) : combinedResume;

    setResumePosition(cappedResume);
    currentMainTimeRef.current = cappedResume;

    if (media.offerUrl && media.offerAtSeconds !== null && media.resumeSeconds >= media.offerAtSeconds) {
      setOfferVisible(true);
    }

    if (localDone) {
      setAlreadyFinished(true);
      setPhase("ended");
    }
  }, [access, media, slug, viewerKey]);

  // Reset offer button busy state on pageshow (handles browser Back button / bfcache).
  useEffect(() => {
    const handlePageShow = () => setOfferBusy(false);
    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, []);

  // Move keyboard focus when transitioning waiting -> ready/not-ready, or playing -> ended.
  useEffect(() => {
    if (!prevPremieredRef.current && premiered) {
      if (media?.mainVideoUrl) {
        readyPrimaryBtnRef.current?.focus();
      } else {
        notReadyHeadingRef.current?.focus();
      }
    }
    prevPremieredRef.current = premiered;
  }, [premiered, media]);

  useEffect(() => {
    const prev = prevPhaseRef.current;
    if ((prev === "main" || prev === "intro") && phase === "ended") {
      endedHeadingRef.current?.focus();
    }
    prevPhaseRef.current = phase;
  }, [phase]);

  // Fire offer view tag event once when offer first becomes visible.
  useEffect(() => {
    if (!offerVisible || offerViewFiredRef.current) return;
    offerViewFiredRef.current = true;
    fireTagEvent("view_item", "track", "ViewContent", googleTagId);
  }, [offerVisible, googleTagId]);

  // Real countdown while in the waiting room, anchored to serverNowIso.
  useEffect(() => {
    if (!access || premiered || !startsAtIso) return;
    const serverMs = serverNowIso ? Date.parse(serverNowIso) : NaN;
    clockOffsetRef.current = Number.isFinite(serverMs) ? serverMs - Date.now() : 0;
    const tick = () => setNowMs(Date.now() + clockOffsetRef.current);
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [access, premiered, startsAtIso, serverNowIso]);

  const remaining = nowMs === null ? null : remainingUntil(startsAtIso, nowMs);

  // Poll /api/webinar/watch/state at zero: every 5s for 1 minute, then every 30s with a reload button.
  useEffect(() => {
    if (!access || premiered || remaining !== "zero") return;
    let cancelled = false;
    let attempts = 0;
    let timer: number | undefined;
    setWaitingStatus("checking");

    const poll = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const res = await fetch("/api/webinar/watch/state", { cache: "no-store" });
        const body = (await res.json().catch(() => null)) as WatchStateResponse | null;
        if (!cancelled && res.ok && body?.ok && body.premiered) {
          setViewerKey(body.viewerKey);
          setMedia({
            introVideoUrl: body.introVideoUrl,
            mainVideoUrl: body.mainVideoUrl,
            offerAtSeconds: body.offerAtSeconds,
            offerUrl: body.offerUrl,
            offerLabel: body.offerLabel,
            allowSeekAhead: body.allowSeekAhead,
            resumeSeconds: body.resumeSeconds,
          });
          setPremiered(true);
          return;
        }
      } catch {
        // Keep polling on transient errors.
      }
      if (cancelled) return;
      if (attempts < STATE_FAST_RETRY_MAX) {
        timer = window.setTimeout(() => void poll(), STATE_FAST_RETRY_MS);
      } else {
        setWaitingStatus("slow");
        timer = window.setTimeout(() => void poll(), STATE_SLOW_RETRY_MS);
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [access, premiered, remaining]);

  // Report progress every 30s while playing main video, and send a final save on pagehide.
  useEffect(() => {
    if (!access || !premiered || phase !== "main") return;
    const interval = window.setInterval(() => {
      if (playingRef.current && activeTrackRef.current === "main" && furthestRef.current > 0) {
        sendProgressRequest(furthestRef.current, { final: false, useBeacon: false });
      }
    }, PROGRESS_INTERVAL_MS);

    const handlePageHide = () => {
      if (activeTrackRef.current === "main") {
        const savePos = Math.max(furthestRef.current, 0);
        if (currentMainTimeRef.current > 0) {
          writeLocalPosition(slug, viewerKey, currentMainTimeRef.current);
        }
        if (savePos > 0) {
          sendProgressRequest(savePos, { final: true, useBeacon: true });
        }
      }
    };
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [access, premiered, phase, slug, viewerKey]);

  const attemptPlay = useCallback((video: HTMLVideoElement) => {
    const playPromise = video.play();
    if (playPromise && typeof playPromise.then === "function") {
      playPromise
        .then(() => {
          setNeedsTapToPlay(false);
        })
        .catch(() => {
          setNeedsTapToPlay(true);
        });
    }
  }, []);

  const startTrack = useCallback(
    (track: TrackKind, seekSeconds: number | null) => {
      const video = videoRef.current;
      if (!video || !media?.mainVideoUrl) return;
      const targetUrl = track === "intro" && media.introVideoUrl ? media.introVideoUrl : media.mainVideoUrl;

      activeTrackRef.current = track;
      lastPlaybackTimeRef.current = null;
      setVideoError(false);
      setNeedsTapToPlay(false);
      setPhase(track);

      const needsSrcSwap = video.getAttribute("src") !== targetUrl;
      if (needsSrcSwap) {
        pendingSeekRef.current = seekSeconds;
        video.src = targetUrl;
        video.load();
      } else if (seekSeconds !== null) {
        if (video.readyState >= 1) {
          pendingSeekRef.current = null;
          const clamped =
            Number.isFinite(video.duration) && video.duration > 0
              ? Math.min(seekSeconds, Math.max(0, video.duration - 0.5))
              : seekSeconds;
          video.currentTime = Math.max(0, clamped);
        } else {
          pendingSeekRef.current = seekSeconds;
        }
      } else {
        pendingSeekRef.current = null;
      }

      attemptPlay(video);
    },
    [media, attemptPlay],
  );

  const handleStart = useCallback(
    (mode: "fresh" | "resume" | "replay") => {
      if (!media?.mainVideoUrl) return;
      if (!joinFiredRef.current) {
        joinFiredRef.current = true;
        fireTagEvent("join_webinar", "trackCustom", "WebinarJoined", googleTagId);
      }

      if (mode === "resume") {
        // Resuming skips the intro and seeks to the saved resume position.
        startTrack("main", resumePosition);
        return;
      }

      if (mode === "replay" || alreadyFinished) {
        // Watch again / Start from the beginning after finishing starts main at 0 without intro.
        writeLocalPosition(slug, viewerKey, 0);
        setResumePosition(0);
        startTrack("main", 0);
        return;
      }

      if (media.introVideoUrl) {
        startTrack("intro", null);
      } else {
        startTrack("main", 0);
      }
    },
    [media, googleTagId, resumePosition, alreadyFinished, slug, viewerKey, startTrack],
  );

  const handleSkipIntro = useCallback(() => {
    startTrack("main", 0);
  }, [startTrack]);

  const handleTapToContinue = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    setNeedsTapToPlay(false);
    attemptPlay(video);
  }, [attemptPlay]);

  const handleRetryVideo = useCallback(() => {
    const video = videoRef.current;
    if (!video || !media?.mainVideoUrl) return;
    const track = activeTrackRef.current;
    const targetUrl = track === "intro" && media.introVideoUrl ? media.introVideoUrl : media.mainVideoUrl;
    setVideoError(false);
    setNeedsTapToPlay(false);
    pendingSeekRef.current = track === "main" ? retryPositionRef.current : 0;
    video.src = targetUrl;
    video.load();
    attemptPlay(video);
  }, [media, attemptPlay]);

  const handleLoadedMetadata = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;

    const isMainTrack = activeTrackRef.current === "main";
    if (isMainTrack && Number.isFinite(video.duration) && video.duration > 0) {
      durationRef.current = video.duration;
      // Cap any stored resume position to the video duration once known.
      setResumePosition((prev) => {
        const capped = Math.min(prev, Math.floor(video.duration));
        if (capped !== prev) writeLocalPosition(slug, viewerKey, capped);
        return capped;
      });

      // If still in ready state and saved position is within 15s of the end, show ended state.
      if (
        phase === "ready" &&
        (alreadyFinished || (resumePosition > 0 && resumePosition >= video.duration - NEAR_END_THRESHOLD_SECONDS))
      ) {
        setAlreadyFinished(true);
        setPhase("ended");
        video.currentTime = Math.max(0, video.duration - 0.5);
        return;
      }
    }

    // Apply pending seek once per start or explicit retry, never on mid-session media reloads.
    if (pendingSeekRef.current !== null) {
      const target = pendingSeekRef.current;
      pendingSeekRef.current = null;
      const clamped =
        Number.isFinite(video.duration) && video.duration > 0
          ? Math.min(target, Math.max(0, video.duration - 0.5))
          : target;
      video.currentTime = Math.max(0, clamped);
    }
  }, [phase, alreadyFinished, resumePosition, slug, viewerKey]);

  const handleTimeUpdate = useCallback(() => {
    const video = videoRef.current;
    if (!video || !media || activeTrackRef.current !== "main" || video.seeking) return;
    const current = video.currentTime;
    if (!Number.isFinite(current)) return;

    const maxDuration = durationRef.current;
    const safeCurrent = maxDuration !== null ? Math.min(current, maxDuration) : current;
    currentMainTimeRef.current = safeCurrent;
    writeLocalPosition(slug, viewerKey, safeCurrent);

    // Track real forward playback delta so localStorage can never raise furthestRef above
    // serverMax + watchedInSession.
    if (lastPlaybackTimeRef.current !== null) {
      const delta = safeCurrent - lastPlaybackTimeRef.current;
      if (delta > 0 && delta <= 2.5) {
        watchedInSessionRef.current += delta;
        const maxAllowed = media.allowSeekAhead
          ? safeCurrent
          : serverMaxRef.current + watchedInSessionRef.current;
        const candidate = Math.min(safeCurrent, maxAllowed);
        if (candidate > furthestRef.current) {
          furthestRef.current = candidate;
        }
      }
    }
    lastPlaybackTimeRef.current = safeCurrent;

    if (
      !offerVisible &&
      media.offerUrl &&
      media.offerAtSeconds !== null &&
      furthestRef.current >= media.offerAtSeconds
    ) {
      setOfferVisible(true);
    }
  }, [media, offerVisible, slug, viewerKey]);

  const handleSeeking = useCallback(() => {
    const video = videoRef.current;
    if (!video || !media || activeTrackRef.current !== "main") return;
    lastPlaybackTimeRef.current = null;
    const clamped = clampSeekTarget(video.currentTime, furthestRef.current, media.allowSeekAhead);
    if (clamped !== null) {
      video.currentTime = clamped;
    }
  }, [media]);

  const handlePlay = useCallback(() => {
    playingRef.current = true;
    setNeedsTapToPlay(false);
    if (phase === "ended" && activeTrackRef.current === "main") {
      setPhase("main");
    }
  }, [phase]);

  const handlePause = useCallback(() => {
    playingRef.current = false;
    lastPlaybackTimeRef.current = null;
    if (activeTrackRef.current === "main") {
      if (currentMainTimeRef.current > 0) {
        writeLocalPosition(slug, viewerKey, currentMainTimeRef.current);
      }
      if (furthestRef.current > 0) {
        sendProgressRequest(furthestRef.current, { final: true, useBeacon: false });
      }
    }
  }, [slug, viewerKey]);

  const handleEnded = useCallback(() => {
    playingRef.current = false;
    lastPlaybackTimeRef.current = null;

    if (activeTrackRef.current === "intro") {
      // Transition to main video on the same <video> element to preserve user-gesture playback.
      startTrack("main", 0);
      return;
    }

    const video = videoRef.current;
    if (video && Number.isFinite(video.duration) && video.duration > 0) {
      durationRef.current = video.duration;
      currentMainTimeRef.current = video.duration;
      if (video.duration > furthestRef.current) {
        furthestRef.current = video.duration;
      }
      writeLocalPosition(slug, viewerKey, video.duration);
    }
    writeLocalFinished(slug, viewerKey);
    setAlreadyFinished(true);
    if (furthestRef.current > 0) {
      sendProgressRequest(furthestRef.current, { final: true, useBeacon: false });
    }
    if (media?.offerUrl && media.offerAtSeconds !== null) {
      setOfferVisible(true);
    }
    setPhase("ended");
  }, [media, slug, viewerKey, startTrack]);

  const handleVideoError = useCallback(() => {
    const video = videoRef.current;
    playingRef.current = false;
    lastPlaybackTimeRef.current = null;
    setNeedsTapToPlay(false);
    if (activeTrackRef.current === "main") {
      const pos = video && Number.isFinite(video.currentTime) && video.currentTime > 0
        ? video.currentTime
        : currentMainTimeRef.current;
      retryPositionRef.current = pos;
    } else {
      retryPositionRef.current = 0;
    }
    if (phase !== "ready") {
      setVideoError(true);
    }
  }, [phase]);

  const handleOfferClick = useCallback(async () => {
    if (!media?.offerUrl || offerBusy) return;
    setOfferBusy(true);
    fireTagEvent("begin_checkout", "track", "InitiateCheckout", googleTagId);

    const postClick = fetch("/api/webinar/watch/offer-click", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
    }).catch(() => {});
    const timeout = new Promise<void>((resolve) => {
      window.setTimeout(resolve, OFFER_CLICK_TIMEOUT_MS);
    });

    await Promise.race([postClick, timeout]);
    window.location.assign(media.offerUrl);
  }, [media, offerBusy, googleTagId]);

  const showOffer = Boolean(
    premiered &&
      media?.offerUrl &&
      media.offerAtSeconds !== null &&
      (offerVisible || phase === "ended"),
  );

  // State 1: No access
  if (!initialData.access) {
    return (
      <div className={`${styles.page} ${fontClass}`.trim()}>
        <main className={styles.main}>
          <section className={`${styles.card} ${styles.centeredCard}`} aria-labelledby="watch-no-access-heading">
            <p className={styles.eyebrow}>
              <span className={styles.eyebrowDot} aria-hidden="true" />
              Limited-time briefing
            </p>
            <h1 id="watch-no-access-heading" className={styles.title}>
              Open your briefing from your email
            </h1>
            <p className={styles.cardLead}>
              Your personal access link is in your confirmation email.
            </p>
            <a href="/webinar" className={styles.primaryButton}>
              Register for free
            </a>
          </section>
        </main>
        <footer className={styles.footer}>
          <p className={styles.disclosure}>
            <em>{WEBINAR_RISK_DISCLOSURE}</em>
          </p>
        </footer>
      </div>
    );
  }

  const timeDisplay = initialData.timeLabel ?? TIME_TBA_LABEL;

  // State 2: Waiting room (before premiere)
  if (!premiered) {
    const timerAriaLabel =
      remaining && remaining !== "zero"
        ? `Starts in ${remaining.days} days, ${remaining.hours} hours, ${remaining.minutes} minutes, ${remaining.seconds} seconds`
        : "Countdown to briefing premiere";

    return (
      <div className={`${styles.page} ${fontClass}`.trim()}>
        <main className={styles.main}>
          <section className={`${styles.card} ${styles.centeredCard}`} aria-labelledby="watch-waiting-heading">
            <p className={styles.eyebrow}>
              <span className={styles.eyebrowDot} aria-hidden="true" />
              Limited-time briefing
            </p>
            <h1 id="watch-waiting-heading" className={styles.title}>
              You&apos;re in, {initialData.firstName}.
            </h1>
            <p className={styles.cardLead}>{initialData.title}</p>

            <p className={styles.scheduleRow}>
              {initialData.dateLabel} · {timeDisplay}
            </p>

            {waitingStatus === "slow" ? (
              <div className={styles.checkingBox} role="status">
                <p className={styles.checkingNote}>
                  Still checking for the briefing. You can open it now or wait here.
                </p>
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={() => window.location.reload()}
                >
                  Open the briefing
                </button>
              </div>
            ) : waitingStatus === "checking" || remaining === "zero" ? (
              <div className={styles.checkingBox} role="status">
                <p className={styles.checkingNote}>Opening your briefing now...</p>
              </div>
            ) : (
              remaining && (
                <div
                  className={styles.countdown}
                  role="timer"
                  aria-live="off"
                  aria-label={timerAriaLabel}
                >
                  <div className={styles.countUnit}>
                    <b>{pad(remaining.days)}</b>
                    <i>days</i>
                  </div>
                  <div className={styles.countUnit}>
                    <b>{pad(remaining.hours)}</b>
                    <i>hrs</i>
                  </div>
                  <div className={styles.countUnit}>
                    <b>{pad(remaining.minutes)}</b>
                    <i>min</i>
                  </div>
                  <div className={styles.countUnit}>
                    <b>{pad(remaining.seconds)}</b>
                    <i>sec</i>
                  </div>
                </div>
              )
            )}

            <WebinarCalendarButtons
              config={{
                title: initialData.title,
                startsAtIso: initialData.startsAtIso,
                durationMinutes: initialData.durationMinutes,
                watchPath: initialData.watchPath,
              }}
              variant="dark"
            />

            <p className={styles.autoOpenNote}>
              This page opens the briefing automatically when the countdown ends.
            </p>
          </section>
        </main>
        <footer className={styles.footer}>
          <p className={styles.disclosure}>
            <em>{WEBINAR_RISK_DISCLOSURE}</em>
          </p>
        </footer>
      </div>
    );
  }

  // State 3: Premiered, but main video is not configured yet
  if (!media?.mainVideoUrl) {
    return (
      <div className={`${styles.page} ${fontClass}`.trim()}>
        <main className={styles.main}>
          <section className={`${styles.card} ${styles.centeredCard}`} aria-labelledby="watch-prep-heading">
            <p className={styles.eyebrow}>
              <span className={styles.eyebrowDot} aria-hidden="true" />
              Limited-time briefing
            </p>
            <h1 id="watch-prep-heading" ref={notReadyHeadingRef} tabIndex={-1} className={styles.title}>
              {initialData.title}
            </h1>
            <p className={styles.cardLead}>
              The briefing is being prepared. Please check back shortly.
            </p>
          </section>
        </main>
        <footer className={styles.footer}>
          <p className={styles.disclosure}>
            <em>{WEBINAR_RISK_DISCLOSURE}</em>
          </p>
        </footer>
      </div>
    );
  }

  const nearEnd =
    durationRef.current !== null &&
    resumePosition > 0 &&
    resumePosition >= durationRef.current - NEAR_END_THRESHOLD_SECONDS;
  const canResume = !alreadyFinished && !nearEnd && resumePosition > RESUME_PROMPT_THRESHOLD_SECONDS;
  const useAutoFrame = phase === "ready" || videoError;
  const activeSrc =
    phase === "intro" && media.introVideoUrl ? media.introVideoUrl : media.mainVideoUrl;

  return (
    <div className={`${styles.page} ${fontClass}`.trim()}>
      <main className={styles.main}>
        <header className={styles.header}>
          <p className={styles.eyebrow}>
            <span className={styles.eyebrowDot} aria-hidden="true" />
            Limited-time briefing
          </p>
          <h1 className={styles.title}>{initialData.title}</h1>
          <p className={styles.subtitle}>Welcome, {initialData.firstName}. Hosted by Rob Booker.</p>
        </header>

        <section aria-label="Briefing video player">
          <div className={`${styles.stageFrame} ${useAutoFrame ? styles.stageFrameAuto : ""}`.trim()}>
            <video
              ref={videoRef}
              className={useAutoFrame ? styles.videoHidden : styles.video}
              src={activeSrc}
              controls
              playsInline
              preload="metadata"
              controlsList="nodownload"
              onLoadedMetadata={handleLoadedMetadata}
              onPlay={handlePlay}
              onPause={handlePause}
              onTimeUpdate={handleTimeUpdate}
              onSeeking={handleSeeking}
              onEnded={handleEnded}
              onError={handleVideoError}
            />

            {phase === "ready" && !videoError && (
              <div className={styles.readyOverlay}>
                <p className={styles.readyLabel}>Your briefing is ready</p>
                <p className={styles.readyHeading}>{initialData.title}</p>
                <div className={styles.readyActions}>
                  {canResume ? (
                    <>
                      <button
                        ref={readyPrimaryBtnRef}
                        type="button"
                        className={styles.primaryButton}
                        onClick={() => handleStart("resume")}
                      >
                        Continue where you left off
                      </button>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => handleStart("fresh")}
                      >
                        Start from the beginning
                      </button>
                    </>
                  ) : (
                    <button
                      ref={readyPrimaryBtnRef}
                      type="button"
                      className={styles.primaryButton}
                      onClick={() => handleStart("fresh")}
                    >
                      Start the briefing
                    </button>
                  )}
                </div>
              </div>
            )}

            {videoError && (
              <div className={styles.errorOverlay} role="status">
                <p className={styles.errorText}>
                  The video did not load. Check your connection and try again.
                </p>
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={handleRetryVideo}
                >
                  Try again
                </button>
              </div>
            )}

            {needsTapToPlay && !videoError && phase !== "ready" && (
              <div className={styles.tapOverlay}>
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={handleTapToContinue}
                >
                  Tap to continue
                </button>
              </div>
            )}
          </div>

          {phase === "intro" && !videoError && (
            <div className={styles.playerBar}>
              <p className={styles.playerStatus}>Host introduction</p>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={handleSkipIntro}
              >
                Skip intro
              </button>
            </div>
          )}
        </section>

        {phase === "ended" && (
          <section className={styles.endedCard} aria-label="Briefing complete">
            <h2 ref={endedHeadingRef} tabIndex={-1} className={styles.endedHeading}>
              Thank you for watching.
            </h2>
            <p className={styles.endedText}>
              You can rewind the video above or start again from the beginning.
            </p>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => handleStart("replay")}
            >
              Watch again
            </button>
          </section>
        )}

        {showOffer && media.offerUrl && (
          <section className={styles.offerCard} aria-label="Special offer">
            <p className={styles.offerKicker}>Next step</p>
            <h2 className={styles.offerHeading}>Ready to join Rob Booker?</h2>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={offerBusy}
              onClick={() => void handleOfferClick()}
            >
              {media.offerLabel}
            </button>
          </section>
        )}
      </main>

      {showOffer && media.offerUrl && (
        <div className={styles.stickyOfferBar}>
          <button
            type="button"
            className={`${styles.primaryButton} ${styles.stickyOfferButton}`}
            disabled={offerBusy}
            onClick={() => void handleOfferClick()}
          >
            {media.offerLabel}
          </button>
        </div>
      )}

      <footer className={`${styles.footer} ${showOffer ? styles.footerWithSticky : ""}`.trim()}>
        <p className={styles.disclosure}>
          <em>{WEBINAR_RISK_DISCLOSURE}</em>
        </p>
      </footer>
    </div>
  );
}
