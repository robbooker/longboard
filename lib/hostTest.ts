// Pure helpers for the private owner-only Host Test page (Stage 1).
// No server or LiveKit imports so this file can be used on both server and client and unit-tested directly.

/**
 * Isolated LiveKit room for host testing.
 * MUST NOT start with "chat-": chatRoomOfStageVideoRoom() only recognizes "chat-<slug>",
 * which keeps this room invisible to members (no LIVE badge, no notices, no attendance).
 */
export const HOST_TEST_ROOM = "hosttest";

export const HOST_TEST_SEND_IDENTITY = "host-test-send";
export const HOST_TEST_WATCH_IDENTITY_PREFIX = "host-test-watch-";
export const HOST_TEST_TOKEN_TTL_SECONDS = 10 * 60;
export const HOST_TEST_CLOCK_TRACK_NAME = "clock";
export const HOST_TEST_CLOCK_TOPIC = "host-test-clock";

/** Epoch for 40-bit millisecond timestamps (2020-01-01T00:00:00.000Z). Covers 2020 through 2054. */
export const HOST_TEST_CLOCK_EPOCH_MS = Date.UTC(2020, 0, 1);
export const HOST_TEST_CLOCK_DATA_BITS = 40;
export const HOST_TEST_CLOCK_MAX_OFFSET_MS = 2 ** HOST_TEST_CLOCK_DATA_BITS - 1;

/** Asymmetric guard patterns with both 0 and 1 at each end for adaptive threshold & false-frame rejection. */
export const HOST_TEST_CLOCK_LEFT_GUARD = [1, 0, 1, 0] as const;
export const HOST_TEST_CLOCK_RIGHT_GUARD = [0, 1, 0, 1] as const;
export const HOST_TEST_CLOCK_TOTAL_CELLS =
  HOST_TEST_CLOCK_LEFT_GUARD.length + HOST_TEST_CLOCK_DATA_BITS + HOST_TEST_CLOCK_RIGHT_GUARD.length;

/** Canvas dimensions and strip geometry for the coded clock video track. */
export const HOST_TEST_CLOCK_CANVAS_WIDTH = 320;
export const HOST_TEST_CLOCK_CANVAS_HEIGHT = 180;
export const HOST_TEST_CLOCK_STRIP_X = 16;
export const HOST_TEST_CLOCK_STRIP_Y = 20;
export const HOST_TEST_CLOCK_CELL_WIDTH = 6; // 48 * 6 = 288px, centered in 320px (16px quiet zone each side)
export const HOST_TEST_CLOCK_STRIP_HEIGHT = 72;

export const HOST_TEST_MAX_HISTORY_SAMPLES = 1_800; // ~30 minutes at 1 sample/sec
export const HOST_TEST_DELAY_WINDOW_MS = 30_000;
export const HOST_TEST_FRAME_GAP_MS = 500;

export type HostTestRole = "send" | "watch";

export function parseHostTestRole(value: unknown): HostTestRole | null {
  return value === "send" || value === "watch" ? value : null;
}

export function parseHostTestMode(value: unknown): HostTestRole {
  return value === "watch" ? "watch" : "send";
}

export function hostTestWatchIdentity(randomHex: string): string {
  return `${HOST_TEST_WATCH_IDENTITY_PREFIX}${randomHex}`;
}

export type Bit = 0 | 1;

/**
 * Encodes a Unix epoch timestamp (ms) into 48 bits:
 * [4-bit left guard][40-bit MSB-first offset from 2020-01-01 UTC][4-bit right guard].
 * Returns null if timestampMs is outside the representable range [2020, 2054].
 */
export function encodeClockBits(timestampMs: number): Bit[] | null {
  if (!Number.isFinite(timestampMs)) return null;
  const offset = Math.round(timestampMs) - HOST_TEST_CLOCK_EPOCH_MS;
  if (offset < 0 || offset > HOST_TEST_CLOCK_MAX_OFFSET_MS) return null;

  const bits: Bit[] = [...HOST_TEST_CLOCK_LEFT_GUARD];
  // Plain JS numbers are exact integers up to 2^53 - 1 (53 bits), so 40-bit math is exact.
  const dataBits: Bit[] = new Array(HOST_TEST_CLOCK_DATA_BITS);
  let rem = offset;
  for (let i = HOST_TEST_CLOCK_DATA_BITS - 1; i >= 0; i--) {
    dataBits[i] = rem % 2 === 1 ? 1 : 0;
    rem = Math.floor(rem / 2);
  }
  bits.push(...dataBits, ...HOST_TEST_CLOCK_RIGHT_GUARD);
  return bits;
}

