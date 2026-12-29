import { describe, expect, it } from "vitest";
import { parseGainersNews } from "../chatGainersNews";
import { withGainersAlertNews } from "../chatGainersAlertNews";
import { rowNewsItems } from "../chatGainersRowNews";
import { mergeNewsFeed } from "../chatNews";
import { isLawFirmNotice, isLawFirmRelease } from "../lawFirmNotice";
import { gainerHeadlines } from "../producerFeed";

const AD = "Freight Investor News: If You Have Suffered Losses in Freight Holdings (NASDAQ: FRGT), You Are Encouraged to Contact The Rosen Law Firm About Your Rights";
const REAL = "Freight Files Lawsuit Against Competitor Seeking Recovery of 837 Bitcoin";

describe("isLawFirmRelease: a stock's own press releases", () => {
  it.each([
  "Freight Investor News: If You Have Suffered Losses in Freight Holdings (NASDAQ: FRGT), You Are Encouraged to Contact The Rosen Law Firm About Your Rights",
  "BRODSKY & SMITH SHAREHOLDER UPDATE: Notifying Investors of the Following Investigations",
  "FRGT Stock Alert: Halper Sadeh LLC is Investigating Whether Freight Inc. is Obtaining a Fair Price for its Shareholders",
  "Bronstein, Gewirtz & Grossman, LLC Encourages Freight Inc. (FRGT) Stockholders to Inquire about Securities Investigation",
  "Freight Inc. Sued for Securities Law Violations - Contact the DJS Law Group to Discuss Your Rights - FRGT",
  "FRGT Investors Have Opportunity to Lead Freight Inc. Securities Lawsuit",
  "Lost Money on Freight Inc. Stock? Contact Us",
  "Scott+Scott Attorneys at Law LLP Opens Investigation Into Freight Inc. (FRGT)",
  "Levi &amp; Korsinsky Reminds Freight Inc. Holders of the Deadline",
  "ROSEN, A LEADING LAW FIRM, Encourages Freight Inc. Holders to Secure Counsel Before Important Deadline",
  "The Law Offices of Howard G. Smith Announces Investigation of Freight Inc. on Behalf of Investors",
  "Freight Holders: You’ve Suffered Losses and May Have Rights",
  "The Law Offices of Frank R. Cruz Continues Its Investigation of Freight Inc. (FRGT)",
  "Freight Inc. Appoints New CFO Amid Accounting Probe: Pomerantz Law Firm Investigates Claims",
  "Freight Retains Auditor: Pomerantz LLP Investigates Claims",
  ])("is an ad: %s", (title) => expect(isLawFirmRelease(title)).toBe(true));
  it.each([
  "Freight Files Lawsuit Against Competitor Seeking Recovery of 837 Bitcoin",
  "Freight Engages Law Firm to Investigate Possible Market Manipulation",
  "Freight Announces Dismissal of Securities Fraud Lawsuit",
  "SEC investigation of Freight discontinued without enforcement action",
  "Freight to Present at the Rosenblatt Technology Conference",
  "Freight Appoints Jane Rosen as Chief Financial Officer",
  "Freight Names Dr. Michael Rosen, MD, PhD, as Chief Medical Officer",
  "Freight Engages The Law Offices of John Smith to Investigate Illegal Naked Short Selling",
  "Freight Retains Kaplan Fox to Investigate Potential Market Manipulation",
  "Freight Has Retained Kaplan Fox to Investigate Potential Market Manipulation",
  "Freight Announces Engagement of Kaplan Fox to Review Trading Activity",
  "Freight Names David Rosen, General Counsel",
  "Freight Reports Third Quarter Results With Narrower Losses",
  "Freight Provides Shareholder Update Regarding Broker-Assisted Trading",
  "Freight Receives FDA Clearance of Investigational New Drug Application",
  "Freight Investors Have Opportunity to Join Results Webcast",
  ])("is the company's own news: %s", (title) => expect(isLawFirmRelease(title)).toBe(false));
  it("answers the same when asked twice", () => {
    expect([AD, AD, REAL, REAL].map(isLawFirmRelease)).toEqual([true, true, false, false]);
    expect([AD, AD, REAL, REAL].map(isLawFirmNotice)).toEqual([true, true, false, false]);
  });
  it.each([
    "Freight Selects Kaplan Fox to Investigate Potential Stock Manipulation",
    "Freight Taps Pomerantz LLP for Shareholder Litigation",
    "Freight Announces the Retention of Kaplan Fox to Review Trading Activity",
  ])("keeps a company's news of a firm it hired: %s", (title) => expect(isLawFirmRelease(title)).toBe(false));
  it.each([
    "Investors Seeking to be Appointed Lead Plaintiff Should Contact Rosen Law Firm",
    "Freight Shareholders May Seek to Be Appointed Lead Plaintiff by January 19, 2027",
    "Freight (NYSE: FRGT) Appoints New CFO – Hagens Berman",
    "Freight Selects New Auditor, Halper Sadeh LLC Investigates",
  ])("isn't fooled by words that also mean hiring: %s", (title) => expect(isLawFirmRelease(title)).toBe(true));
  it("knows an ad that names no firm", () => {
    expect(isLawFirmRelease("Did Freight Medical Concepts, Inc. Insiders Breach their Fiduciary Duties to Shareholders?")).toBe(true);
  });
});

