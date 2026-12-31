/**
 * Browser-safe watch helpers, constants, and types.
 * Zero Node imports and zero config imports so client components can safely import from here.
 */

export const MAX_WATCH_POSITION_SECONDS = 43_200;
export const SEEK_SNAP_TOLERANCE_SECONDS = 1.5;
export const RESUME_VERIFY_TOLERANCE_SECONDS = 2;
export const AUTO_RESUME_COOLDOWN_MS = 5_000;
export const CLIENT_FINAL_PROGRESS_THROTTLE_MS = 5_000;
export const LOCAL_POSITION_WRITE_THROTTLE_MS = 5_000;
export const BUFFER_SHOW_DELAY_MS = 400;
export const BUFFER_STALL_TIMEOUT_MS = 15_000;
export const PLAYBACK_WATCHDOG_TIMEOUT_MS = 8_000;
export const MAX_AUTO_WATCHDOG_RELOADS = 2;
export const CAPTION_BASE_BOTTOM_PX = 16;
export const CAPTION_BASE_BOTTOM_PHONE_PX = 20;
export const CAPTION_OFFER_GAP_PX = 12;

export type WatchPhase = "ready" | "intro" | "main" | "ended";
export type WatchView = "phone" | "full";
export type WebinarCaptionLang = "en" | "de" | "es";
export type WebinarCaptionChoice = "off" | WebinarCaptionLang;
export type CaptionVideoTarget = "intro" | "main" | "mainVertical";

export interface WebinarCaptionTrack {
  lang: WebinarCaptionLang;
  label: string;
  introUrl: string | null;
  mainUrl: string | null;
  mainVerticalUrl: string | null;
}

export interface PickDefaultViewInput {
  width: number;
  height: number;
  coarsePointer?: boolean;
  hasVertical: boolean;
}

/**
 * Pick the initial view once on start: returns "phone" only when a vertical recording exists,
 * the viewport is upright (height > width), and the shorter side is under 600 CSS pixels.
 * Otherwise returns "full" (for example iPads at 768x1024 or rotated phones).
 */
export function pickDefaultView({
  width,
  height,
  hasVertical,
}: PickDefaultViewInput): WatchView {
  if (!hasVertical) return "full";
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return "full";
  }
  const isUpright = height > width;
  const shorterSide = Math.min(width, height);
  return isUpright && shorterSide < 600 ? "phone" : "full";
}

/**
 * Return the offer unlock timestamp (in seconds) for the view currently showing.
 * In phone view, uses `offerAtSecondsVertical` when set, falling back to `offerAtSeconds`.
 */
export function offerAtSecondsForView(
  view: WatchView,
  offerAtSeconds: number | null,
  offerAtSecondsVertical: number | null,
): number | null {
  if (view === "phone" && offerAtSecondsVertical !== null) {
    return offerAtSecondsVertical;
  }
  return offerAtSeconds;
}

/** Return the caption file URL for a specific video variant. */
export function captionUrlForVideo(
  track: WebinarCaptionTrack,
  target: CaptionVideoTarget,
): string | null {
  if (target === "intro") return track.introUrl;
  if (target === "mainVertical") return track.mainVerticalUrl;
  return track.mainUrl;
}

/** Filter caption tracks to those that have a usable file for the given video variant. */
export function availableCaptionsForVideo(
  captions: readonly WebinarCaptionTrack[],
  target: CaptionVideoTarget,
): WebinarCaptionTrack[] {
  return captions.filter((track) => Boolean(captionUrlForVideo(track, target)));
}

export interface PickDefaultCaptionInput {
  storedChoice?: WebinarCaptionChoice | null;
  browserLanguage?: string | null;
  availableLangs: readonly WebinarCaptionLang[];
}

/**
 * Choose the initial caption setting:
 * - A stored viewer choice wins ("off" or an available language).
 * - Otherwise, preselect German ("de") or Spanish ("es") if the browser language starts with
 *   "de" or "es" and that language is available.
 * - English speakers and unavailable languages default to "off".
 */
export function pickDefaultCaptionLang({
  storedChoice,
  browserLanguage,
  availableLangs,
}: PickDefaultCaptionInput): WebinarCaptionChoice {
  if (storedChoice === "off") return "off";
  if (storedChoice && availableLangs.includes(storedChoice)) {
    return storedChoice;
  }

  const normalized = (browserLanguage ?? "").trim().toLowerCase();
  if ((normalized === "de" || normalized.startsWith("de-")) && availableLangs.includes("de")) {
    return "de";
  }
  if ((normalized === "es" || normalized.startsWith("es-")) && availableLangs.includes("es")) {
    return "es";
  }
  return "off";
}

