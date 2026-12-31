import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  SECOND_PAYCHECK_WEBINAR,
  hasBriefingClosed,
  offerLeftMs,
  safeHttpsUrl,
  type WebinarConfig,
} from "@/lib/webinar/secondPaycheck";
import {
  SECOND_PAYCHECK_MEDIA,
  type WebinarMediaConfig,
} from "@/lib/webinar/secondPaycheckMedia";
import { offerUrlForRegistration } from "@/lib/webinar/offerLink";
import {
  AUTO_RESUME_COOLDOWN_MS,
  BUFFER_SHOW_DELAY_MS,
  BUFFER_STALL_TIMEOUT_MS,
  CAPTION_BASE_BOTTOM_PHONE_PX,
  CAPTION_BASE_BOTTOM_PX,
  CAPTION_OFFER_GAP_PX,
  CLIENT_FINAL_PROGRESS_THROTTLE_MS,
  LOCAL_POSITION_WRITE_THROTTLE_MS,
  MAX_AUTO_WATCHDOG_RELOADS,
  MAX_WATCH_POSITION_SECONDS,
  PLAYBACK_WATCHDOG_TIMEOUT_MS,
  RESUME_VERIFY_TOLERANCE_SECONDS,
  SEEK_SNAP_TOLERANCE_SECONDS,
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
  shouldSnapBack,
  shouldTriggerPlaybackWatchdog,
  shouldWriteLocalPosition,
  type AutoResumeDecision,
  type CaptionVideoTarget,
  type TapToContinueAction,
  type VideoSourceLoadDecision,
  type WatchMediaPayload,
  type WatchPageData,
  type WatchPhase,
  type WatchView,
  type WatchdogTripAction,
  type WebinarCaptionChoice,
  type WebinarCaptionLang,
  type WebinarCaptionTrack,
} from "@/lib/webinar/watchShared";

export {
  AUTO_RESUME_COOLDOWN_MS,
  BUFFER_SHOW_DELAY_MS,
  BUFFER_STALL_TIMEOUT_MS,
  CAPTION_BASE_BOTTOM_PHONE_PX,
  CAPTION_BASE_BOTTOM_PX,
  CAPTION_OFFER_GAP_PX,
  CLIENT_FINAL_PROGRESS_THROTTLE_MS,
  LOCAL_POSITION_WRITE_THROTTLE_MS,
  MAX_AUTO_WATCHDOG_RELOADS,
  MAX_WATCH_POSITION_SECONDS,
  PLAYBACK_WATCHDOG_TIMEOUT_MS,
  RESUME_VERIFY_TOLERANCE_SECONDS,
  SEEK_SNAP_TOLERANCE_SECONDS,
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
  shouldSnapBack,
  shouldTriggerPlaybackWatchdog,
  shouldWriteLocalPosition,
  type AutoResumeDecision,
  type CaptionVideoTarget,
  type TapToContinueAction,
  type VideoSourceLoadDecision,
  type WatchMediaPayload,
  type WatchPageData,
  type WatchPhase,
  type WatchView,
  type WatchdogTripAction,
  type WebinarCaptionChoice,
  type WebinarCaptionLang,
  type WebinarCaptionTrack,
};

export const WATCH_COOKIE_NAME = "wb_watch";
export const WATCH_COOKIE_MAX_AGE_SECONDS = 60 * 24 * 60 * 60; // 60 days
export const WATCH_TOKEN_RE = /^[0-9a-f]{64}$/;
export const PROGRESS_WRITE_WINDOW_MS = 10_000;
export const PROGRESS_FINAL_WRITE_WINDOW_MS = 2_000;
export const PROGRESS_LIMITER_MAX_KEYS = 5_000;
export const WATCH_IP_RATE_WINDOW_MS = 60_000;
export const WATCH_IP_RATE_LIMIT = 60;
export const WATCH_IP_LIMITER_MAX_KEYS = 5_000;
/**
 * Watch time: each saved progress adds the seconds since the previous save, at most this many
 * (the page saves every 30 s while the main video plays, and once on pause or leaving). Wall
 * clock, not position, so skipping ahead adds nothing and a long pause adds at most this much.
 */
export const WATCH_SECONDS_PER_SAVE_CAP = 30;
/** A page opening is a new visit when nothing (no opening, no watching) happened this long before it. */
export const WATCH_VISIT_GAP_SECONDS = 30 * 60;
/** Cookie that carries "this opening came from the link in email <key>" from the email link to the page. */
export const WATCH_EMAIL_COOKIE_NAME = "wb_from_email";
export const WATCH_EMAIL_COOKIE_MAX_AGE_SECONDS = 60 * 60;
const EMAIL_KEY_RE = /^[a-z0-9_]{1,60}$/;

