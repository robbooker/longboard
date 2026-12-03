import { describe, expect, it } from "vitest";
import { amount, cashSection, factsPayload, parseDilutionTracker } from "../../scripts/gainers-lookup/parse.mjs";
import { createDaySchedule, createPacer, lookupUrl, marketHours } from "../../scripts/gainers-lookup/lookup.mjs";

// #371: small synthetic page texts in the shapes DilutionTracker uses (never saved pages).
const header = (country: string, inst = "0.1%") =>
  `DilutionTracker\nSector:IndustrialsIndustry:Building ProductsCountry:${country}Exchange:NASDAQ\n` +
  `Mkt Cap & EV:193.7M / 165.8MFloat & OS:0.55M / 16.46MEst. Net Cash/Sh:1.7Inst Own:${inst}SI:41.7%\n`;
const cashBlock = (sentence: string) =>
  `Cash Need\nLow\nHistorical O/S\n\nCash Position\n\n${sentence}\n\n12/31/2018\n06/30/2020\nOpCF\nCurrent Est\n0\n8\n            Millions of USD\nWarrant\n`;
const page = (country: string, sentence: string | null, inst?: string) =>
  header(country, inst) + (sentence === null ? "About the company\n" : cashBlock(sentence));

describe("parseDilutionTracker", () => {
  it("reads months left, burn and current cash", () => {
    const parsed = parseDilutionTracker(
      page("China", "The company has 304.7 months of cash left based on quarterly cash burn of -$0.31M and estimated current cash of $31.5M."),
    );
    expect(parsed).toEqual({
      state: "found",
      country: "China",
      instOwnPct: 0.1,
      floatShares: 550_000,
      cashUsd: 31_500_000,
      cashMonthsLeft: 304.7,
      cashFlowPositive: false,
      cashSection: true,
    });
  });
  it("saves the U.S. with its dot", () => {
    expect(parseDilutionTracker(page("U.S", null)).country).toBe("U.S.");
    expect(parseDilutionTracker(page("U.S.", null)).country).toBe("U.S.");
    expect(parseDilutionTracker(page("Hong Kong", null)).country).toBe("Hong Kong");
    expect(parseDilutionTracker(page("China Hong Kong", null)).country).toBe("China Hong Kong");
  });
  it("reads a cash flow positive company: no months, no burn amount taken as cash", () => {
    const parsed = parseDilutionTracker(
      page("Greece", "The company is cashflow positive based on quarterly operating cash flow of $5.53M.", "2.0%"),
    );
    expect(parsed).toMatchObject({ cashFlowPositive: true, cashUsd: null, cashMonthsLeft: null, instOwnPct: 2 });
  });
  it("keeps a current cash amount a positive company's page gives", () => {
    const parsed = parseDilutionTracker(
      page("U.S", "The company has positive operating cash flow of $1.2M and estimated current cash of $850K."),
    );
    expect(parsed).toMatchObject({ cashFlowPositive: true, cashUsd: 850_000, cashMonthsLeft: null });
  });
  it("handles other amounts and wordings", () => {
    const one = (sentence: string) => parseDilutionTracker(page("Israel", sentence));
    expect(one("The company has 1,204.5 months of cash left based on quarterly cash burn of -$0.01M and estimated current cash of $1.2B.")).toMatchObject({ cashUsd: 1_200_000_000, cashMonthsLeft: 1204.5 });
    expect(one("The company has 0.4 months of cash left based on quarterly cash burn of -$12.1M and estimated current cash of $1,850K.")).toMatchObject({ cashUsd: 1_850_000, cashMonthsLeft: 0.4 });
    expect(one("The company has 3 months of cash remaining based on quarterly cash burn of -$2M and an estimated current cash position of $2.0M.")).toMatchObject({ cashUsd: 2_000_000, cashMonthsLeft: 3 });
    expect(one("The company has cash and cash equivalents of $4.5 million.")).toMatchObject({ cashUsd: 4_500_000, cashMonthsLeft: null });
  });
  it("leaves cash empty when the page has no Cash Position (large companies)", () => {
    expect(parseDilutionTracker(page("U.S", null, "66.9%"))).toMatchObject({
      state: "found",
      cashSection: false,
      cashUsd: null,
      cashMonthsLeft: null,
      cashFlowPositive: false,
      instOwnPct: 66.9,
    });
  });
  it("never reads cash from outside the Cash Position section", () => {
    const text = header("China") + "News: the company reported estimated current cash of $99M last year.\n";
    expect(parseDilutionTracker(text).cashUsd).toBeNull();
  });
  it("reads a missing country or ownership as empty", () => {
    expect(parseDilutionTracker(page("N/A", null, "N/A")).country).toBeNull();
    expect(parseDilutionTracker(page("", null, "N/A")).instOwnPct).toBeNull();
  });
  it("tells a ticker it doesn't know from a page still loading", () => {
    expect(parseDilutionTracker("DilutionTracker\nGo\nPOPULAR TICKERS\nELPW\n-20.3%eLong Power").state).toBe("not_found");
    expect(parseDilutionTracker("DilutionTracker\nLoading").state).toBe("loading");
    expect(parseDilutionTracker("").state).toBe("loading");
  });
  it("stops the cash section at the chart", () => {
    expect(cashSection(cashBlock("A sentence."))).toBe("A sentence.");
    expect(cashSection("nothing here")).toBe("");
  });
  it("reads the float, the first figure of Float & OS (#466)", () => {
    const withFloat = (value: string) =>
      parseDilutionTracker(`Sector:TechCountry:ChinaExchange:NASDAQ\nMkt Cap & EV:193.7M / 165.8MFloat & OS:${value}Est. Net Cash/Sh:1.7Inst Own:0.1%\n`).floatShares;
    expect(withFloat("0.55M / 16.46M")).toBe(550_000);
    expect(withFloat("12.4M / 20.1M")).toBe(12_400_000);
    expect(withFloat("1.2B / 1.5B")).toBe(1_200_000_000);
    expect(withFloat("850K / 1.2M")).toBe(850_000);
    expect(withFloat("1,234.5M / 2,000M")).toBe(1_234_500_000);
    expect(withFloat("N/A / 16.46M")).toBeNull();
    expect(withFloat("0 / 16.46M")).toBeNull();
    expect(parseDilutionTracker("Country:ChinaExchange:NASDAQ\nInst Own:0.1%").floatShares).toBeNull();
    expect(parseDilutionTracker("POPULAR TICKERS").floatShares).toBeNull();
  });
  it("reads amounts", () => {
    expect(amount("31.5", "M")).toBe(31_500_000);
    expect(amount("1,850", "K")).toBe(1_850_000);
    expect(amount("4.5", "million")).toBe(4_500_000);
    expect(amount("12", "")).toBe(12);
    expect(amount("x", "M")).toBeNull();
  });
  it("reads cash, burn months, float, country and inst own on the redesigned page layout", () => {
    const redesigned =
      "DilutionTracker\nFAKE\nFake Corp\n" +
      "Sector:IndustrialsIndustry:MachineryCountry:ChinaExchange:NASDAQ\n" +
      "Mkt Cap & EV:9.2M / 3.1MFloat\u00a0&\u00a0OS:1.25M\u00a0/\u00a04.50MEst. Net Cash/Sh:2.10Inst Own:3.4%SI:5.2%\n" +
      "Dilution\nNews\nHolders\nFilings\nFinancials\nCash Need\nMEDIUM\n" +
      "Cash\nCash\nQuarterly cash burn\nRaise since report\n\n" +
      "The company has\u00a014.2 months of cash left based on quarterly cash burn of -$2.40M and estimated current cash of $11.4M.\n\n" +
      "Millions of USD\n3/31/2025\n3/31/2026\nCurrent Est\nAll filings\n";
    expect(parseDilutionTracker(redesigned)).toEqual({
      state: "found",
      country: "China",
      instOwnPct: 3.4,
      floatShares: 1_250_000,
      cashUsd: 11_400_000,
      cashMonthsLeft: 14.2,
      cashFlowPositive: false,
      cashSection: true,
    });
  });
  it("does not treat a loading Cash card skeleton or bare Cash Need as a parsed cash section", () => {
    const loadingSkeleton =
      header("U.S", "12.5%") +
      "Cash Need\nLOW\nCash\nCash\nQuarterly cash burn\nRaise since report\n\nMillions of USD\n3/31/2026\n";
    expect(parseDilutionTracker(loadingSkeleton)).toMatchObject({
      state: "found",
      cashSection: false,
      cashUsd: null,
      cashMonthsLeft: null,
      cashFlowPositive: false,
    });
  });
});

