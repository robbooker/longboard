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
//  * The server never changes a row the desktop saved. Its own rows carry an item key starting "srv:"
//    (a press release: from the press-release list, or a wire's own release in the stock news) or
//    "srvn:" (a news story from the fallback). Each release is one row: the database skips one the
//    desktop already saved, and when the desktop later saves a release with its own link the server's
//    copy is removed (chat_gainers_news_drop_server_copies, called by the facts route after every
//    desktop read, whatever the switch says). The save also skips a lone release within 60 seconds of a
//    lone desktop one, whatever the headlines say (chat_gainers_news_reworded).
//  * Only a press release is ever the headline under an alert (#436): the database never picks a
//    "srvn:" story, and this part asks for a headline only after saving a recent press release.
//  * Every ticker in today's table is asked when it shows up. A release can reach the source minutes
//    after the stock moves, so a ticker is asked again after 2, 5, 10, 20 and 30 minutes (6 answered
//    asks at most a day) until a press release published since 4 AM New York time today has been seen
//    (and, when on, saved); then it is done for the day.
//  * An ask counts only when the source answered (with releases or with none). A failed ask (no
//    answer, an error, a refused key) is not counted: the ticker is tried again after the same wait,
//    and after NEWS_FAILS_PER_RUN failures a run asks nothing more. So an outage never spends the day's asks.
//  * Before a request goes out, when it may next be tried is written to the job's own list
//    (chat_gainers_lookup_work, kind "news"), so runs never ask early; if that can't be written (the
//    migration isn't applied) nothing is asked. A row remembers which mode wrote it: what shadow mode
//    noted never counts once the switch is "1" (every ticker is asked afresh and saved), and the other way round.
//  * It runs last in a run, after Interactive Brokers and the borrow checks, in what is left of the
//    run's time and never longer than NEWS_CAP_MS. One ticker at a time, NEWS_GAP_MS apart.
import { createHash } from "node:crypto";
import { easternWallToUtc, fmpTime, sameNewsRelease, sourceName, type FmpArticle } from "@/lib/chatNews";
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
/** The waits after the 1st, 2nd, ... answered ask that found no press release from today. One more ask than waits. */
export const NEWS_RETRY_MS = [2, 5, 10, 20, 30].map((minutes) => minutes * 60_000);
export const NEWS_TRIES = NEWS_RETRY_MS.length + 1;
export const NEWS_GAP_MS = 300;
/** The news part runs in what is left of a run's time, and never longer than this. */
export const NEWS_CAP_MS = 10_000;
/** After this many failed asks in one run, the run asks nothing more. */
export const NEWS_FAILS_PER_RUN = 2;
/** The wires whose items are the company's own press release wherever they are listed. */
const WIRE_HOSTS = new Set(["globenewswire.com", "prnewswire.com", "businesswire.com", "accessnewswire.com", "accesswire.com", "newsfilecorp.com"]);
export const NEWS_TIMEOUT_MS = 5_000;
const TICKER = /^[A-Z]{1,5}$/;
/** Lists, law-firm notices and machine-written price notes that say nothing about the company's own news. */
const LOW_VALUE = /\b(shareholder alert|class action|significant losses|contact the firm|investor deadline|investor alert|most active stocks|top (midday|premarket|pre-market|after-hours) (gainers|movers)|stocks moving|sector update|moving average|shares gap (up|down)|short interest)\b/i;
/**
 * Law firms' notices to investors, by the firms' names and stock phrases. Kept narrow so a company's own
 * news about a lawsuit, an investigation or the law firm it hired still gets through.
 */