/**
 * Decide whether a seeking target differs from the expected playback position by more than
 * 1.5 seconds in either direction (forward or backward). Returns true when the player should
 * snap `currentTime` back to `expected`.
 */
export function shouldSnapBack(targetSeconds: number, expectedSeconds: number): boolean {
  if (!Number.isFinite(targetSeconds)) return false;
  const safeExpected = Number.isFinite(expectedSeconds) && expectedSeconds > 0 ? expectedSeconds : 0;
  return Math.abs(targetSeconds - safeExpected) > SEEK_SNAP_TOLERANCE_SECONDS;
}

export interface VideoSourceLoadDecision {
  shouldSetSrc: boolean;
  shouldCallLoad: boolean;
  nextPendingSeek: number | null;
  immediateSeek: number | null;
}

/**
 * Single decision function for setting `video.src` and calling `video.load()`.
 * Setting `video.src` already runs the HTML media load algorithm, so `shouldSetSrc` and
 * `shouldCallLoad` are mutually exclusive to avoid running the load algorithm twice per swap:
 * - Different URL: sets `video.src` only (`shouldSetSrc: true, shouldCallLoad: false`).
 * - Same URL with error or forced reload: calls `video.load()` only (`shouldSetSrc: false, shouldCallLoad: true`).
 * - Same URL without error: seeks immediately if metadata is ready, otherwise queues `nextPendingSeek`.
 */
export function decideVideoSourceLoad(params: {
  currentSrc: string | null;
  nextSrc: string;
  seekTo: number | null;
  readyState: number;
  hasError: boolean;
  forceReload?: boolean;
}): VideoSourceLoadDecision {
  if (params.currentSrc !== params.nextSrc) {
    return {
      shouldSetSrc: true,
      shouldCallLoad: false,
      nextPendingSeek: params.seekTo,
      immediateSeek: null,
    };
  }
  if (Boolean(params.forceReload) || params.hasError) {
    return {
      shouldSetSrc: false,
      shouldCallLoad: true,
      nextPendingSeek: params.seekTo,
      immediateSeek: null,
    };
  }
  if (params.seekTo !== null) {
    if (params.readyState >= 1) {
      return {
        shouldSetSrc: false,
        shouldCallLoad: false,
        nextPendingSeek: null,
        immediateSeek: params.seekTo,
      };
    }
    return {
      shouldSetSrc: false,
      shouldCallLoad: false,
      nextPendingSeek: params.seekTo,
      immediateSeek: null,
    };
  }
  return {
    shouldSetSrc: false,
    shouldCallLoad: false,
    nextPendingSeek: null,
    immediateSeek: null,
  };
}

/**
 * Choose the playback position (seconds) to preserve across a view switch or retry.
 * - Prefers an unapplied `pendingSeek` when present (unless it is < 1s while tracked/resume > 1s).
 * - When `readyState < 1`, falls back to the larger of `trackedTime` and `verifyResumeTarget`.
 * - Never falls back to 0 (or < 1s) if `trackedTime` or `verifyResumeTarget` is above 1 second.
 */
export function positionForViewSwitch(params: {
  currentTime: number;
  readyState: number;
  pendingSeek: number | null;
  trackedTime: number;
  verifyResumeTarget?: number | null;
}): number {
  const safeTracked =
    Number.isFinite(params.trackedTime) && params.trackedTime > 0 ? params.trackedTime : 0;
  const safeVerify =
    params.verifyResumeTarget !== undefined &&
    params.verifyResumeTarget !== null &&
    Number.isFinite(params.verifyResumeTarget) &&
    params.verifyResumeTarget > 0
      ? params.verifyResumeTarget
      : 0;
  const fallbackBest = Math.max(safeTracked, safeVerify);

  if (params.pendingSeek !== null && Number.isFinite(params.pendingSeek) && params.pendingSeek >= 0) {
    if (params.pendingSeek < 1 && fallbackBest > 1) {
      return fallbackBest;
    }
    return params.pendingSeek;
  }
  if (params.readyState < 1) {
    return fallbackBest;
  }
  if (Number.isFinite(params.currentTime) && params.currentTime >= 0) {
    if (params.currentTime < 1 && fallbackBest > 1) {
      return fallbackBest;
    }
    return params.currentTime;
  }
  return fallbackBest;
}

