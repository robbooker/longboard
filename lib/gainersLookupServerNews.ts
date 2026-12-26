// Gainers Table press releases from the server job (one part of /api/cron/gainers-lookup, beside the
// facts, IB and borrow parts in lib/gainersLookupServer.ts), so the news does not go blank when Rob's
// computer is off. The desktop program's DilutionTracker read (#387) is NOT replaced: it carries on,
// once a day per ticker, and this part never stands in for it.
//
// The switch (the server's environment; the job itself also needs GAINERS_LOOKUP_ON_SERVER=1):
//   GAINERS_NEWS_ON_SERVER   unset or anything else: off. Nothing is asked, nothing changes.
//                            "shadow": asks and LOGS what it would have saved (ticker, each release's
//                            published time, when it was fetched and the seconds between), and writes
//                            nothing members can see. For measuring the delay on a live day.
//                            "1": on. Saves the releases and posts the newest under the stock's first
//                            alert (#436), as a desktop read does.
//   FMP_API_KEY              the key (already used by the News Feed). Without it the part is skipped.
//
// Where the releases come from: FMP's press releases for the ticker (/stable/news/press-releases);
// when that has nothing from the last FRESH_DAYS days, FMP's stock news for it (/stable/news/stock) as a
// fallback, the newest few only. The key goes in the apikey header, never the address, and is never logged.
//
// The rules:
//  * The server never marks a ticker "read today" (chat_gainers_news_checks is the desktop's alone), so
//    the desktop's DilutionTracker read still happens whatever the server found. An empty answer saves
//    nothing at all.
//  * Each release once. The database skips a release the desktop already saved (and gives a linkless
//    desktop copy its link); when the desktop later saves a release with its own link, the server's copy
//    is removed (chat_gainers_news_drop_server_copies, called by the facts route). Server rows carry
//    an item key starting "srv:".
//  * Every ticker in today's table is asked when it shows up. A release can reach the source minutes
//    after the stock moves, so a ticker with nothing from the last NEWS_DONE_MS is asked again after
//    2, 5, 10, 20 and 30 minutes (6 asks at most), then left until tomorrow. Each ask is written to
//    the job's own list BEFORE it goes out (chat_gainers_lookup_work, kind "news"), so runs never ask
//    early; if that can't be written (the migration isn't applied) nothing is asked.
//  * One ticker at a time, NEWS_GAP_MS apart, no new ticker after the part's deadline. A refused key or
//    a busy answer ends the part for this run.
import { createHash } from "node:crypto";
import { fmpTime, sameNewsRelease, sourceName, type FmpArticle } from "@/lib/chatNews";
import type { GainersNewsItemInput } from "@/lib/chatGainersNews";
import type { GainersLookupLists } from "@/lib/chatGainersLookup";
import type { LookupStore, LookupWork } from "@/lib/gainersLookupStore";

export type ServerNewsMode = "off" | "shadow" | "on";
type Env = Record<string, string | undefined>;

/** The news switch and its key, from the environment. Never logged. */
export function serverNewsEnv(env: Env = process.env): { mode: ServerNewsMode; fmpKey: string | null } {
  const value = (env.GAINERS_NEWS_ON_SERVER ?? "").trim().toLowerCase();
  const key = (env.FMP_API_KEY ?? "").trim();
  return { mode: value === "1" ? "on" : value === "shadow" ? "shadow" : "off", fmpKey: key && !/\s/.test(key) ? key : null };
}

const DAY_MS = 86_400_000;
/** How far back releases are kept, and how many: the same as the desktop's read (parse.mjs). */
export const NEWS_KEEP_DAYS = 30;
export const NEWS_MAX_ITEMS = 50;
/** Without a press release this recent, the stock-news fallback is asked; it keeps only stories this recent. */
export const FRESH_DAYS = 3;
export const FALLBACK_MAX_ITEMS = 3;
/** A ticker with a release this recent is done for the day. */
export const NEWS_DONE_MS = DAY_MS;
/** The waits after the 1st, 2nd, ... ask that found nothing recent. One more ask than waits. */
export const NEWS_RETRY_MS = [2, 5, 10, 20, 30].map((minutes) => minutes * 60_000);
export const NEWS_TRIES = NEWS_RETRY_MS.length + 1;
export const NEWS_GAP_MS = 300;
export const NEWS_TIMEOUT_MS = 5_000;
const TICKER = /^[A-Z]{1,5}$/;
/** Lists, law-firm notices and machine-written price notes that say nothing about the company's own news. */
const LOW_VALUE = /\b(shareholder alert|class action|significant losses|contact the firm|investor deadline|investor alert|most active stocks|top (midday|premarket|pre-market|after-hours) (gainers|movers)|stocks moving|sector update|moving average|shares gap (up|down)|short interest)\b/i;
/** The data vendor's own name is never shown as a release's wire. */
const VENDOR = /financial\s*modeling\s*prep|\bfmp\b/i;

