import { createChatAdminClient } from "@/lib/chatAdmin";
import { gainersAuthorized } from "@/lib/chatGainers";
import { parseGainersBorrow } from "@/lib/chatGainersBorrow";
import { parseGainersIb } from "@/lib/chatGainersIb";
import { dropServerNewsCopies, gainersLookupLists, saveGainersBorrow, saveGainersFacts, saveGainersIb } from "@/lib/chatGainersLookup";
import { serverNewsEnv } from "@/lib/gainersLookupServerNews";
import { parseGainersNews } from "@/lib/chatGainersNews";
import { postGainersAlertNews } from "@/lib/chatGainersAlertNews";
import { publishRoomEventAfterResponse } from "@/lib/chatRealtimePublish";
import { easternDay, parseGainersFacts } from "@/lib/chatGainersFacts";
import { createLookupStore, pageFallbackNeeds, serverHandOver } from "@/lib/gainersLookupStore";
import { NextRequest, NextResponse } from "next/server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_BODY_BYTES = 32_768;
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** #371: the lookup program's own token. It reaches only this route: today's tickers and their facts. */
function refused(request: NextRequest) {
  const secret = process.env.CHAT_GAINERS_LOOKUP_TOKEN;
  if (!secret || secret.length < 32) return json({ error: "lookup_not_configured" }, 503);
  if (!gainersAuthorized(request.headers.get("authorization"), secret))
    return json({ error: "unauthorized" }, 401);
  return null;
}

/**
 * GET: today's (Eastern) gainers tickers that still need a lookup, newest alert first.
 * #373: and, in `borrow`, the ones due a TradeZero borrow check (#480: only those with no answer for
 * today yet: one check per stock per day). Without the borrow table (not migrated yet) that list is empty.
 * #376: and, in `tickers`, every ticker in today's table (the Interactive Brokers rows to send).
 * #387: and, in `news`, the ones whose DilutionTracker News tab hasn't been read yet today. A ticker
 * leaves that list once one read is saved, until the next Eastern day. Without the news tables (not
 * migrated yet) that list is empty.
 * #386: needs and borrow also list the Booker Stock Club candidates (see clubLookupNeeds).
 * #466: a lookup that reads the float asks with `?float=1`; only then is a ticker whose float was never
 * read (or is over a week old) listed for it, so an older lookup isn't sent round the same pages.
 * #664: while the server job (/api/cron/gainers-lookup) is switched on, the lists leave out what it
 * does itself, so the lookup program on Rob's computer (whatever its version) never doubles it up: a
 * part the server has comes back empty (`borrow`, `tickers`), and `needs` keeps only the tickers whose
 * facts the DilutionTracker API can't give (the page is their fallback). `news` is never the server's:
 * even with GAINERS_NEWS_ON_SERVER on, the server's press releases never mark a ticker read, so `news`
 * lists it until the desktop's own DilutionTracker read is saved.
 * `server` says which parts the server has right now; a part goes back to the desktop when the job
 * stops, its DilutionTracker API is paused, or Interactive Brokers stops answering it (serverHandOver).
 * TradeZero checks go back one way only, for the rest of the day, and `borrow` never lists a ticker the
 * job already wrote down for a check today. With the switch off the answer is exactly as before.
 */
export async function GET(request: NextRequest) {
  const denied = refused(request);
  if (denied) return denied;
  const db = createChatAdminClient();
  if (!db) return json({ error: "lookup_unavailable" }, 503);
  const day = easternDay();
  const now = Date.now();
  const float = request.nextUrl.searchParams.get("float") === "1";
  const lists = await gainersLookupLists(db, day, now, { float });
  if (!lists) return json({ error: "lookup_unavailable" }, 503);
  const { needs, borrow, tickers, news } = lists;
  // #664: who does what right now (null: the switch is off, the answer is as it always was).
  const server = await serverHandOver(createLookupStore(db), day, now);
  if (!server) return json({ day, needs, borrow, tickers, news });
  // A ticker the job wrote down for a TradeZero check today is never listed for the desktop, even when
  // the job has stopped; when that list can't be read, no ticker is.
  const claimed = server.claimed;
  return json({
    day,
    needs: server.facts ? pageFallbackNeeds(needs, server.gaveUp) : needs,
    borrow: server.borrow || !claimed ? [] : borrow.filter((item) => !claimed.has(item.ticker)),
    tickers: server.ib ? [] : tickers,
    news,
    server: { facts: server.facts, borrow: server.borrow, ib: server.ib },
  });
}

