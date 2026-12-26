// The watchdog's rules and words (lib/opsWatchdog.ts): when Gainers silence can be judged (market
// hours, holidays, early closes), each signal's reading, and the rule that stops an alert repeating.
import { describe, expect, it } from "vitest";
import { isUsMarketEarlyClose, isUsMarketHoliday, usMarketCalendarCovers } from "@/lib/marketCalendar";
import { isUnmatchedOutcome } from "@/lib/members/unmatchedPurchases";
import { CALENDAR_WARN_DAYS, CRON_REMIND_MS, GAINERS_QUIET_MINUTES, GAINERS_REMIND_MS, STRIPE_LOOKBACK_MS, WATCHED_JOBS, calendarReading, centralEastern, cronReading, decide, gainersCheckDue, gainersReading, stripeDecision, stripeSince, watchdogMessage, type AlertRow, type Reading } from "@/lib/opsWatchdog";

const at = (iso: string) => new Date(iso);
const MIN = 60_000;

describe("when Gainers silence can be judged", () => {
  it("only from two hours after the open (the quiet limit) until the close, New York time, winter and summer", () => {
    // Wednesday Dec 23 2026 (winter, New York is UTC-5).
    expect(gainersCheckDue(at("2026-12-23T14:30:00Z"))).toBe(false); // 9:30 AM, the open
    expect(GAINERS_QUIET_MINUTES).toBe(120);
    expect(gainersCheckDue(at("2026-12-23T15:30:00Z"))).toBe(false); // 10:30 AM
    expect(gainersCheckDue(at("2026-12-23T16:29:00Z"))).toBe(false); // 11:29 AM
    expect(gainersCheckDue(at("2026-12-23T16:30:00Z"))).toBe(true); // 11:30 AM
    expect(gainersCheckDue(at("2026-12-23T20:59:00Z"))).toBe(true); // 3:59 PM
    expect(gainersCheckDue(at("2026-12-23T21:00:00Z"))).toBe(false); // 4:00 PM, the close
    expect(gainersCheckDue(at("2026-12-23T09:00:00Z"))).toBe(false); // 4:00 AM, premarket
    expect(gainersCheckDue(at("2026-12-24T00:30:00Z"))).toBe(false); // 7:30 PM, after hours
    // Wednesday Jul 1 2026 (summer, New York is UTC-4).
    expect(gainersCheckDue(at("2026-07-01T15:29:00Z"))).toBe(false); // 11:29 AM
    expect(gainersCheckDue(at("2026-07-01T15:30:00Z"))).toBe(true); // 11:30 AM
    expect(gainersCheckDue(at("2026-07-01T19:59:00Z"))).toBe(true); // 3:59 PM
    expect(gainersCheckDue(at("2026-07-01T20:00:00Z"))).toBe(false); // 4:00 PM
  });
  it("never on a weekend or a market holiday", () => {
    expect(gainersCheckDue(at("2026-12-26T17:00:00Z"))).toBe(false); // Saturday noon
    expect(gainersCheckDue(at("2026-12-27T17:00:00Z"))).toBe(false); // Sunday noon
    for (const holiday of ["2026-12-25", "2026-11-26", "2026-07-03", "2026-04-03", "2027-01-01", "2027-01-18", "2027-06-18", "2027-07-05", "2027-11-25", "2027-12-24"]) {
      expect(isUsMarketHoliday(holiday), holiday).toBe(true);
      expect(gainersCheckDue(at(`${holiday}T17:00:00Z`)), holiday).toBe(false);
    }
    // The trading days either side are judged as usual.
    expect(gainersCheckDue(at("2026-12-28T17:00:00Z"))).toBe(true); // Monday after Christmas
    expect(gainersCheckDue(at("2027-01-04T17:00:00Z"))).toBe(true); // first Monday of 2027
  });
  it("stops at 1:00 PM New York on an early close", () => {
    for (const day of ["2026-11-27", "2026-12-24", "2027-11-26"]) {
      expect(isUsMarketEarlyClose(day), day).toBe(true);
      expect(gainersCheckDue(at(`${day}T16:29:00Z`)), day).toBe(false); // 11:29 AM
      expect(gainersCheckDue(at(`${day}T16:30:00Z`)), day).toBe(true); // 11:30 AM: a 90 minute window is left
      expect(gainersCheckDue(at(`${day}T17:59:00Z`)), day).toBe(true); // 12:59 PM
      expect(gainersCheckDue(at(`${day}T18:00:00Z`)), day).toBe(false); // 1:00 PM
      expect(gainersCheckDue(at(`${day}T19:30:00Z`)), day).toBe(false); // 2:30 PM
    }
    expect(isUsMarketEarlyClose("2026-12-23")).toBe(false);
  });
  it("never in a year the holiday list does not cover, so an unlisted holiday cannot raise an alarm", () => {
    expect(usMarketCalendarCovers("2027-12-31")).toBe(true);
    expect(usMarketCalendarCovers("2028-01-04")).toBe(false);
    expect(gainersCheckDue(at("2028-01-04T17:00:00Z"))).toBe(false); // a Tuesday at noon
    expect(gainersReading(at("2028-01-04T17:00:00Z"), "2028-01-03T15:00:00Z").status).toBe("unknown");
  });
});

