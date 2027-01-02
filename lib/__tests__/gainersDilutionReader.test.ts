import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { secUrl, visibleStrikes, type DilutionView } from "../chatGainersDilution";
import { askPedroAi } from "../pedro/commands";
import { secRead, deterministic, plainText, selectDocuments, windows, type Filing } from "../gainersDilution/edgar";
import { readTicker } from "../gainersDilution/reader";
import { adjust, verify } from "../gainersDilution/verify";

const today = "2027-01-02";
const url = "https://www.sec.gov/Archives/edgar/data/123/123/test.htm";
const filing: Filing = {
  url,
  form: "424B5",
  filed: "2026-12-31",
  accepted: "2026-12-31",
  file: "333-123",
  description: "Example Corp",
  items: "",
};
const quote = "Offering of warrants for 1,000 shares at an exercise price of $2.50 per share";
const warrant = { filed: filing.filed, url, strike: 2.5, shares: 1000, quote, expires: null };
const deal = { url, date: filing.filed, kind: "Offering", price: 2.5, shares: 1000, quote };
const candidate = { ticker: "TEST", status: null, read_at: null, newest_filing_at: null, attempts: 0 };

beforeEach(() => {
  vi.stubEnv("SEC_USER_AGENT", "Test reader");
  vi.stubEnv("GAINERS_DILUTION", "1");
  vi.stubEnv("GAINERS_DILUTION_DAILY_MAX", "60");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function mock(hasFacts = true, available = true) {
  const upsert = vi.fn().mockResolvedValue({ error: null });
  const update = vi.fn().mockImplementation(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) }));
  const from = vi.fn(() => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: hasFacts ? { ticker: "TEST" } : null }) }) }),
    upsert,
    update,
  }));
  const rpc = vi.fn().mockResolvedValue({ data: available });
  const db = { from, rpc } as unknown as SupabaseClient;
  const read = vi.fn(async (u: string) => {
    if (u.endsWith("company_tickers.json")) return JSON.stringify({ 0: { ticker: "TEST", cik_str: 123 } });
    if (u.endsWith("CIK0000000123.json"))
      return JSON.stringify({
        filings: {
          recent: {
            form: ["424B5"],
            filingDate: [filing.filed],
            accessionNumber: ["1-23"],
            primaryDocument: ["test.htm"],
          },
        },
      });
    expect(u).toBe(url);
    return "<p>" + quote + "</p>";
  });
  const ask = vi.fn().mockResolvedValue(JSON.stringify({ flags: [], warrants: [warrant], deals: [deal] }));
  const splits = vi.fn().mockResolvedValue([{ execution_date: "2027-01-01", split_from: 10, split_to: 1 }]);
  return { db, upsert, from, rpc, update, io: { read, ask, splits } };
}