/**
 * POST: one ticker's lookup result. Saving never replaces a known value with an empty one.
 * #373: a body with kind "borrow" is one TradeZero borrow check instead, saved for today.
 * #376: a body with kind "ib" is Interactive Brokers' rows for some of today's tickers from one file.
 * #387/#436: a body with kind "news" is one DilutionTracker News read; once saved, the newest release
 * goes under the stock's first alert today (`headline` says whether it did, or why not).
 * #466: a facts body may carry `floatShares` (the page's float, or null when it showed none); it is
 * saved after the facts (`float` says "saved", or "unavailable" before the float migration).
 */
export async function POST(request: NextRequest) {
  const denied = refused(request);
  if (denied) return denied;
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? ""))
    return json({ error: "invalid_content_type" }, 415);
  const reader = request.body?.getReader();
  if (!reader) return json({ error: "invalid_json" }, 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      // #376: an "ib" post carries up to 200 rows (about 20 KB).
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return json({ error: "payload_too_large" }, 413);
      }
      chunks.push(value);
    }
  } catch {
    return json({ error: "invalid_body" }, 400);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (payload && typeof payload === "object" && (payload as { kind?: unknown }).kind === "news") {
    const news = parseGainersNews(payload);
    if (!news) return json({ error: "invalid_news" }, 400);
    const db = createChatAdminClient();
    if (!db) return json({ error: "lookup_unavailable" }, 503);
    const day = easternDay();
    const { data, error } = await db.rpc("save_chat_gainers_news", {
      p_day: day,
      p_ticker: news.ticker,
      p_items: news.items,
    });
    if (error) return json({ error: "lookup_unavailable" }, 503);
    // While the server job saves press releases too (GAINERS_NEWS_ON_SERVER=1): its copy of a release
    // this read brought with a link of its own goes, so a headline never shows twice.
    if (serverNewsEnv().mode === "on") await dropServerNewsCopies(db, news.ticker);
    // #436: the newest release under the stock's first alert today (once; the database decides and
    // guards). A failure here never fails the saved read.
    const headline = await postGainersAlertNews(db, day, news.ticker);
    if (headline === "posted")
      publishRoomEventAfterResponse("gainers", { kind: "changed", topics: ["history"] });
    return json({
      saved: typeof data === "number" ? data : news.items.length,
      ticker: news.ticker,
      kind: "news",
      headline,
    });
  }
  if (payload && typeof payload === "object" && (payload as { kind?: unknown }).kind === "ib") {
    const ib = parseGainersIb(payload);
    if (!ib) return json({ error: "invalid_ib" }, 400);
    const db = createChatAdminClient();
    if (!db) return json({ error: "lookup_unavailable" }, 503);
    const saved = await saveGainersIb(db, ib);
    if (saved === null) return json({ error: "lookup_unavailable" }, 503);
    return json({ saved, kind: "ib" });
  }
  if (payload && typeof payload === "object" && "kind" in payload) {
    const borrow = parseGainersBorrow(payload);
    if (!borrow) return json({ error: "invalid_borrow" }, 400);
    const db = createChatAdminClient();
    if (!db) return json({ error: "lookup_unavailable" }, 503);
    if (!(await saveGainersBorrow(db, easternDay(), borrow))) return json({ error: "lookup_unavailable" }, 503);
    return json({ saved: true, ticker: borrow.ticker, kind: "borrow" });
  }
  const facts = parseGainersFacts(payload);
  if (!facts) return json({ error: "invalid_facts" }, 400);
  const db = createChatAdminClient();
  if (!db) return json({ error: "lookup_unavailable" }, 503);
  const saved = await saveGainersFacts(db, facts);
  if (!saved.saved) return json({ error: "lookup_unavailable" }, 503);
  if (saved.float === undefined) return json({ saved: true, ticker: facts.ticker });
  return json({ saved: true, ticker: facts.ticker, float: saved.float });
}