describe("times in the messages", () => {
  it("are US Central with Eastern beside", () => {
    expect(centralEastern("2026-12-23T16:42:00Z")).toBe("Wed, Dec 23, 10:42 AM Central (11:42 AM Eastern)");
    expect(centralEastern(at("2026-07-01T18:05:00Z"))).toBe("Wed, Jul 1, 1:05 PM Central (2:05 PM Eastern)");
  });
});

describe("the Gainers reading", () => {
  const noon = at("2026-12-23T17:00:00Z"); // Wednesday, 12:00 PM New York
  it("is bad after two hours of silence in market hours, with the last alert's time", () => {
    const reading = gainersReading(noon, "2026-12-23T14:59:00Z");
    expect(reading).toMatchObject({ signal: "gainers-quiet", status: "bad", episode: "2026-12-23T14:59:00.000Z", remindEveryMs: GAINERS_REMIND_MS });
    if (reading.status !== "bad") throw new Error("expected bad");
    expect(reading.started).toBe("Gainers alerts may have stopped. The last alert came in at Wed, Dec 23, 8:59 AM Central (9:59 AM Eastern). Nothing new has arrived for over 120 minutes while the market is open. Please check that the Telegram relay is running.");
    expect(reading.reminder).toBe("Reminder: still no new Gainers alerts while the market is open. The last alert came in at Wed, Dec 23, 8:59 AM Central (9:59 AM Eastern).");
    expect(reading.started).toContain(`over ${GAINERS_QUIET_MINUTES} minutes`);
  });
  it("is ok while an alert is under two hours old, at any time of day", () => {
    expect(gainersReading(noon, "2026-12-23T15:01:00Z")).toMatchObject({ status: "ok", recovered: "Gainers alerts are back to normal. A new alert came in at Wed, Dec 23, 9:01 AM Central (10:01 AM Eastern)." });
    // The production gaps that a 60 minute limit would have called an outage: 61, 74 and 98 minutes.
    for (const minutes of [61, 74, 98, 119]) expect(gainersReading(at("2026-12-23T19:00:00Z"), new Date(Date.parse("2026-12-23T19:00:00Z") - minutes * MIN).toISOString()).status, `${minutes} minutes`).toBe("ok");
    expect(gainersReading(at("2026-12-23T19:00:00Z"), "2026-12-23T16:59:00Z").status).toBe("bad"); // 121 minutes
    expect(gainersReading(at("2026-12-24T00:30:00Z"), "2026-12-24T00:10:00Z").status).toBe("ok"); // after hours
  });
  it("cannot tell outside market hours, on holidays and on weekends, however old the last alert", () => {
    expect(gainersReading(at("2026-12-23T22:30:00Z"), "2026-12-23T15:00:00Z").status).toBe("unknown"); // 5:30 PM
    expect(gainersReading(at("2026-12-25T17:00:00Z"), "2026-12-24T17:30:00Z").status).toBe("unknown"); // Christmas
    expect(gainersReading(at("2026-12-26T17:00:00Z"), "2026-12-24T17:30:00Z").status).toBe("unknown"); // Saturday
    expect(gainersReading(at("2026-12-24T20:30:00Z"), "2026-12-24T17:30:00Z").status).toBe("unknown"); // 3:30 PM on the early close, three hours on
    expect(gainersReading(at("2026-12-24T17:45:00Z"), "2026-12-24T15:40:00Z").status).toBe("bad"); // 12:45 PM on the early close, 125 minutes: still judged
    expect(gainersReading(at("2026-12-23T15:00:00Z"), "2026-12-22T20:00:00Z").status).toBe("unknown"); // 10:00 AM: the open was 30 minutes ago
    expect(gainersReading(at("2026-12-23T16:25:00Z"), "2026-12-22T20:00:00Z").status).toBe("unknown"); // 11:25 AM: open under two hours
  });
  it("is bad with no alert at all in market hours", () => {
    const reading = gainersReading(noon, null);
    expect(reading).toMatchObject({ status: "bad", episode: "none" });
    if (reading.status === "bad") expect(reading.started).toContain("No earlier alert was found.");
  });
});

