export const UTM_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
] as const;

export type UtmKey = (typeof UTM_KEYS)[number];
export type TrackingPayload = Partial<Record<UtmKey | "referrer", string>>;

export interface StoredFirstTouch {
  savedAt: number;
  tracking: TrackingPayload;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface FirstTouchStorageOptions {
  storage?: StorageLike | null;
  nowMs?: number;
  ttlMs?: number;
}

export const MAX_TRACKING_LEN = 200;
export const FIRST_TOUCH_TTL_DAYS = 30;
export const FIRST_TOUCH_TTL_MS = FIRST_TOUCH_TTL_DAYS * 24 * 60 * 60 * 1000;
export const FIRST_TOUCH_KEY_PREFIX = "wb:first-touch:";

export function firstTouchStorageKey(webinarSlug: string): string {
  return `${FIRST_TOUCH_KEY_PREFIX}${webinarSlug}`;
}

/**
 * Strip lone surrogates and C0/DEL/C1 control characters, trim, and slice by Unicode code points.
 * Matches the client and server webinar tracking sanitizer.
 */
export function sanitizeTrackingCodePoints(
  value: string,
  maxCodePoints = MAX_TRACKING_LEN,
): string {
  const cleaned: string[] = [];
  for (const ch of Array.from(value)) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if ((cp >= 0xd800 && cp <= 0xdfff) || cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) {
      continue;
    }
    cleaned.push(ch);
  }
  return Array.from(cleaned.join("").trim()).slice(0, maxCodePoints).join("");
}

/**
 * Keep only origin + pathname of an http(s) referrer (never query string or fragment).
 */
export function cleanReferrerOriginPath(rawReferrer: string | null | undefined): string | null {
  if (typeof rawReferrer !== "string" || !rawReferrer) return null;
  const cleaned = sanitizeTrackingCodePoints(rawReferrer, 2048);
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const stripped = sanitizeTrackingCodePoints(`${parsed.origin}${parsed.pathname}`, MAX_TRACKING_LEN);
    return stripped || null;
  } catch {
    return null;
  }
}

/**
 * Sanitize an arbitrary tracking object, retaining ONLY the five utm_* fields and referrer origin+path.
 */
export function cleanTrackingPayload(input: Record<string, unknown> | null | undefined): TrackingPayload {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out: TrackingPayload = {};
  for (const key of UTM_KEYS) {
    const raw = input[key];
    if (typeof raw !== "string") continue;
    const value = sanitizeTrackingCodePoints(raw, MAX_TRACKING_LEN);
    if (value) out[key] = value;
  }
  const referrer = cleanReferrerOriginPath(
    typeof input.referrer === "string" ? input.referrer : null,
  );
  if (referrer) out.referrer = referrer;
  return out;
}

/**
 * Extract cleaned utm_* params and referrer origin+path from a URL query string and referrer string.
 */
export function extractTrackingFromUrl(
  search: string,
  rawReferrer?: string | null,
): TrackingPayload {
  const params = new URLSearchParams(search);
  const out: TrackingPayload = {};
  for (const key of UTM_KEYS) {
    const raw = params.get(key);
    const value = raw ? sanitizeTrackingCodePoints(raw, MAX_TRACKING_LEN) : "";
    if (value) out[key] = value;
  }
  const referrer = cleanReferrerOriginPath(rawReferrer);
  if (referrer) out.referrer = referrer;
  return out;
}

export function hasAnyUtm(tracking: TrackingPayload | null | undefined): boolean {
  if (!tracking) return false;
  return UTM_KEYS.some((key) => typeof tracking[key] === "string" && tracking[key].length > 0);
}

export function isFirstTouchExpired(
  savedAt: number,
  nowMs: number,
  ttlMs = FIRST_TOUCH_TTL_MS,
): boolean {
  if (!Number.isFinite(savedAt) || savedAt <= 0) return true;
  if (!Number.isFinite(nowMs) || !Number.isFinite(ttlMs) || ttlMs <= 0) return true;
  return nowMs - savedAt >= ttlMs;
}

