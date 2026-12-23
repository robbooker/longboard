// #664: the Gainers Table lookup rules shared by the program on Rob's computer (lookup.mjs) and the
// server job (lib/gainersLookupServer.ts, run by /api/cron/gainers-lookup): the New York clock, the
// retry timings, and one round of the TradeZero borrow loop. No file, browser or network use of its
// own: everything a round touches (the client, the day's checked list, the save) is passed in, so the
// same round runs against a file on the desktop and against the database on the server.
import { checkBorrow } from "./tradezero.mjs";

export const TICKER = /^[A-Z][A-Z. ]{0,11}$/;
export const API_GAP_MS = 500; // between two tickers on the DilutionTracker API
export const BORROW_MIN_GAP_MS = 5 * 60_000; // never the same ticker twice within this
export const LOOKUP_TRIES = 4;
export const RETRY_FIRST_MS = 5 * 60_000; // a failed lookup waits 5, 10, 20 minutes
export const log = (...parts) => console.log(new Date().toISOString(), ...parts);

/** "2026-11-08": the Eastern day, as the chat counts it. */
export function easternDay(now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

/** Pre-market to the close of the extended session, weekdays, New York time. */
export function marketHours(now = Date.now()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", hourCycle: "h23" })
      .formatToParts(new Date(now))
      .map((part) => [part.type, part.value]),
  );
  const hour = Number(parts.hour);
  return !["Sat", "Sun"].includes(parts.weekday) && hour >= 4 && hour < 20;
}

/** The tickers to check now: the chat's list, in market hours, each not checked here today (#480). */
export function borrowDue(list, day, now = Date.now()) {
  if (!marketHours(now)) return [];
  return [
    ...new Set(
      (Array.isArray(list) ? list : [])
        .map((item) => item?.ticker)
        .filter((ticker) => typeof ticker === "string" && TICKER.test(ticker) && !day.checked(ticker, now)),
    ),
  ];
}

export const borrowBody = (ticker, status, etb = null) => ({ kind: "borrow", ticker, status, etb, pricePerShare: null, locateType: null });

/**
 * #480: one round of the borrow loop with the chat's `borrow` list. First, results the chat hasn't
 * saved yet are posted again (TradeZero isn't asked). Then each listed ticker not checked today: once
 * the daily limit was reached it is posted as "limit" without asking TradeZero; otherwise it is written
 * to `day` (the file) first, checked once, and its answer saved, whatever it was. A 429 on a quote
 * (checkBorrow's "limit") marks the limit reached for the rest of the day.
 * #664: `day` may answer with promises (the server keeps the day's list in the database); each write is
 * awaited, so a ticker is always recorded before its check goes out.
 */
export async function borrowRound({ list, client, day, post, say = log, check = checkBorrow, now = Date.now, isStopping = () => false }) {
  let problem = "";
  const send = async (ticker, result) => {
    const { reason, ...body } = result;
    try {
      await post(body);
      await day.posted(ticker);
      say(`${ticker} borrow: ${describeBorrow({ ...body, reason })}`);
    } catch (error) {
      if (error.message !== problem) say(`${ticker} borrow: couldn't save (${error.message}); posting it again next round, TradeZero isn't asked again`);
      problem = error.message;
    }
  };
  for (const [ticker, result] of await day.unposted()) {
    if (isStopping()) return;
    await send(ticker, result);
  }
  for (const ticker of borrowDue(list, day, now())) {
    if (isStopping() || !marketHours(now())) break;
    let result;
    try {
      if (await day.limitReached()) {
        result = borrowBody(ticker, "limit");
        await day.finish(ticker, result);
      } else {
        await day.start(ticker);
        result = await check(client, ticker);
        await day.finish(ticker, result);
        if (result.status === "limit")
          say(`TradeZero daily limit reached (${ticker}'s quote): no more TradeZero checks today; tickers not checked yet show "TZ daily limit reached"`);
      }
    } catch (error) {
      // The day file can't be written: nothing is asked of TradeZero until it can.
      say(`borrow: can't write today's checked list (${error.message}); not asking TradeZero until it can`);
      return;
    }
    await send(ticker, result);
  }
}

export const describeBorrow = (b) =>
  b.status === "etb"
    ? "easy to borrow"
    : b.status === "offered"
      ? `$${b.pricePerShare}/share (${b.locateType})`
      : b.status === "none"
        ? "none offered"
        : b.status === "limit"
          ? "TZ daily limit reached (not checked)"
          : `error: ${b.reason}`;

/** The tickers in one of the chat's lists ([{ ticker }] or ["TICKER"]), odd entries dropped. */
export function tickersOf(list) {
  return (Array.isArray(list) ? list : [])
    .map((item) => (typeof item === "string" ? item : item?.ticker))
    .filter((ticker) => typeof ticker === "string" && TICKER.test(ticker));
}

/** One facts answer as a log line. */
export const describe = (p, source = "") =>
  (source ? `(${source}) ` : "") +
  (p.state === "not_found"
    ? "not on DilutionTracker"
    : `country ${p.country ?? "-"}, cash ${p.cashFlowPositive ? "flow positive" : (p.cashUsd ?? "-")}, months ${p.cashMonthsLeft ?? "-"}, inst ${p.instOwnPct ?? "-"}%, float ${p.floatShares ?? "-"}`);
