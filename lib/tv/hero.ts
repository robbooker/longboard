// Rob Booker TV: the home page hero. It features the series (not the newest episode), starts a new
// viewer at Episode 1 and sends a returning viewer to whatever they need to catch up on. Behind the
// title, the series trailer loops silently until the viewer turns the sound on. Safe in the browser
// and on the server.
import type { TvEpisode } from "@/content/tv/financialTomfoolery";
import { tvResumeAt } from "@/lib/tv/progress";
import { tvThumbnailUrl } from "@/lib/tv/stream";

/**
 * The series trailer behind the hero title: its Cloudflare Stream video, its length (seconds) and
 * the second its still is taken from (under the video while it loads, the only picture with reduced
 * motion, and the home page's share picture). 3 s: men at the exchange on the right, dark on the
 * left where the title sits. `loopAt`: the loop starts over at 26 s, before the trailer's own title
 * card (its last few seconds) shows behind our title.
 */
export const TV_SERIES_TRAILER = { streamUid: "3ae277936540ac10be4281b3c950742f", seconds: 30, stillTime: 3, loopAt: 26 } as const;

/** The trailer's still, `width` pixels wide. */
export function tvSeriesTrailerStill(width: number): string {
  return tvThumbnailUrl(TV_SERIES_TRAILER.streamUid, TV_SERIES_TRAILER.stillTime, width);
}

/**
 * What the hero's main button does for this viewer:
 * - "start": a new viewer (nothing saved), Episode 1 from the beginning;
 * - "resume": the episode watched last is part-way through, or the first unfinished one is;
 * - "next": the first episode, in order, they have not finished;
 * - "again": they have finished every episode, Episode 1 from the beginning.
 */
export type TvHeroAction = { kind: "start" | "resume" | "next" | "again"; episode: TvEpisode; at: number };

export function tvHeroAction(
  episodes: readonly TvEpisode[],
  progress: { positions: Record<string, number>; last: string | null; finished: readonly string[] },
): TvHeroAction {
  const ordered = [...episodes].sort((a, b) => a.number - b.number);
  const first = ordered[0];
  const resumeAt = (episode: TvEpisode) => tvResumeAt(episode.durationSeconds, progress.positions[episode.slug]);
  const known = new Set(episodes.map((e) => e.slug));
  const finished = new Set(progress.finished.filter((slug) => known.has(slug)));
  const returning = Object.keys(progress.positions).some((slug) => known.has(slug)) || finished.size > 0 || (progress.last !== null && known.has(progress.last));
  if (!returning) return { kind: "start", episode: first, at: 0 };
  const last = ordered.find((e) => e.slug === progress.last);
  if (last && resumeAt(last) > 0) return { kind: "resume", episode: last, at: resumeAt(last) };
  const next = ordered.find((e) => !finished.has(e.slug));
  if (!next) return { kind: "again", episode: first, at: 0 };
  const at = resumeAt(next);
  return { kind: at > 0 ? "resume" : "next", episode: next, at };
}

/** The main button's words. */
export function tvHeroActionLabel(action: TvHeroAction): string {
  if (action.kind === "resume") return `Resume Episode ${action.episode.number}`;
  if (action.kind === "again") return `Watch again from Episode ${action.episode.number}`;
  return `Play Episode ${action.episode.number}`;
}
