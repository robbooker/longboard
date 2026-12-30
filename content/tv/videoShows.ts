import { CLOSING_BELL } from "./closingBell";
import { DEEP_DIVES, DEEP_DIVES_TAGLINE } from "./deepDives";

/** One video of a show that is a plain list of videos (no seasons, chapters or "up next"). */
export type TvVideo = {
  slug: string;
  title: string;
  /** Numbered shows put it before the title in the list. */
  number?: number;
  tickers: string[];
  streamUid: string;
  runtime: string;
  durationSeconds: number;
  date: string;
  posterTime: number;
  shortDescription: string;
  description: string;
  disclosure: string;
  report?: { label: string; href: string; note: string };
};

export type TvVideoShowPath = "deep-dives" | "closing-bell";

export type TvVideoShow = {
  /** The show's address: /<path>, and /<path>/<slug> for a video. */
  path: TvVideoShowPath;
  name: string;
  tagline: string;
  /** The link back to the list, on a video's page. */
  all: string;
  /** Newest first. */
  videos: readonly TvVideo[];
};

export const DEEP_DIVES_SHOW: TvVideoShow = {
  path: "deep-dives",
  name: "Deep Dives",
  tagline: DEEP_DIVES_TAGLINE,
  all: "All Deep Dives",
  videos: DEEP_DIVES,
};

export const CLOSING_BELL_SHOW: TvVideoShow = {
  path: "closing-bell",
  name: "The Closing Bell",
  tagline: "The trading day in about a minute.",
  all: "All days",
  videos: CLOSING_BELL,
};
