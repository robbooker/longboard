// Rob Booker TV: where each episode was left, kept in this browser (localStorage) for
// "Continue watching". Nothing here is sent to the server.
import type { TvEpisode } from "@/content/tv/financialTomfoolery";

/** Saved spots shorter than this are a start-over, not a "continue". */
export const TV_RESUME_MIN_SECONDS = 15;
/** Within this many seconds of the end counts as finished. */
export const TV_RESUME_END_MARGIN = 20;

const POSITION_KEY = (slug: string) => `rbtv-pos-${slug}`;
const LAST_KEY = "rbtv-last";
const VIEWED_KEY = (slug: string) => `rbtv-viewed-${slug}`;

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