it("pairs effectiveness by file and checks proxy and registration text", () => {
  const shelf = { ...filing, form: "S-3", filed: "2026-05-01" };
  const effect = { ...filing, form: "EFFECT" };
  const vote = { ...filing, form: "PRE 14A", url: url + "2" };
  const list = [filing, shelf, effect, vote];
  const view = deterministic(
    list,
    [
      { ...shelf, text: "Selling securityholders" },
      { ...vote, text: "reverse stock split" },
    ],
    today,
  );
  expect(view.flags.map((f) => f.key)).toEqual(["newOffering", "shelf", "resale", "shareIncreaseVote"]);
  expect(deterministic([shelf, { ...effect, file: "333-456" }], [], today).flags).toEqual([]);
  expect(deterministic([{ ...shelf, form: "S-3ASR" }], [], today).flags[0].key).toBe("shelf");
  expect(deterministic([{ ...filing, form: "8-K", description: "Public offering" }], [], today).deals).toHaveLength(1);
  expect(deterministic([{ ...filing, filed: "2025-01-01" }], [], today).flags).toEqual([]);
});
it("bounds documents and windows, strips hidden instructions", () => {
  const docs = selectDocuments(
    ["424B2", "S-3", "20-F", "DEF 14A", "6-K", "6-K", "8-K"].map((form, i) => ({ ...filing, form, url: url + i })),
    today,
  );
  expect(docs).toHaveLength(6);
  expect(plainText("<script>bad</script><p>Good&nbsp; text</p>")).toBe("Good text");
  const chunks = windows(docs.map((d) => ({ ...d, text: "a".repeat(3000) + "warrant" + "b".repeat(3000) })));
  expect(chunks.every((d) => d.text.includes("warrant"))).toBe(true);
  expect(chunks.reduce((n, d) => n + d.text.length, 0)).toBeLessThanOrEqual(24000);
});
it("rejects invented quotes, partial numbers, distant numbers and unfetched URLs", () => {
  const view = deterministic([], [], today);
  const bad = [{ quote: "made up" }, { strike: 2 }, { url: url + "2" }, { strike: 9 }, { quote: "x".repeat(161) }];
  const raw = JSON.stringify({
    flags: [],
    deals: [],
    warrants: [{ ...warrant, quote: quote.replace(" ", "\n") }, ...bad.map((b) => ({ ...warrant, ...b }))],
  });
  expect(verify(view, raw, [{ ...filing, text: quote + " " + "x".repeat(500) + " 9" }], today)).toBe(bad.length);
  expect(view.warrants).toHaveLength(1);
});
it("only renders canonical SEC links", () => {
  expect(secUrl(url)).toBe(true);
  for (const u of [
    "https://www.sec.gov.example.test/",
    "https://www.sec.gov:444/",
    "javascript:void(0)",
    "http://www.sec.gov/",
    null,
  ])
    expect(secUrl(u)).toBe(false);
});
it("never starts without an agent or without facts", async () => {
  const { db, io, from } = mock(false);
  vi.stubEnv("SEC_USER_AGENT", "");
  expect(await readTicker(db, candidate, today, io)).toBe("off");
  expect(from).not.toHaveBeenCalled();
  vi.stubEnv("SEC_USER_AGENT", "Test reader");
  expect(await readTicker(db, candidate, today, io)).toBe("skipped");
  expect(io.read).not.toHaveBeenCalled();
});
it("reserves before AI and stores deterministic flags alone at the cap", async () => {
  const { db, io, rpc, upsert } = mock(true, false);
  expect(await readTicker(db, candidate, today, io)).toBe("ok");
  expect(rpc).toHaveBeenCalledWith("reserve_gainers_dilution", { p_max: 60 });
  expect(io.ask).not.toHaveBeenCalled();
  expect(upsert.mock.calls[0][0].view.flags[0].key).toBe("newOffering");
});
it("adjusts only after filing and suppresses lines if splits fail", async () => {
  const { db, io, upsert } = mock();
  expect(await readTicker(db, candidate, today, io)).toBe("ok");
  const view: DilutionView = upsert.mock.calls[0][0].view;
  expect(view.warrants[0]).toMatchObject({ shares: 100, strike: 25 });
  expect(view.deals[0]).toMatchObject({ price: 25, shares: 1000 });
  adjust(view, [{ execution_date: filing.filed, split_from: 2, split_to: 1 }], today);
  expect(view.warrants[0].strike).toBe(25);
  adjust(view, null, today);
  expect(view.deals[0].unadjusted).toBe(true);
  expect(visibleStrikes(view.warrants, 25, (n) => n, 0, 30)).toEqual([]);
});
it("checks submissions but skips unchanged readings and records failures on new filings", async () => {
  const { db, io, upsert } = mock();
  const row = { ...candidate, read_at: new Date().toISOString(), newest_filing_at: filing.filed };
  expect(await readTicker(db, row, today, io)).toBe("unchanged");
  expect(io.ask).not.toHaveBeenCalled();
  io.ask.mockResolvedValueOnce("invalid");
  expect(await readTicker(db, { ...row, newest_filing_at: "2026-01-01" }, today, io)).toBe("failed");
  expect(upsert.mock.calls[0][0].attempts).toBe(1);
});

it("refreshes after seven days and hides an empty reading", async () => {
  const { db, io, upsert } = mock();
  io.ask.mockResolvedValueOnce(JSON.stringify({ flags: [], warrants: [], deals: [] }));
  const row = {
    ...candidate,
    read_at: new Date(Date.now() - 7 * 86400000).toISOString(),
    newest_filing_at: filing.filed,
  };
  expect(await readTicker(db, row, "2027-01-15", io)).toBe("none");
  expect(upsert.mock.calls[0][0].view.flags).toEqual([]);
});

function recent() {
  return { ...candidate, status: "ok", read_at: new Date().toISOString(), newest_filing_at: filing.filed };
}

