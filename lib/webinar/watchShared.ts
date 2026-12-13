/**
 * Browser-safe watch helpers, constants, and types.
 * Zero Node imports and zero config imports so client components can safely import from here.
 */

export const MAX_WATCH_POSITION_SECONDS = 43_200;
export const SEEK_AHEAD_TOLERANCE_SECONDS = 2;

/**
 * Decide whether a seek target should be clamped back to the furthest watched position.
 * Returns the clamped position when `allowSeekAhead` is false and `targetSeconds` is more
 * than 2 seconds past `furthestSeconds`; otherwise returns null (seek is allowed).
 */
export function clampSeekTarget(
  targetSeconds: number,
  furthestSeconds: number,
  allowSeekAhead: boolean,
): number | null {
  if (allowSeekAhead) return null;
  if (!Number.isFinite(targetSeconds)) return null;
  const safeFurthest = Number.isFinite(furthestSeconds) && furthestSeconds > 0 ? furthestSeconds : 0;
  if (targetSeconds > safeFurthest + SEEK_AHEAD_TOLERANCE_SECONDS) {
    return safeFurthest;
  }
  return null;
}

export interface WatchMediaPayload {
  introVideoUrl: string | null;
  mainVideoUrl: string | null;
  offerAtSeconds: number | null;
  offerUrl: string | null;
  offerLabel: string;
  allowSeekAhead: boolean;
  resumeSeconds: number;
}

export type WatchPageData =
  | { access: false }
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