describe("a scheduled job's reading", () => {
  const sync = WATCHED_JOBS.find((watched) => watched.job === "shortscout-sync")!;
  const now = at("2026-12-23T17:00:00Z");
  it("watches the three nightly jobs", () => {
    expect(WATCHED_JOBS.map((watched) => watched.job)).toEqual(["shortscout-sync", "chat-summary", "ai-insights"]);
  });
  it("cannot tell before the job has ever recorded a run", () => {
    expect(cronReading(sync, null, now)).toEqual({ signal: "cron:shortscout-sync", status: "unknown" });
    expect(cronReading(sync, undefined, now).status).toBe("unknown");
  });
  it("is bad when the last run failed", () => {
    const reading = cronReading(sync, { job: "shortscout-sync", last_run_at: "2026-12-23T08:00:10Z", last_status: "failed", last_ok_at: "2026-12-22T08:00:09Z" }, now);
    expect(reading).toMatchObject({ status: "bad", remindEveryMs: CRON_REMIND_MS, started: "The nightly ShortScout member sync failed on its last run, at Wed, Dec 23, 2:00 AM Central (3:00 AM Eastern).", reminder: "Reminder: the nightly ShortScout member sync is still failing. Its last run, at Wed, Dec 23, 2:00 AM Central (3:00 AM Eastern), failed." });
  });
  it("is bad when it has not run for longer than its gap, and ok inside it", () => {
    const row = { job: "shortscout-sync", last_run_at: "2026-12-22T08:00:10Z", last_status: "ok", last_ok_at: "2026-12-22T08:00:10Z" };
    expect(cronReading(sync, row, at("2026-12-23T10:59:00Z")).status).toBe("ok"); // 26 h 59 min
    const late = cronReading(sync, row, at("2026-12-23T11:01:00Z")); // 27 h 1 min
    expect(late).toMatchObject({ status: "bad", started: "The nightly ShortScout member sync has not run since Tue, Dec 22, 2:00 AM Central (3:00 AM Eastern). It should have run again by now.", reminder: "Reminder: the nightly ShortScout member sync still has not run since Tue, Dec 22, 2:00 AM Central (3:00 AM Eastern)." });
    expect(cronReading(sync, row, at("2026-12-22T09:00:00Z"))).toMatchObject({ status: "ok", recovered: "The nightly ShortScout member sync is back to normal. It ran without a problem at Tue, Dec 22, 2:00 AM Central (3:00 AM Eastern)." });
  });
  it("gives the trading-day write-up a long weekend before calling it missing", () => {
    const insights = WATCHED_JOBS.find((watched) => watched.job === "ai-insights")!;
    // Ran Thursday Dec 24 at 8:30 PM New York; Christmas, then the weekend; next run Monday 8:30 PM.
    const row = { job: "ai-insights", last_run_at: "2026-12-25T01:30:20Z", last_status: "ok", last_ok_at: "2026-12-25T01:30:20Z" };
    expect(cronReading(insights, row, at("2026-12-29T01:25:00Z")).status).toBe("ok");
    expect(cronReading(insights, row, at("2026-12-29T06:00:00Z")).status).toBe("bad");
  });
});

