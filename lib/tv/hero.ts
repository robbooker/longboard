// Rob Booker TV: the home page hero. It features the series (not the newest episode), starts a new
// viewer at Episode 1 and sends a returning viewer to whatever they need to catch up on. Behind the
// title, a silent preview: a montage of short moments from the episodes (or, once there is one, a
// single trailer video). Safe in the browser and on the server.
import { TV_EPISODES, type TvEpisode } from "@/content/tv/financialTomfoolery";
import { tvResumeAt } from "@/lib/tv/progress";

/** One moment of the series preview: `seconds` long from `start` in the episode `slug`. */
export type TvPreviewMoment = { slug: string; start: number; seconds: number };

/**
 * The series preview behind the hero title. Swap in a trailer by setting `trailer` to its Stream
 * video id and length (seconds): the hero then loops that one video and ignores `moments`.
 * Moments whose episode is not on the site yet are skipped.
 */
export const TV_SERIES_PREVIEW: { trailer: { streamUid: string; seconds: number } | null; moments: readonly TvPreviewMoment[] } = {
  trailer: null,
  moments: [
    { slug: "isaac-le-maire", start: 30, seconds: 6 },
    { slug: "jacob-little", start: 278, seconds: 6 },
    { slug: "jesse-livermore", start: 20, seconds: 6 },
    { slug: "enron", start: 1, seconds: 6 },
  ],
};

/** A clip the hero preview plays: a Stream video from `start` for `seconds`. */
export type TvPreviewClip = { streamUid: string; start: number; seconds: number };

export function tvSeriesPreviewClips(episodes: readonly TvEpisode[] = TV_EPISODES, preview = TV_SERIES_PREVIEW): TvPreviewClip[] {
  if (preview.trailer) return [{ streamUid: preview.trailer.streamUid, start: 0, seconds: preview.trailer.seconds }];
  const clips: TvPreviewClip[] = [];
  for (const moment of preview.moments) {
    const episode = episodes.find((e) => e.slug === moment.slug);
    if (!episode || moment.seconds <= 0 || moment.start < 0 || moment.start >= episode.durationSeconds) continue;
    clips.push({ streamUid: episode.streamUid, start: moment.start, seconds: Math.min(moment.seconds, episode.durationSeconds - moment.start) });
  }
  return clips;
}

/** The first episode in order (the one a new viewer starts with). */
export function tvFirstEpisode(episodes: readonly TvEpisode[] = TV_EPISODES): TvEpisode {
  return episodes.reduce((first, episode) => (episode.number < first.number ? episode : first));
}

/**
 * The hero's still (under the preview, and the only picture when the preview is off) and the home
 * page's share picture: Episode 1's hero frame.
 */
export function tvSeriesHeroStill(episodes: readonly TvEpisode[] = TV_EPISODES): { episode: TvEpisode; time: number } {
  const first = tvFirstEpisode(episodes);
  return { episode: first, time: first.heroTime };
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