const LAW_FIRM = /\b(bronstein, gewirtz|pomerantz l|rosen law|rosen, [^,]*(law firm|investor counsel|lawyers)|levi & korsinsky|suewallst|brodsky & smith|halper sadeh|faruqi & faruqi|glancy prongay|kirby mcinerney|bragar eagel|block & leviton|bfa law|sbs law|djs law|schall law|moore law pllc|kessler topaz|hagens berman|robbins (geller|llp)|grabar law|kaplan fox|johnson fistel|holzer & holzer|portnoy law|the gross law|scott\+scott|wolf (haldenstein|popper)|highful law|kahn swick|monteverde & associates|ademi (llp|& )|kuehn law|bernstein liebhard|berger montague|edelson lechtzin|rigrodsky|shareholders foundation|law offices? of .*(investor|shareholder|stockholder|securities|investigation of)|lead plaintiff|(have|you|you['’]ve) suffered losses|(investors|shareholders|stockholders) (with|who lost|who suffered) (\w+ )?(losses|money)|lost money on|who lost money|if you lost money|investor suit|lawsuit alert|sued for securities|investors have opportunity to (lead|join) .*(lawsuit|investigation))/i;
/** A company hiring someone: the verb and the few words after it, so a firm it hired isn't read as the sender. */
const HIRING = /\b(retain(s|ed)|hire(s|d)|engage(s|d|ment of))(\s+[^\s:]+){1,5}/gi;
export function isLawFirmNotice(title: string) {
  return LAW_FIRM.test(title.replace(/&(amp;)+/gi, "&").replace(HIRING, " "));
}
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

/**
 * A server row's key: "srv:" (a press release) or "srvn:" (a news story) and a hash of its link.
 * DilutionTracker's keys never start either way.
 */
export const serverNewsKey = (url: string, kind: "release" | "story" = "release") => `${kind === "release" ? "srv" : "srvn"}:${createHash("sha256").update(url).digest("hex").slice(0, 32)}`;
/** Whether a saved item is a press release (only those can be a headline, and only those end the day's asks). */
export const isPressRelease = (item: { key: string }) => item.key.startsWith("srv:");

function isWire(url: string) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
    return WIRE_HOSTS.has(host) || WIRE_HOSTS.has(host.split(".").slice(-2).join("."));
  } catch {
    return false;
  }
}

/** 4:00 AM New York time on `day` (YYYY-MM-DD), when the job's day starts. */
export function dayStart(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return easternWallToUtc(y, m, d, 4, 0, 0);
}

/**
 * One FMP article as the row the Gainers Table saves ({ key, published_at, source, title, url }, the
 * shape save_chat_gainers_news takes), or null: not this ticker's, no headline, no usable link, no
 * time, older than `keepDays` or dated in the future, or a list / law-firm notice.
 * FMP's times are New York wall-clock times (fmpTime). `from` says which list it came from: an item
 * of the stock news is a story ("srvn:") unless it is a wire's own release.
 */
export function fmpNewsItem(article: FmpArticle, ticker: string, now: number, keepDays = NEWS_KEEP_DAYS, from: "releases" | "stories" = "releases"): GainersNewsItemInput | null {
  if (!article || typeof article !== "object") return null;
  if (typeof article.symbol !== "string" || article.symbol.trim().toUpperCase() !== ticker) return null;
  const title = clean(article.title, 300);
  const url = httpUrl(article.url);
  const time = fmpTime(article.publishedDate);
  if (!title || !url || !Number.isFinite(time) || LOW_VALUE.test(title) || isLawFirmNotice(title)) return null;
  if (time > now + 3_600_000 || time < now - keepDays * DAY_MS) return null;
  const source = sourceName(article.publisher ?? article.site, url).slice(0, 80);
  return { key: serverNewsKey(url, from === "releases" || isWire(url) ? "release" : "story"), published_at: new Date(time).toISOString(), source: VENDOR.test(source) ? "" : source, title, url };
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
  const map = (articles: readonly FmpArticle[], days: number, from: "releases" | "stories" = "releases") => articles.flatMap((article) => fmpNewsItem(article, ticker, now, days, from) ?? []).sort(newestFirst);
  const items: GainersNewsItemInput[] = [];
  const add = (item: GainersNewsItemInput) => {
    if (items.some((other) => other.key === item.key || sameNewsRelease(other.title, at(other), item.title, at(item)))) return false;
    items.push(item);
    return true;
  };
  for (const item of map(releases, NEWS_KEEP_DAYS)) add(item);
  if (!hasRecent(items, now, FRESH_DAYS * DAY_MS)) {
    let added = 0;
    for (const item of map(stories, FRESH_DAYS, "stories")) if (added < FALLBACK_MAX_ITEMS && add(item)) added++;
  }
  return items.sort(newestFirst).slice(0, NEWS_MAX_ITEMS);
}

const hasRecent = (items: readonly GainersNewsItemInput[], now: number, ms: number) => items.some((item) => isPressRelease(item) && at(item) >= now - ms);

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
export function shadowLine(ticker: string, item: GainersNewsItemInput, fetchedAt: number, tries: number, story: boolean) {
  const seconds = Math.round((fetchedAt - at(item)) / 1000);
  return `news shadow ${ticker}: would save "${item.title.slice(0, 120)}" published ${item.published_at} fetched ${new Date(fetchedAt).toISOString()} (${seconds} s after; ask ${tries}${story ? "; a news story, not a press release" : ""})`;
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

/** What a row of the job's list holds for a ticker, as this mode sees it: a row another mode wrote doesn't count. */
function progress(row: LookupWork | undefined, mode: string) {
  return row && row.result?.mode === mode ? { tries: row.tries, done: row.done, nextTryAt: row.nextTryAt } : { tries: 0, done: false, nextTryAt: null };
}

/**
 * The news part of one run. Returns how many tickers were asked. Throws only when the job's own list
 * can't be written (then nothing more is asked this run).
 */
export async function newsPart(deps: NewsPartDeps, day: string, lists: GainersLookupLists, work: LookupWork[], deadline: number): Promise<number> {
  const { store, mode, now, sleep, say } = deps;
  const known = new Map(work.filter((w) => w.kind === "news").map((w) => [w.ticker, w]));
  const result = { mode };
  const since = dayStart(day);
  let asked = 0,
    failed = 0;
  for (const ticker of new Set(lists.tickers)) {
    if (now() >= deadline || failed >= NEWS_FAILS_PER_RUN) break;
    if (!TICKER.test(ticker)) continue;
    const row = progress(known.get(ticker), mode);
    if (row.done || row.tries >= NEWS_TRIES || (row.nextTryAt !== null && now() < row.nextTryAt)) continue;
    if (asked++) await sleep(NEWS_GAP_MS);
    // When it may next be tried is written down first, so a run that dies (or the next minute's run)
    // can't ask early. The ask itself is counted only once the source has answered.
    const started = now();
    const ask = row.tries + 1;
    const wait = NEWS_RETRY_MS[row.tries] ?? NEWS_RETRY_MS[NEWS_RETRY_MS.length - 1];
    await store.saveWork(day, "news", ticker, { tries: row.tries, nextTryAt: started + wait, lastTriedAt: started, done: false, result });
    const read = await readServerNews({ ticker, key: deps.key, fetch: deps.fetch, now: started });
    if (!read.ok) {
      failed++;
      say(`${ticker} news: ${read.reason}; not counted, tried again in ${Math.round(wait / 60_000)} minutes`);
      if (read.stop) break;
      continue;
    }
    const fetchedAt = now();
    await store.saveWork(day, "news", ticker, { tries: ask, result });
    const fresh = read.items.filter((item) => at(item) >= fetchedAt - FRESH_DAYS * DAY_MS);
    // Done for the day only on a press release from today (since 4 AM New York time).
    const today = read.items.some((item) => isPressRelease(item) && at(item) >= since);
    if (mode === "shadow") {
      for (const item of fresh) say(shadowLine(ticker, item, fetchedAt, ask, !isPressRelease(item)));
      say(`news shadow ${ticker}: ${read.items.length} from the last ${NEWS_KEEP_DAYS} days, ${fresh.length} from the last ${FRESH_DAYS}; nothing saved (ask ${ask} of ${NEWS_TRIES}, fetched ${new Date(fetchedAt).toISOString()})`);
    } else if (read.items.length) {
      // An empty answer is never saved: nothing is written and nothing is marked.
      const saved = await deps.saveNews(ticker, read.items).catch(() => null);
      if (saved === null) {
        say(`${ticker} news: couldn't save (ask ${ask} of ${NEWS_TRIES})`);
        continue; // never done without a save
      }
      say(`${ticker} news: ${read.items.length} from the last ${NEWS_KEEP_DAYS} days, ${saved} new or changed (ask ${ask} of ${NEWS_TRIES})`);
      // #436: only a press release may be the headline, never a story from the fallback.
      if (saved > 0 && fresh.some(isPressRelease) && deps.postHeadline) await deps.postHeadline(day, ticker).catch(() => {});
    } else say(`${ticker} news: nothing yet (ask ${ask} of ${NEWS_TRIES})`);
    if (today) await store.saveWork(day, "news", ticker, { done: true, nextTryAt: null, result });
  }
  return asked;
}
