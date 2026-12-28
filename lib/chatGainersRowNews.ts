// #437: a Gainers Table row's press releases. Clicking (or tapping) a row opens a panel under it with
// that stock's releases from the last 30 days, newest first: time, wire and the headline as a link.
// The saved releases only (public.chat_gainers_news, read through public.chat_gainers_news_for):
// DilutionTracker's, as the lookup program saves them once a day per ticker (#387), and, with
// GAINERS_NEWS_ON_SERVER on, the server job's (lib/gainersLookupServerNews.ts). Nothing here reads a
// news source itself. The route is /api/chat/gainers/news?ticker=SYM.
// A public file of the Gainers area (scripts/area-walls/areas.json), for the stage's stock panel only:
// shapes, labels and parsing. Keep it free of database and network code.

import { alertNewsTime } from "@/lib/chatGainersAlertNews";
import { sameNewsRelease } from "@/lib/chatNews";
import { isLawFirmRelease } from "@/lib/lawFirmNotice";

/** How far back a row's panel goes. */
export const ROW_NEWS_DAYS = 30;
/** The most releases one panel lists (the lookup saves at most 50 per read). */
export const ROW_NEWS_MAX = 50;
export const ROW_NEWS_EMPTY = "No press releases in the last 30 days.";
const DAY_MS = 86_400_000;
const TICKER = /^[A-Z][A-Z. ]{0,11}$/;

/** One release as the panel shows it. */
export type GainersRowNewsItem = { key: string; title: string; url: string; source: string; publishedAt: string };
export type GainersRowNewsData = { ticker: string; items: GainersRowNewsItem[] };

/** The ticker asked for, or null when it isn't one the table could show. */
export function rowNewsTicker(value: string | null | undefined) {
  const ticker = typeof value === "string" ? value.trim().toUpperCase() : "";
  return TICKER.test(ticker) ? ticker : null;
}

/** When the panel starts: 30 days before now. */
export function rowNewsSince(now = Date.now()) {
  return new Date(now - ROW_NEWS_DAYS * DAY_MS).toISOString();
}

const optionalHttpUrl = (value: unknown) => {
  if (value === "" || value === null || value === undefined) return "";
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
};

/**
 * The saved rows (chat_gainers_news_for) for one ticker, as the panel lists them: that ticker only,
 * the last 30 days, either an http(s) link or no link (#561), newest first, each release once, at
 * most ROW_NEWS_MAX. Law firms' ads are left out.
 */
export function rowNewsItems(rows: unknown, ticker: string, now = Date.now()): GainersRowNewsItem[] {
  if (!Array.isArray(rows)) return [];
  const since = now - ROW_NEWS_DAYS * DAY_MS;
  const parsed: GainersRowNewsItem[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    if (row.ticker !== ticker) continue;
    const title = typeof row.title === "string" ? row.title.replace(/\s+/g, " ").trim() : "";
    const url = optionalHttpUrl(row.url);
    const at = typeof row.published_at === "string" ? Date.parse(row.published_at) : NaN;
    const key = typeof row.item_key === "string" && row.item_key ? row.item_key : url || "";
    if (!title || url === null || !key || !Number.isFinite(at) || at < since || isLawFirmRelease(title)) continue;
    parsed.push({
      key,
      title,
      url,
      source: typeof row.source === "string" ? row.source.trim() : "",
      publishedAt: new Date(at).toISOString(),
    });
  }
  // Prefer rows that carry a link over linkless copies of the same release (defense-in-depth).
  parsed.sort(
    (a, b) =>
      (b.url ? 1 : 0) - (a.url ? 1 : 0) ||
      Date.parse(b.publishedAt) - Date.parse(a.publishedAt) ||
      a.key.localeCompare(b.key),
  );
  const seen = new Set<string>();
  const items: GainersRowNewsItem[] = [];
  for (const item of parsed) {
    if (seen.has(item.key)) continue;
    const at = Date.parse(item.publishedAt);
    if (items.some((other) => sameNewsRelease(other.title, Date.parse(other.publishedAt), item.title, at))) continue;
    seen.add(item.key);
    items.push(item);
  }
  items.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || a.key.localeCompare(b.key));
  return items.slice(0, ROW_NEWS_MAX);
}

/** A release's time in the panel: "7:02 AM ET" today (Eastern), otherwise "Nov 9, 7:02 AM ET". */
export function rowNewsTime(publishedAt: string, now = Date.now()) {
  return alertNewsTime(publishedAt, new Date(now).toISOString());
}

/** What the route answered, checked on the way into the page. */
export function parseRowNewsData(value: unknown, ticker: string): GainersRowNewsItem[] | null {
  if (!value || typeof value !== "object") return null;
  const body = value as { ticker?: unknown; items?: unknown };
  if (body.ticker !== ticker || !Array.isArray(body.items)) return null;
  const items: GainersRowNewsItem[] = [];
  for (const raw of body.items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const url = optionalHttpUrl(item.url);
    const key = typeof item.key === "string" && item.key ? item.key : url || "";
    if (typeof item.title !== "string" || !item.title || url === null || !key || typeof item.publishedAt !== "string") continue;
    if (!Number.isFinite(Date.parse(item.publishedAt))) continue;
    items.push({
      key,
      title: item.title,
      url,
      source: typeof item.source === "string" ? item.source : "",
      publishedAt: item.publishedAt,
    });
  }
  return items;
}