it.each(["ok", "none"])("retains %s after timeout and retries without reserving AI", async (status) => {
  const { db, io, update, upsert, rpc } = mock();
  const row = { ...recent(), status };
  io.read.mockRejectedValueOnce(new Error("timeout"));
  expect(await readTicker(db, row, today, io)).toBe("failed");
  expect(update).toHaveBeenCalledWith({ checked_at: expect.any(String), attempts: 1 });
  expect(upsert).not.toHaveBeenCalled();
  expect(await readTicker(db, { ...row, attempts: 1 }, today, io)).toBe("unchanged");
  expect(update.mock.calls[1][0].attempts).toBe(0);
  expect(rpc).not.toHaveBeenCalled();
});

it.each([403, 429])("records a shared pause and stops on SEC %i", async (status) => {
  const { db, io, from, upsert } = mock();
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status }));
  vi.stubGlobal("fetch", fetch);
  const start = Date.now();
  expect(await readTicker(db, recent(), today, { ...io, read: secRead })).toBe("blocked");
  expect(from).toHaveBeenCalledWith("chat_gainers_dilution_daily");
  expect(Date.parse(upsert.mock.calls[0][0].blocked_until)).toBeGreaterThanOrEqual(start + 900000);
  expect(Date.parse(upsert.mock.calls[0][0].blocked_until)).toBeLessThanOrEqual(Date.now() + 900000);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("recomputes from filed terms on execution day without compounding or spending AI", async () => {
  const { db, io, upsert, update, rpc } = mock();
  await readTicker(db, candidate, "2026-12-31", io);
  const saved = upsert.mock.calls[0][0];
  expect(saved.view.warrants[0].strike).toBe(2.5);
  await readTicker(db, saved, today, io);
  const refreshed = update.mock.calls[0][0];
  expect(refreshed.view.warrants[0]).toMatchObject({ strike: 25, shares: 100 });
  expect(refreshed.view.deals[0].price).toBe(25);
  expect(io.splits).toHaveBeenCalledTimes(1);
  await readTicker(db, { ...saved, ...refreshed, splits_checked_at: "2000-01-01" }, today, io);
  expect(update.mock.calls[1][0].view).toEqual(refreshed.view);
  expect(io.splits).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenCalledTimes(1);
});

it("marks unavailable splits and clears the warning for a verified empty list", async () => {
  const { db, io, upsert, update } = mock();
  io.splits.mockRejectedValueOnce(new Error()).mockResolvedValueOnce([]);
  await readTicker(db, candidate, today, io);
  const row = upsert.mock.calls[0][0];
  expect(row.view.deals[0].unadjusted).toBe(true);
  await readTicker(db, { ...row, splits_checked_at: null }, today, io);
  expect(update.mock.calls[0][0].view.deals[0].unadjusted).toBeUndefined();
});

it("retries capped readings on the next UTC day", async () => {
  const { db, io, rpc, upsert } = mock(true, false);
  await readTicker(db, candidate, today, io);
  const saved = upsert.mock.calls[0][0];
  expect(saved.reader).toBe("capped");
  rpc.mockResolvedValue({ data: true });
  await readTicker(db, saved, today, io);
  expect(io.ask).not.toHaveBeenCalled();
  await readTicker(db, { ...saved, read_at: new Date(Date.now() - 86400000).toISOString() }, today, io);
  expect(io.ask).toHaveBeenCalledTimes(1);
});

it("makes only one provider request even on failure and preserves the prior view", async () => {
  const { db, io, rpc, update, upsert } = mock();
  vi.stubEnv("ANTHROPIC_API_KEY", "test");
  vi.stubEnv("OPENAI_API_KEY", "test");
  const fetch = vi.fn().mockRejectedValue(new Error());
  vi.stubGlobal("fetch", fetch);
  expect(await readTicker(db, { ...recent(), newest_filing_at: null }, today, { ...io, ask: askPedroAi })).toBe(
    "failed",
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(upsert).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledWith({ attempts: 1, checked_at: expect.any(String) });
});

it("cancels an oversized chunked filing at 4 MB", async () => {
  const cancel = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 50));
          },
          cancel,
        }),
      ),
    ),
  );
  expect((await secRead(url)).length).toBe(4 * 1024 * 1024);
  expect(cancel).toHaveBeenCalled();
});

function check(q: string, key = "atm", strike = 2.5, shares = 1000, text = q) {
  const view = deterministic([], [], today);
  verify(
    view,
    JSON.stringify({
      flags: [{ key, quote: q, url, filed: filing.filed }],
      warrants: [{ ...warrant, quote: q, strike, shares }],
      deals: [{ ...deal, quote: q, price: strike, shares }],
    }),
    [{ ...filing, text }],
    today,
  );
  return view;
}