export function isValidEmailKey(value: unknown): value is string {
  return typeof value === "string" && EMAIL_KEY_RE.test(value);
}

/**
 * Seconds of real playing one progress save stands for: the time since the previous save (the
 * last saved watch time), capped at WATCH_SECONDS_PER_SAVE_CAP. The very first save has no
 * previous one: the position itself (the player cannot skip ahead past what was watched), capped.
 */
export function watchSecondsForSave(lastWatchedAtIso: string | null, nowMs: number, positionSeconds: number): number {
  const lastMs = lastWatchedAtIso ? Date.parse(lastWatchedAtIso) : Number.NaN;
  const raw = Number.isFinite(lastMs) ? (nowMs - lastMs) / 1000 : positionSeconds;
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(WATCH_SECONDS_PER_SAVE_CAP, Math.floor(raw));
}

export function isValidWatchToken(value: unknown): value is string {
  return typeof value === "string" && WATCH_TOKEN_RE.test(value);
}

export function watchCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: WATCH_COOKIE_MAX_AGE_SECONDS,
  };
}

/** Non-secret viewer identifier for localStorage keys: first 12 hex chars of sha256(rowId). */
export function computeViewerKey(rowId: string): string {
  return createHash("sha256").update(rowId).digest("hex").slice(0, 12);
}

/** True once the server clock reaches or passes `startsAtIso`. False when unset or invalid. */
export function hasPremiereStarted(startsAtIso: string | null, now: Date = new Date()): boolean {
  if (!startsAtIso) return false;
  const startMs = Date.parse(startsAtIso);
  if (!Number.isFinite(startMs)) return false;
  return now.getTime() >= startMs;
}

/** Validate and clamp a progress position in seconds to 0..43200. Returns null for non-finite input. */
export function parseProgressPosition(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(MAX_WATCH_POSITION_SECONDS, Math.floor(value)));
}

export interface ProgressRateLimiter {
  canWrite(token: string, isFinal?: boolean): boolean;
  markWritten(token: string): void;
  reset(): void;
}

export function createProgressRateLimiter(options: {
  windowMs?: number;
  finalWindowMs?: number;
  maxKeys?: number;
  now?: () => number;
} = {}): ProgressRateLimiter {
  const windowMs = options.windowMs ?? PROGRESS_WRITE_WINDOW_MS;
  const finalWindowMs = options.finalWindowMs ?? PROGRESS_FINAL_WRITE_WINDOW_MS;
  const maxKeys = Math.max(2, options.maxKeys ?? PROGRESS_LIMITER_MAX_KEYS);
  const now = options.now ?? (() => Date.now());
  const lastWrites = new Map<string, number>();

  const hashToken = (token: string) =>
    createHash("sha256").update(`wb-progress:${token}`).digest("hex");

  return {
    canWrite(token: string, isFinal = false) {
      const key = hashToken(token);
      const prev = lastWrites.get(key);
      if (prev === undefined) return true;
      const requiredGap = isFinal ? finalWindowMs : windowMs;
      return now() - prev >= requiredGap;
    },
    markWritten(token: string) {
      const key = hashToken(token);
      const ts = now();
      if (lastWrites.has(key)) lastWrites.delete(key);
      while (lastWrites.size >= maxKeys) {
        const oldest = lastWrites.keys().next().value;
        if (oldest === undefined) break;
        lastWrites.delete(oldest);
      }
      lastWrites.set(key, ts);
    },
    reset() {
      lastWrites.clear();
    },
  };
}

export const defaultProgressRateLimiter = createProgressRateLimiter();

export interface WatchIpRateLimiter {
  checkAndConsume(ip: string): { ok: true } | { ok: false };
  size(): number;
  reset(): void;
}