describe("isLawFirmNotice: any headline", () => {
  it.each([
    "Securities Fraud Lawsuit Filed Against Freight Energy Company: The Law Offices of Frank R. Cruz Outlines Lead Plaintiff Deadline",
    "Freight Corp. (FRGT) Shareholders Who Lost Money Have Opportunity to Lead Securities Fraud Lawsuit",
    "If You Have Suffered Losses in Freight Holdings (NASDAQ: FRGT), You Are Encouraged to Contact Us About Your Rights",
  ])("is an ad: %s", (title) => expect(isLawFirmNotice(title)).toBe(true));
  it.each([
    "Coinbase Sued for Securities Violations by SEC",
    "Hedge Funds Lost Money on Nvidia Short Bets",
    "Warren Buffett Has Lost Money on Kraft Heinz. Should You Buy?",
    "Banks Have Suffered Losses on Commercial Real Estate Loans, Fed Says",
    "Investors With Big Losses Should Consider Tax-Loss Harvesting",
    "Judge Appoints Pension Fund as Lead Plaintiff in Tesla Shareholder Suit",
  ])("keeps a market story: %s", (title) => {
    expect(isLawFirmNotice(title)).toBe(false);
    const story = { id: "s", title, article_url: "https://news.example/s", published_utc: "2026-11-06T14:00:00Z", tickers: [], publisher: { name: "Wire" }, description: "" };
    const fmp = { symbol: "", title, url: "https://fmp.example/s", publishedDate: "2026-11-06 09:00:00", publisher: "Wire", site: "" };
    const now = Date.parse("2026-11-06T15:00:00Z");
    expect(mergeNewsFeed({ marketArticles: [story], gainers: [], now })).toHaveLength(1);
    expect(mergeNewsFeed({ fmpArticles: [fmp], gainers: [], now })).toHaveLength(1);
  });
});

describe("law firms' ads are left out of gainers news everywhere", () => {
  const NOW = Date.parse("2026-11-06T15:00:00Z");
  const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
  const row = (key: string, minutes: number, title: string) => ({ ticker: "FRGT", item_key: `dt:${key}`, published_at: at(minutes), source: "GlobeNewswire", title, url: "" });
  const rows = [row("ad01", 5, AD), row("real", 30, REAL)];

  it("when the desktop's read is saved; a read of nothing but ads still counts as a read", () => {
    const item = (id: string, minutes: number, title: string) => ({ publishedAt: at(minutes), source: "", title, url: "", dtItemId: id });
    expect(parseGainersNews({ kind: "news", ticker: "FRGT", items: [item("ad01", 5, AD), item("real", 30, REAL)] }, NOW)?.items.map((i) => i.title)).toEqual([REAL]);
    expect(parseGainersNews({ kind: "news", ticker: "FRGT", items: [item("ad01", 5, AD)] }, NOW)).toEqual({ ticker: "FRGT", items: [] });
  });
  it("in a stock's list of releases", () => {
    expect(rowNewsItems(rows, "FRGT", NOW).map((i) => i.title)).toEqual([REAL]);
  });
  it("under an alert, also one posted before they were left out", async () => {
    const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
    const posted = [{ ...rows[0], alert_message_id: A }, { ...rows[1], alert_message_id: B }];
    const db = { from: () => ({ select: () => ({ in: async () => ({ data: posted, error: null }) }) }) };
    const out = await withGainersAlertNews(db, "gainers", [{ id: A }, { id: B }]);
    expect(out.map((m) => m.gainers_news?.title)).toEqual([undefined, REAL]);
  });
  it("in the News Feed, from every source", () => {
    const polygon = (id: string, title: string) => ({ id, title, article_url: `https://news.example/${id}`, published_utc: at(10), tickers: ["FRGT"], publisher: { name: "Wire" }, description: "" });
    const fmp = (id: string, title: string) => ({ symbol: "FRGT", title, url: `https://fmp.example/${id}`, publishedDate: "2026-11-06 09:30:00", publisher: "Wire", site: "" });
    const feed = mergeNewsFeed({
      dtRows: rows,
      gainerArticles: [polygon("p1", AD), polygon("p2", "Freight Wins Contract")],
      marketArticles: [polygon("p3", AD)],
      fmpArticles: [fmp("f1", AD), fmp("f2", "Freight Opens Plant")],
      gainers: ["FRGT"],
      now: NOW,
    });
    expect(feed.map((i) => i.title).sort()).toEqual([REAL, "Freight Opens Plant", "Freight Wins Contract"].sort());
  });
  it("in the Producer's morning run", () => {
    expect(gainerHeadlines(rows, NOW).get("FRGT")?.map((h) => h.title)).toEqual([REAL]);
  });
});
