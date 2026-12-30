// Rob Booker TV on its own domain. The site lives at /tv in this app; on tv.robbooker.com the
// middleware turns the short addresses ("/", "/series", "/deep-dives", "/closing-bell", either with "/<slug>", "/e/<slug>", "/confirm", "/unsubscribe") into those paths, and nothing else of the
// app (the chat, sign-in, admin pages or other APIs) is reachable on that host.

import type { TvVideoShowPath } from "@/content/tv/videoShows";

export const TV_HOST = "tv.robbooker.com";
export const TV_ORIGIN = `https://${TV_HOST}`;
export const TV_CHAT_ORIGIN = "https://chat.robbooker.com";
export const TV_BASE_PATH = "/tv";
export const TV_ROBOTS_TXT = "User-agent: *\nAllow: /\n";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

/** The only API addresses served on the TV's domain (each named here; any other /api path is a 404). */
export const TV_API_PATHS: ReadonlySet<string> = new Set([
  "/api/tv/stats",
  "/api/tv/view",
  "/api/tv/reaction",
  "/api/tv/subscribe",
  "/api/tv/subscribe/confirm",
  "/api/tv/subscribe/unsubscribe",
]);

function hostname(host: string | null | undefined): string {
  if (typeof host !== "string") return "";
  const first = host.split(",")[0]?.trim().toLowerCase() ?? "";
  return first.replace(/:\d+$/, "").replace(/\.$/, "");
}

export function isTvHost(host: string | null | undefined): boolean {
  return hostname(host) === TV_HOST;
}

export type TvAudience = "public" | "members";

/** TV_AUDIENCE=members: signed-in chat members only. Anything else (or unset): everyone. */
export function tvAudience(env: Readonly<Record<string, string | undefined>> = process.env): TvAudience {
  return String(env.TV_AUDIENCE ?? "").trim().toLowerCase() === "members" ? "members" : "public";
}

export type TvHostRoute =
  | { kind: "pass" }
  | { kind: "rewrite"; pathname: string }
  | { kind: "redirect"; location: string }
  | { kind: "robots" }
  | { kind: "not_found" };

/**
 * What a request on tv.robbooker.com becomes. `search` is the query string with its "?" (or "").
 * Members only (TV_AUDIENCE=members): the chat's sign-in cookie belongs to chat.robbooker.com alone,
 * so the TV cannot see a member here; every page goes to the same place under chat.robbooker.com/tv.
 */
export function tvHostRoute(pathname: string, search = "", audience: TvAudience = "public"): TvHostRoute {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  // Next's own files, the site icon, the TV's API and the watch-only CSP reports.
  if (path.startsWith("/_next/") || path === "/favicon.ico" || path === "/icon.svg") return { kind: "pass" };
  const video = /^(\/tv)?\/(deep-dives|closing-bell)(?:\/(.*))?$/.exec(path);
  if (video) {
    const show = video[2] as TvVideoShowPath, slug = video[3];
    if (slug !== undefined && !SLUG_RE.test(slug)) return { kind: "not_found" };
    const pathname = tvVideoShowHref(false, show, slug);
    if (audience === "members") return { kind: "redirect", location: `${TV_CHAT_ORIGIN}${pathname}${search}` };
    if (video[1]) return { kind: "redirect", location: tvVideoShowHref(true, show, slug) + search };
    return { kind: "rewrite", pathname };
  }
  if (audience === "members") {
    if (path === "/robots.txt") return { kind: "robots" };
    const short = path === "/" ? TV_BASE_PATH : path === "/series" || path === "/confirm" || path === "/unsubscribe" || /^\/e\/[^/]+$/.test(path) ? `${TV_BASE_PATH}${path}` : path;
    return { kind: "redirect", location: `${TV_CHAT_ORIGIN}${short}${search}` };
  }
  if (TV_API_PATHS.has(path) || path === "/api/csp-report") return { kind: "pass" };
  if (path === "/api" || path.startsWith("/api/")) return { kind: "not_found" };
  if (path === "/robots.txt") return { kind: "robots" };
  if (path === "/") return { kind: "rewrite", pathname: TV_BASE_PATH };
  if (path === "/series") return { kind: "rewrite", pathname: `${TV_BASE_PATH}/series` };
  // The confirm and unsubscribe pages from the TV's emails (their API is under /api/tv above).
  if (path === "/confirm" || path === "/unsubscribe") return { kind: "rewrite", pathname: `${TV_BASE_PATH}${path}` };
  const episode = /^\/e\/([^/]+)$/.exec(path);
  if (episode) {
    return SLUG_RE.test(episode[1])
      ? { kind: "rewrite", pathname: `${TV_BASE_PATH}/e/${episode[1]}` }
      : { kind: "not_found" };
  }
  // The long /tv addresses also work here, but the short ones are the real ones.
  if (path === TV_BASE_PATH) return { kind: "redirect", location: `/${search}` };
  if (path === `${TV_BASE_PATH}/series`) return { kind: "redirect", location: `/series${search}` };
  if (path === `${TV_BASE_PATH}/confirm` || path === `${TV_BASE_PATH}/unsubscribe`) return { kind: "redirect", location: `${path.slice(TV_BASE_PATH.length)}${search}` };
  const long = /^\/tv\/e\/([^/]+)$/.exec(path);
  if (long && SLUG_RE.test(long[1])) return { kind: "redirect", location: `/e/${long[1]}${search}` };
  // Anything else (the chat, sign-in, other pages) belongs to the chat's own address.
  return { kind: "redirect", location: `${TV_CHAT_ORIGIN}${path}${search}` };
}

/**
 * The address of the TV home or an episode as the visitor's browser shows it: short on the TV's
 * own domain, under /tv anywhere else (the chat domain, previews, local development).
 */
export function tvHref(onTvHost: boolean, slug?: string | null): string {
  if (onTvHost) return slug ? `/e/${slug}` : "/";
  return slug ? `${TV_BASE_PATH}/e/${slug}` : TV_BASE_PATH;
}

/** The address of the Series page as the visitor's browser shows it (short on the TV's own domain). */
export function tvSeriesHref(onTvHost: boolean): string {
  return onTvHost ? "/series" : `${TV_BASE_PATH}/series`;
}

/** The address of a video show's list (Deep Dives, The Closing Bell), or of one of its videos. */
export function tvVideoShowHref(onTvHost: boolean, show: TvVideoShowPath, slug?: string): string {
  return `${onTvHost ? "" : TV_BASE_PATH}/${show}${slug ? `/${slug}` : ""}`;
}