describe("factsPayload", () => {
  it("builds the route's body", () => {
    const parsed = parseDilutionTracker(page("China", "The company has 4.8 months of cash left based on quarterly cash burn of -$1.94M and estimated current cash of $3.1M."));
    expect(factsPayload("ABLV", parsed)).toEqual({
      ticker: "ABLV",
      notFound: false,
      country: "China",
      cashUsd: 3_100_000,
      cashMonthsLeft: 4.8,
      cashFlowPositive: false,
      instOwnPct: 0.1,
      floatShares: 550_000,
    });
    expect(factsPayload("ZZZQ", parseDilutionTracker("POPULAR TICKERS"))).toMatchObject({ ticker: "ZZZQ", notFound: true, country: null });
  });
});

describe("lookup program limits", () => {
  it("opens only DilutionTracker search pages", () => {
    expect(lookupUrl("AEHL")).toBe("https://dilutiontracker.com/app/search/AEHL");
    expect(lookupUrl("BRK.B")).toBe("https://dilutiontracker.com/app/search/BRK.B");
    expect(() => lookupUrl("../logout")).toThrow();
    expect(() => lookupUrl("aehl")).toThrow();
  });
  it("keeps 3 seconds between pages and at most 60 an hour", () => {
    const pacer = createPacer();
    let now = 1_000_000;
    expect(pacer.wait(now)).toBe(0);
    pacer.started(now);
    expect(pacer.wait(now + 1000)).toBe(2000);
    for (let i = 1; i < 60; i++) {
      now += 3000;
      expect(pacer.wait(now)).toBe(0);
      pacer.started(now);
    }
    // The 61st waits until the first is an hour old.
    expect(pacer.wait(now + 3000)).toBe(1_000_000 + 3_600_000 - (now + 3000));
    expect(pacer.wait(1_000_000 + 3_600_000)).toBe(0);
  });
  it("waits longer after each failure (5, 10, 20 minutes), and a done ticker isn't looked up again that day (#472)", () => {
    const schedule = createDaySchedule();
    const t = Date.parse("2026-11-20T15:00:00Z");
    expect(schedule.ready("AEHL", t)).toBe(true);
    schedule.failed("AEHL", t);
    expect(schedule.ready("AEHL", t + 299_999)).toBe(false);
    expect(schedule.ready("AEHL", t + 300_000)).toBe(true);
    schedule.failed("AEHL", t + 300_000);
    expect(schedule.ready("AEHL", t + 300_000 + 599_999)).toBe(false);
    expect(schedule.ready("AEHL", t + 900_000)).toBe(true);
    schedule.succeeded("AEHL", t + 900_000);
    expect(schedule.ready("AEHL", t + 5 * 3_600_000)).toBe(false);
  });
  it("knows the market's hours in New York", () => {
    expect(marketHours(Date.parse("2026-11-06T09:30:00Z"))).toBe(true); // Fri 4:30 AM EST
    expect(marketHours(Date.parse("2026-11-06T08:30:00Z"))).toBe(false); // Fri 3:30 AM EST
    expect(marketHours(Date.parse("2026-11-07T15:00:00Z"))).toBe(false); // Saturday
    expect(marketHours(Date.parse("2026-11-07T00:59:00Z"))).toBe(true); // Fri 7:59 PM EST
  });
});
