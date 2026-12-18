// Rob Booker TV: "Up next". When an episode reaches its end credits, a card over the player offers
// the next episode in the series with a countdown that runs to the end of the video; when the video
// ends, the next episode starts by itself. Safe in the browser and on the server.
import type { TvEpisode } from "@/content/tv/financialTomfoolery";

/** An episode without a credits time shows the card for its last 15 seconds. */
export const TV_UP_NEXT_DEFAULT_SECONDS = 15;

/** The episode after this one in the series (by number), or null for the last one (or an unknown slug). */
export function tvNextEpisode(episodes: readonly TvEpisode[], slug: string): TvEpisode | null {
  const ordered = [...episodes].sort((a, b) => a.number - b.number);
  const index = ordered.findIndex((e) => e.slug === slug);
  return index >= 0 && index < ordered.length - 1 ? ordered[index + 1] : null;
}

/**
 * The second the card appears: the episode's end credits when it has a usable credits time
 * (after the start, before the end), otherwise the last 15 seconds. `durationSeconds` is the
 * video's real length when the player knows it, else the episode's listed length.
 */
export function tvUpNextStartsAt(episode: Pick<TvEpisode, "creditsAtSeconds">, durationSeconds: number): number {
  const credits = episode.creditsAtSeconds;
  if (typeof credits === "number" && Number.isFinite(credits) && credits > 0 && credits < durationSeconds) return credits;
  return Math.max(0, durationSeconds - TV_UP_NEXT_DEFAULT_SECONDS);
}

export type TvUpNextCountdown = {
  /** Seconds to the end of the video (not rounded): what the ring shows. */
  left: number;
  /** The whole countdown, credits start to end. */
  total: number;
  /** The number in the ring: whole seconds left, rounded up. */
  shown: number;
};

/**
 * The countdown at `at` seconds into the video, or null when the card is not due (before the
 * credits, or no time yet). It runs on the video's own clock, so pausing the video pauses it.
 */
export function tvUpNextCountdown(episode: Pick<TvEpisode, "creditsAtSeconds">, durationSeconds: number, at: number): TvUpNextCountdown | null {
  if (!Number.isFinite(at) || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
  const startsAt = tvUpNextStartsAt(episode, durationSeconds);
  if (at < startsAt) return null;
  const left = Math.max(0, durationSeconds - at);
  return { left, total: durationSeconds - startsAt, shown: Math.ceil(left) };
}

/**
 * The seconds a screen reader is told (through a polite live region): the countdown when the card
 * appears (`spoken` is null), then once more when it reaches 5 seconds. Otherwise the words stay
 * the same, so they are not read out every second.
 */
export function tvUpNextSpokenSeconds(spoken: number | null, shown: number): number {
  if (spoken === null) return shown;
  return spoken > 5 && shown <= 5 ? shown : spoken;
}

/** The live region's words. */
export function tvUpNextAnnouncement(next: Pick<TvEpisode, "number" | "title">, seconds: number): string {
  return `Up next: Episode ${next.number}, ${next.title}. Next episode starts in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
}