export function parseStoredFirstTouch(
  raw: string | null | undefined,
  nowMs: number,
  ttlMs = FIRST_TOUCH_TTL_MS,
): StoredFirstTouch | null {
  if (typeof raw !== "string" || !raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const savedAt = record.savedAt;
  if (typeof savedAt !== "number" || isFirstTouchExpired(savedAt, nowMs, ttlMs)) {
    return null;
  }
  const rawTracking =
    record.tracking && typeof record.tracking === "object" && !Array.isArray(record.tracking)
      ? (record.tracking as Record<string, unknown>)
      : null;
  const tracking = cleanTrackingPayload(rawTracking);
  if (!hasAnyUtm(tracking)) return null;
  return { savedAt, tracking };
}

export function serializeFirstTouch(tracking: TrackingPayload, savedAt: number): string {
  return JSON.stringify({
    savedAt,
    tracking: cleanTrackingPayload(tracking),
  });
}

/**
 * Pure first-touch rule: keep an existing unexpired entry with UTMs; otherwise store the incoming
 * set if it has any UTMs. Never mixes fields across visits.
 */
export function mergeFirstTouch(
  existing: StoredFirstTouch | null,
  incoming: TrackingPayload,
  nowMs: number,
  ttlMs = FIRST_TOUCH_TTL_MS,
): StoredFirstTouch | null {
  if (existing && !isFirstTouchExpired(existing.savedAt, nowMs, ttlMs)) {
    const cleanedExisting = cleanTrackingPayload(existing.tracking);
    if (hasAnyUtm(cleanedExisting)) {
      return { savedAt: existing.savedAt, tracking: cleanedExisting };
    }
  }
  const cleanedIncoming = cleanTrackingPayload(incoming);
  if (hasAnyUtm(cleanedIncoming)) {
    return { savedAt: nowMs, tracking: cleanedIncoming };
  }
  return null;
}

/**
 * Pure submit selection rule:
 * - If the current address bar has any utm_* value, send the current set (today's behaviour).
 * - Otherwise, if an unexpired remembered set exists, send the remembered set as-is.
 * - Never mix fields between current and remembered sets.
 * - If neither has UTMs, send the current set (which may carry the current referrer).
 */
export function pickTrackingForSubmit(
  current: TrackingPayload,
  remembered: StoredFirstTouch | null,
  nowMs: number,
  ttlMs = FIRST_TOUCH_TTL_MS,
): TrackingPayload {
  const cleanedCurrent = cleanTrackingPayload(current);
  if (hasAnyUtm(cleanedCurrent)) {
    return cleanedCurrent;
  }
  if (remembered && !isFirstTouchExpired(remembered.savedAt, nowMs, ttlMs)) {
    const cleanedRemembered = cleanTrackingPayload(remembered.tracking);
    if (hasAnyUtm(cleanedRemembered)) {
      return cleanedRemembered;
    }
  }
  return cleanedCurrent;
}

function resolveStorage(explicit: StorageLike | null | undefined): StorageLike | null {
  if (explicit !== undefined) return explicit;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readFirstTouch(
  webinarSlug: string,
  options: FirstTouchStorageOptions = {},
): StoredFirstTouch | null {
  if (!webinarSlug) return null;
  const storage = resolveStorage(options.storage);
  if (!storage) return null;
  const key = firstTouchStorageKey(webinarSlug);
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? FIRST_TOUCH_TTL_MS;

  let raw: string | null = null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (raw === null) return null;

  const parsed = parseStoredFirstTouch(raw, nowMs, ttlMs);
  if (!parsed) {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore storage errors (private mode, quota, disabled storage).
    }
    return null;
  }
  return parsed;
}

export function captureFirstTouch(
  webinarSlug: string,
  search: string,
  rawReferrer?: string | null,
  options: FirstTouchStorageOptions = {},
): StoredFirstTouch | null {
  if (!webinarSlug) return null;
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? FIRST_TOUCH_TTL_MS;
  const storage = resolveStorage(options.storage);
  const existing = readFirstTouch(webinarSlug, { storage, nowMs, ttlMs });
  if (existing) {
    // First touch wins: never overwrite an existing unexpired entry.
    return existing;
  }

  const incoming = extractTrackingFromUrl(search, rawReferrer);
  const next = mergeFirstTouch(null, incoming, nowMs, ttlMs);
  if (!next) return null;

  if (storage) {
    try {
      storage.setItem(firstTouchStorageKey(webinarSlug), serializeFirstTouch(next.tracking, next.savedAt));
    } catch {
      // Ignore storage errors (private mode, quota, disabled storage).
    }
  }
  return next;
}

export function resolveSubmitTracking(
  webinarSlug: string,
  search: string,
  rawReferrer?: string | null,
  options: FirstTouchStorageOptions = {},
): TrackingPayload {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? FIRST_TOUCH_TTL_MS;
  const current = extractTrackingFromUrl(search, rawReferrer);
  if (hasAnyUtm(current)) {
    return current;
  }
  const remembered = readFirstTouch(webinarSlug, {
    storage: options.storage,
    nowMs,
    ttlMs,
  });
  return pickTrackingForSubmit(current, remembered, nowMs, ttlMs);
}