describe("a job with a retry", () => {
  const insights = WATCHED_JOBS.find((watched) => watched.job === "ai-insights")!;
  const failedAt = (iso: string) => ({ job: "ai-insights", last_run_at: iso, last_status: "failed", last_ok_at: null });
  it("waits for the retry before calling the first failure a problem", () => {
    const first = failedAt("2026-12-24T01:30:40Z"); // 8:30 PM New York, winter
    expect(cronReading(insights, first, at("2026-12-24T01:35:00Z")).status).toBe("unknown");
    expect(cronReading(insights, first, at("2026-12-24T02:44:00Z")).status).toBe("unknown"); // 74 minutes
    expect(cronReading(insights, first, at("2026-12-24T02:46:00Z")).status).toBe("bad"); // 76 minutes: the retry never came
    const summer = failedAt("2026-07-02T00:30:40Z"); // 8:30 PM New York, summer
    expect(cronReading(insights, summer, at("2026-07-02T01:00:00Z")).status).toBe("unknown");
    expect(cronReading(insights, summer, at("2026-07-02T01:50:00Z")).status).toBe("bad");
  });
  it("reports a failed retry at once, and only this job waits", () => {
    expect(cronReading(insights, failedAt("2026-12-24T02:31:00Z"), at("2026-12-24T02:35:00Z")).status).toBe("bad"); // 9:31 PM New York
    expect(cronReading(insights, failedAt("2026-07-02T01:31:00Z"), at("2026-07-02T01:35:00Z")).status).toBe("bad");
    const summary = WATCHED_JOBS.find((watched) => watched.job === "chat-summary")!;
    expect(cronReading(summary, { job: "chat-summary", last_run_at: "2026-12-24T01:30:40Z", last_status: "failed", last_ok_at: null }, at("2026-12-24T01:35:00Z")).status).toBe("bad");
  });
});

describe("the market calendar's end", () => {
  it("is fine with 45 days or more left, and a problem with fewer", () => {
    expect(CALENDAR_WARN_DAYS).toBe(45);
    expect(calendarReading(at("2026-12-25T17:00:00Z")).status).toBe("ok");
    expect(calendarReading(at("2027-11-16T17:00:00Z")).status).toBe("ok"); // 45 days
    const soon = calendarReading(at("2027-11-17T17:00:00Z")); // 44 days
    expect(soon).toMatchObject({ signal: "calendar-ending", status: "bad", episode: "2027-12-31", remindEveryMs: Number.POSITIVE_INFINITY });
    if (soon.status === "bad") expect(soon.started).toBe("The market holiday calendar runs out on Dec 31, 2027, which is 44 days away. After that the Gainers alarm stays quiet, because it cannot tell a market holiday from a trading day. Please ask for next year's market holidays to be added.");
    const texts = [calendarReading(at("2027-12-30T17:00:00Z")), calendarReading(at("2027-12-31T17:00:00Z")), calendarReading(at("2028-02-01T17:00:00Z"))].map((reading) => (reading.status === "bad" ? reading.started : ""));
    expect(texts[0]).toContain("which is 1 day away.");
    expect(texts[1]).toContain("which is today.");
    expect(texts[2]).toContain("which has passed.");
  });
  it("is said once, never reminded, and says when the calendar has been extended", () => {
    const start = decide(null, calendarReading(at("2027-11-17T17:00:00Z")), at("2027-11-17T17:00:00Z"))!;
    expect(start.next).toMatchObject({ status: "bad", posts: 1 });
    for (const when of ["2027-11-17T17:05:00Z", "2027-12-20T17:00:00Z", "2028-06-01T17:00:00Z", "2030-01-01T17:00:00Z"]) expect(decide(start.next, calendarReading(at(when)), at(when)), when).toBeNull();
    const extended = calendarReading(at("2027-12-01T17:00:00Z"), "2028-12-31");
    expect(decide(start.next, extended, at("2027-12-01T17:00:00Z"))?.text).toBe("The market holiday calendar has been extended. It now runs through Dec 31, 2028.");
  });
});

