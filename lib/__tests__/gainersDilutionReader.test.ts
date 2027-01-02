import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { secUrl, visibleStrikes, type DilutionView } from "../chatGainersDilution";
import { deterministic, plainText, selectDocuments, windows, type Filing } from "../gainersDilution/edgar";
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
const quote = "Warrants for 1,000 shares at $2.50";
const warrant = { filed: filing.filed, url, strike: 2.5, shares: 1000, quote, expires: null };
const deal = { url, date: filing.filed, kind: "Offering", price: 2.5, shares: 1000, quote };
const candidate = { ticker: "TEST", status: null, read_at: null, newest_filing_at: null, attempts: 0 };

beforeEach(() => {
  vi.stubEnv("SEC_USER_AGENT", "Test reader");
  vi.stubEnv("GAINERS_DILUTION", "1");
  vi.stubEnv("GAINERS_DILUTION_DAILY_MAX", "60");
});
afterEach(() => vi.unstubAllEnvs());

function mock(hasFacts = true, available = true) {
  const upsert = vi.fn().mockResolvedValue({ error: null });
  const update = vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) }));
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
          recent: { form: ["424B5"], filingDate: [filing.filed], accessionNumber: ["1-23"], primaryDocument: ["test.htm"] },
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
  const bad = [
    { quote: "made up" },
    { strike: 2 },
    { shares: 100 },
    { url: url + "2" },
    { strike: 9 },
    { quote: "x".repeat(161) },
  ];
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
  const row = { ...candidate, read_at: new Date(Date.now() - 7 * 86400000).toISOString(), newest_filing_at: filing.filed };
  expect(await readTicker(db, row, "2027-01-15", io)).toBe("none");
  expect(upsert.mock.calls[0][0].view.flags).toEqual([]);
});
