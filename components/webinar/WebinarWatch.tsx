"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  TIME_TBA_LABEL,
  WEBINAR_RISK_DISCLOSURE,
  safeHttpsUrl,
} from "@/lib/webinar/secondPaycheck";
import { activeCueAt, parseVtt, type VttCue } from "@/lib/webinar/vtt";
import {
  BUFFER_SHOW_DELAY_MS,
  BUFFER_STALL_TIMEOUT_MS,
  availableCaptionsForVideo,
  captionUrlForVideo,
  computeCaptionBottomPx,
  decideSeekHandling,
  decideTapToContinueAction,
  decideVideoSourceLoad,
  decideWatchdogTripAction,
  effectiveOfferTopPx,
  evaluateAutoResume,
  formatTimeRemaining,
  isFatalPlayError,
  nextExpectedPositionOnTimeUpdate,
  nextMenuIndex,
  offerAtSecondsForView,
  oppositeWatchView,
  pickDefaultCaptionLang,
  pickDefaultView,
  positionForViewSwitch,
  shouldIgnorePlayRejection,
  shouldReapplyResumeSeek,
  shouldSendClientFinalProgress,
  shouldShowTapToContinue,
  shouldTriggerPlaybackWatchdog,
  shouldWriteLocalPosition,
  type CaptionVideoTarget,
  type WatchMediaPayload,
  type WatchPageData,
  type WatchPhase,
  type WatchStateResponse,
  type WatchView,
  type WebinarCaptionChoice,
  type WebinarCaptionTrack,
} from "@/lib/webinar/watchShared";
import WebinarCalendarButtons from "./WebinarCalendarButtons";
import styles from "./WebinarWatch.module.css";

type Remaining = { days: number; hours: number; minutes: number; seconds: number } | "zero" | null;
type TrackKind = "intro" | "main";
type VideoErrorKind = "none" | "stall" | "media";

const PROGRESS_INTERVAL_MS = 30_000;
const CLOCK_TICK_MS = 1_000;
const STATE_FAST_RETRY_MS = 5_000;
const STATE_FAST_RETRY_MAX = 12;
const STATE_SLOW_RETRY_MS = 30_000;
const OFFER_CLICK_TIMEOUT_MS = 500;
const RESUME_PROMPT_THRESHOLD_SECONDS = 5;
const NEAR_END_THRESHOLD_SECONDS = 15;
const FALLBACK_OFFER_HEIGHT_PX = 132;

const BLOCKED_MEDIA_ACTIONS = [
  "pause",
  "seekbackward",
  "seekforward",
  "seekto",
  "previoustrack",
  "nexttrack",
] as const;

const AIRPLAY_DENY_ATTR = { "x-webkit-airplay": "deny" } as Record<string, string>;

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

function getValidDuration(video: HTMLVideoElement | null): number | null {
  if (!video) return null;
  return Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
}

function getErrorName(err: unknown): string | null {
  if (err instanceof Error && typeof err.name === "string") return err.name;
  if (typeof err === "object" && err !== null && "name" in err) {
    const name = (err as { name: unknown }).name;
    return typeof name === "string" ? name : null;
  }
  return null;
}

function positionStorageKey(slug: string, viewerKey: string): string {
  return `wb_watch_pos:${slug}:${viewerKey}`;
}

function finishedStorageKey(slug: string, viewerKey: string): string {
  return `wb_watch_done:${slug}:${viewerKey}`;
}

function viewStorageKey(slug: string, viewerKey: string): string {
  return `wb_watch_view:${slug}:${viewerKey}`;
}