describe("alerts do not repeat", () => {
  const bad = (episode = "e1"): Reading => ({ signal: "s", status: "bad", episode, started: "It broke.", reminder: "Still broken.", remindEveryMs: 60 * MIN });
  const ok: Reading = { signal: "s", status: "ok", episode: "e2", recovered: "Back to normal." };
  const t0 = at("2026-12-23T16:00:00Z");
  const later = (minutes: number) => new Date(t0.getTime() + minutes * MIN);

  it("says nothing while all is well, or while it cannot tell", () => {
    expect(decide(null, ok, t0)).toBeNull();
    expect(decide(undefined, { signal: "s", status: "unknown" }, t0)).toBeNull();
    expect(decide({ signal: "s", status: "ok", since: null, last_posted_at: null, posts: 0, detail: {} }, ok, t0)).toBeNull();
  });
  it("one message when a problem starts, one reminder per interval, one back to normal", () => {
    const said: string[] = [];
    let row: AlertRow | null = null;
    const step = (reading: Reading, when: Date) => {
      const decision = decide(row, reading, when);
      if (decision) {
        said.push(decision.text);
        row = decision.next;
      }
      return decision;
    };
    expect(step(bad(), t0)?.next).toMatchObject({ status: "bad", posts: 1, since: t0.toISOString(), detail: { episode: "e1" } });
    // Every five minutes for the next 55: nothing more.
    for (let minutes = 5; minutes < 60; minutes += 5) expect(step(bad(), later(minutes))).toBeNull();
    expect(said).toEqual(["It broke."]);
    // On the hour: one reminder, then quiet again until the next hour.
    expect(step(bad(), later(60))?.next).toMatchObject({ status: "bad", posts: 2, since: t0.toISOString() });
    for (let minutes = 65; minutes < 120; minutes += 5) expect(step(bad(), later(minutes))).toBeNull();
    expect(step(bad(), later(120))?.next.posts).toBe(3);
    // "Cannot tell" (the market closed) keeps the problem open and says nothing, however long.
    expect(step({ signal: "s", status: "unknown" }, later(600))).toBeNull();
    // Cleared: one message, then nothing.
    expect(step(ok, later(605))?.next).toMatchObject({ status: "ok", posts: 0, detail: {} });
    expect(step(ok, later(610))).toBeNull();
    expect(step(ok, later(900))).toBeNull();
    expect(said).toEqual(["It broke.", "Still broken.", "Still broken.", "Back to normal."]);
    // A new problem later starts a new round.
    expect(step(bad("e3"), later(1000))?.text).toBe("It broke.");
  });
  it("names each message so a second send of the same one posts nothing, and the next one differs", () => {
    const start = decide(null, bad(), t0)!;
    expect(decide(null, bad(), later(5))!.key).toBe(start.key); // the post failed: same message next run
    const first = decide(start.next, bad(), later(60))!;
    expect(decide(start.next, bad(), later(65))!.key).toBe(first.key);
    const second = decide(first.next, bad(), later(120))!;
    const cleared = decide(second.next, ok, later(125))!;
    expect(new Set([start.key, first.key, second.key, cleared.key]).size).toBe(4);
    expect(decide(null, bad("e9"), later(500))!.key).not.toBe(start.key);
  });
});