/**
 * Ignore a settled `video.play()` promise if the active source URL changed between calling
 * `play()` and receiving the settlement/rejection (prevents a stale intro rejection from
 * overwriting the main video with an error card).
 */
export function shouldIgnorePlayRejection(
  srcAtCall: string | null,
  srcNow: string | null,
): boolean {
  return srcAtCall !== srcNow;
}

export type TapToContinueAction = "play" | "reload";

/**
 * Decide whether tapping "Tap to continue" should call `play()` or reload the current source
 * through the single loader:
 * - Reload if the element is in an error state.
 * - Reload if the watchdog tripped while the video is un-paused AND has buffered data
 *   (`readyState >= 3`, meaning it is genuinely frozen rather than in ordinary buffering).
 * - Otherwise call `play()` (leaving any 15-second stall timer running).
 */
export function decideTapToContinueAction(params: {
  hasError: boolean;
  watchdogTripped: boolean;
  paused: boolean;
  readyState: number;
}): TapToContinueAction {
  if (params.hasError) return "reload";
  if (params.watchdogTripped && !params.paused && params.readyState >= 3) return "reload";
  return "play";
}

export type WatchdogTripAction = "show_tap" | "reload" | "stall_error";

/**
 * Decide how to react when the 8-second playback watchdog trips:
 * - First trip without progress (`consecutiveTrips < 2`): show "Tap to continue".
 * - Second (or subsequent) consecutive trip without progress:
 *   - After 2 automatic reloads without real progress (`autoReloadCount >= 2`): stop reloading
 *     and return `"stall_error"` so the viewer gets the "Try again" card.
 *   - If `readyState >= 3` (buffered data present but frozen): return `"reload"`.
 *   - Otherwise (`readyState < 3`, ordinary buffering): return `"show_tap"` instead of reloading.
 */
export function decideWatchdogTripAction(params: {
  consecutiveTrips: number;
  readyState: number;
  autoReloadCount: number;
}): WatchdogTripAction {
  if (params.consecutiveTrips < 2) {
    return "show_tap";
  }
  if (params.autoReloadCount >= MAX_AUTO_WATCHDOG_RELOADS) {
    return "stall_error";
  }
  if (params.readyState >= 3) {
    return "reload";
  }
  return "show_tap";
}

/**
 * Derived rule for the "Tap to continue" overlay: visible whenever the viewer is in intro or main,
 * the media element is paused (or tripped the playback watchdog), not ended, and no error overlay
 * is showing.
 */
export function shouldShowTapToContinue(params: {
  phase: WatchPhase;
  paused: boolean;
  ended: boolean;
  hasError: boolean;
  watchdogTriggered?: boolean;
}): boolean {
  return (
    (params.phase === "intro" || params.phase === "main") &&
    (params.paused || Boolean(params.watchdogTriggered)) &&
    !params.ended &&
    !params.hasError
  );
}

/**
 * Decide whether the 1-second playback watchdog should trigger "Tap to continue":
 * fires when phase is intro or main, video is not paused, not ended, page is visible,
 * no error is showing, and `currentTime` has not advanced for at least 8 seconds.
 */
export function shouldTriggerPlaybackWatchdog(params: {
  phase: WatchPhase;
  paused: boolean;
  ended: boolean;
  pageVisible: boolean;
  hasError: boolean;
  nowMs: number;
  lastProgressAtMs: number | null;
}): boolean {
  if (
    (params.phase !== "intro" && params.phase !== "main") ||
    params.paused ||
    params.ended ||
    !params.pageVisible ||
    params.hasError ||
    params.lastProgressAtMs === null
  ) {
    return false;
  }
  return params.nowMs - params.lastProgressAtMs >= PLAYBACK_WATCHDOG_TIMEOUT_MS;
}

export type AutoResumeDecision = "ignore" | "resume" | "tap";

/**
 * Decide what to do on an unexpected `pause` event:
 * - "ignore" when not in active playback, ended, or showing an error
 * - "tap" when the page is hidden, a prior auto-resume has not reached `playing` yet,
 *   or fewer than 5 seconds have elapsed since the previous automatic resume
 * - "resume" otherwise (at most one automatic resume attempt per 5 seconds)
 */
export function evaluateAutoResume(params: {
  phase: WatchPhase;
  ended: boolean;
  hasError: boolean;
  pageHidden: boolean;
  autoResumePending: boolean;
  lastAutoResumeAtMs: number | null;
  nowMs: number;
}): AutoResumeDecision {
  if (
    params.ended ||
    params.hasError ||
    (params.phase !== "intro" && params.phase !== "main")
  ) {
    return "ignore";
  }
  if (params.pageHidden || params.autoResumePending) {
    return "tap";
  }
  if (
    params.lastAutoResumeAtMs !== null &&
    params.nowMs - params.lastAutoResumeAtMs < AUTO_RESUME_COOLDOWN_MS
  ) {
    return "tap";
  }
  return "resume";
}