/** Bounded sliding-window per-IP rate limiter for `/api/webinar/watch/*` (60 requests / minute). */
export function createWatchIpRateLimiter(options: {
  windowMs?: number;
  limit?: number;
  maxKeys?: number;
  now?: () => number;
} = {}): WatchIpRateLimiter {
  const windowMs = options.windowMs ?? WATCH_IP_RATE_WINDOW_MS;
  const limit = options.limit ?? WATCH_IP_RATE_LIMIT;
  const maxKeys = Math.max(2, options.maxKeys ?? WATCH_IP_LIMITER_MAX_KEYS);
  const now = options.now ?? (() => Date.now());
  const buckets = new Map<string, number[]>();

  const hashIp = (ip: string) => createHash("sha256").update(`wb-watch-ip:${ip}`).digest("hex");

  return {
    checkAndConsume(ip: string) {
      const ts = now();
      const cutoff = ts - windowMs;
      const key = hashIp(ip);
      const existing = buckets.get(key);
      const kept = existing ? existing.filter((stamp) => stamp > cutoff) : [];
      if (kept.length >= limit) {
        if (kept.length !== existing?.length) buckets.set(key, kept);
        return { ok: false };
      }
      kept.push(ts);
      if (buckets.has(key)) buckets.delete(key);
      while (buckets.size >= maxKeys) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
      buckets.set(key, kept);
      return { ok: true };
    },
    size() {
      return buckets.size;
    },
    reset() {
      buckets.clear();
    },
  };
}

export const defaultWatchIpRateLimiter = createWatchIpRateLimiter();

export interface WatchRegistrationRecord {
  id: string;
  webinarSlug: string;
  firstName: string;
  flagged: boolean;
  firstWatchedAt: string | null;
  lastWatchedAt: string | null;
  maxPositionSeconds: number;
  offerClickedAt: string | null;
}

export interface WebinarWatchStore {
  findByToken(webinarSlug: string, watchToken: string): Promise<WatchRegistrationRecord | null>;
  recordProgress(id: string, positionSeconds: number, nowIso: string): Promise<void>;
  recordOfferClick(id: string, nowIso: string): Promise<void>;
  /** Watch statistics (lib/webinar/followups v2). Optional so older test stores still work; failures never block watching. */
  addWatchSeconds?(id: string, seconds: number): Promise<void>;
  recordPageOpen?(id: string, nowIso: string): Promise<void>;
  /** First click on an email's link (unique per person and email); a repeat changes nothing. */
  recordEmailClick?(id: string, emailKey: string, nowIso: string): Promise<void>;
}

type WatchDbRow = {
  id: string;
  webinar_slug: string;
  first_name: string;
  flagged: boolean;
  first_watched_at: string | null;
  last_watched_at: string | null;
  max_position_seconds: number;
  offer_clicked_at: string | null;
};

