// Rob Booker TV: lookups over the show's content module. Safe in the browser and on the server.
import { TV_EPISODES, type TvEpisode } from "@/content/tv/financialTomfoolery";

export const TV_EPISODE_SLUGS: readonly string[] = TV_EPISODES.map((episode) => episode.slug);

/** True only for the slug of an episode that exists (exact match, nothing trimmed or lower-cased). */
export function isTvEpisodeSlug(value: unknown): value is string {
  return typeof value === "string" && TV_EPISODE_SLUGS.includes(value);
}

export function tvEpisodeBySlug(slug: string): TvEpisode | null {
  return TV_EPISODES.find((episode) => episode.slug === slug) ?? null;
}

/** The newest episode (highest number): the one the home page features. */
export function tvNewestEpisode(): TvEpisode {
  return TV_EPISODES.reduce((newest, episode) => (episode.number > newest.number ? episode : newest));
}

/** 75 -> "1:15"; 3725 -> "1:02:05". */
export function tvClock(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** Index of the chapter playing at `seconds` (the last one that has started). */
export function tvChapterIndexAt(episode: Pick<TvEpisode, "chapters">, seconds: number): number {
  let index = 0;
  episode.chapters.forEach((chapter, i) => {
    if (seconds >= chapter.start) index = i;
  });
  return index;
}