/**
 * Decide whether a rejected `video.play()` call indicates a load/media failure (which must show
 * the error state with "Try again") rather than an autoplay/gesture block ("Tap to continue").
 */
export function isFatalPlayError(params: {
  hasVideoError: boolean;
  rejectionName?: string | null;
}): boolean {
  return params.hasVideoError || params.rejectionName === "NotSupportedError";
}

/**
 * Heal the expected playback position during `timeupdate`: whenever the element is not seeking
 * and no `seeking` event occurred since the previous `timeupdate`, trust `currentTime` regardless
 * of gap size (for example after a frozen or throttled tab).
 */
export function nextExpectedPositionOnTimeUpdate(params: {
  currentTime: number;
  expectedPosition: number;
  isSeeking: boolean;
  seekingSinceLastTimeUpdate: boolean;
}): number {
  const safeExpected =
    Number.isFinite(params.expectedPosition) && params.expectedPosition >= 0
      ? params.expectedPosition
      : 0;
  if (!Number.isFinite(params.currentTime) || params.currentTime < 0) {
    return safeExpected;
  }
  if (params.isSeeking || params.seekingSinceLastTimeUpdate) {
    return safeExpected;
  }
  return params.currentTime;
}

/**
 * Decide whether a `seeking` event should be allowed (deliberate seek or within tolerance) or
 * snapped back to the expected position.
 */
export function decideSeekHandling(params: {
  targetSeconds: number;
  expectedSeconds: number;
  deliberateSeek: boolean;
}): { action: "allow" | "snap_back"; snapTo?: number } {
  if (params.deliberateSeek) {
    return { action: "allow" };
  }
  if (shouldSnapBack(params.targetSeconds, params.expectedSeconds)) {
    const safeExpected =
      Number.isFinite(params.expectedSeconds) && params.expectedSeconds > 0
        ? params.expectedSeconds
        : 0;
    return { action: "snap_back", snapTo: safeExpected };
  }
  return { action: "allow" };
}

/**
 * Decide whether a resumed playback position drifted more than 2 seconds from the intended resume
 * target on iOS/Safari `canplay` or first `playing`.
 */
export function shouldReapplyResumeSeek(
  actualSeconds: number,
  targetSeconds: number | null,
): boolean {
  if (targetSeconds === null || !Number.isFinite(targetSeconds) || targetSeconds <= 0) {
    return false;
  }
  if (!Number.isFinite(actualSeconds)) return false;
  return Math.abs(actualSeconds - targetSeconds) > RESUME_VERIFY_TOLERANCE_SECONDS;
}

/** Throttle client-side "final" progress POSTs to at most once every 5 seconds. */
export function shouldSendClientFinalProgress(
  nowMs: number,
  lastFinalSentAtMs: number | null,
): boolean {
  if (lastFinalSentAtMs === null) return true;
  return nowMs - lastFinalSentAtMs >= CLIENT_FINAL_PROGRESS_THROTTLE_MS;
}

/** Throttle localStorage position writes to at most once every 5 seconds unless forced. */
export function shouldWriteLocalPosition(
  nowMs: number,
  lastWriteAtMs: number | null,
  force = false,
): boolean {
  if (force || lastWriteAtMs === null) return true;
  return nowMs - lastWriteAtMs >= LOCAL_POSITION_WRITE_THROTTLE_MS;
}

/**
 * Return the resting top edge (px from viewport top) of a fixed bottom offer drawer.
 * During its slide-up transform animation `rectTop` can still be off-screen, so using
 * `Math.min(rectTop, viewportHeight - rectHeight)` lets captions lift immediately.
 */
export function effectiveOfferTopPx(params: {
  rectTop: number;
  rectHeight: number;
  viewportHeight: number;
}): number | null {
  if (
    !Number.isFinite(params.rectTop) ||
    !Number.isFinite(params.rectHeight) ||
    !Number.isFinite(params.viewportHeight) ||
    params.rectHeight <= 0 ||
    params.viewportHeight <= 0
  ) {
    return null;
  }
  return Math.min(params.rectTop, params.viewportHeight - params.rectHeight);
}

