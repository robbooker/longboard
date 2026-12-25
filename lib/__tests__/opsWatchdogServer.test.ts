// The watchdog's run (lib/opsWatchdogServer.ts) against an in-memory stand-in for the tables it
// reads and writes: what it posts, that it posts once, and what it costs.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runWatchdog } from "@/lib/opsWatchdogServer";
import { recordCronRun, readCronRun } from "@/lib/opsCronRuns";

type Row = Record<string, unknown>;

function memoryDb() {
  const tables: Record<string, Row[]> = { ops_watchdog_alerts: [], ops_cron_runs: [], longboard_chat_messages: [], member_stripe_events: [] };
  const keys: Record<string, string> = { ops_watchdog_alerts: "signal", ops_cron_runs: "job" };
  const broken = new Set<string>();
  const calls: string[] = [];
  const db = {
    from(table: string) {
      const filters: ((row: Row) => boolean)[] = [];
      let order: { col: string; asc: boolean } | null = null;
      let limit: number | null = null;
      let single = false;
      const read = () => {
        calls.push(`read ${table}`);
        if (broken.has(table)) return { data: null, error: { message: "relation does not exist" } };
        let rows = tables[table].filter((row) => filters.every((f) => f(row)));
        if (order) rows = [...rows].sort((a, b) => String(a[order!.col]).localeCompare(String(b[order!.col])) * (order!.asc ? 1 : -1));
        if (limit !== null) rows = rows.slice(0, limit);
        return { data: single ? (rows[0] ?? null) : rows.map((row) => ({ ...row })), error: null };
      };
      const chain = {
        select: () => chain,
        eq: (col: string, val: unknown) => (filters.push((row) => row[col] === val), chain),
        in: (col: string, vals: unknown[]) => (filters.push((row) => vals.includes(row[col])), chain),
        gt: (col: string, val: string) => (filters.push((row) => typeof row[col] === "string" && Date.parse(row[col] as string) > Date.parse(val)), chain),
        // The one .or() the app sends: outcome is no_email, or starts with unmapped_product or unknown_product.
        or: (expr: string) => {
          expect(expr).toBe("outcome.eq.no_email,outcome.like.unmapped_product*,outcome.like.unknown_product*");
          filters.push((row) => /^(no_email$|unmapped_product|unknown_product)/.test(String(row.outcome ?? "")));
          return chain;
        },
        order: (col: string, opts?: { ascending?: boolean }) => ((order = { col, asc: opts?.ascending !== false }), chain),
        limit: (n: number) => ((limit = n), chain),
        maybeSingle: () => ((single = true), Promise.resolve(read())),
        upsert(input: Row | Row[]) {
          calls.push(`write ${table}`);
          if (broken.has(table) || broken.has(`write ${table}`)) return Promise.resolve({ data: null, error: { message: "failed" } });
          for (const row of Array.isArray(input) ? input : [input]) {
            const existing = tables[table].find((r) => r[keys[table]] === row[keys[table]]);
            if (existing) Object.assign(existing, row);
            else tables[table].push({ ...row });
          }
          return Promise.resolve({ data: null, error: null });
        },
        then: <T>(resolve: (v: ReturnType<typeof read>) => T) => Promise.resolve(read()).then(resolve),
      };
      return chain;
    },
  };
  return { db: db as never, tables, broken, calls };
}

let m: ReturnType<typeof memoryDb>;
let posts: { body: string; clientId: string }[];
let postStatus: "posted" | "duplicate" | "failed";
const post = vi.fn(async (body: string, clientId: string) => {
  if (postStatus !== "failed" && !posts.some((p) => p.clientId === clientId)) posts.push({ body, clientId });
  return { status: postStatus };
});
const run = (iso: string) => runWatchdog({ db: m.db, now: new Date(iso), post });
const gainersAlert = (iso: string) => m.tables.longboard_chat_messages.push({ room_slug: "gainers", bot_slug: "gainers", created_at: iso });

beforeEach(() => {
  m = memoryDb();
  posts = [];
  postStatus = "posted";
  post.mockClear();
});