/**
 * Decodes 48 bits back into a Unix epoch timestamp (ms), verifying both guard patterns.
 * Returns null if length or guard patterns do not match.
 */
export function decodeClockBits(bits: readonly number[]): number | null {
  if (bits.length !== HOST_TEST_CLOCK_TOTAL_CELLS) return null;

  for (let i = 0; i < HOST_TEST_CLOCK_LEFT_GUARD.length; i++) {
    if (bits[i] !== HOST_TEST_CLOCK_LEFT_GUARD[i]) return null;
  }
  const rightStart = HOST_TEST_CLOCK_LEFT_GUARD.length + HOST_TEST_CLOCK_DATA_BITS;
  for (let i = 0; i < HOST_TEST_CLOCK_RIGHT_GUARD.length; i++) {
    if (bits[rightStart + i] !== HOST_TEST_CLOCK_RIGHT_GUARD[i]) return null;
  }

  let val = 0;
  for (let i = 0; i < HOST_TEST_CLOCK_DATA_BITS; i++) {
    const bit = bits[HOST_TEST_CLOCK_LEFT_GUARD.length + i];
    if (bit !== 0 && bit !== 1) return null;
    val = val * 2 + bit;
  }
  return HOST_TEST_CLOCK_EPOCH_MS + val;
}

/**
 * Decodes 48 cell luminance values (0..255) into a Unix epoch timestamp (ms).
 * Uses the guard cells to compute an adaptive midpoint threshold and rejects low-contrast frames
 * or frames whose guard cells do not cleanly separate black vs white.
 */
export function decodeClockLumas(lumas: readonly number[], minContrast = 60): number | null {
  if (lumas.length !== HOST_TEST_CLOCK_TOTAL_CELLS) return null;

  const guardHighs: number[] = [];
  const guardLows: number[] = [];
  for (let i = 0; i < HOST_TEST_CLOCK_LEFT_GUARD.length; i++) {
    const luma = lumas[i];
    if (!Number.isFinite(luma)) return null;
    if (HOST_TEST_CLOCK_LEFT_GUARD[i] === 1) guardHighs.push(luma);
    else guardLows.push(luma);
  }
  const rightStart = HOST_TEST_CLOCK_LEFT_GUARD.length + HOST_TEST_CLOCK_DATA_BITS;
  for (let i = 0; i < HOST_TEST_CLOCK_RIGHT_GUARD.length; i++) {
    const luma = lumas[rightStart + i];
    if (!Number.isFinite(luma)) return null;
    if (HOST_TEST_CLOCK_RIGHT_GUARD[i] === 1) guardHighs.push(luma);
    else guardLows.push(luma);
  }

  const minHigh = Math.min(...guardHighs);
  const maxLow = Math.max(...guardLows);
  if (minHigh - maxLow < minContrast) return null;

  const threshold = (minHigh + maxLow) / 2;
  const bits: Bit[] = lumas.map((luma) => (luma >= threshold ? 1 : 0));
  return decodeClockBits(bits);
}

export type ClockPingMessage = { type: "ping"; id: number; t0: number };
export type ClockPongMessage = { type: "pong"; id: number; t0: number; t1: number };
export type ClockSyncMessage = ClockPingMessage | ClockPongMessage;

export function parseClockMessage(raw: string): ClockSyncMessage | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return null;
    const { type, id, t0, t1 } = parsed;
    if (typeof id !== "number" || !Number.isFinite(id)) return null;
    if (typeof t0 !== "number" || !Number.isFinite(t0)) return null;
    if (type === "ping") return { type: "ping", id, t0 };
    if (type === "pong" && typeof t1 === "number" && Number.isFinite(t1)) {
      return { type: "pong", id, t0, t1 };
    }
    return null;
  } catch {
    return null;
  }
}