/**
 * Compute caption overlay bottom offset (px) from the real vertical overlap between the video
 * stage frame and the fixed bottom offer drawer. Returns the base offset when there is no overlap.
 */
export function computeCaptionBottomPx(params: {
  frameBottom: number;
  frameHeight: number;
  offerTop: number | null;
  isPhoneFrame: boolean;
}): number {
  const base = params.isPhoneFrame ? CAPTION_BASE_BOTTOM_PHONE_PX : CAPTION_BASE_BOTTOM_PX;
  if (
    params.offerTop === null ||
    !Number.isFinite(params.frameBottom) ||
    !Number.isFinite(params.offerTop) ||
    !Number.isFinite(params.frameHeight) ||
    params.frameHeight <= 0
  ) {
    return base;
  }
  const overlap = params.frameBottom - params.offerTop;
  if (overlap <= 0) {
    return base;
  }
  const lifted = Math.ceil(overlap) + CAPTION_OFFER_GAP_PX;
  const maxBottom = Math.max(base, Math.floor(params.frameHeight * 0.65));
  return Math.min(Math.max(base, lifted), maxBottom);
}

/**
 * Compute the next focused index inside a roving-focus menu for keyboard navigation
 * (ArrowDown, ArrowUp, Home, End). Returns null for keys that do not move menu focus.
 */
export function nextMenuIndex(currentIndex: number, itemCount: number, key: string): number | null {
  if (itemCount <= 0) return null;
  if (key === "ArrowDown") {
    return (currentIndex + 1 + itemCount) % itemCount;
  }
  if (key === "ArrowUp") {
    return (currentIndex - 1 + itemCount) % itemCount;
  }
  if (key === "Home") {
    return 0;
  }
  if (key === "End") {
    return itemCount - 1;
  }
  return null;
}

/** Return the next view to switch to when toggling between Phone view and Full view. */
export function oppositeWatchView(view: WatchView): WatchView {
  return view === "phone" ? "full" : "phone";
}

/** Format remaining seconds as "mm:ss left" (for example "04:12 left" or "85:00 left"). */
export function formatTimeRemaining(remainingSeconds: number): string {
  const safe = Number.isFinite(remainingSeconds) && remainingSeconds > 0 ? Math.ceil(remainingSeconds) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")} left`;
}

export interface WebinarOfferNotice {
  /** The box until the video has made both offers: no new price yet, and no button (pricesAtSeconds). */
  title: string;
  teaser: string;
  /** Under the usual heading from then on: that the price in the video has ended, and the new ones. */
  text: string;
  /** The terms of the price, in small print. */
  terms: string;
}

export interface WatchMediaPayload {
  introVideoUrl: string | null;
  introVideoVerticalUrl: string | null;
  mainVideoUrl: string | null;
  mainVideoVerticalUrl: string | null;
  offerAtSeconds: number | null;
  offerAtSecondsVertical: number | null;
  offerUrl: string | null;
  offerLabel: string;
  /** Said above the join button once the price named in the video has ended. Null while it still holds. */
  offerNotice: WebinarOfferNotice | null;
  /** How long after this answer the price named in the video ends. Null once it has, or when it never does. */
  offerEndsInMs: number | null;
  /** When the video has made both offers: only then does the box name a price, with the button and the line for members. */
  pricesAtSeconds: number | null;
  captions: WebinarCaptionTrack[];
  resumeSeconds: number;
}

export type WatchPageData =
  | { access: false; ended?: true }
  | {
      access: true;
      premiered: false;
      viewerKey: string;
      firstName: string;
      slug: string;
      title: string;
      dateLabel: string;
      timeLabel: string | null;
      startsAtIso: string | null;
      durationMinutes: number;
      watchPath: string;
      serverNowIso: string;
      googleTagId: string | null;
      metaPixelId: string | null;
    }
  | ({
      access: true;
      premiered: true;
      viewerKey: string;
      firstName: string;
      slug: string;
      title: string;
      dateLabel: string;
      timeLabel: string | null;
      startsAtIso: string | null;
      durationMinutes: number;
      watchPath: string;
      serverNowIso: string;
      googleTagId: string | null;
      metaPixelId: string | null;
    } & WatchMediaPayload);

export type WatchStateResponse =
  | { ok: false }
  | {
      ok: true;
      premiered: false;
      viewerKey: string;
      serverNowIso: string;
      startsAtIso: string | null;
    }
  | ({
      ok: true;
      premiered: true;
      viewerKey: string;
      serverNowIso: string;
      startsAtIso: string | null;
    } & WatchMediaPayload);