describe("the watchdog's run", () => {
  it("is quiet and cheap when all is well: three reads in market hours, two outside, no writes", async () => {
    gainersAlert("2026-12-23T16:50:00Z");
    expect(await run("2026-12-23T17:00:00Z")).toEqual({ status: "quiet", checked: ["gainers-quiet", "cron", "stripe-unmatched"], unread: [] });
    expect(m.calls).toEqual(["read ops_watchdog_alerts", "read longboard_chat_messages", "read ops_cron_runs", "read member_stripe_events"]);
    m.calls.length = 0;
    expect(await run("2026-12-24T03:00:00Z")).toEqual({ status: "quiet", checked: ["cron", "stripe-unmatched"], unread: [] }); // 10 PM New York
    expect(m.calls).toEqual(["read ops_watchdog_alerts", "read ops_cron_runs", "read member_stripe_events"]);
    expect(post).not.toHaveBeenCalled();
    expect(m.tables.ops_watchdog_alerts).toEqual([]);
  });

  it("Gainers silence: one message, nothing for the next runs, one reminder an hour later, one back to normal", async () => {
    gainersAlert("2026-12-23T15:40:00Z"); // 10:40 AM New York
    gainersAlert("2026-12-22T20:00:00Z");
    expect((await run("2026-12-23T16:45:00Z")).status).toBe("quiet"); // 65 minutes: a normal gap
    expect((await run("2026-12-23T17:35:00Z")).status).toBe("quiet"); // 115 minutes: not yet
    expect((await run("2026-12-23T17:45:00Z")).status).toBe("posted");
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toBe("Watchdog:\n\nGainers alerts may have stopped. The last alert came in at Wed, Dec 23, 9:40 AM Central (10:40 AM Eastern). Nothing new has arrived for over 120 minutes while the market is open. Please check that the Telegram relay is running.");
    for (const minute of ["50", "55"]) expect((await run(`2026-12-23T17:${minute}:00Z`)).status).toBe("quiet");
    for (let minute = 0; minute < 45; minute += 5) expect((await run(`2026-12-23T18:${String(minute).padStart(2, "0")}:00Z`)).status).toBe("quiet");
    expect(posts).toHaveLength(1);
    expect((await run("2026-12-23T18:45:00Z")).status).toBe("posted");
    expect(posts[1].body).toBe("Watchdog:\n\nReminder: still no new Gainers alerts while the market is open. The last alert came in at Wed, Dec 23, 9:40 AM Central (10:40 AM Eastern).");
    // After the close nothing is said, and the problem stays open overnight.
    expect((await run("2026-12-23T21:05:00Z")).status).toBe("quiet");
    expect((await run("2026-12-24T03:00:00Z")).status).toBe("quiet");
    expect(posts).toHaveLength(2);
    expect(m.tables.ops_watchdog_alerts).toEqual([expect.objectContaining({ signal: "gainers-quiet", status: "bad", posts: 2 })]);
    // A premarket alert the next morning: back to normal, once.
    gainersAlert("2026-12-24T12:02:00Z");
    expect((await run("2026-12-24T12:05:00Z")).status).toBe("posted");
    expect(posts[2].body).toBe("Watchdog:\n\nGainers alerts are back to normal. A new alert came in at Thu, Dec 24, 6:02 AM Central (7:02 AM Eastern).");
    expect((await run("2026-12-24T12:10:00Z")).status).toBe("quiet");
    expect(posts).toHaveLength(3);
    expect(new Set(posts.map((p) => p.clientId)).size).toBe(3);
  });

  it("counts only the relay's own posts: anything else in the room does not reset the alarm", async () => {
    gainersAlert("2026-12-23T15:40:00Z");
    m.tables.longboard_chat_messages.push({ room_slug: "gainers", bot_slug: null, created_at: "2026-12-23T17:40:00Z" }); // a person
    m.tables.longboard_chat_messages.push({ room_slug: "gainers", bot_slug: "longboard", created_at: "2026-12-23T17:41:00Z" }); // another bot
    m.tables.longboard_chat_messages.push({ room_slug: "main", bot_slug: "gainers", created_at: "2026-12-23T17:42:00Z" }); // another room
    expect((await run("2026-12-23T17:45:00Z")).status).toBe("posted");
    expect(posts[0].body).toContain("The last alert came in at Wed, Dec 23, 9:40 AM Central (10:40 AM Eastern).");
    m.tables.longboard_chat_messages.push({ room_slug: "gainers", bot_slug: null, created_at: "2026-12-23T17:50:00Z" });
    expect((await run("2026-12-23T17:55:00Z")).status).toBe("quiet"); // still open, not "back to normal"
    expect(m.tables.ops_watchdog_alerts[0]).toMatchObject({ signal: "gainers-quiet", status: "bad" });
  });

  it("AI Insights: a failed 8:30 PM run that the 9:30 PM retry fixes says nothing at all", async () => {
    await recordCronRun(m.db, "ai-insights", false, new Date("2026-12-24T01:30:40Z")); // 8:30 PM New York, failed
    for (const when of ["2026-12-24T01:35:00Z", "2026-12-24T02:00:00Z", "2026-12-24T02:30:00Z"]) expect((await run(when)).status, when).toBe("quiet");
    await recordCronRun(m.db, "ai-insights", true, new Date("2026-12-24T02:31:00Z")); // the retry worked
    for (const when of ["2026-12-24T02:35:00Z", "2026-12-24T03:00:00Z", "2026-12-24T12:00:00Z"]) expect((await run(when)).status, when).toBe("quiet");
    expect(post).not.toHaveBeenCalled();
    expect(m.tables.ops_watchdog_alerts).toEqual([]);
  });

  it("AI Insights: a night still failed after the retry says so once", async () => {
    await recordCronRun(m.db, "ai-insights", false, new Date("2026-12-24T01:30:40Z"));
    expect((await run("2026-12-24T02:25:00Z")).status).toBe("quiet");
    await recordCronRun(m.db, "ai-insights", false, new Date("2026-12-24T02:31:00Z")); // the retry failed too
    expect((await run("2026-12-24T02:35:00Z")).status).toBe("posted");
    expect(posts[0].body).toBe("Watchdog:\n\nThe nightly AI Insights write-up failed on its last run, at Wed, Dec 23, 8:31 PM Central (9:31 PM Eastern).");
    for (const when of ["2026-12-24T02:40:00Z", "2026-12-24T03:30:00Z", "2026-12-24T12:00:00Z"]) expect((await run(when)).status, when).toBe("quiet");
    expect(posts).toHaveLength(1);
    // The retry never ran at all: the first failure is reported once its turn has passed.
    m = memoryDb();
    posts = [];
    await recordCronRun(m.db, "ai-insights", false, new Date("2026-12-24T01:30:40Z"));
    expect((await run("2026-12-24T02:40:00Z")).status).toBe("quiet"); // 70 minutes
    expect((await run("2026-12-24T02:50:00Z")).status).toBe("posted"); // 80 minutes
    expect((await run("2026-12-24T02:55:00Z")).status).toBe("quiet");
    expect(posts).toHaveLength(1);
  });

  it("the market calendar running out: said once, 45 days before its last day", async () => {
    expect((await run("2027-11-14T17:00:00Z")).status).toBe("quiet"); // a Sunday, 47 days left
    expect((await run("2027-11-21T17:00:00Z")).status).toBe("posted"); // a Sunday, 40 days left
    expect(posts[0].body).toBe("Watchdog:\n\nThe market holiday calendar runs out on Dec 31, 2027, which is 40 days away. After that the Gainers alarm stays quiet, because it cannot tell a market holiday from a trading day. Please ask for next year's market holidays to be added.");
    for (const when of ["2027-11-21T17:05:00Z", "2027-11-28T17:00:00Z", "2027-12-26T17:00:00Z", "2028-01-02T17:00:00Z", "2028-03-05T17:00:00Z"]) expect((await run(when)).status, when).toBe("quiet");
    expect(posts).toHaveLength(1);
  });

  it("does not raise the Gainers alarm on a holiday, a weekend or after an early close", async () => {
    gainersAlert("2026-12-24T17:30:00Z"); // 12:30 PM on Christmas Eve, the last of the half day
    for (const when of ["2026-12-24T19:00:00Z", "2026-12-24T20:30:00Z", "2026-12-25T17:00:00Z", "2026-12-26T17:00:00Z", "2026-12-27T17:00:00Z", "2026-12-28T15:00:00Z", "2026-12-28T16:25:00Z"])
      expect((await run(when)).status, when).toBe("quiet");
    expect(post).not.toHaveBeenCalled();
    // Monday, two hours after the open with still nothing: now it is a problem.
    expect((await run("2026-12-28T16:30:00Z")).status).toBe("posted");
  });

  it("a failed post saves nothing, so the next run says it, once", async () => {
    gainersAlert("2026-12-23T15:40:00Z");
    postStatus = "failed";
    expect((await run("2026-12-23T17:45:00Z")).status).toBe("post_failed");
    expect(m.tables.ops_watchdog_alerts).toEqual([]);
    postStatus = "posted";
    expect((await run("2026-12-23T17:50:00Z")).status).toBe("posted");
    expect(posts).toHaveLength(1);
    // Posted but the state could not be saved: the next run sends the same named post, which the room drops.
    m = memoryDb();
    gainersAlert("2026-12-23T15:40:00Z");
    m.broken.add("write ops_watchdog_alerts");
    expect((await run("2026-12-23T17:45:00Z")).status).toBe("save_failed");
    m.broken.clear();
    postStatus = "duplicate";
    expect((await run("2026-12-23T17:50:00Z")).status).toBe("posted");
    expect(post.mock.calls.at(-1)![1]).toBe(post.mock.calls.at(-2)![1]);
    expect(posts).toHaveLength(1);
  });

  it("a nightly job that failed, then ran fine: one message each way, through the job's own run record", async () => {
    await recordCronRun(m.db, "chat-summary", true, new Date("2026-12-23T04:45:10Z"));
    expect((await run("2026-12-23T05:00:00Z")).status).toBe("quiet");
    await recordCronRun(m.db, "chat-summary", false, new Date("2026-12-24T04:45:10Z"));
    expect(await readCronRun(m.db, "chat-summary")).toMatchObject({ last_status: "failed", last_ok_at: "2026-12-23T04:45:10.000Z" });
    expect((await run("2026-12-24T04:50:00Z")).status).toBe("posted");
    expect(posts[0].body).toBe("Watchdog:\n\nThe nightly chat summary failed on its last run, at Wed, Dec 23, 10:45 PM Central (11:45 PM Eastern).");
    for (const when of ["2026-12-24T04:55:00Z", "2026-12-24T12:00:00Z", "2026-12-25T04:40:00Z"]) expect((await run(when)).status).toBe("quiet");
    await recordCronRun(m.db, "chat-summary", true, new Date("2026-12-25T04:45:10Z"));
    expect((await run("2026-12-25T04:50:00Z")).status).toBe("posted");
    expect(posts[1].body).toBe("Watchdog:\n\nThe nightly chat summary is back to normal. It ran without a problem at Thu, Dec 24, 10:45 PM Central (11:45 PM Eastern).");
    expect((await run("2026-12-25T04:55:00Z")).status).toBe("quiet");
    expect(posts).toHaveLength(2);
  });

  it("a job that stops running: a message, then one reminder a day", async () => {
    await recordCronRun(m.db, "shortscout-sync", true, new Date("2026-12-20T08:00:05Z"));
    expect((await run("2026-12-21T10:00:00Z")).status).toBe("quiet"); // 26 hours
    expect((await run("2026-12-21T11:05:00Z")).status).toBe("posted");
    expect(posts[0].body).toContain("The nightly ShortScout member sync has not run since Sun, Dec 20, 2:00 AM Central (3:00 AM Eastern).");
    expect((await run("2026-12-22T11:00:00Z")).status).toBe("quiet");
    expect((await run("2026-12-22T11:05:00Z")).status).toBe("posted");
    expect(posts[1].body).toContain("Reminder: the nightly ShortScout member sync still has not run since");
    expect(posts).toHaveLength(2);
  });

  it("an unmatched Stripe purchase: announced once, with only its time and event id", async () => {
    const event = (id: string, processed: string, extra: Row = {}) => m.tables.member_stripe_events.push({ event_id: id, type: "checkout.session.completed", livemode: true, processed_at: processed, stripe_created_at: processed, outcome: "unmapped_product", object_id: "cs_live_secret", ...extra });
    event("evt_live_unmapped", "2026-12-23T16:42:00Z");
    event("evt_granted", "2026-12-23T16:43:00Z", { outcome: "granted:paid" });
    event("evt_test_mode", "2026-12-23T16:44:00Z", { livemode: false });
    event("evt_invoice", "2026-12-23T16:45:00Z", { type: "invoice.paid" });
    event("evt_old", "2026-12-20T16:00:00Z");
    event("evt_unfinished", "2026-12-23T16:46:00Z", { processed_at: null });
    expect((await run("2026-12-24T03:00:00Z")).status).toBe("posted");
    expect(posts[0].body).toBe("Watchdog:\n\nA Stripe purchase could not be matched to one of our products, so it gave nobody access. Time: Wed, Dec 23, 10:42 AM Central (11:42 AM Eastern), Stripe event id evt_live_unmapped. Please look it up in Stripe and, if it is one of ours, grant the access by hand in Member Management.");
    expect(posts[0].body).not.toContain("cs_live_secret");
    for (const when of ["2026-12-24T03:05:00Z", "2026-12-24T12:00:00Z", "2026-12-26T12:00:00Z"]) expect((await run(when)).status).toBe("quiet");
    event("evt_no_email", "2026-12-26T12:01:00Z", { outcome: "no_email" });
    event("evt_addons", "2026-12-26T12:02:00Z", { type: "checkout.session.async_payment_succeeded", outcome: "unknown_product addons:inner-circle=granted:paid" });
    expect((await run("2026-12-26T12:05:00Z")).status).toBe("posted");
    expect(posts[1].body).toContain("2 Stripe purchases could not be matched");
    expect(posts[1].body).toContain("Stripe event id evt_no_email");
    expect(posts[1].body).toContain("Stripe event id evt_addons");
    expect((await run("2026-12-26T12:10:00Z")).status).toBe("quiet");
    expect(posts).toHaveLength(2);
  });

  it("puts everything that changed in one run into one message", async () => {
    gainersAlert("2026-12-23T15:40:00Z");
    await recordCronRun(m.db, "ai-insights", false, new Date("2026-12-23T01:30:30Z"));
    m.tables.member_stripe_events.push({ event_id: "evt_x", type: "checkout.session.completed", livemode: true, processed_at: "2026-12-23T16:00:00Z", stripe_created_at: null, outcome: "no_email" });
    expect((await run("2026-12-23T17:45:00Z")).status).toBe("posted");
    expect(post).toHaveBeenCalledTimes(1);
    expect(posts[0].body.split("\n\n")).toEqual([
      "Watchdog:",
      expect.stringContaining("Gainers alerts may have stopped."),
      "The nightly AI Insights write-up failed on its last run, at Tue, Dec 22, 7:30 PM Central (8:30 PM Eastern).",
      expect.stringContaining("Stripe event id evt_x"),
    ]);
    expect(m.tables.ops_watchdog_alerts.map((row) => row.signal).sort()).toEqual(["cron:ai-insights", "gainers-quiet", "stripe-unmatched"]);
  });

  it("does nothing before its tables exist, and carries on when one signal cannot be read", async () => {
    m.broken.add("ops_watchdog_alerts");
    expect(await run("2026-12-23T17:00:00Z")).toEqual({ status: "unavailable" });
    expect(post).not.toHaveBeenCalled();
    m.broken.clear();
    m.broken.add("longboard_chat_messages");
    m.broken.add("member_stripe_events");
    await recordCronRun(m.db, "chat-summary", false, new Date("2026-12-23T04:45:10Z"));
    expect(await run("2026-12-23T17:00:00Z")).toMatchObject({ status: "posted", checked: ["cron"], unread: ["gainers-quiet", "stripe-unmatched"] });
    expect(posts).toHaveLength(1);
  });
});

describe("the run record", () => {
  it("never throws, whatever the database does", async () => {
    await expect(recordCronRun(null, "chat-summary", true)).resolves.toBeUndefined();
    m.broken.add("ops_cron_runs");
    await expect(recordCronRun(m.db, "chat-summary", true)).resolves.toBeUndefined();
    await expect(recordCronRun({ from: () => { throw new Error("down"); } } as never, "chat-summary", false)).resolves.toBeUndefined();
    expect(await readCronRun(m.db, "chat-summary")).toBeNull();
    expect(await readCronRun({ from: () => { throw new Error("down"); } } as never, "chat-summary")).toBeNull();
  });
});