export type ClockSyncSample = {
  t0: number;
  t1: number;
  t2: number;
  rttMs: number;
  /** Offset in ms such that senderClock ≈ watchClock + offsetMs. */
  offsetMs: number;
};

/**
 * Computes one clock-sync measurement from a ping/pong exchange:
 * watch sent ping at t0, sender replied with its Date.now() as t1, watch received pong at t2.
 * offset = t1 - (t0 + rtt / 2).
 */
export function computeClockSample(
  t0: number,
  t1: number,
  t2: number,
  maxRttMs = 10_000,
): ClockSyncSample | null {
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || !Number.isFinite(t2)) return null;
  const rttMs = t2 - t0;
  if (rttMs < 0 || rttMs > maxRttMs) return null;
  const offsetMs = t1 - (t0 + rttMs / 2);
  return { t0, t1, t2, rttMs, offsetMs };
}

/** Picks the reply with the smallest round-trip time from a burst of ping/pong samples. */
export function pickBestClockSync(samples: readonly ClockSyncSample[]): ClockSyncSample | null {
  if (!samples.length) return null;
  let best = samples[0];
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].rttMs < best.rttMs) best = samples[i];
  }
  return best;
}

/**
 * Estimates one-way glass-to-glass video delay in ms.
 * senderFrameMs is decoded from the clock video track (on sender's clock).
 * watchNowMs is watch's Date.now() when that frame is rendered.
 * offsetMs is senderClock - watchClock.
 */
export function computeOneWayDelayMs(senderFrameMs: number, watchNowMs: number, offsetMs: number): number {
  return watchNowMs + offsetMs - senderFrameMs;
}

export type WindowStats = {
  count: number;
  current: number;
  min: number;
  median: number;
  max: number;
};

export function summarizeWindow(values: readonly number[]): WindowStats | null {
  const clean = values.filter((v) => Number.isFinite(v));
  if (!clean.length) return null;
  const sorted = [...clean].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    count: clean.length,
    current: clean[clean.length - 1],
    min: sorted[0],
    median,
    max: sorted[sorted.length - 1],
  };
}

/** Computes bitrate in bits per second from two byte-counter snapshots. */
export function computeBitrateBps(
  prevBytes: number | undefined,
  currBytes: number | undefined,
  prevTimestampMs: number | undefined,
  currTimestampMs: number | undefined,
): number | null {
  if (
    prevBytes === undefined ||
    currBytes === undefined ||
    prevTimestampMs === undefined ||
    currTimestampMs === undefined
  ) {
    return null;
  }
  const dtMs = currTimestampMs - prevTimestampMs;
  const dBytes = currBytes - prevBytes;
  if (!(dtMs > 0) || dBytes < 0) return null;
  return (dBytes * 8 * 1000) / dtMs;
}

/**
 * Computes average milliseconds per event from two cumulative (seconds, count) pairs.
 * Used for both encode time per frame (`totalEncodeTime / framesEncoded`)
 * and jitter buffer delay (`jitterBufferDelay / jitterBufferEmittedCount`).
 */
export function computeDeltaAverageMs(
  prevSeconds: number | undefined,
  currSeconds: number | undefined,
  prevCount: number | undefined,
  currCount: number | undefined,
): number | null {
  if (
    prevSeconds === undefined ||
    currSeconds === undefined ||
    prevCount === undefined ||
    currCount === undefined
  ) {
    return null;
  }
  const dCount = currCount - prevCount;
  const dSec = currSeconds - prevSeconds;
  if (!(dCount > 0) || dSec < 0) return null;
  return (dSec / dCount) * 1000;
}

/** Formats a Unix epoch ms timestamp as local wall-clock HH:MM:SS.mmm. */
export function formatWallClockMs(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const mmm = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${mmm}`;
}

/** Pure helper to append an item to a capped rolling list (oldest dropped). */
export function pushCapped<T>(list: readonly T[], item: T, maxLength: number): T[] {
  if (list.length < maxLength) return [...list, item];
  return [...list.slice(list.length - maxLength + 1), item];
}