export function supabaseWebinarWatchStore(db: SupabaseClient): WebinarWatchStore {
  return {
    async findByToken(webinarSlug, watchToken) {
      if (!isValidWatchToken(watchToken)) return null;
      const { data, error } = await db
        .from("webinar_registrations")
        .select(
          "id, webinar_slug, first_name, flagged, first_watched_at, last_watched_at, max_position_seconds, offer_clicked_at",
        )
        .eq("webinar_slug", webinarSlug)
        .eq("watch_token", watchToken)
        .eq("flagged", false)
        .maybeSingle();
      if (error) throw new Error("watch_lookup_failed");
      if (!data) return null;
      const row = data as WatchDbRow;
      return {
        id: row.id,
        webinarSlug: row.webinar_slug,
        firstName: row.first_name,
        flagged: Boolean(row.flagged),
        firstWatchedAt: row.first_watched_at ?? null,
        lastWatchedAt: row.last_watched_at ?? null,
        maxPositionSeconds: Number.isFinite(row.max_position_seconds) ? row.max_position_seconds : 0,
        offerClickedAt: row.offer_clicked_at ?? null,
      };
    },

    async recordProgress(id, positionSeconds, nowIso) {
      // Unconditional last_watched_at update (no read-then-write).
      const lastRes = await db
        .from("webinar_registrations")
        .update({ last_watched_at: nowIso, updated_at: nowIso })
        .eq("id", id);
      if (lastRes.error) throw new Error("watch_progress_update_failed");

      // Set first_watched_at once via a conditional update where first_watched_at is null.
      const firstRes = await db
        .from("webinar_registrations")
        .update({ first_watched_at: nowIso })
        .eq("id", id)
        .is("first_watched_at", null);
      if (firstRes.error) throw new Error("watch_progress_update_failed");

      // Raise max_position_seconds atomically only when the new position is strictly greater.
      if (positionSeconds > 0) {
        const maxRes = await db
          .from("webinar_registrations")
          .update({ max_position_seconds: positionSeconds, updated_at: nowIso })
          .eq("id", id)
          .lt("max_position_seconds", positionSeconds);
        if (maxRes.error) throw new Error("watch_progress_update_failed");
      }
    },

    async recordOfferClick(id, nowIso) {
      const { error } = await db
        .from("webinar_registrations")
        .update({
          offer_clicked_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", id)
        .is("offer_clicked_at", null);
      if (error) throw new Error("watch_offer_click_failed");
    },

    async addWatchSeconds(id, seconds) {
      const { error } = await db.rpc("webinar_add_watch_seconds", { p_registration_id: id, p_seconds: seconds });
      if (error) throw new Error("watch_seconds_failed");
    },

    async recordPageOpen(id, nowIso) {
      const { error } = await db.rpc("webinar_record_page_open", {
        p_registration_id: id,
        p_now: nowIso,
        p_visit_gap_seconds: WATCH_VISIT_GAP_SECONDS,
      });
      if (error) throw new Error("watch_page_open_failed");
    },

    async recordEmailClick(id, emailKey, nowIso) {
      const { error } = await db
        .from("webinar_email_clicks")
        .upsert({ registration_id: id, email_key: emailKey, clicked_at: nowIso }, { onConflict: "registration_id,email_key", ignoreDuplicates: true });
      if (error) throw new Error("watch_email_click_failed");
    },
  };
}

function safeNonNegativeSeconds(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

const ALLOWED_CAPTION_LANGS: readonly WebinarCaptionLang[] = ["en", "de", "es"];

function sanitizeCaptionTracks(tracks: readonly WebinarCaptionTrack[] | undefined): WebinarCaptionTrack[] {
  if (!Array.isArray(tracks)) return [];
  const out: WebinarCaptionTrack[] = [];
  for (const track of tracks) {
    if (!track || !ALLOWED_CAPTION_LANGS.includes(track.lang)) continue;
    const introUrl = safeHttpsUrl(track.introUrl);
    const mainUrl = safeHttpsUrl(track.mainUrl);
    const mainVerticalUrl = safeHttpsUrl(track.mainVerticalUrl);
    if (!introUrl && !mainUrl && !mainVerticalUrl) continue;
    const label = typeof track.label === "string" && track.label.trim() ? track.label.trim() : track.lang;
    out.push({
      lang: track.lang,
      label,
      introUrl,
      mainUrl,
      mainVerticalUrl,
    });
  }
  return out;
}

export function buildWatchMediaPayload(
  media: WebinarMediaConfig,
  record: Pick<WatchRegistrationRecord, "maxPositionSeconds"> & { id?: string },
  /** offerLeftMs(): at 0 the page says the price named in the video has ended, and sells at the new one. */
  offerLeft: number | null = null,
): WatchMediaPayload {
  const after = offerLeft === 0 ? media.afterOffer : undefined;
  const offer = after ?? media;
  return {
    introVideoUrl: safeHttpsUrl(media.introVideoUrl),
    introVideoVerticalUrl: safeHttpsUrl(media.introVideoVerticalUrl),
    mainVideoUrl: safeHttpsUrl(media.mainVideoUrl),
    mainVideoVerticalUrl: safeHttpsUrl(media.mainVideoVerticalUrl),
    offerAtSeconds: safeNonNegativeSeconds(offer.offerAtSeconds),
    offerAtSecondsVertical: safeNonNegativeSeconds(after ? after.offerAtSeconds : media.offerAtSecondsVertical),
    // The checkout link carries this registration's id, so a buyer who pays with another email
    // still stops getting the follow-ups (lib/webinar/offerLink.ts).
    offerUrl: offerUrlForRegistration(safeHttpsUrl(offer.offerUrl), record.id),
    offerLabel: offer.offerLabel,
    offerNotice: after?.offerNotice ?? null,
    offerEndsInMs: !after && media.afterOffer ? offerLeft : null,
    // The checkout button's own place in the video, after both offers. The yearly box comes up before that,
    // to say the price just named has ended, and waits until here with the new one (Liz, 12-30).
    pricesAtSeconds: safeNonNegativeSeconds(media.offerAtSeconds),
    captions: sanitizeCaptionTracks(media.captions),
    resumeSeconds: Math.max(0, Math.min(MAX_WATCH_POSITION_SECONDS, record.maxPositionSeconds)),
  };
}

export async function resolveWatchPageData(
  token: string | undefined,
  deps: {
    config?: WebinarConfig;
    media?: WebinarMediaConfig;
    store: WebinarWatchStore;
    now?: () => Date;
  },
): Promise<WatchPageData> {
  const config = deps.config ?? SECOND_PAYCHECK_WEBINAR;
  const media = deps.media ?? SECOND_PAYCHECK_MEDIA;
  const now = deps.now?.() ?? new Date();
  // Once the briefing has closed, every watch link (whoever it belongs to) shows the ended state
  // and nothing about the video reaches the page.
  if (hasBriefingClosed(now, config)) return { access: false, ended: true };
  if (!isValidWatchToken(token)) return { access: false };

  let record: WatchRegistrationRecord | null;
  try {
    record = await deps.store.findByToken(config.slug, token);
  } catch {
    return { access: false };
  }
  if (!record || record.flagged) return { access: false };

  const premiered = hasPremiereStarted(config.startsAtIso, now);
  const base = {
    access: true as const,
    viewerKey: computeViewerKey(record.id),
    firstName: record.firstName,
    slug: config.slug,
    title: config.title,
    dateLabel: config.dateLabel,
    timeLabel: config.timeLabel,
    startsAtIso: config.startsAtIso,
    durationMinutes: config.durationMinutes,
    watchPath: config.watchPath,
    serverNowIso: now.toISOString(),
    googleTagId: config.googleTagId,
    metaPixelId: config.metaPixelId,
  };

  if (!premiered) {
    return { ...base, premiered: false };
  }
  return { ...base, premiered: true, ...buildWatchMediaPayload(media, record, offerLeftMs(now, config)) };
}

export type WatchStateReply =
  | { status: 401 | 503; body: { ok: false } }
  | { status: 410; body: { ok: false; error: "briefing_ended" } }
  | {
      status: 200;
      body: {
        ok: true;
        premiered: false;
        viewerKey: string;
        serverNowIso: string;
        startsAtIso: string | null;
      };
    }
  | {
      status: 200;
      body: {
        ok: true;
        premiered: true;
        viewerKey: string;
        serverNowIso: string;
        startsAtIso: string | null;
      } & WatchMediaPayload;
    };

export async function getWatchStateReply(
  token: string | undefined,
  deps: {
    config?: WebinarConfig;
    media?: WebinarMediaConfig;
    store: WebinarWatchStore;
    now?: () => Date;
  },
): Promise<WatchStateReply> {
  const config = deps.config ?? SECOND_PAYCHECK_WEBINAR;
  const media = deps.media ?? SECOND_PAYCHECK_MEDIA;
  const now = deps.now?.() ?? new Date();
  if (hasBriefingClosed(now, config)) {
    return { status: 410, body: { ok: false, error: "briefing_ended" } };
  }
  if (!isValidWatchToken(token)) return { status: 401, body: { ok: false } };

  let record: WatchRegistrationRecord | null;
  try {
    record = await deps.store.findByToken(config.slug, token);
  } catch {
    return { status: 503, body: { ok: false } };
  }
  if (!record || record.flagged) return { status: 401, body: { ok: false } };

  const premiered = hasPremiereStarted(config.startsAtIso, now);
  const viewerKey = computeViewerKey(record.id);
  if (!premiered) {
    return {
      status: 200,
      body: {
        ok: true,
        premiered: false,
        viewerKey,
        serverNowIso: now.toISOString(),
        startsAtIso: config.startsAtIso,
      },
    };
  }

  return {
    status: 200,
    body: {
      ok: true,
      premiered: true,
      viewerKey,
      serverNowIso: now.toISOString(),
      startsAtIso: config.startsAtIso,
      ...buildWatchMediaPayload(media, record, offerLeftMs(now, config)),
    },
  };
}

export type WatchProgressReply =
  | { status: 400 | 401 | 409 | 503; body: { ok: false; error?: string } }
  | { status: 200; body: { ok: true; skipped?: true; maxPositionSeconds?: number } };

export async function postWatchProgressReply(
  token: string | undefined,
  rawBody: unknown,
  deps: {
    config?: WebinarConfig;
    store: WebinarWatchStore;
    rateLimiter?: ProgressRateLimiter;
    now?: () => Date;
  },
): Promise<WatchProgressReply> {
  const config = deps.config ?? SECOND_PAYCHECK_WEBINAR;
  if (!isValidWatchToken(token)) return { status: 401, body: { ok: false } };

  let record: WatchRegistrationRecord | null;
  try {
    record = await deps.store.findByToken(config.slug, token);
  } catch {
    return { status: 503, body: { ok: false } };
  }
  if (!record || record.flagged) return { status: 401, body: { ok: false } };

  const now = deps.now?.() ?? new Date();
  if (!hasPremiereStarted(config.startsAtIso, now)) {
    return { status: 409, body: { ok: false, error: "not_premiered" } };
  }

  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { status: 400, body: { ok: false, error: "invalid_position" } };
  }
  const bodyObj = rawBody as Record<string, unknown>;
  const position = parseProgressPosition(bodyObj.position);
  if (position === null) {
    return { status: 400, body: { ok: false, error: "invalid_position" } };
  }
  const isFinal = bodyObj.final === true;

  const limiter = deps.rateLimiter ?? defaultProgressRateLimiter;
  if (!limiter.canWrite(token, isFinal)) {
    return { status: 200, body: { ok: true, skipped: true } };
  }

  try {
    await deps.store.recordProgress(record.id, position, now.toISOString());
    // Consume the limiter slot only after the database write succeeds.
    limiter.markWritten(token);
    // Watch time (statistics only): never fails the save.
    const seconds = watchSecondsForSave(record.lastWatchedAt, now.getTime(), position);
    if (seconds > 0 && deps.store.addWatchSeconds) {
      await deps.store.addWatchSeconds(record.id, seconds).catch(() => {});
    }
    return {
      status: 200,
      body: { ok: true, maxPositionSeconds: Math.max(record.maxPositionSeconds, position) },
    };
  } catch {
    return { status: 503, body: { ok: false } };
  }
}

export type WatchOfferClickReply =
  | { status: 401 | 409 | 503; body: { ok: false; error?: string } }
  | { status: 200; body: { ok: true } };

export async function postWatchOfferClickReply(
  token: string | undefined,
  deps: { config?: WebinarConfig; store: WebinarWatchStore; now?: () => Date },
): Promise<WatchOfferClickReply> {
  const config = deps.config ?? SECOND_PAYCHECK_WEBINAR;
  if (!isValidWatchToken(token)) return { status: 401, body: { ok: false } };

  let record: WatchRegistrationRecord | null;
  try {
    record = await deps.store.findByToken(config.slug, token);
  } catch {
    return { status: 503, body: { ok: false } };
  }
  if (!record || record.flagged) return { status: 401, body: { ok: false } };

  const now = deps.now?.() ?? new Date();
  if (!hasPremiereStarted(config.startsAtIso, now)) {
    return { status: 409, body: { ok: false, error: "not_premiered" } };
  }

  try {
    await deps.store.recordOfferClick(record.id, now.toISOString());
    return { status: 200, body: { ok: true } };
  } catch {
    return { status: 503, body: { ok: false } };
  }
}

export type WatchOpenReply =
  | { status: 401 | 410 | 503; body: { ok: false; error?: string } }
  | { status: 200; body: { ok: true } };

/**
 * The watch page was opened with this person's link (sent by the page after it loads, so link
 * checkers that do not run scripts count nothing). Records the opening and visit, and, when the
 * person came from the link in an email (`emailKey`, from the email-link cookie), a click on
 * that email. Statistics only: a failure to record is answered 200 all the same, nothing waits.
 */
export async function postWatchOpenReply(
  token: string | undefined,
  emailKey: string | undefined,
  deps: { config?: WebinarConfig; store: WebinarWatchStore; now?: () => Date },
): Promise<WatchOpenReply> {
  const config = deps.config ?? SECOND_PAYCHECK_WEBINAR;
  const now = deps.now?.() ?? new Date();
  if (hasBriefingClosed(now, config)) return { status: 410, body: { ok: false, error: "briefing_ended" } };
  if (!isValidWatchToken(token)) return { status: 401, body: { ok: false } };

  let record: WatchRegistrationRecord | null;
  try {
    record = await deps.store.findByToken(config.slug, token);
  } catch {
    return { status: 503, body: { ok: false } };
  }
  if (!record || record.flagged) return { status: 401, body: { ok: false } };

  const nowIso = now.toISOString();
  const { recordPageOpen, recordEmailClick } = deps.store;
  const jobs: Promise<void>[] = [];
  if (recordPageOpen) jobs.push(recordPageOpen.call(deps.store, record.id, nowIso));
  if (recordEmailClick && isValidEmailKey(emailKey)) jobs.push(recordEmailClick.call(deps.store, record.id, emailKey, nowIso));
  await Promise.allSettled(jobs);
  return { status: 200, body: { ok: true } };
}