function captionStorageKey(slug: string, viewerKey: string): string {
  return `wb_watch_captions:${slug}:${viewerKey}`;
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

function clearLocalFinished(slug: string, viewerKey: string) {
  if (!viewerKey) return;
  try {
    window.localStorage.removeItem(finishedStorageKey(slug, viewerKey));
  } catch {
    // Ignore storage errors in private browsing modes.
  }
}

function readLocalView(slug: string, viewerKey: string): WatchView | null {
  if (!viewerKey) return null;
  try {
    const raw = window.localStorage.getItem(viewStorageKey(slug, viewerKey));
    return raw === "phone" || raw === "full" ? raw : null;
  } catch {
    return null;
  }
}

function writeLocalView(slug: string, viewerKey: string, view: WatchView) {
  if (!viewerKey) return;
  try {
    window.localStorage.setItem(viewStorageKey(slug, viewerKey), view);
  } catch {
    // Ignore storage errors in private browsing modes.
  }
}

function readLocalCaption(slug: string, viewerKey: string): WebinarCaptionChoice | null {
  if (!viewerKey) return null;
  try {
    const raw = window.localStorage.getItem(captionStorageKey(slug, viewerKey));
    return raw === "off" || raw === "en" || raw === "de" || raw === "es" ? raw : null;
  } catch {
    return null;
  }
}

function writeLocalCaption(slug: string, viewerKey: string, choice: WebinarCaptionChoice) {
  if (!viewerKey) return;
  try {
    window.localStorage.setItem(captionStorageKey(slug, viewerKey), choice);
  } catch {
    // Ignore storage errors in private browsing modes.
  }
}

function detectViewportView(hasVertical: boolean): WatchView {
  if (!hasVertical || typeof window === "undefined") return "full";
  const coarsePointer =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(pointer: coarse)").matches
      : false;
  return pickDefaultView({
    width: window.innerWidth,
    height: window.innerHeight,
    coarsePointer,
    hasVertical,
  });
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

function fireViewSwitchTag(view: WatchView, googleTagId: string | null) {
  if (typeof window === "undefined") return;
  const w = window as unknown as { gtag?: (...args: unknown[]) => void };
  if (typeof w.gtag === "function") {
    w.gtag("event", "webinar_view_switch", {
      view,
      ...(googleTagId ? { send_to: googleTagId } : {}),
    });
  }
}

function fireCaptionsTag(lang: WebinarCaptionChoice, googleTagId: string | null) {
  if (typeof window === "undefined") return;
  const w = window as unknown as { gtag?: (...args: unknown[]) => void };
  if (typeof w.gtag === "function") {
    w.gtag("event", "webinar_captions", {
      lang,
      ...(googleTagId ? { send_to: googleTagId } : {}),
    });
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
  label = "Limited-time briefing",
}: {
  initialData: WatchPageData;
  fontClass?: string;
  /** The small line above the title (briefingLabel). */
  label?: string;
}) {
  const initialPremiered = initialData.access && initialData.premiered;
  const initialServerMax = initialData.access && initialData.premiered ? initialData.resumeSeconds : 0;

  const [premiered, setPremiered] = useState(initialPremiered);
  const [viewerKey, setViewerKey] = useState(initialData.access ? initialData.viewerKey : "");
  const [media, setMedia] = useState<WatchMediaPayload | null>(
    initialData.access && initialData.premiered
      ? {
          introVideoUrl: initialData.introVideoUrl,
          introVideoVerticalUrl: initialData.introVideoVerticalUrl,
          mainVideoUrl: initialData.mainVideoUrl,
          mainVideoVerticalUrl: initialData.mainVideoVerticalUrl,
          offerAtSeconds: initialData.offerAtSeconds,
          offerAtSecondsVertical: initialData.offerAtSecondsVertical,
          offerUrl: initialData.offerUrl,
          offerLabel: initialData.offerLabel,
          offerNotice: initialData.offerNotice,
          offerEndsInMs: initialData.offerEndsInMs,
          pricesAtSeconds: initialData.pricesAtSeconds,
          captions: initialData.captions,
          resumeSeconds: initialData.resumeSeconds,
        }
      : null,
  );

  const [phase, setPhase] = useState<WatchPhase>("ready");
  const [selectedView, setSelectedView] = useState<WatchView>("full");
  const [captionChoice, setCaptionChoice] = useState<WebinarCaptionChoice>("off");
  const [captionMenuOpen, setCaptionMenuOpen] = useState(false);
  const [captionError, setCaptionError] = useState<string | null>(null);
  const [activeCueText, setActiveCueText] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [videoDuration, setVideoDuration] = useState<number | null>(null);
  const [progressPercent, setProgressPercent] = useState(0);
  const [timeLeftText, setTimeLeftText] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number | null>(null);
  const [waitingStatus, setWaitingStatus] = useState<"countdown" | "checking" | "slow">("countdown");

  // The wide and vertical recordings do not line up to the exact second, so we intentionally
  // keep one shared resume position and one shared furthest point (in seconds) across both views.
  const [resumePosition, setResumePosition] = useState(initialServerMax);
  const [alreadyFinished, setAlreadyFinished] = useState(false);
  const [needsTapToPlay, setNeedsTapToPlay] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [videoErrorKind, setVideoErrorKind] = useState<VideoErrorKind>("none");
  const videoError = videoErrorKind !== "none";
  const [offerVisible, setOfferVisible] = useState(
    Boolean(
      initialData.access &&
        initialData.premiered &&
        initialData.offerUrl &&
        initialData.offerAtSeconds !== null &&
        initialData.resumeSeconds >= initialData.offerAtSeconds,
    ),
  );
  const [bothOffersMade, setBothOffersMade] = useState(false);
  const [offerBusy, setOfferBusy] = useState(false);
  const [offerHeightPx, setOfferHeightPx] = useState(0);
  const [frameHeightPx, setFrameHeightPx] = useState(0);
  const [captionBottomPx, setCaptionBottomPx] = useState<number | null>(null);

  const phaseRef = useRef<WatchPhase>("ready");
  const videoErrorKindRef = useRef<VideoErrorKind>("none");
  const mutedRef = useRef(false);
  const alreadyFinishedRef = useRef(false);
  const hydratedSessionRef = useRef<string | null>(null);
  const currentSrcRef = useRef<string | null>(null);
  const clockOffsetRef = useRef(0);
  const serverMaxRef = useRef(initialServerMax);
  const watchedInSessionRef = useRef(0);
  const furthestRef = useRef(initialServerMax);
  const expectedPositionRef = useRef(initialServerMax);
  const deliberateSeekRef = useRef(false);
  const seekingSinceLastTimeUpdateRef = useRef(false);
  const autoResumePendingRef = useRef(false);
  const lastAutoResumeAtRef = useRef<number | null>(null);
  const lastFinalProgressSentAtRef = useRef<number | null>(null);
  const lastLocalSaveAtRef = useRef<number | null>(null);
  const lastAdvancingTimeRef = useRef<number | null>(null);
  const lastPlaybackTimeRef = useRef<number | null>(null);
  const currentMainTimeRef = useRef(initialServerMax);
  const activeTrackRef = useRef<TrackKind>("main");
  const [introPhoneCut, setIntroPhoneCut] = useState(false);
  const selectedViewRef = useRef<WatchView>("full");
  const viewDecidedRef = useRef(false);
  const captionInitializedRef = useRef(false);
  const activeCuesRef = useRef<VttCue[]>([]);
  const vttCacheRef = useRef<Map<string, VttCue[]>>(new Map());
  const pendingSeekRef = useRef<number | null>(null);
  const verifyResumeTargetRef = useRef<number | null>(null);
  const retryPositionRef = useRef(0);
  const bufferShowTimerRef = useRef<number | null>(null);
  const bufferTimerRef = useRef<number | null>(null);
  const watchdogLastTimeRef = useRef<number | null>(null);
  const watchdogLastAdvanceAtRef = useRef<number | null>(null);
  const watchdogTrippedRef = useRef(false);
  const watchdogConsecutiveTripsRef = useRef(0);
  const watchdogAutoReloadCountRef = useRef(0);
  const startMainFromIntroRef = useRef<() => void>(() => {});
  const reloadCurrentTrackRef = useRef<() => void>(() => {});
  const playingRef = useRef(false);
  const joinFiredRef = useRef(false);
  const offerViewFiredRef = useRef(false);
  const prevPremieredRef = useRef(initialPremiered);
  const prevPhaseRef = useRef<WatchPhase>("ready");
  const prevTapOverlayRef = useRef(false);
  const prevErrorOverlayRef = useRef(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageFrameRef = useRef<HTMLDivElement | null>(null);
  const offerDrawerRef = useRef<HTMLElement | null>(null);
  const captionMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const captionTriggerRef = useRef<HTMLButtonElement | null>(null);
  const captionMenuItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const captionMenuFocusTargetRef = useRef<"active" | "first" | "last">("active");
  const readyPrimaryBtnRef = useRef<HTMLButtonElement | null>(null);
  const tapContinueBtnRef = useRef<HTMLButtonElement | null>(null);
  const retryVideoBtnRef = useRef<HTMLButtonElement | null>(null);
  const notReadyHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const endedHeadingRef = useRef<HTMLHeadingElement | null>(null);

  const access = initialData.access;
  const slug = access ? initialData.slug : "";
  const googleTagId = access ? initialData.googleTagId : null;
  const startsAtIso = access ? initialData.startsAtIso : null;
  const serverNowIso = access ? initialData.serverNowIso : null;
  const hasVertical = Boolean(media?.mainVideoVerticalUrl);

  const setPhaseSync = useCallback((next: WatchPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const setVideoErrorKindSync = useCallback((next: VideoErrorKind) => {
    videoErrorKindRef.current = next;
    setVideoErrorKind(next);
  }, []);

  const mainUrlForView = useCallback(
    (view: WatchView): string | null => {
      if (!media) return null;
      if (view === "phone" && media.mainVideoVerticalUrl) {
        return media.mainVideoVerticalUrl;
      }
      return media.mainVideoUrl;
    },
    [media],
  );

  const currentVideoTarget: CaptionVideoTarget =
    phase === "intro"
      ? "intro"
      : hasVertical && selectedView === "phone"
        ? "mainVertical"
        : "main";

  const clearBuffering = useCallback(() => {
    if (bufferShowTimerRef.current !== null) {
      window.clearTimeout(bufferShowTimerRef.current);
      bufferShowTimerRef.current = null;
    }
    if (bufferTimerRef.current !== null) {
      window.clearTimeout(bufferTimerRef.current);
      bufferTimerRef.current = null;
    }
    setIsBuffering(false);
  }, []);

  const saveLocalPosition = useCallback(
    (seconds: number, force = false) => {
      const now = Date.now();
      if (!shouldWriteLocalPosition(now, lastLocalSaveAtRef.current, force)) return;
      lastLocalSaveAtRef.current = now;
      writeLocalPosition(slug, viewerKey, seconds);
    },
    [slug, viewerKey],
  );

  const sendThrottledFinalProgress = useCallback((position: number, useBeacon: boolean) => {
    if (position <= 0) return;
    const now = Date.now();
    if (!shouldSendClientFinalProgress(now, lastFinalProgressSentAtRef.current)) return;
    lastFinalProgressSentAtRef.current = now;
    sendProgressRequest(position, { final: true, useBeacon });
  }, []);

  const syncPlaybackOverlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) {
      setNeedsTapToPlay(false);
      return;
    }
    const showTap = shouldShowTapToContinue({
      phase: phaseRef.current,
      paused: video.paused,
      ended: video.ended,
      hasError: videoErrorKindRef.current !== "none",
      watchdogTriggered: watchdogTrippedRef.current,
    });
    if (showTap) {
      setCaptionMenuOpen(false);
    }
    setNeedsTapToPlay(showTap);
  }, []);

  const enterVideoErrorState = useCallback(
    (video: HTMLVideoElement | null, kind: "stall" | "media") => {
      // A broken or stalled intro must never block the briefing: skip straight to main.
      if (phaseRef.current === "intro") {
        clearBuffering();
        watchdogTrippedRef.current = false;
        watchdogConsecutiveTripsRef.current = 0;
        startMainFromIntroRef.current();
        return;
      }

      playingRef.current = false;
      lastPlaybackTimeRef.current = null;
      watchdogTrippedRef.current = false;
      clearBuffering();
      setCaptionMenuOpen(false);
      setActiveCueText(null);
      setNeedsTapToPlay(false);

      if (activeTrackRef.current === "main") {
        const pos = positionForViewSwitch({
          currentTime: video?.currentTime ?? 0,
          readyState: video?.readyState ?? 0,
          pendingSeek: pendingSeekRef.current,
          trackedTime: currentMainTimeRef.current,
          verifyResumeTarget: verifyResumeTargetRef.current,
        });
        retryPositionRef.current = pos;
      } else {
        retryPositionRef.current = 0;
      }
      verifyResumeTargetRef.current = null;

      if (phaseRef.current !== "ended") {
        setVideoErrorKindSync(kind);
      }
    },
    [clearBuffering, setVideoErrorKindSync],
  );

  const armStallTimeout = useCallback(() => {
    const video = videoRef.current;
    if (
      !video ||
      video.paused ||
      video.ended ||
      videoErrorKindRef.current !== "none" ||
      (phaseRef.current !== "intro" && phaseRef.current !== "main")
    ) {
      return;
    }
    if (bufferTimerRef.current === null) {
      bufferTimerRef.current = window.setTimeout(() => {
        bufferTimerRef.current = null;
        const currentVideo = videoRef.current;
        if (
          !currentVideo ||
          currentVideo.paused ||
          currentVideo.ended ||
          videoErrorKindRef.current !== "none" ||
          (phaseRef.current !== "intro" && phaseRef.current !== "main")
        ) {
          setIsBuffering(false);
          return;
        }
        enterVideoErrorState(currentVideo, "stall");
      }, BUFFER_STALL_TIMEOUT_MS);
    }
  }, [enterVideoErrorState]);

  const startWaitingIndicator = useCallback(() => {
    const video = videoRef.current;
    if (
      !video ||
      video.paused ||
      video.ended ||
      videoErrorKindRef.current !== "none" ||
      (phaseRef.current !== "intro" && phaseRef.current !== "main")
    ) {
      return;
    }
    if (bufferShowTimerRef.current === null) {
      bufferShowTimerRef.current = window.setTimeout(() => {
        bufferShowTimerRef.current = null;
        const currentVideo = videoRef.current;
        if (
          !currentVideo ||
          currentVideo.paused ||
          currentVideo.ended ||
          videoErrorKindRef.current !== "none" ||
          (phaseRef.current !== "intro" && phaseRef.current !== "main")
        ) {
          return;
        }
        setIsBuffering(true);
      }, BUFFER_SHOW_DELAY_MS);
    }
    armStallTimeout();
  }, [armStallTimeout]);

  const syncProgressDisplay = useCallback(() => {
    const video = videoRef.current;
    const duration = getValidDuration(video);
    if (!video || !duration || activeTrackRef.current !== "main") return;
    const current = Math.max(0, Math.min(duration, video.currentTime || 0));
    setProgressPercent((current / duration) * 100);
    setTimeLeftText(formatTimeRemaining(duration - current));
  }, []);

  const performDeliberateSeek = useCallback((video: HTMLVideoElement, seconds: number) => {
    const duration = getValidDuration(video);
    const clamped =
      duration !== null
        ? Math.min(Math.max(0, seconds), Math.max(0, duration - 0.5))
        : Math.max(0, seconds);
    expectedPositionRef.current = clamped;
    deliberateSeekRef.current = true;
    video.currentTime = clamped;
  }, []);

  const attemptPlay = useCallback(
    (video: HTMLVideoElement) => {
      const srcAtCall = currentSrcRef.current;
      const playPromise = video.play();
      if (playPromise && typeof playPromise.then === "function") {
        playPromise
          .then(() => {
            if (shouldIgnorePlayRejection(srcAtCall, currentSrcRef.current)) return;
            syncPlaybackOverlay();
          })
          .catch((err: unknown) => {
            // Ignore stale rejections if the active source changed before this promise settled.
            if (shouldIgnorePlayRejection(srcAtCall, currentSrcRef.current)) return;
            if (
              isFatalPlayError({
                hasVideoError: Boolean(video.error),
                rejectionName: getErrorName(err),
              })
            ) {
              enterVideoErrorState(video, "media");
              return;
            }
            syncPlaybackOverlay();
          });
      } else {
        syncPlaybackOverlay();
      }
    },
    [syncPlaybackOverlay, enterVideoErrorState],
  );

  /**
   * Single media loader for every playback transition (mount preload, Start, Continue, intro end,
   * Skip intro, view switch, Watch again, Try again). React never sets `<video src>` directly,
   * and setting `src` vs calling `load()` are mutually exclusive so the load algorithm runs once.
   */
  const loadSource = useCallback(
    (
      url: string,
      options: {
        seekTo?: number | null;
        autoplay?: boolean;
        forceReload?: boolean;
        verifyResume?: boolean;
      } = {},
    ) => {
      const video = videoRef.current;
      if (!video || !url) return;

      const seekTo = options.seekTo ?? null;
      const autoplay = Boolean(options.autoplay);
      const decision = decideVideoSourceLoad({
        currentSrc: currentSrcRef.current,
        nextSrc: url,
        seekTo,
        readyState: video.readyState,
        hasError: Boolean(video.error) || videoErrorKindRef.current !== "none",
        forceReload: options.forceReload,
      });

      clearBuffering();
      setVideoErrorKindSync("none");
      watchdogTrippedRef.current = false;
      watchdogLastTimeRef.current = null;
      watchdogLastAdvanceAtRef.current = autoplay ? Date.now() : null;
      verifyResumeTargetRef.current =
        options.verifyResume && seekTo !== null && seekTo > 0 ? seekTo : null;

      if (decision.shouldSetSrc) {
        currentSrcRef.current = url;
        pendingSeekRef.current = decision.nextPendingSeek;
        deliberateSeekRef.current = false;
        seekingSinceLastTimeUpdateRef.current = false;
        lastAdvancingTimeRef.current = null;
        video.src = url;
      } else if (decision.shouldCallLoad) {
        pendingSeekRef.current = decision.nextPendingSeek;
        deliberateSeekRef.current = false;
        seekingSinceLastTimeUpdateRef.current = false;
        lastAdvancingTimeRef.current = null;
        video.load();
      } else {
        pendingSeekRef.current = decision.nextPendingSeek;
        if (decision.immediateSeek !== null) {
          const currentPos = Number.isFinite(video.currentTime) ? video.currentTime : 0;
          if (Math.abs(currentPos - decision.immediateSeek) > 0.05) {
            performDeliberateSeek(video, decision.immediateSeek);
          }
        }
      }

      if (autoplay) {
        attemptPlay(video);
      } else {
        syncPlaybackOverlay();
      }
    },
    [clearBuffering, setVideoErrorKindSync, performDeliberateSeek, attemptPlay, syncPlaybackOverlay],
  );

  const syncMetadataFromVideo = useCallback(
    (video: HTMLVideoElement) => {
      video.muted = mutedRef.current;
      if (video.playbackRate !== 1) video.playbackRate = 1;

      const isMainTrack = activeTrackRef.current === "main";
      const duration = getValidDuration(video);
      if (isMainTrack && duration !== null) {
        setVideoDuration(duration);
        // Cap any stored resume position to the video duration once known.
        setResumePosition((prev) => {
          const capped = Math.min(prev, Math.floor(duration));
          if (capped !== prev) saveLocalPosition(capped, true);
          return capped;
        });

        // If still in ready state and saved position is within 15s of the end, show ended state.
        if (
          phaseRef.current === "ready" &&
          (alreadyFinishedRef.current ||
            (currentMainTimeRef.current > 0 &&
              currentMainTimeRef.current >= duration - NEAR_END_THRESHOLD_SECONDS))
        ) {
          alreadyFinishedRef.current = true;
          setAlreadyFinished(true);
          setPhaseSync("ended");
          return;
        }
      }

      // Apply pending seek once per start, view switch, or retry, never on mid-session reloads.
      if (pendingSeekRef.current !== null) {
        const target = pendingSeekRef.current;
        pendingSeekRef.current = null;
        performDeliberateSeek(video, target);
      }

      if (isMainTrack) {
        syncProgressDisplay();
      }
    },
    [saveLocalPosition, setPhaseSync, performDeliberateSeek, syncProgressDisplay],
  );

  // Clear buffering timers on unmount.
  useEffect(() => {
    return () => {
      if (bufferShowTimerRef.current !== null) {
        window.clearTimeout(bufferShowTimerRef.current);
        bufferShowTimerRef.current = null;
      }
      if (bufferTimerRef.current !== null) {
        window.clearTimeout(bufferTimerRef.current);
        bufferTimerRef.current = null;
      }
    };
  }, []);

  // Hydrate localStorage resume position, saved view preference, default caption language,
  // check any pre-hydration media error/metadata, and preload the initial source without autoplay.
  useEffect(() => {
    if (!access || !premiered || !media || !viewerKey) return;
    const sessionKey = `${slug}:${viewerKey}:${media.mainVideoUrl ?? ""}`;
    if (hydratedSessionRef.current === sessionKey) return;
    hydratedSessionRef.current = sessionKey;

    serverMaxRef.current = media.resumeSeconds;
    furthestRef.current = Math.max(furthestRef.current, media.resumeSeconds);

    const video = videoRef.current;
    const knownDuration = getValidDuration(video);
    const localPos = readLocalPosition(slug, viewerKey);
    const localDone = readLocalFinished(slug, viewerKey);
    const combinedResume = Math.max(media.resumeSeconds, localPos);
    const cappedResume =
      knownDuration !== null ? Math.min(combinedResume, Math.floor(knownDuration)) : combinedResume;

    setResumePosition(cappedResume);
    currentMainTimeRef.current = cappedResume;
    expectedPositionRef.current = cappedResume;

    let initialView: WatchView = "full";
    if (media.mainVideoVerticalUrl) {
      const savedView = readLocalView(slug, viewerKey);
      if (savedView) {
        initialView = savedView;
        viewDecidedRef.current = true;
      } else {
        // Show the guessed default on the ready screen switch; final default is locked on Start.
        initialView = detectViewportView(true);
      }
    }
    selectedViewRef.current = initialView;
    setSelectedView(initialView);

    if (!captionInitializedRef.current && media.captions.length > 0) {
      captionInitializedRef.current = true;
      const availableLangs = media.captions.map((track) => track.lang);
      const browserLanguage = typeof navigator !== "undefined" ? navigator.language : null;
      const picked = pickDefaultCaptionLang({
        storedChoice: readLocalCaption(slug, viewerKey),
        browserLanguage,
        availableLangs,
      });
      setCaptionChoice(picked);
    }

    const threshold = offerAtSecondsForView(
      initialView,
      media.offerAtSeconds,
      media.offerAtSecondsVertical,
    );
    if (media.offerUrl && threshold !== null && media.resumeSeconds >= threshold) {
      setOfferVisible(true);
    }

    if (localDone) {
      alreadyFinishedRef.current = true;
      setAlreadyFinished(true);
      setPhaseSync("ended");
      return;
    }

    if (video?.error) {
      enterVideoErrorState(video, "media");
      return;
    }

    if (video && video.readyState >= 1) {
      syncMetadataFromVideo(video);
    }

    if (phaseRef.current === "ready" && currentSrcRef.current === null && media.mainVideoUrl) {
      const preloadUrl = mainUrlForView(initialView) ?? media.mainVideoUrl;
      loadSource(preloadUrl, { seekTo: null, autoplay: false });
    }
  }, [
    access,
    premiered,
    media,
    slug,
    viewerKey,
    setPhaseSync,
    enterVideoErrorState,
    syncMetadataFromVideo,
    mainUrlForView,
    loadSource,
  ]);

  // Load and parse the WebVTT file for the active video and chosen caption language.
  // Clears active cues immediately before any fetch and keeps captionChoice intact on fetch failure
  // so an intro caption failure never turns off captions for the main video.
  useEffect(() => {
    activeCuesRef.current = [];
    setActiveCueText(null);
    setCaptionError(null);

    if (
      !access ||
      !premiered ||
      !media ||
      (phase !== "intro" && phase !== "main") ||
      captionChoice === "off"
    ) {
      return;
    }

    const track = media.captions.find((item) => item.lang === captionChoice);
    const rawUrl = track ? captionUrlForVideo(track, currentVideoTarget) : null;
    const url = safeHttpsUrl(rawUrl);
    if (!url) {
      return;
    }

    const cached = vttCacheRef.current.get(url);
    if (cached) {
      activeCuesRef.current = cached;
      const current = videoRef.current?.currentTime ?? 0;
      const cue = activeCueAt(cached, current);
      setActiveCueText(cue ? cue.text : null);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    const loadCaptions = async () => {
      try {
        const res = await fetch(url, { credentials: "omit", signal: controller.signal });
        if (!res.ok) throw new Error("caption_fetch_failed");
        const text = await res.text();
        if (cancelled) return;
        const parsed = parseVtt(text);
        vttCacheRef.current.set(url, parsed);
        activeCuesRef.current = parsed;
        setCaptionError(null);
        const current = videoRef.current?.currentTime ?? 0;
        const cue = activeCueAt(parsed, current);
        setActiveCueText(cue ? cue.text : null);
      } catch (err) {
        if (cancelled || getErrorName(err) === "AbortError") return;
        activeCuesRef.current = [];
        setActiveCueText(null);
        setCaptionError("Captions could not be loaded.");
      }
    };

    void loadCaptions();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [access, premiered, media, phase, captionChoice, currentVideoTarget]);

  // Reset offer button busy state on pageshow (handles browser Back button / bfcache).
  useEffect(() => {
    const handlePageShow = () => setOfferBusy(false);
    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, []);

  // Close captions menu on outside tap/click or Escape key.
  useEffect(() => {
    if (!captionMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        captionMenuWrapRef.current &&
        !captionMenuWrapRef.current.contains(event.target as Node)
      ) {
        setCaptionMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setCaptionMenuOpen(false);
        captionTriggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [captionMenuOpen]);

  // Focus the appropriate item when the captions menu opens.
  useEffect(() => {
    if (!captionMenuOpen) return;
    const items = captionMenuItemRefs.current.filter(
      (el): el is HTMLButtonElement => el !== null,
    );
    if (items.length === 0) return;
    if (captionMenuFocusTargetRef.current === "last") {
      items[items.length - 1]?.focus({ preventScroll: true });
      return;
    }
    if (captionMenuFocusTargetRef.current === "first") {
      items[0]?.focus({ preventScroll: true });
      return;
    }
    const activeIndex = items.findIndex((el) => el.getAttribute("aria-checked") === "true");
    (items[activeIndex >= 0 ? activeIndex : 0] ?? items[0])?.focus({ preventScroll: true });
  }, [captionMenuOpen]);

  // Close the captions menu whenever playback state is covered or leaves playback.
  useEffect(() => {
    if (videoError || needsTapToPlay || (phase !== "intro" && phase !== "main")) {
      setCaptionMenuOpen(false);
    }
  }, [videoError, needsTapToPlay, phase]);

  // Move keyboard focus when transitioning waiting -> ready/not-ready, or playing -> ended.
  useEffect(() => {
    if (!prevPremieredRef.current && premiered) {
      if (media?.mainVideoUrl) {
        readyPrimaryBtnRef.current?.focus({ preventScroll: true });
      } else {
        notReadyHeadingRef.current?.focus({ preventScroll: true });
      }
    }
    prevPremieredRef.current = premiered;
  }, [premiered, media]);

  useEffect(() => {
    const prev = prevPhaseRef.current;
    if ((prev === "main" || prev === "intro") && phase === "ended") {
      endedHeadingRef.current?.focus({ preventScroll: true });
    }
    prevPhaseRef.current = phase;
  }, [phase]);

  // Move focus to the Tap to continue or Try again button when either overlay appears.
  useEffect(() => {
    const tapActive = needsTapToPlay && !videoError && (phase === "intro" || phase === "main");
    if (videoError && !prevErrorOverlayRef.current) {
      retryVideoBtnRef.current?.focus({ preventScroll: true });
    } else if (tapActive && !prevTapOverlayRef.current) {
      tapContinueBtnRef.current?.focus({ preventScroll: true });
    }
    prevErrorOverlayRef.current = videoError;
    prevTapOverlayRef.current = tapActive;
  }, [videoError, needsTapToPlay, phase]);

  // Fire offer view tag event once when offer first becomes visible.
  useEffect(() => {
    if (!offerVisible || offerViewFiredRef.current) return;
    offerViewFiredRef.current = true;
    fireTagEvent("view_item", "track", "ViewContent", googleTagId);
  }, [offerVisible, googleTagId]);

  // Disable hardware / OS media key pause and seeking while the briefing is playing.
  useEffect(() => {
    if (!access || !premiered || (phase !== "intro" && phase !== "main")) return;
    if (typeof navigator === "undefined" || !("mediaSession" in navigator) || !navigator.mediaSession) {
      return;
    }
    const ms = navigator.mediaSession;
    for (const action of BLOCKED_MEDIA_ACTIONS) {
      try {
        ms.setActionHandler(action, () => {});
      } catch {
        // Ignore unsupported actions in older browsers.
      }
    }
    return () => {
      for (const action of BLOCKED_MEDIA_ACTIONS) {
        try {
          ms.setActionHandler(action, null);
        } catch {
          // Ignore unsupported actions in older browsers.
        }
      }
    };
  }, [access, premiered, phase]);

  // Re-evaluate "Tap to continue" whenever the page visibility changes and reset watchdog clock.
  useEffect(() => {
    if (!access || !premiered || (phase !== "intro" && phase !== "main")) return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        watchdogLastAdvanceAtRef.current = Date.now();
        watchdogLastTimeRef.current = videoRef.current?.currentTime ?? null;
      } else {
        watchdogLastAdvanceAtRef.current = null;
      }
      syncPlaybackOverlay();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [access, premiered, phase, syncPlaybackOverlay]);

  // Update the thin progress line / "mm:ss left" once a second during main playback,
  // and run the 8-second playback watchdog during both intro and main phases.
  useEffect(() => {
    if (!access || !premiered || (phase !== "intro" && phase !== "main")) return;
    if (phase === "main") {
      syncProgressDisplay();
    }
    const tick = () => {
      if (phaseRef.current === "main") {
        syncProgressDisplay();
      }
      const video = videoRef.current;
      if (!video) return;
      const pageVisible = typeof document === "undefined" || document.visibilityState === "visible";
      const hasError = videoErrorKindRef.current !== "none";
      if (video.paused || video.ended || !pageVisible || hasError) {
        watchdogLastAdvanceAtRef.current = null;
        return;
      }
      const now = Date.now();
      const current = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const hasAdvanced =
        watchdogLastTimeRef.current !== null &&
        Math.abs(current - watchdogLastTimeRef.current) > 0.05;
      if (
        watchdogLastAdvanceAtRef.current === null ||
        watchdogLastTimeRef.current === null ||
        hasAdvanced
      ) {
        watchdogLastTimeRef.current = current;
        watchdogLastAdvanceAtRef.current = now;
        if (hasAdvanced) {
          watchdogConsecutiveTripsRef.current = 0;
          if (watchdogTrippedRef.current) {
            watchdogTrippedRef.current = false;
            syncPlaybackOverlay();
          }
        }
        return;
      }
      if (
        shouldTriggerPlaybackWatchdog({
          phase: phaseRef.current,
          paused: video.paused,
          ended: video.ended,
          pageVisible,
          hasError,
          nowMs: now,
          lastProgressAtMs: watchdogLastAdvanceAtRef.current,
        })
      ) {
        watchdogConsecutiveTripsRef.current += 1;
        watchdogLastAdvanceAtRef.current = now;
        const tripAction = decideWatchdogTripAction({
          consecutiveTrips: watchdogConsecutiveTripsRef.current,
          readyState: video.readyState,
          autoReloadCount: watchdogAutoReloadCountRef.current,
        });
        if (tripAction === "stall_error") {
          watchdogConsecutiveTripsRef.current = 0;
          watchdogTrippedRef.current = false;
          enterVideoErrorState(video, "stall");
        } else if (tripAction === "reload") {
          watchdogConsecutiveTripsRef.current = 0;
          if (phaseRef.current !== "intro" && activeTrackRef.current !== "intro") {
            watchdogAutoReloadCountRef.current += 1;
          }
          reloadCurrentTrackRef.current();
        } else {
          watchdogTrippedRef.current = true;
          // Make sure the 15-second stall timer is running so a "Try again" card always follows.
          armStallTimeout();
          syncPlaybackOverlay();
        }
      }
    };
    const id = window.setInterval(tick, CLOCK_TICK_MS);
    return () => window.clearInterval(id);
  }, [access, premiered, phase, syncProgressDisplay, syncPlaybackOverlay, enterVideoErrorState, armStallTimeout]);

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
            introVideoVerticalUrl: body.introVideoVerticalUrl ?? null,
            mainVideoUrl: body.mainVideoUrl,
            mainVideoVerticalUrl: body.mainVideoVerticalUrl,
            offerAtSeconds: body.offerAtSeconds,
            offerAtSecondsVertical: body.offerAtSecondsVertical,
            offerUrl: body.offerUrl,
            offerLabel: body.offerLabel,
            offerNotice: body.offerNotice ?? null,
            offerEndsInMs: body.offerEndsInMs ?? null,
            pricesAtSeconds: body.pricesAtSeconds ?? null,
            captions: Array.isArray(body.captions) ? body.captions : [],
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

  // Report progress every 30s while playing main video, and save on pagehide.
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
          saveLocalPosition(currentMainTimeRef.current, true);
        }
        if (savePos > 0) {
          sendThrottledFinalProgress(savePos, true);
        }
      }
    };
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [access, premiered, phase, saveLocalPosition, sendThrottledFinalProgress]);

  const currentOfferAt = media
    ? offerAtSecondsForView(selectedView, media.offerAtSeconds, media.offerAtSecondsVertical)
    : null;
  const showOffer = Boolean(
    premiered &&
      media?.offerUrl &&
      (offerVisible || (currentOfferAt !== null && phase === "ended")),
  );
  const pricesAt = media?.pricesAtSeconds ?? null;
  // Only the box with a notice waits for the prices; without one, the box and its button come together.
  const pricesShown = !media?.offerNotice || pricesAt === null || bothOffersMade || resumePosition >= pricesAt || phase === "ended";
  const offerHeading = (!pricesShown && media?.offerNotice?.title) || "Ready to join the Booker Stock Club?";
  const useAutoFrame = phase === "ready" || phase === "ended" || videoError;
  // The intro uses the portrait frame only when its phone cut is the one loaded (introPhoneCut).
  const usePhoneFrame =
    !useAutoFrame &&
    ((hasVertical && selectedView === "phone" && phase === "main") || (phase === "intro" && introPhoneCut));

  // Measure real offer drawer height (for page bottom padding) and real overlap between the
  // video frame and offer drawer (for caption lift), throttled with requestAnimationFrame.
  // Uses effectiveOfferTopPx (viewport height minus box height) immediately so captions lift
  // even while the slide-up transform animation is still running, and re-measures on
  // animationend, transitionend, resize, orientationchange, and scroll.
  useEffect(() => {
    if (typeof window === "undefined") return;
    let rafId: number | null = null;

    const measure = () => {
      rafId = null;
      const offerEl = showOffer ? offerDrawerRef.current : null;
      const offerRect = offerEl ? offerEl.getBoundingClientRect() : null;
      const nextOfferHeight = offerRect ? Math.ceil(offerRect.height) : 0;
      setOfferHeightPx((prev) => (prev === nextOfferHeight ? prev : nextOfferHeight));

      const frameEl = stageFrameRef.current;
      if (!frameEl) {
        setFrameHeightPx(0);
        setCaptionBottomPx(null);
        return;
      }
      const frameRect = frameEl.getBoundingClientRect();
      const nextFrameHeight = Math.floor(frameRect.height);
      setFrameHeightPx((prev) => (prev === nextFrameHeight ? prev : nextFrameHeight));
      const offerTop = offerRect
        ? effectiveOfferTopPx({
            rectTop: offerRect.top,
            rectHeight: offerRect.height,
            viewportHeight: window.innerHeight,
          })
        : null;
      const nextBottom = computeCaptionBottomPx({
        frameBottom: frameRect.bottom,
        frameHeight: frameRect.height,
        offerTop,
        isPhoneFrame: usePhoneFrame,
      });
      setCaptionBottomPx((prev) => (prev === nextBottom ? prev : nextBottom));
    };

    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(measure);
    };

    measure();
    window.addEventListener("resize", scheduleMeasure);
    window.addEventListener("orientationchange", scheduleMeasure);
    window.addEventListener("scroll", scheduleMeasure, { passive: true });

    const offerEl = showOffer ? offerDrawerRef.current : null;
    const frameEl = stageFrameRef.current;
    if (offerEl) {
      offerEl.addEventListener("animationend", scheduleMeasure);
      offerEl.addEventListener("transitionend", scheduleMeasure);
    }

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && (offerEl || frameEl)) {
      observer = new ResizeObserver(scheduleMeasure);
      if (offerEl) observer.observe(offerEl);
      if (frameEl) observer.observe(frameEl);
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", scheduleMeasure);
      window.removeEventListener("orientationchange", scheduleMeasure);
      window.removeEventListener("scroll", scheduleMeasure);
      if (offerEl) {
        offerEl.removeEventListener("animationend", scheduleMeasure);
        offerEl.removeEventListener("transitionend", scheduleMeasure);
      }
      if (observer) observer.disconnect();
    };
  }, [showOffer, usePhoneFrame, phase, selectedView, videoError]);

  const startTrack = useCallback(
    (track: TrackKind, seekSeconds: number | null, viewOverride?: WatchView, verifyResume = false) => {
      const video = videoRef.current;
      if (!video || !media?.mainVideoUrl) return;
      const view = viewOverride ?? selectedViewRef.current;
      const targetUrl =
        track === "intro" && media.introVideoUrl
          ? (view === "phone" && media.introVideoVerticalUrl) || media.introVideoUrl
          : mainUrlForView(view) ?? media.mainVideoUrl;

      const initialPos = seekSeconds !== null && seekSeconds > 0 ? seekSeconds : 0;
      if (track === "intro") setIntroPhoneCut(Boolean(media.introVideoVerticalUrl) && targetUrl === media.introVideoVerticalUrl);
      activeTrackRef.current = track;
      expectedPositionRef.current = initialPos;
      lastPlaybackTimeRef.current = null;
      lastAdvancingTimeRef.current = null;
      autoResumePendingRef.current = false;
      watchdogConsecutiveTripsRef.current = 0;
      setActiveCueText(null);
      setPhaseSync(track);

      const duration = getValidDuration(video);
      if (track === "main" && duration !== null) {
        setProgressPercent((initialPos / duration) * 100);
        setTimeLeftText(formatTimeRemaining(duration - initialPos));
      }

      loadSource(targetUrl, {
        seekTo: seekSeconds,
        autoplay: true,
        verifyResume,
      });
    },
    [media, mainUrlForView, setPhaseSync, loadSource],
  );

  startMainFromIntroRef.current = () => {
    currentMainTimeRef.current = 0;
    startTrack("main", 0);
  };

  reloadCurrentTrackRef.current = () => {
    // A frozen intro must never restart the intro or block the briefing: go straight to main.
    if (phaseRef.current === "intro" || activeTrackRef.current === "intro") {
      startMainFromIntroRef.current();
      return;
    }
    const video = videoRef.current;
    if (!video || !media?.mainVideoUrl) return;
    const targetUrl = mainUrlForView(selectedViewRef.current) ?? media.mainVideoUrl;
    const currentPos = positionForViewSwitch({
      currentTime: video.currentTime,
      readyState: video.readyState,
      pendingSeek: pendingSeekRef.current,
      trackedTime: currentMainTimeRef.current,
      verifyResumeTarget: verifyResumeTargetRef.current,
    });
    expectedPositionRef.current = currentPos;
    loadSource(targetUrl, {
      seekTo: currentPos,
      autoplay: true,
      forceReload: true,
      verifyResume: currentPos > 0,
    });
  };

  const handleStart = useCallback(
    (mode: "fresh" | "resume" | "replay") => {
      if (!media?.mainVideoUrl) return;
      if (!joinFiredRef.current) {
        joinFiredRef.current = true;
        fireTagEvent("join_webinar", "trackCustom", "WebinarJoined", googleTagId);
      }

      // Decide the default view BEFORE loading so it never loads twice.
      let view = selectedViewRef.current;
      if (!viewDecidedRef.current) {
        view = detectViewportView(hasVertical);
        viewDecidedRef.current = true;
        selectedViewRef.current = view;
        setSelectedView(view);
      }

      const threshold = offerAtSecondsForView(
        view,
        media.offerAtSeconds,
        media.offerAtSecondsVertical,
      );
      if (!offerVisible && media.offerUrl && threshold !== null && furthestRef.current >= threshold) {
        setOfferVisible(true);
      }

      if (mode === "resume") {
        const target = Math.max(furthestRef.current, resumePosition);
        currentMainTimeRef.current = target;
        startTrack("main", target, view, target > 0);
        stageFrameRef.current?.focus({ preventScroll: true });
        return;
      }

      if (mode === "replay" || alreadyFinishedRef.current) {
        // Watch again starts main at 0 without replaying the intro, with the same no-controls rules.
        clearLocalFinished(slug, viewerKey);
        alreadyFinishedRef.current = false;
        setAlreadyFinished(false);
        currentMainTimeRef.current = 0;
        expectedPositionRef.current = 0;
        saveLocalPosition(0, true);
        // They have seen the whole video, so the prices and the button stay up while they watch again.
        setBothOffersMade(true);
        setResumePosition(0);
        setProgressPercent(0);
        setTimeLeftText(null);
        startTrack("main", 0, view, false);
        stageFrameRef.current?.focus({ preventScroll: true });
        return;
      }

      currentMainTimeRef.current = 0;
      if (media.introVideoUrl) {
        startTrack("intro", 0, view, false);
      } else {
        startTrack("main", 0, view, false);
      }
      stageFrameRef.current?.focus({ preventScroll: true });
    },
    [
      media,
      googleTagId,
      hasVertical,
      offerVisible,
      resumePosition,
      slug,
      viewerKey,
      saveLocalPosition,
      startTrack,
    ],
  );

  const handleSwitchView = useCallback(
    (nextView: WatchView) => {
      if (!hasVertical || !media || nextView === selectedViewRef.current) return;

      viewDecidedRef.current = true;
      selectedViewRef.current = nextView;
      setSelectedView(nextView);
      writeLocalView(slug, viewerKey, nextView);
      fireViewSwitchTag(nextView, googleTagId);

      // Once shown, the offer stays shown regardless of view. Check if the new view unlocks it.
      const threshold = offerAtSecondsForView(
        nextView,
        media.offerAtSeconds,
        media.offerAtSecondsVertical,
      );
      if (!offerVisible && media.offerUrl && threshold !== null && furthestRef.current >= threshold) {
        setOfferVisible(true);
      }

      // On ready, intro, or ended: remember the choice without restarting or interrupting playback.
      if (phaseRef.current !== "main") return;

      const video = videoRef.current;
      const nextSrc = mainUrlForView(nextView);
      if (!video || !nextSrc) return;

      const wasPlaying = !video.paused && !video.ended;
      const currentPos = positionForViewSwitch({
        currentTime: video.currentTime,
        readyState: video.readyState,
        pendingSeek: pendingSeekRef.current,
        trackedTime: currentMainTimeRef.current,
        verifyResumeTarget: verifyResumeTargetRef.current,
      });

      setVideoDuration(null);
      lastPlaybackTimeRef.current = null;
      lastAdvancingTimeRef.current = null;
      activeTrackRef.current = "main";
      currentMainTimeRef.current = currentPos;
      expectedPositionRef.current = currentPos;
      autoResumePendingRef.current = false;
      setActiveCueText(null);

      loadSource(nextSrc, {
        seekTo: currentPos,
        autoplay: wasPlaying,
        verifyResume: currentPos > 0,
      });
    },
    [hasVertical, media, slug, viewerKey, googleTagId, offerVisible, mainUrlForView, loadSource],
  );

  const handleCaptionChange = useCallback(
    (next: WebinarCaptionChoice) => {
      setCaptionChoice(next);
      setCaptionError(null);
      if (next === "off") {
        activeCuesRef.current = [];
        setActiveCueText(null);
      }
      writeLocalCaption(slug, viewerKey, next);
      fireCaptionsTag(next, googleTagId);
    },
    [slug, viewerKey, googleTagId],
  );

  const handleSkipIntro = useCallback(() => {
    currentMainTimeRef.current = 0;
    startTrack("main", 0);
    stageFrameRef.current?.focus({ preventScroll: true });
  }, [startTrack]);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      mutedRef.current = next;
      if (videoRef.current) {
        videoRef.current.muted = next;
      }
      return next;
    });
  }, []);

  const handleTapToContinue = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const action = decideTapToContinueAction({
      hasError: Boolean(video.error) || videoErrorKindRef.current !== "none",
      watchdogTripped: watchdogTrippedRef.current,
      paused: video.paused,
      readyState: video.readyState,
    });
    autoResumePendingRef.current = false;
    watchdogTrippedRef.current = false;
    watchdogConsecutiveTripsRef.current = 0;
    watchdogLastAdvanceAtRef.current = Date.now();
    watchdogLastTimeRef.current = Number.isFinite(video.currentTime) ? video.currentTime : null;

    if (action === "reload" && media?.mainVideoUrl) {
      reloadCurrentTrackRef.current();
      stageFrameRef.current?.focus({ preventScroll: true });
      return;
    }

    // Leave any active 15-second stall timer running while hiding the overlay and calling play().
    setNeedsTapToPlay(false);
    attemptPlay(video);
    // If nothing armed the stall timer yet, arm it now so a stuck video still reaches "Try again".
    armStallTimeout();
    stageFrameRef.current?.focus({ preventScroll: true });
  }, [media, attemptPlay, armStallTimeout]);

  const handleRetryVideo = useCallback(() => {
    const video = videoRef.current;
    if (!video || !media?.mainVideoUrl) return;
    const isReadyPhase = phaseRef.current === "ready";
    const track = isReadyPhase ? "main" : activeTrackRef.current;
    const targetUrl =
      track === "intro" && media.introVideoUrl
        ? (selectedViewRef.current === "phone" && media.introVideoVerticalUrl) || media.introVideoUrl
        : mainUrlForView(selectedViewRef.current) ?? media.mainVideoUrl;

    if (track === "intro") setIntroPhoneCut(Boolean(media.introVideoVerticalUrl) && targetUrl === media.introVideoVerticalUrl);
    autoResumePendingRef.current = false;
    watchdogConsecutiveTripsRef.current = 0;
    if (isReadyPhase) {
      loadSource(targetUrl, { seekTo: null, autoplay: false, forceReload: true });
      stageFrameRef.current?.focus({ preventScroll: true });
      return;
    }

    const retryPos =
      track === "main"
        ? positionForViewSwitch({
            currentTime: retryPositionRef.current,
            readyState: video.readyState,
            pendingSeek: pendingSeekRef.current,
            trackedTime: currentMainTimeRef.current,
            verifyResumeTarget: verifyResumeTargetRef.current,
          })
        : 0;
    expectedPositionRef.current = retryPos;
    loadSource(targetUrl, {
      seekTo: retryPos,
      autoplay: true,
      forceReload: true,
      verifyResume: retryPos > 0,
    });
    stageFrameRef.current?.focus({ preventScroll: true });
  }, [media, mainUrlForView, loadSource]);

  const handleLoadStart = useCallback(() => {
    deliberateSeekRef.current = false;
    seekingSinceLastTimeUpdateRef.current = false;
  }, []);

  const handleLoadedMetadata = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    syncMetadataFromVideo(video);
  }, [syncMetadataFromVideo]);

  const handleDurationChange = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const duration = getValidDuration(video);
    if (activeTrackRef.current === "main" && duration !== null) {
      setVideoDuration(duration);
      setResumePosition((prev) => {
        const capped = Math.min(prev, Math.floor(duration));
        if (capped !== prev) saveLocalPosition(capped, true);
        return capped;
      });
      if (
        phaseRef.current === "ready" &&
        (alreadyFinishedRef.current ||
          (currentMainTimeRef.current > 0 &&
            currentMainTimeRef.current >= duration - NEAR_END_THRESHOLD_SECONDS))
      ) {
        alreadyFinishedRef.current = true;
        setAlreadyFinished(true);
        setPhaseSync("ended");
        return;
      }
      syncProgressDisplay();
    }
  }, [saveLocalPosition, setPhaseSync, syncProgressDisplay]);

  const handleLoadedData = useCallback(() => {
    syncPlaybackOverlay();
  }, [syncPlaybackOverlay]);

  const handleCanPlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const target = verifyResumeTargetRef.current;
    if (target !== null && shouldReapplyResumeSeek(video.currentTime, target)) {
      performDeliberateSeek(video, target);
    }
  }, [performDeliberateSeek]);

  const handleEmptied = useCallback(() => {
    deliberateSeekRef.current = false;
    seekingSinceLastTimeUpdateRef.current = false;
    syncPlaybackOverlay();
  }, [syncPlaybackOverlay]);

  const handleWaiting = useCallback(() => {
    syncPlaybackOverlay();
    startWaitingIndicator();
  }, [syncPlaybackOverlay, startWaitingIndicator]);

  const handleStalled = useCallback(() => {
    // Do not show "Loading..." on stalled alone; only arm the 15-second stall timeout.
    armStallTimeout();
  }, [armStallTimeout]);

  const handlePlay = useCallback(() => {
    playingRef.current = true;
    // Do NOT reset autoResumePendingRef here; reset only on `playing` or time advancing.
  }, []);

  const handlePlaying = useCallback(() => {
    const video = videoRef.current;
    playingRef.current = true;
    autoResumePendingRef.current = false;
    watchdogTrippedRef.current = false;
    watchdogLastAdvanceAtRef.current = Date.now();
    watchdogLastTimeRef.current = video && Number.isFinite(video.currentTime) ? video.currentTime : null;
    clearBuffering();
    // The video is really playing, so any error overlay is stale (a stall that recovered, or an
    // intro that failed to load before the page moved on to the briefing). Clear it and carry on.
    if (videoErrorKindRef.current !== "none") {
      setVideoErrorKindSync("none");
    }
    syncPlaybackOverlay();

    if (video && verifyResumeTargetRef.current !== null) {
      const target = verifyResumeTargetRef.current;
      verifyResumeTargetRef.current = null;
      if (shouldReapplyResumeSeek(video.currentTime, target)) {
        performDeliberateSeek(video, target);
      }
    }
  }, [clearBuffering, setVideoErrorKindSync, syncPlaybackOverlay, performDeliberateSeek]);

  const handleTimeUpdate = useCallback(() => {
    const video = videoRef.current;
    // Ignore timeupdate while seeking or while a pending seek has not been applied yet.
    if (!video || !media || video.seeking || pendingSeekRef.current !== null) return;
    const current = video.currentTime;
    if (!Number.isFinite(current)) return;

    // Reset auto-resume guard, watchdog, auto-reload cap, buffering, and any stall overlay once time advances.
    if (lastAdvancingTimeRef.current !== null && current > lastAdvancingTimeRef.current + 0.05) {
      const wasWatchdogTripped = watchdogTrippedRef.current;
      autoResumePendingRef.current = false;
      watchdogTrippedRef.current = false;
      watchdogConsecutiveTripsRef.current = 0;
      // Only ordinary playback counts as progress for the reload cap; a jump of several seconds is a
      // seek back to the saved place after a reload, not the video playing.
      if (current < lastAdvancingTimeRef.current + 3) {
        watchdogAutoReloadCountRef.current = 0;
      }
      watchdogLastAdvanceAtRef.current = Date.now();
      watchdogLastTimeRef.current = current;
      clearBuffering();
      if (videoErrorKindRef.current === "stall") {
        setVideoErrorKindSync("none");
      }
      if (wasWatchdogTripped) {
        syncPlaybackOverlay();
      }
    }
    lastAdvancingTimeRef.current = current;

    // Update active WebVTT caption cue for both intro and main tracks.
    if (activeCuesRef.current.length > 0) {
      const cue = activeCueAt(activeCuesRef.current, current);
      const nextText = cue ? cue.text : null;
      setActiveCueText((prev) => (prev === nextText ? prev : nextText));
    } else {
      setActiveCueText((prev) => (prev === null ? prev : null));
    }

    // Heal expected position whenever the element is not seeking and no seeking event fired
    // since the previous timeupdate (handles frozen/throttled tabs cleanly).
    expectedPositionRef.current = nextExpectedPositionOnTimeUpdate({
      currentTime: current,
      expectedPosition: expectedPositionRef.current,
      isSeeking: video.seeking,
      seekingSinceLastTimeUpdate: seekingSinceLastTimeUpdateRef.current,
    });
    seekingSinceLastTimeUpdateRef.current = false;

    if (activeTrackRef.current !== "main") return;

    const maxDuration = getValidDuration(video);
    const safeCurrent = maxDuration !== null ? Math.min(current, maxDuration) : current;
    currentMainTimeRef.current = safeCurrent;
    saveLocalPosition(safeCurrent, false);

    // Track real forward playback delta so localStorage can never raise furthestRef above
    // serverMax + watchedInSession.
    if (lastPlaybackTimeRef.current !== null) {
      const delta = safeCurrent - lastPlaybackTimeRef.current;
      if (delta > 0 && delta <= 2.5) {
        watchedInSessionRef.current += delta;
        const maxAllowed = serverMaxRef.current + watchedInSessionRef.current;
        const candidate = Math.min(safeCurrent, maxAllowed);
        if (candidate > furthestRef.current) {
          furthestRef.current = candidate;
        }
      }
    }
    lastPlaybackTimeRef.current = safeCurrent;

    const threshold = offerAtSecondsForView(
      selectedViewRef.current,
      media.offerAtSeconds,
      media.offerAtSecondsVertical,
    );
    if (!offerVisible && media.offerUrl && threshold !== null && furthestRef.current >= threshold) {
      setOfferVisible(true);
    }
    // Where the video really is: furthestRef can trail it when the server missed the last saved position.
    if (media.pricesAtSeconds !== null && Math.max(safeCurrent, furthestRef.current) >= media.pricesAtSeconds) setBothOffersMade(true);
  }, [media, offerVisible, clearBuffering, setVideoErrorKindSync, syncPlaybackOverlay, saveLocalPosition]);

  const handleSeeking = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    seekingSinceLastTimeUpdateRef.current = true;
    const decision = decideSeekHandling({
      targetSeconds: video.currentTime,
      expectedSeconds: expectedPositionRef.current,
      deliberateSeek: deliberateSeekRef.current,
    });
    if (decision.action === "snap_back" && decision.snapTo !== undefined) {
      lastPlaybackTimeRef.current = null;
      deliberateSeekRef.current = true;
      video.currentTime = decision.snapTo;
    }
  }, []);

  const handleSeeked = useCallback(() => {
    deliberateSeekRef.current = false;
  }, []);

  const handleRateChange = useCallback(() => {
    const video = videoRef.current;
    if (video && video.playbackRate !== 1) {
      video.playbackRate = 1;
    }
  }, []);

  const handlePause = useCallback(() => {
    const video = videoRef.current;
    playingRef.current = false;
    lastPlaybackTimeRef.current = null;
    clearBuffering();

    if (activeTrackRef.current === "main" && currentMainTimeRef.current > 0) {
      saveLocalPosition(currentMainTimeRef.current, true);
    }

    if (!video) {
      syncPlaybackOverlay();
      return;
    }

    const now = Date.now();
    const decision = evaluateAutoResume({
      phase: phaseRef.current,
      ended: video.ended,
      hasError: videoErrorKindRef.current !== "none",
      pageHidden: typeof document !== "undefined" && document.visibilityState === "hidden",
      autoResumePending: autoResumePendingRef.current,
      lastAutoResumeAtMs: lastAutoResumeAtRef.current,
      nowMs: now,
    });

    if (decision === "resume") {
      // Do not send a progress POST on a pause that is immediately auto-resumed.
      autoResumePendingRef.current = true;
      lastAutoResumeAtRef.current = now;
      attemptPlay(video);
      return;
    }

    if (activeTrackRef.current === "main" && furthestRef.current > 0) {
      sendThrottledFinalProgress(furthestRef.current, false);
    }

    syncPlaybackOverlay();
  }, [clearBuffering, saveLocalPosition, syncPlaybackOverlay, attemptPlay, sendThrottledFinalProgress]);

  const handleEnded = useCallback(() => {
    playingRef.current = false;
    lastPlaybackTimeRef.current = null;
    lastAdvancingTimeRef.current = null;
    autoResumePendingRef.current = false;
    verifyResumeTargetRef.current = null;
    clearBuffering();
    setActiveCueText(null);
    setNeedsTapToPlay(false);

    if (activeTrackRef.current === "intro") {
      // Transition to main video on the same <video> element to preserve user-gesture playback.
      currentMainTimeRef.current = 0;
      startTrack("main", 0);
      return;
    }

    const video = videoRef.current;
    const duration = getValidDuration(video);
    if (duration !== null) {
      setVideoDuration(duration);
      currentMainTimeRef.current = duration;
      expectedPositionRef.current = duration;
      if (duration > furthestRef.current) {
        furthestRef.current = duration;
      }
      saveLocalPosition(duration, true);
    }
    setProgressPercent(100);
    setTimeLeftText(formatTimeRemaining(0));
    writeLocalFinished(slug, viewerKey);
    alreadyFinishedRef.current = true;
    setAlreadyFinished(true);
    if (furthestRef.current > 0) {
      sendThrottledFinalProgress(furthestRef.current, false);
    }
    const threshold = media
      ? offerAtSecondsForView(
          selectedViewRef.current,
          media.offerAtSeconds,
          media.offerAtSecondsVertical,
        )
      : null;
    if (media?.offerUrl && threshold !== null) {
      setOfferVisible(true);
    }
    setPhaseSync("ended");
  }, [
    clearBuffering,
    startTrack,
    saveLocalPosition,
    slug,
    viewerKey,
    sendThrottledFinalProgress,
    media,
    setPhaseSync,
  ]);

  const handleVideoError = useCallback(() => {
    enterVideoErrorState(videoRef.current, "media");
  }, [enterVideoErrorState]);

  // A page left open past the end of the price must not sell the old one: it loads again, with today's price and note.
  const offerEndsInMs = media?.offerEndsInMs ?? null;
  const offerEndsAtRef = useRef(Infinity);
  useEffect(() => {
    offerEndsAtRef.current = offerEndsInMs === null ? Infinity : Date.now() + offerEndsInMs;
  }, [offerEndsInMs]);

  const handleOfferClick = useCallback(async () => {
    if (!media?.offerUrl || offerBusy) return;
    if (Date.now() >= offerEndsAtRef.current) {
      window.location.reload();
      return;
    }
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

  // State 1: No access
  if (!initialData.access) {
    return (
      <div className={`${styles.page} ${fontClass}`.trim()}>
        <main className={styles.main}>
          <section className={`${styles.card} ${styles.centeredCard}`} aria-labelledby="watch-no-access-heading">
            <p className={styles.eyebrow}>
              <span className={styles.eyebrowDot} aria-hidden="true" />
              {label}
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
              {label}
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
              {label}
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
    videoDuration !== null &&
    resumePosition > 0 &&
    resumePosition >= videoDuration - NEAR_END_THRESHOLD_SECONDS;
  const canResume = !alreadyFinished && !nearEnd && resumePosition >= RESUME_PROMPT_THRESHOLD_SECONDS;

  const readyCaptionTarget: CaptionVideoTarget =
    hasVertical && selectedView === "phone" ? "mainVertical" : "main";
  const readyCaptionTracks = availableCaptionsForVideo(media.captions, readyCaptionTarget);
  const readyPickerTracks =
    readyCaptionTracks.length > 0 ? readyCaptionTracks : media.captions;
  const playbackPickerTracks = availableCaptionsForVideo(media.captions, currentVideoTarget);

  const renderReadyViewSwitch = () => (
    <div className={styles.viewSwitch} role="group" aria-label="Video view">
      <button
        type="button"
        className={styles.viewSwitchButton}
        aria-pressed={selectedView === "phone"}
        onClick={() => handleSwitchView("phone")}
      >
        Phone view
      </button>
      <button
        type="button"
        className={styles.viewSwitchButton}
        aria-pressed={selectedView === "full"}
        onClick={() => handleSwitchView("full")}
      >
        Full view
      </button>
    </div>
  );

  const renderReadyCaptionsPicker = (tracks: readonly WebinarCaptionTrack[]) => {
    if (tracks.length === 0) return null;
    const activeValue: WebinarCaptionChoice =
      captionChoice !== "off" && tracks.some((t) => t.lang === captionChoice)
        ? captionChoice
        : "off";
    return (
      <select
        className={styles.captionSelect}
        aria-label="Captions"
        value={activeValue}
        onChange={(e) => handleCaptionChange(e.target.value as WebinarCaptionChoice)}
      >
        <option value="off">Captions: Off</option>
        {tracks.map((track) => (
          <option key={track.lang} value={track.lang}>
            Captions: {track.label}
          </option>
        ))}
      </select>
    );
  };

  const activeCaptionTrack =
    captionChoice !== "off"
      ? playbackPickerTracks.find((t) => t.lang === captionChoice) ?? null
      : null;
  const activeCaptionValue: WebinarCaptionChoice = activeCaptionTrack ? activeCaptionTrack.lang : "off";
  const captionsAriaLabel = activeCaptionTrack
    ? `Captions: ${activeCaptionTrack.label}`
    : "Captions: Off";
  const captionMenuOptions: Array<{ value: WebinarCaptionChoice; label: string }> = [
    { value: "off", label: "Off" },
    ...playbackPickerTracks.map((track) => ({ value: track.lang, label: track.label })),
  ];
  captionMenuItemRefs.current.length = captionMenuOptions.length;

  const nextView = oppositeWatchView(selectedView);
  const viewWideLabel = nextView === "phone" ? "Phone view" : "Full view";
  const viewAriaLabel = nextView === "phone" ? "Switch to phone view" : "Switch to full view";
  const soundLabel = muted ? "Turn sound on" : "Turn sound off";

  const handleCaptionTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      captionMenuFocusTargetRef.current = "first";
      setCaptionMenuOpen(true);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      captionMenuFocusTargetRef.current = "last";
      setCaptionMenuOpen(true);
    } else if (event.key === "Escape" && captionMenuOpen) {
      event.preventDefault();
      setCaptionMenuOpen(false);
    }
  };

  const handleCaptionMenuItemKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (event.key === "Tab") {
      setCaptionMenuOpen(false);
      return;
    }
    const nextIdx = nextMenuIndex(index, captionMenuOptions.length, event.key);
    if (nextIdx !== null) {
      event.preventDefault();
      captionMenuItemRefs.current[nextIdx]?.focus({ preventScroll: true });
    }
  };

  const handleCaptionMenuSelect = (choice: WebinarCaptionChoice) => {
    handleCaptionChange(choice);
    setCaptionMenuOpen(false);
    captionTriggerRef.current?.focus({ preventScroll: true });
  };

  const pageBottomPadding = showOffer
    ? { paddingBottom: `${offerHeightPx > 0 ? offerHeightPx : FALLBACK_OFFER_HEIGHT_PX}px` }
    : undefined;
  const stageFrameStyle =
    frameHeightPx > 0
      ? ({ "--ww-frame-h": `${frameHeightPx}px` } as CSSProperties)
      : undefined;

  return (
    <div
      className={`${styles.page} ${usePhoneFrame ? styles.pagePhoneActive : ""} ${fontClass}`.trim()}
      style={pageBottomPadding}
    >
      <main className={styles.main}>
        <header className={styles.header}>
          <p className={styles.eyebrow}>
            <span className={styles.eyebrowDot} aria-hidden="true" />
            {label}
          </p>
          <h1 className={styles.title}>{initialData.title}</h1>
          <p className={styles.subtitle}>Welcome, {initialData.firstName}. Hosted by Rob Booker.</p>
        </header>

        <section aria-label="Briefing video player">
          <div
            ref={stageFrameRef}
            tabIndex={-1}
            aria-label="Briefing video player frame"
            style={stageFrameStyle}
            className={`${styles.stageFrame} ${useAutoFrame ? styles.stageFrameAuto : ""} ${usePhoneFrame ? styles.stageFramePhone : ""}`.trim()}
          >
            <video
              ref={videoRef}
              className={useAutoFrame ? styles.videoHidden : styles.video}
              playsInline
              preload="metadata"
              muted={muted}
              tabIndex={-1}
              disablePictureInPicture
              disableRemotePlayback
              controlsList="nodownload noplaybackrate nofullscreen noremoteplayback"
              {...AIRPLAY_DENY_ATTR}
              onContextMenu={(e) => e.preventDefault()}
              onLoadStart={handleLoadStart}
              onLoadedMetadata={handleLoadedMetadata}
              onDurationChange={handleDurationChange}
              onLoadedData={handleLoadedData}
              onCanPlay={handleCanPlay}
              onEmptied={handleEmptied}
              onWaiting={handleWaiting}
              onStalled={handleStalled}
              onPlay={handlePlay}
              onPlaying={handlePlaying}
              onPause={handlePause}
              onTimeUpdate={handleTimeUpdate}
              onSeeking={handleSeeking}
              onSeeked={handleSeeked}
              onRateChange={handleRateChange}
              onEnded={handleEnded}
              onError={handleVideoError}
            />

            {activeCueText && !videoError && !needsTapToPlay && (phase === "intro" || phase === "main") && (
              <div
                className={`${styles.captionOverlay} ${usePhoneFrame ? styles.captionOverlayPhone : ""}`.trim()}
                style={captionBottomPx !== null ? { bottom: `${captionBottomPx}px` } : undefined}
                aria-live="off"
              >
                <span className={styles.captionBox}>{activeCueText}</span>
              </div>
            )}

            {isBuffering && !videoError && !needsTapToPlay && (phase === "intro" || phase === "main") && (
              <div className={styles.bufferingOverlay} role="status" aria-live="polite">
                <span className={styles.bufferingPill}>Loading...</span>
              </div>
            )}

            {(phase === "intro" || phase === "main") && (
              <div
                className={styles.videoToolbar}
                role="toolbar"
                aria-label="Player controls"
                aria-hidden={needsTapToPlay || videoError || undefined}
                inert={needsTapToPlay || videoError}
              >
                {playbackPickerTracks.length > 0 && (
                  <div ref={captionMenuWrapRef} className={styles.captionMenuWrap}>
                    <button
                      ref={captionTriggerRef}
                      id="watch-captions-menu-button"
                      type="button"
                      className={`${styles.toolbarButton} ${activeCaptionValue !== "off" ? styles.toolbarButtonActive : ""}`.trim()}
                      aria-haspopup="menu"
                      aria-expanded={captionMenuOpen}
                      aria-controls={captionMenuOpen ? "watch-captions-menu" : undefined}
                      aria-label={captionsAriaLabel}
                      onClick={() => {
                        captionMenuFocusTargetRef.current = "active";
                        setCaptionMenuOpen((prev) => !prev);
                      }}
                      onKeyDown={handleCaptionTriggerKeyDown}
                    >
                      <svg
                        className={styles.toolbarIcon}
                        viewBox="0 0 20 20"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        focusable="false"
                      >
                        <rect x="2" y="4" width="16" height="12" rx="2.5" />
                        <path d="M8.5 8.5a2 2 0 1 0 0 3M13.5 8.5a2 2 0 1 0 0 3" />
                      </svg>
                      <span className={styles.toolbarShortLabel}>CC</span>
                      <span className={styles.toolbarWideLabel}>{captionsAriaLabel}</span>
                    </button>

                    {captionMenuOpen && (
                      <div
                        id="watch-captions-menu"
                        role="menu"
                        aria-labelledby="watch-captions-menu-button"
                        className={styles.captionMenu}
                      >
                        {captionMenuOptions.map((option, idx) => {
                          const checked = activeCaptionValue === option.value;
                          return (
                            <button
                              key={option.value}
                              ref={(el) => {
                                captionMenuItemRefs.current[idx] = el;
                              }}
                              type="button"
                              role="menuitemradio"
                              aria-checked={checked}
                              className={`${styles.captionMenuItem} ${checked ? styles.captionMenuItemActive : ""}`.trim()}
                              onClick={() => handleCaptionMenuSelect(option.value)}
                              onKeyDown={(e) => handleCaptionMenuItemKeyDown(e, idx)}
                            >
                              <span className={styles.captionMenuCheck} aria-hidden="true">
                                {checked ? "✓" : ""}
                              </span>
                              <span>{option.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {hasVertical && (
                  <button
                    type="button"
                    className={styles.toolbarButton}
                    aria-label={viewAriaLabel}
                    onClick={() => handleSwitchView(nextView)}
                  >
                    <svg
                      className={styles.toolbarIcon}
                      viewBox="0 0 20 20"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      focusable="false"
                    >
                      {nextView === "phone" ? (
                        <>
                          <rect x="6" y="2.5" width="8" height="15" rx="1.8" />
                          <path d="M9.5 14.8h1" />
                        </>
                      ) : (
                        <>
                          <rect x="2.5" y="4.5" width="15" height="11" rx="1.8" />
                          <path d="M7.5 17.5h5" />
                        </>
                      )}
                    </svg>
                    <span className={styles.toolbarShortLabel}>View</span>
                    <span className={styles.toolbarWideLabel}>{viewWideLabel}</span>
                  </button>
                )}

                <button
                  type="button"
                  className={`${styles.toolbarButton} ${muted ? styles.toolbarButtonActive : ""}`.trim()}
                  aria-label={soundLabel}
                  onClick={handleToggleMute}
                >
                  <svg
                    className={styles.toolbarIcon}
                    viewBox="0 0 20 20"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    focusable="false"
                  >
                    <path d="M3.5 8v4h3.2L11 15.5v-11L6.7 8H3.5z" />
                    {muted ? (
                      <path d="M13.5 8l4 4m0-4l-4 4" />
                    ) : (
                      <path d="M14 7.5a3.5 3.5 0 0 1 0 5M16.2 5.3a6.5 6.5 0 0 1 0 9.4" />
                    )}
                  </svg>
                  <span className={styles.toolbarShortLabel}>Sound</span>
                  <span className={styles.toolbarWideLabel}>{soundLabel}</span>
                </button>
              </div>
            )}

            {phase === "ready" && !videoError && (
              <div className={styles.readyOverlay}>
                <p className={styles.readyLabel}>Your briefing is ready</p>
                <p className={styles.readyHeading}>{initialData.title}</p>
                <div className={styles.readyActions}>
                  {canResume ? (
                    <button
                      ref={readyPrimaryBtnRef}
                      type="button"
                      className={styles.primaryButton}
                      onClick={() => handleStart("resume")}
                    >
                      Continue the briefing
                    </button>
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
                {hasVertical && (
                  <div className={styles.readySwitchWrap}>
                    <p className={styles.readySwitchHint}>
                      Watching on a phone? Phone view is made for your screen.
                    </p>
                    {renderReadyViewSwitch()}
                  </div>
                )}
                {readyPickerTracks.length > 0 && (
                  <div className={styles.readyCaptionsWrap}>
                    {renderReadyCaptionsPicker(readyPickerTracks)}
                  </div>
                )}
              </div>
            )}

            {phase === "ended" && !videoError && (
              <div className={styles.endedOverlay}>
                <h2 ref={endedHeadingRef} tabIndex={-1} className={styles.endedHeading}>
                  Thank you for watching.
                </h2>
                <p className={styles.endedText}>
                  You have finished the briefing. You can watch it again from the beginning.
                </p>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => handleStart("replay")}
                >
                  Watch again
                </button>
              </div>
            )}

            {videoError && (
              <div className={styles.errorOverlay} role="status">
                <p className={styles.errorText}>
                  The video did not load. Check your connection and try again.
                </p>
                <button
                  ref={retryVideoBtnRef}
                  type="button"
                  className={styles.primaryButton}
                  onClick={handleRetryVideo}
                >
                  Try again
                </button>
              </div>
            )}

            {needsTapToPlay && !videoError && (phase === "intro" || phase === "main") && (
              <div className={styles.tapOverlay}>
                <button
                  ref={tapContinueBtnRef}
                  type="button"
                  className={styles.primaryButton}
                  onClick={handleTapToContinue}
                >
                  Tap to continue
                </button>
                {phase === "intro" && (
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={handleSkipIntro}
                  >
                    Skip intro
                  </button>
                )}
              </div>
            )}
          </div>

          {!videoError && phase === "main" && (
            <div className={usePhoneFrame ? styles.underPlayerPhone : styles.underPlayer}>
              <div className={styles.progressRow}>
                <div className={styles.progressTrack} aria-hidden="true">
                  <div className={styles.progressFill} style={{ width: `${progressPercent}%` }} />
                </div>
                {timeLeftText && <span className={styles.timeLeft}>{timeLeftText}</span>}
              </div>
              {captionError && (
                <p className={styles.captionError} role="status">
                  {captionError}
                </p>
              )}
            </div>
          )}

          {!videoError && phase === "intro" && (
            <div className={styles.underPlayer}>
              <div className={styles.playerBar}>
                <p className={styles.playerStatus}>Host introduction</p>
                {!needsTapToPlay && (
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={handleSkipIntro}
                  >
                    Skip intro
                  </button>
                )}
              </div>
              {captionError && (
                <p className={styles.captionError} role="status">
                  {captionError}
                </p>
              )}
            </div>
          )}
        </section>
      </main>

      <p className={styles.srOnly} aria-live="polite">
        {showOffer ? (media?.offerNotice && pricesShown ? `${offerHeading} ${media.offerNotice.text}` : offerHeading) : ""}
      </p>

      {showOffer && media.offerUrl && (
        <section
          ref={offerDrawerRef}
          className={styles.offerDrawer}
          role="region"
          aria-label="Booker Stock Club offer"
        >
          <div className={styles.offerDrawerInner}>
            <h2 className={styles.offerDrawerHeading}>{offerHeading}</h2>
            {media.offerNotice && <p className={styles.offerDrawerText}>{pricesShown ? media.offerNotice.text : media.offerNotice.teaser}</p>}
            {pricesShown && (
              <button
                type="button"
                className={`${styles.primaryButton} ${styles.offerDrawerButton}`}
                disabled={offerBusy}
                onClick={() => void handleOfferClick()}
              >
                {media.offerLabel}
              </button>
            )}
            {media.offerNotice && pricesShown && <p className={styles.offerDrawerTerms}>{media.offerNotice.terms}</p>}
            {/* That page asks people to sign in and shows the Inner Circle alone only to club members (Liz, 12-30).
                A new tab, so the video stays where it is. */}
            {pricesShown && (
              <p className={styles.offerDrawerMember}>
                Already a member?{" "}
                <a href="/chat/upgrade" target="_blank" rel="noopener noreferrer">
                  Add just the Inner Circle
                </a>
              </p>
            )}
          </div>
        </section>
      )}

      <footer className={styles.footer}>
        <p className={styles.disclosure}>
          <em>{WEBINAR_RISK_DISCLOSURE}</em>
        </p>
      </footer>
    </div>
  );
}
