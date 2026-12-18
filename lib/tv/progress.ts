// Rob Booker TV: where each episode was left and which were finished, kept in this browser
// (localStorage) for "Continue watching" and the home page's next episode. Nothing here is sent to
// the server.
import type { TvEpisode } from "@/content/tv/financialTomfoolery";

/** Saved spots shorter than this are a start-over, not a "continue". */
export const TV_RESUME_MIN_SECONDS = 15;
/** Within this many seconds of the end counts as finished. */
export const TV_RESUME_END_MARGIN = 20;
/** Seconds of real playing (not jumps along the timeline) in one sitting before reaching the end counts as watching it. */
export const TV_FINISH_PLAYED_SECONDS = 60;

/**
 * Whether reaching `at` (the end margin, or the end) counts as having watched the episode: only
 * after real playing in this sitting, so a jump to the end does not mark it finished. Short
 * episodes need a quarter of their length.
 */
export function tvCountsAsFinished(durationSeconds: number, at: number, playedSeconds: number): boolean {
  return at >= durationSeconds - TV_RESUME_END_MARGIN && playedSeconds >= Math.min(TV_FINISH_PLAYED_SECONDS, durationSeconds / 4);
}

/**
 * What to remember when the viewer is at `at` (stopping, or every few seconds while playing):
 * `save` is the spot to store (null: keep whatever is saved now) and `finished` whether the episode
 * now counts as watched. `watchedSeconds` is this sitting's real playing plus the spot it resumed
 * from. At the end (or in the end credits) the spot goes back to 0 only when the episode counts as
 * finished; a jump there keeps the spot they had. Less than a whole second in saves nothing.
 */
export function tvPlaceToSave(durationSeconds: number, at: number, ended: boolean, watchedSeconds: number): { save: number | null; finished: boolean } {
  const time = ended ? durationSeconds : at;
  if (!Number.isFinite(time)) return { save: null, finished: false };
  if (time >= durationSeconds - TV_RESUME_END_MARGIN) {
    const finished = tvCountsAsFinished(durationSeconds, time, watchedSeconds);
    return { save: finished ? 0 : null, finished };
  }
  return { save: Math.floor(time) >= 1 ? time : null, finished: false };
}

const POSITION_KEY = (slug: string) => `rbtv-pos-${slug}`;
const LAST_KEY = "rbtv-last";
const VIEWED_KEY = (slug: string) => `rbtv-viewed-${slug}`;
const FINISHED_KEY = (slug: string) => `rbtv-done-${slug}`;

/** Where Play starts: the saved spot when it is a real "continue", otherwise the beginning. */
export function tvResumeAt(durationSeconds: number, saved: number | null | undefined): number {
  const at = typeof saved === "number" && Number.isFinite(saved) ? Math.floor(saved) : 0;
  return at >= TV_RESUME_MIN_SECONDS && at <= durationSeconds - TV_RESUME_END_MARGIN ? at : 0;
}

export type TvContinueItem = { episode: TvEpisode; at: number };

/** "Continue watching": the last episode watched first, then the others, only ones part-way through. */
export function tvContinueList(episodes: readonly TvEpisode[], positions: Record<string, number>, last: string | null): TvContinueItem[] {
  const ordered = [...episodes].sort((a, b) => (a.slug === last ? -1 : b.slug === last ? 1 : a.number - b.number));
  return ordered
    .map((episode) => ({ episode, at: tvResumeAt(episode.durationSeconds, positions[episode.slug]) }))
    .filter((item) => item.at > 0);
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readTvPositions(episodes: readonly TvEpisode[]): { positions: Record<string, number>; last: string | null } {
  const store = storage();
  const positions: Record<string, number> = {};
  if (!store) return { positions, last: null };
  try {
    for (const episode of episodes) {
      const value = Number(store.getItem(POSITION_KEY(episode.slug)));
      if (Number.isFinite(value) && value > 0) positions[episode.slug] = value;
    }
    return { positions, last: store.getItem(LAST_KEY) };
  } catch {
    return { positions, last: null };
  }
}

export function saveTvPosition(slug: string, seconds: number): void {
  try {
    storage()?.setItem(POSITION_KEY(slug), String(Math.max(0, Math.floor(seconds))));
    storage()?.setItem(LAST_KEY, slug);
  } catch {
    // Private browsing or a full store: Continue watching just won't remember.
  }
}

/**
 * Episodes this browser has watched to the end (for the home page's "Next up"). Only the finished
 * mark counts: a saved spot of 0 is not proof (earlier versions also saved 0 for a play that never
 * got going).
 */
export function readTvFinished(episodes: readonly TvEpisode[]): string[] {
  const store = storage();
  if (!store) return [];
  try {
    return episodes.filter((episode) => store.getItem(FINISHED_KEY(episode.slug)) === "1").map((episode) => episode.slug);
  } catch {
    return [];
  }
}

export function saveTvFinished(slug: string): void {
  try {
    storage()?.setItem(FINISHED_KEY(slug), "1");
  } catch {
    // Nothing to do: the home page just won't know this one was finished.
  }
}

/** "Watch again": forget which episodes were finished, so the series counts from Episode 1 again. */
export function clearTvFinished(episodes: readonly TvEpisode[]): void {
  const store = storage();
  if (!store) return;
  try {
    for (const episode of episodes) store.removeItem(FINISHED_KEY(episode.slug));
  } catch {
    // Private browsing or a blocked store: nothing was remembered anyway.
  }
}

/** When this browser last had a view of the episode counted (ms), or null. */
export function readTvViewedAt(slug: string): number | null {
  try {
    const value = Number(storage()?.getItem(VIEWED_KEY(slug)));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function saveTvViewedAt(slug: string, at: number): void {
  try {
    storage()?.setItem(VIEWED_KEY(slug), String(at));
  } catch {
    // Nothing to do: the server still counts at most one view per 6 hours.
  }
}