it.each([
  ["atm", "at-the-market"],
  ["equityLine", "committed purchase agreement"],
  ["floatingConvert", "conversion price at 90% of VWAP"],
  ["goingConcern", "going concern"],
  ["listingNotice", "Nasdaq minimum bid"],
  ["resale", "selling securityholders"],
  ["shareIncreaseVote", "reverse stock split"],
])("requires literal, specific evidence for %s", (key, phrase) => {
  const q = "Example Corp reported the following matter in its filing: " + phrase;
  expect(check(q, key).flags).toHaveLength(1);
  expect(check(q, key, 2.5, 1000, quote).flags).toHaveLength(0);
  expect(check(quote, key, 2.5, 1000, quote + " " + phrase).flags).toHaveLength(0);
  expect(check(phrase, key).flags).toHaveLength(0);
});
it("excludes deterministic keys, incomplete phrases and conditional risks", () => {
  for (const key of ["newOffering", "shelf", "listingNotice", "floatingConvert", "equityLine"])
    expect(check("Nasdaq offering on a shelf with a purchase agreement and conversion price", key).flags).toEqual([]);
  for (const prefix of ["If we", "We may", "We could", "There can be no assurance"])
    expect(check(prefix + " use a sales agreement at some point in the future").flags).toEqual([]);
  expect(check("We may issue shares because we entered into a sales agreement").flags).toHaveLength(1);
  expect(check("sales agreement" + " ".repeat(50) + "today").flags).toEqual([]);
});
it("requires quote-local money and the right instrument terms", () => {
  for (const q of [
    quote.replace("$2.50 per share", "2.50"),
    quote.replace("$2.50 per share", "the stated amount"),
    "This company has reported another payment of $2.50 per share.",
  ]) {
    const v = check(q, "atm", 2.5, 1000, q + " $2.50");
    expect(v.warrants).toEqual([]);
    expect(v.deals).toEqual([]);
  }
  expect(check(quote.replace("Offering", "Issue")).deals).toEqual([]);
  expect(check(quote.replace("exercise price of $2.50 per share", "amount of $2.50")).warrants).toEqual([]);
  expect(check(quote.replace("$", "")).warrants).toHaveLength(1);
  expect(check(quote.replace("$2.50", "2026"), "atm", 2026).warrants).toEqual([]);
  const tiny = quote.replace("2.50", "0.001");
  expect(check(tiny, "atm", 0.001).warrants).toEqual([]);
  expect(check("Pre-funded " + tiny, "atm", 0.001).warrants).toHaveLength(1);
});
it.each([
  ["1,543,212", 1543212],
  ["1.54 million", 1543212],
  ["1543 thousand", 1543212],
  ["1.4 million", null],
  ["11,543,212", null],
] as const)("checks counts in both instruments for %s", (number, expected) => {
  const q = quote.replace("1,000", number);
  const v = check(q, "atm", 2.5, 1543212, q + " 1,543,212");
  expect(v.warrants[0].shares).toBe(expected);
  expect(v.deals[0].shares).toBe(expected);
});

it("stops the cron batch at the first blocked ticker", async () => {
  const { db, rpc } = mock();
  rpc.mockResolvedValue({ data: [recent(), recent(), recent()] });
  vi.stubEnv("CRON_SECRET", "test");
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 429 }));
  vi.stubGlobal("fetch", fetch);
  vi.doMock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => db }));
  try {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/cron/gainers-dilution/route");
    const response = await GET(new NextRequest("http://localhost/api/cron/gainers-dilution", {
      headers: { authorization: "Bearer test" },
    }));
    expect(await response.json()).toEqual({ ran: true, results: ["blocked"] });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.doUnmock("@/lib/chatAdmin");
  }
});

it.each([
  ["listingNotice", "Example Corp has regained compliance with the Nasdaq minimum bid price requirement"],
  ["goingConcern", "The financing alleviated the substantial doubt about the ability of Example Corp to continue"],
  ["shareIncreaseVote", "The agreement was signed by an authorized officer of Example Corp on that date"],
  ["resale", "Example Corp described the resale market for its used equipment in this section"],
])("does not raise %s on wording that means the opposite or something else", (key, q) => {
  expect(check(q, key).flags).toEqual([]);
});
it.each([
  ["shareIncreaseVote", "Stockholders will vote to increase the authorized shares of common stock of Example Corp"],
  ["resale", "This prospectus relates to the resale of shares by holders named in this registration statement"],
])("still raises %s on the real thing", (key, q) => {
  expect(check(q, key).flags).toHaveLength(1);
});
