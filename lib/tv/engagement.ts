// Rob Booker TV: the rules behind views and like / dislike. Safe in the browser and on the server.
// The database (supabase/migrations/20270110120000_tv_views_likes.sql) enforces the same rules;
// these copies let the page skip requests it knows would not count and let the routes check input.
import { isTvEpisodeSlug } from "@/lib/tv/episodes";

/** A view counts once playback has passed this many seconds. */
export const TV_VIEW_AFTER_SECONDS = 5;
/** One view per viewer per episode in this many hours. */
export const TV_VIEW_WINDOW_HOURS = 6;
export const TV_VIEW_WINDOW_MS = TV_VIEW_WINDOW_HOURS * 60 * 60 * 1000;

/** The anonymous viewer id cookie (a random UUID the server sets). Sent only to /api/tv. */
export const TV_VIEWER_COOKIE = "rbtv_viewer";
export const TV_VIEWER_COOKIE_PATH = "/api/tv";
export const TV_VIEWER_COOKIE_MAX_AGE = 400 * 24 * 60 * 60;

export type TvReaction = -1 | 0 | 1;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isTvViewerId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** Whether a new view counts, given when this viewer's last counted view of the episode was. */
export function tvViewCounts(lastViewAt: Date | number | null | undefined, now: Date | number = Date.now()): boolean {
  if (lastViewAt === null || lastViewAt === undefined) return true;
  const last = typeof lastViewAt === "number" ? lastViewAt : lastViewAt.getTime();
  const at = typeof now === "number" ? now : now.getTime();
  if (!Number.isFinite(last)) return true;
  return at - last >= TV_VIEW_WINDOW_MS;
}

/** Tapping a thumb: the same thumb again clears it, the other thumb switches to it. */
export function tvNextReaction(current: TvReaction, tapped: 1 | -1): TvReaction {
  return current === tapped ? 0 : tapped;
}

export function parseTvReaction(value: unknown): TvReaction | null {
  return value === 1 || value === -1 || value === 0 ? value : null;
}

/** `{ slug }` (and `{ slug, reaction }`) from a request body, or null when anything is off. */
export function parseTvViewBody(body: unknown): { slug: string } | null {
  if (!body || typeof body !== "object") return null;
  const slug = (body as { slug?: unknown }).slug;
  return isTvEpisodeSlug(slug) ? { slug } : null;
}

export function parseTvReactionBody(body: unknown): { slug: string; reaction: TvReaction } | null {
  const view = parseTvViewBody(body);
  const reaction = parseTvReaction((body as { reaction?: unknown } | null)?.reaction);
  return view && reaction !== null ? { slug: view.slug, reaction } : null;
}

export type TvEpisodeStats = { views: number; likes: number };
export type TvStats = {
  episodes: Record<string, TvEpisodeStats>;
  /** This viewer's own reactions (likes 1, dislikes -1); episodes without one are left out. */
  mine: Record<string, 1 | -1>;
};

const count = (value: unknown): number => {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0;
};
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * The public shape of public.tv_stats(): every known episode (0 when it has none yet), only known
 * episodes, whole non-negative counts. Dislike counts are never part of it.
 */
export function shapeTvStats(raw: unknown, slugs: readonly string[]): TvStats {
  const source = record(raw);
  const views = record(source.views);
  const likes = record(source.likes);
  const mineRaw = record(source.mine);
  const episodes: Record<string, TvEpisodeStats> = {};
  const mine: Record<string, 1 | -1> = {};
  for (const slug of slugs) {
    episodes[slug] = { views: count(views[slug]), likes: count(likes[slug]) };
    const reaction = mineRaw[slug];
    if (reaction === 1 || reaction === -1) mine[slug] = reaction;
  }
  return { episodes, mine };
}

/** A whole non-negative count from the database (bigint totals can come back as strings), else null. */
const strictCount = (value: unknown): number | null => {
  const n = typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
};

/**
 * public.tv_record_view()'s answer for the route: { counted, views }, "unknown_viewer", or null
 * when the answer is broken (the route then says 503 rather than sending a made-up 0).
 */
export function readTvViewResult(raw: unknown): { counted: boolean; views: number } | "unknown_viewer" | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  if (source.error === "unknown_viewer") return "unknown_viewer";
  const views = strictCount(source.views);
  if (typeof source.counted !== "boolean" || views === null) return null;
  return { counted: source.counted, views };
}

/** public.tv_set_reaction()'s answer for the route: { likes }, "unknown_viewer", or null when broken. */
export function readTvReactionResult(raw: unknown): { likes: number } | "unknown_viewer" | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  if (source.error === "unknown_viewer") return "unknown_viewer";
  const likes = strictCount(source.likes);
  return likes === null ? null : { likes };
}

/** 1234 -> "1,234 views"; 1 -> "1 view". */
export function tvViewsLabel(views: number): string {
  return `${views.toLocaleString("en-US")} ${views === 1 ? "view" : "views"}`;
}

/**
 * The page's reading of GET /api/tv/stats: null unless every known episode has whole counts, so a
 * broken answer shows no numbers rather than wrong ones.
 */
export function readTvStatsResponse(json: unknown, slugs: readonly string[]): TvStats | null {
  const source = record(json);
  const episodesRaw = record(source.episodes);
  const episodes: Record<string, TvEpisodeStats> = {};
  for (const slug of slugs) {
    const entry = record(episodesRaw[slug]);
    const { views, likes } = entry;
    if (typeof views !== "number" || typeof likes !== "number") return null;
    if (!Number.isSafeInteger(views) || !Number.isSafeInteger(likes) || views < 0 || likes < 0) return null;
    episodes[slug] = { views, likes };
  }
  const mineRaw = record(source.mine);
  const mine: Record<string, 1 | -1> = {};
  for (const slug of slugs) if (mineRaw[slug] === 1 || mineRaw[slug] === -1) mine[slug] = mineRaw[slug] as 1 | -1;
  return { episodes, mine };
}