const clean = (value: unknown, max: number) => (typeof value === "string" && !value.includes("\0") ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

function httpUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** A server release's key: "srv:" and a hash of its link (DilutionTracker's keys never start "srv:"). */
export const serverNewsKey = (url: string) => `srv:${createHash("sha256").update(url).digest("hex").slice(0, 32)}`;

/**
 * One FMP article as the row the Gainers Table saves ({ key, published_at, source, title, url }, the
 * shape save_chat_gainers_news takes), or null: not this ticker's, no headline, no usable link, no
 * time, older than `keepDays` or dated in the future, or a list / law-firm notice.
 * FMP's times are New York wall-clock times (fmpTime).
 */
export function fmpNewsItem(article: FmpArticle, ticker: string, now: number, keepDays = NEWS_KEEP_DAYS): GainersNewsItemInput | null {
  if (!article || typeof article !== "object") return null;
  if (typeof article.symbol !== "string" || article.symbol.trim().toUpperCase() !== ticker) return null;
  const title = clean(article.title, 300);
  const url = httpUrl(article.url);
  const time = fmpTime(article.publishedDate);
  if (!title || !url || !Number.isFinite(time) || LOW_VALUE.test(title)) return null;
  if (time > now + 3_600_000 || time < now - keepDays * DAY_MS) return null;
  const source = sourceName(article.publisher ?? article.site, url).slice(0, 80);
  return { key: serverNewsKey(url), published_at: new Date(time).toISOString(), source: VENDOR.test(source) ? "" : source, title, url };
}

const at = (item: GainersNewsItemInput) => Date.parse(item.published_at);

/**
 * What one read saves: the press releases of the last 30 days and, only when none of them is from the
 * last FRESH_DAYS days, the newest few stock-news stories from those days. Newest first, each release
 * once (the same link, or the same headline at about the same time: sameNewsRelease), a press release
 * before a story about it, at most NEWS_MAX_ITEMS.
 */
export function serverNewsItems(ticker: string, releases: readonly FmpArticle[], stories: readonly FmpArticle[], now: number): GainersNewsItemInput[] {
  const newestFirst = (a: GainersNewsItemInput, b: GainersNewsItemInput) => at(b) - at(a) || a.key.localeCompare(b.key);
  const map = (articles: readonly FmpArticle[], days: number) => articles.flatMap((article) => fmpNewsItem(article, ticker, now, days) ?? []).sort(newestFirst);
  const items: GainersNewsItemInput[] = [];
  const add = (item: GainersNewsItemInput) => {
    if (items.some((other) => other.key === item.key || sameNewsRelease(other.title, at(other), item.title, at(item)))) return false;
    items.push(item);
    return true;
  };
  for (const item of map(releases, NEWS_KEEP_DAYS)) add(item);
  if (!hasRecent(items, now, FRESH_DAYS * DAY_MS)) {
    let added = 0;
    for (const item of map(stories, FRESH_DAYS)) if (added < FALLBACK_MAX_ITEMS && add(item)) added++;
  }
  return items.sort(newestFirst).slice(0, NEWS_MAX_ITEMS);
}

const hasRecent = (items: readonly GainersNewsItemInput[], now: number, ms: number) => items.some((item) => at(item) >= now - ms);

export type FmpNewsRead = { ok: true; items: GainersNewsItemInput[]; fallback: boolean } | { ok: false; reason: string; stop: boolean };

/** One ticker's read: press releases, then (only when needed) the stock-news fallback. Never throws; never logs the key. */
export async function readServerNews({ ticker, key, fetch, now }: { ticker: string; key: string; fetch: typeof globalThis.fetch; now: number }): Promise<FmpNewsRead> {
  const get = async (path: "press-releases" | "stock", limit: number): Promise<{ articles: FmpArticle[] } | { reason: string; stop: boolean }> => {
    const url = new URL(`https://financialmodelingprep.com/stable/news/${path}`);
    url.searchParams.set("symbols", ticker);
    url.searchParams.set("limit", String(limit));
    try {
      const response = await fetch(url.toString(), { headers: { apikey: key }, cache: "no-store", signal: AbortSignal.timeout(NEWS_TIMEOUT_MS) });
      if (!response.ok) return { reason: `the source answered ${response.status}`, stop: [401, 402, 403, 429].includes(response.status) };
      const body = (await response.json()) as unknown;
      return Array.isArray(body) ? { articles: body as FmpArticle[] } : { reason: "the source's answer wasn't a list", stop: false };
    } catch (error) {
      return { reason: error instanceof Error && error.name === "TimeoutError" ? "the source took too long" : "the source couldn't be reached", stop: false };
    }
  };
  const releases = await get("press-releases", NEWS_MAX_ITEMS);
  if ("reason" in releases) return { ok: false, ...releases };
  if (hasRecent(serverNewsItems(ticker, releases.articles, [], now), now, FRESH_DAYS * DAY_MS)) return { ok: true, items: serverNewsItems(ticker, releases.articles, [], now), fallback: false };
  const stories = await get("stock", 20);
  // The fallback failing doesn't lose the (older) press releases already read.
  if ("reason" in stories) return stories.stop ? { ok: false, ...stories } : { ok: true, items: serverNewsItems(ticker, releases.articles, [], now), fallback: false };
  const items = serverNewsItems(ticker, releases.articles, stories.articles, now);
  return { ok: true, items, fallback: items.length > serverNewsItems(ticker, releases.articles, [], now).length };
}