describe("unmatched Stripe purchases", () => {
  const now = at("2026-12-23T17:00:00Z");
  it("knows which webhook outcomes mean a paid checkout matched nothing", () => {
    for (const outcome of ["no_email", "unmapped_product", "unknown_product", "unmapped_product addons:inner-circle=granted:paid"]) expect(isUnmatchedOutcome(outcome), outcome).toBe(true);
    for (const outcome of ["granted:paid", "ignored", "awaiting_payment", "revoked:refunded", "granted:paid addons:x=unmapped_product", "", null, undefined]) expect(isUnmatchedOutcome(outcome), String(outcome)).toBe(false);
  });
  it("looks back two days at most, then only past the last one announced", () => {
    expect(stripeSince(null, now).getTime()).toBe(now.getTime() - STRIPE_LOOKBACK_MS);
    const row: AlertRow = { signal: "stripe-unmatched", status: "ok", since: null, last_posted_at: null, posts: 1, detail: { cursor: "2026-12-23T16:00:00.000Z" } };
    expect(stripeSince(row, now).toISOString()).toBe("2026-12-23T16:00:00.000Z");
    expect(stripeSince({ ...row, detail: { cursor: "2026-12-01T00:00:00.000Z" } }, now).getTime()).toBe(now.getTime() - STRIPE_LOOKBACK_MS);
  });
  it("says only that it exists, its time and the Stripe event id", () => {
    expect(stripeDecision(null, [], now)).toBeNull();
    const one = stripeDecision(null, [{ eventId: "evt_1AbC", processedAt: "2026-12-23T16:42:05.000Z", purchasedAt: "2026-12-23T16:42:00Z" }], now)!;
    expect(one.text).toBe("A Stripe purchase could not be matched to one of our products, so it gave nobody access. Time: Wed, Dec 23, 10:42 AM Central (11:42 AM Eastern), Stripe event id evt_1AbC. Please look it up in Stripe and, if it is one of ours, grant the access by hand in Member Management.");
    expect(one.next).toMatchObject({ signal: "stripe-unmatched", status: "ok", posts: 1, detail: { cursor: "2026-12-23T16:42:05.000Z" } });
    const two = stripeDecision(one.next, [{ eventId: "evt_3", processedAt: "2026-12-23T16:50:00.000Z", purchasedAt: null }, { eventId: "evt_2", processedAt: "2026-12-23T16:45:00.000Z", purchasedAt: "2026-12-23T16:44:00Z" }], now)!;
    expect(two.text).toBe("2 Stripe purchases could not be matched to one of our products, so they gave nobody access. Please look each one up in Stripe and, if it is one of ours, grant the access by hand in Member Management.\n- Wed, Dec 23, 10:44 AM Central (11:44 AM Eastern), Stripe event id evt_2\n- Wed, Dec 23, 10:50 AM Central (11:50 AM Eastern), Stripe event id evt_3");
    expect(two.next).toMatchObject({ posts: 2, detail: { cursor: "2026-12-23T16:50:00.000Z" } });
    expect(two.key).not.toBe(one.key);
  });
});

describe("the message", () => {
  it("is one post with a heading, in plain English, with no long dashes", () => {
    const texts = [
      gainersReading(at("2026-12-23T17:00:00Z"), "2026-12-23T14:59:00Z"),
      gainersReading(at("2026-12-23T17:00:00Z"), "2026-12-23T16:59:00Z"),
      ...WATCHED_JOBS.flatMap((watched) => [
        cronReading(watched, { job: watched.job, last_run_at: "2026-12-23T08:00:00Z", last_status: "failed", last_ok_at: null }, at("2026-12-23T17:00:00Z")),
        cronReading(watched, { job: watched.job, last_run_at: "2026-12-01T08:00:00Z", last_status: "ok", last_ok_at: null }, at("2026-12-23T17:00:00Z")),
        cronReading(watched, { job: watched.job, last_run_at: "2026-12-23T08:00:00Z", last_status: "ok", last_ok_at: null }, at("2026-12-23T17:00:00Z")),
      ]),
    ].flatMap((reading) => (reading.status === "bad" ? [reading.started, reading.reminder] : reading.status === "ok" ? [reading.recovered] : []));
    expect(texts).toHaveLength(2 + 1 + 3 * 5);
    for (const text of texts) {
      expect(text).not.toMatch(/[\u2012-\u2015]/);
      expect(text).toMatch(/Central \(\d{1,2}:\d{2} [AP]M Eastern\)/);
    }
    const message = watchdogMessage([{ text: "First thing.", key: "a", next: {} as AlertRow }, { text: "Second thing.", key: "b", next: {} as AlertRow }]);
    expect(message).toBe("Watchdog:\n\nFirst thing.\n\nSecond thing.");
  });
});