/** The line shadow mode logs for one would-be saved release: when it was published, when it was fetched, and the seconds between. */
export function shadowLine(ticker: string, item: GainersNewsItemInput, fetchedAt: number, tries: number, fallback: boolean) {
  const seconds = Math.round((fetchedAt - at(item)) / 1000);
  return `news shadow ${ticker}: would save "${item.title.slice(0, 120)}" published ${item.published_at} fetched ${new Date(fetchedAt).toISOString()} (${seconds} s after; ask ${tries}${fallback ? "; from the fallback" : ""})`;
}

export type NewsPartDeps = {
  store: LookupStore;
  mode: Exclude<ServerNewsMode, "off">;
  key: string;
  fetch: typeof globalThis.fetch;
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
  say: (line: string) => void;
  /** Saves one ticker's releases WITHOUT marking it read for the day; how many rows were added or changed, null when it couldn't be saved. */
  saveNews: (ticker: string, items: GainersNewsItemInput[]) => Promise<number | null>;
  /** #436: the newest release under the stock's first alert today (the database posts at most one a day). */
  postHeadline?: (day: string, ticker: string) => Promise<unknown>;
};

/**
 * The news part of one run. Returns how many tickers were asked. Throws only when the job's own list
 * can't be written (then nothing more is asked this run).
 */
export async function newsPart(deps: NewsPartDeps, day: string, lists: GainersLookupLists, work: LookupWork[], deadline: number): Promise<number> {
  const { store, mode, now, sleep, say } = deps;
  const known = new Map(work.filter((w) => w.kind === "news").map((w) => [w.ticker, w]));
  let asked = 0;
  for (const ticker of new Set(lists.tickers)) {
    if (now() >= deadline) break;
    if (!TICKER.test(ticker)) continue;
    const row = known.get(ticker);
    if (row && (row.done || row.tries >= NEWS_TRIES || (row.nextTryAt !== null && now() < row.nextTryAt))) continue;
    if (asked++) await sleep(NEWS_GAP_MS);
    // The ask is written down first, with its wait, so a run that dies (or the next minute's run) can't ask early.
    const tries = (row?.tries ?? 0) + 1;
    const started = now();
    await store.saveWork(day, "news", ticker, { tries, nextTryAt: started + (NEWS_RETRY_MS[tries - 1] ?? DAY_MS), lastTriedAt: started, done: false });
    const read = await readServerNews({ ticker, key: deps.key, fetch: deps.fetch, now: started });
    if (!read.ok) {
      say(`${ticker} news: ${read.reason} (ask ${tries} of ${NEWS_TRIES})`);
      if (read.stop) break;
      continue;
    }
    const fetchedAt = now();
    const recent = hasRecent(read.items, fetchedAt, NEWS_DONE_MS);
    if (mode === "shadow") {
      const fresh = read.items.filter((item) => at(item) >= fetchedAt - FRESH_DAYS * DAY_MS);
      for (const item of fresh) say(shadowLine(ticker, item, fetchedAt, tries, read.fallback));
      say(`news shadow ${ticker}: ${read.items.length} from the last ${NEWS_KEEP_DAYS} days, ${fresh.length} from the last ${FRESH_DAYS}; nothing saved (ask ${tries} of ${NEWS_TRIES}, fetched ${new Date(fetchedAt).toISOString()})`);
    } else if (read.items.length) {
      // An empty answer is never saved: nothing is written and nothing is marked.
      const saved = await deps.saveNews(ticker, read.items).catch(() => null);
      if (saved === null) {
        say(`${ticker} news: couldn't save (ask ${tries} of ${NEWS_TRIES})`);
        continue;
      }
      say(`${ticker} news: ${read.items.length} releases from the last ${NEWS_KEEP_DAYS} days, ${saved} new or changed (ask ${tries} of ${NEWS_TRIES})`);
      if (saved > 0 && deps.postHeadline) await deps.postHeadline(day, ticker).catch(() => {});
    } else say(`${ticker} news: nothing yet (ask ${tries} of ${NEWS_TRIES})`);
    if (recent) await store.saveWork(day, "news", ticker, { done: true, nextTryAt: null });
  }
  return asked;
}
