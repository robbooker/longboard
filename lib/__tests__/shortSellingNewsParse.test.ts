import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  REPORT_DISCLAIMER,
  SHORT_SELLING_NEWS_AUTHOR,
  SHORT_SELLING_NEWS_ROOM,
  extractShortSellingReportTickers,
  isShortSellingReportTitleLine,
  parseShortSellingReport,
  parseShortSellingReports,
  shortSellingReportDateKey,
  shortSellingReportPageDateKey,
  shortSellingReportPageHref,
  siteNameForUrl,
} from "@/lib/shortSellingNews/parse";
import { withFirstReportHeadline } from "@/lib/shortSellingNews/firstReports";
import ReportArticle from "@/app/chat/short-selling-news/ReportArticle";

// Rebuilt raw chat text for both real reports represented in NEON-578-MOCKUP/.
const DEC_1_RAW = `📉 SHORT SELLING NEWS — Week of Nov 24 catch-up
Nine new short reports in a catch-up week, from Nvidia to IndiGo
Plus Viceroy's latest on Blue Moon's Norway permits, Taiwan's new limits on short sales, and nine executive exits.

🆕 NEW SHORT REPORTS
• INDIGO (NSE, India) — GMT Research: A sell report on InterGlobe Aviation titled "Flying on Illusions," posted November 27. [Email] (https://www.gmtresearch.com/en/research/interglobe-aviation-indigo-in-nov-26/)
• $NVDA (Nasdaq) — Muddy Waters Research: A November 22 report on links between Nvidia's former sales chief and a former Super Micro growth executive. Super Micro faces Justice Department chip-smuggling charges. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• $BETA (NYSE) — Gotham City Research: Says the electric-aircraft maker overstates its range, its certification progress and its orders. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• $BLLN (Nasdaq) — Fuzzy Panda Research: Alleges BillionToOne's growth leans on improper insurance billing. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• $ABVX (Euronext Paris) — Scorpion Capital: Challenges the safety and efficacy of obefazimod. Abivax called the report inaccurate and misleading. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• $FCCN (OTCQB) — White Diamond Research: Alleges Spectral Capital's sales are inflated by two-way dealings with customers. The company calls that overlap normal for its industry. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• DEZ (XETRA) — NINGI Research: Questions how Deutz accounted for its FFG purchase. Deutz called the conclusions unfounded. [X + Email] Firm site: https://ningiresearch.com/
• $GRGD (TSX) — Spruce Point Capital: Argues Groupe Dynamite's margins cannot last. The company defended its model. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• $EMAT (Nasdaq) — Capybara Research: Alleges executives discussed paying a whistleblower. The company denied it. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)

🔁 FOLLOW-UPS & COMPANY RESPONSES
• $BMM (Nasdaq) — Viceroy Research: Posted "The Permit Gets Revoked" on November 27, saying Norwegian authorities revoked the Nussir tunnel and worker-housing permits ahead of the planned November 30 close of the $220M sale. The municipality said the decision does not order work to stop. [X] (https://x.com/viceroyresearch/status/2126319274666885627)
• $BMM (Nasdaq) — Viceroy Research: On November 24, noted a deadline on a motion to halt the Nussir acquisition until January 5, 2027, and asked whether Blue Moon can complete before it is decided. [X] (https://x.com/viceroyresearch/status/2125255613043130790)
• $BLLN (Nasdaq) — Fuzzy Panda Research: Said on November 25 that it sent a letter to auditor PwC urging a deeper audit of gross margins, rising days of sales outstanding and disclosure. [X] (https://x.com/FuzzyPandaShort/status/2125656485225247205)
• $NVDA (Nasdaq) — Muddy Waters Research: A November 27 post on the Nvidia executive relationship after a Wall Street Journal piece. Alice Huang denied relying on personal relationships. [X] (https://x.com/muddywatersre/status/2126343111039402150)
• $DEZ (XETRA) — NINGI Research: Follow-ups on November 27 and 30 say investors' questions remain unanswered and point to probes of a partner's companies. [X] Firm site: https://ningiresearch.com/
• $SIVE — NINGI Research: A November 30 post says Sivers restated its financials for the third time in 12 months. [X] Firm site: https://ningiresearch.com/
• $ZM (Nasdaq) — Spruce Point Capital: Said on November 30 that Zoom's board adopted several of its recommendations, including a dividend and a change in marketing leadership. [X] (https://x.com/sprucepointcap/status/2127434626733920537)
• $NVDA (Nasdaq) — Press reports: The Wall Street Journal reported on the Nvidia sales chief and the ChronoScale CEO. Nvidia reportedly told Dell and Super Micro to halt shipments to several Southeast Asian countries. [Email] (https://thebearcave.substack.com/p/the-bear-cave-354)

⚖️ RULES, BORROW & MARKET STRUCTURE
• Taiwan barred short sales below the prior day's close, with some hedging exceptions, and raised margin requirements. [Email] (https://thebearcave.substack.com/p/the-bear-cave-354)
• TradeZero added locate suppliers, lowered locate prices and changed its account-status locate discounts from November 24. [Web] (https://tradezero.com/en-us/locates)
• $NVDA — Reuters reported an SEC probe touching Nvidia's accounting. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• Car-Mart — America's Car-Mart filed for Chapter 11 on November 24 and agreed to sell substantially all of its assets. [Email] (https://thebearcave.substack.com/p/the-bear-cave-354)
• $CAPR — Capricor fell nearly 80% after the FDA again rejected its Duchenne treatment over data-integrity concerns. The company disputes this and plans to appeal. [Email] (https://thebearcave.substack.com/p/the-bear-cave-354)

👋 NOTABLE EXITS
• $PODD — Insulet's CFO is replaced December 7. The next one is its third in under three years.
• $QMCO — Quantum dismissed its Chief Revenue Officer on November 27, alleging misconduct.
• $NTNX — Nutanix's CEO will leave in the coming months.
• $BMY — Bristol Myers Squibb's CFO steps down March 1. Its research chief is also leaving.
• $LIF — Life360's Executive Chairman retires from the role December 31 and sold about $7.27M of shares.
• $PYPL — PayPal's Chief Risk Officer is leaving. Its CFO and COO steps down February 2.
• $ECVT — Ecovyst terminated its CEO on November 17.
• $ACIW — ACI Worldwide's CEO resigned November 18. The CFO is covering.
• $WGS — GeneDx's CEO leaves when a successor starts, expected by December 15.

💬 WORTH A LOOK (commentary, no new report)
• Jim Chanos on the expected Tesla and SpaceX share-swap merger, and how well retail investors understand the swap mechanics. [X] (https://x.com/RealJimChanos/status/2125624314766791048)
• Spruce Point on SoftBank's involvement with TEM amid talk of circular financing. [X] (https://x.com/sprucepointcap/status/2125619857387647416)

Not investment advice. Sources: X + Rob's research inbox + firm research pages.`;

const NOV_30_RAW = `📉 SHORT SELLING NEWS — Mon Nov 30
IndiGo draws a sell report, and Viceroy says Blue Moon's Norway permits were revoked
Also: NINGI presses Deutz for answers, Taiwan tightens its short-sale rules, and five executive exits.

🆕 NEW SHORT REPORTS
• INDIGO (India) — GMT Research: Published a sell report on InterGlobe Aviation titled "Flying on Illusions" on November 27. [Email] (https://www.gmtresearch.com/en/research/interglobe-aviation-indigo-in-nov-26/)

🔁 FOLLOW-UPS & COMPANY RESPONSES
• $BMM (Nasdaq) — Viceroy Research: Said the Nussir underground tunnel and worker-accommodation permits were revoked by the State Administrator of Troms and Finnmark, and argued against completing the $220M sale of Blue Moon's Norwegian business on the agreed terms. Closing was targeted for November 30. The municipality said the decision does not order work to stop. [X + Email] (https://viceroyresearch.org/publications/blue-moon-metals-the-permit-gets-revoked)
• $DEZ (XETRA) — NINGI Research: Said Deutz has been telling investors at conferences that NINGI's findings are unfounded, and posted questions for the company to answer. [X] Firm site: https://ningiresearch.com/
• $NVDA (with SMCI and APLD) — Muddy Waters Research: The Wall Street Journal examined the marriage of former Nvidia sales chief Jay Puri and Cenly Chen, formerly of Super Micro and now at Applied Digital spinoff ChronoScale, building on Muddy Waters' work. Chen denies using personal relationships for professional gain. [X] (https://x.com/muddywatersre/status/2126343111039402150)

⚖️ RULES, BORROW & MARKET STRUCTURE
• Taiwan tightened its short-sale rules: short sales are barred below the prior day's close, with some hedging exceptions, and margin requirements are higher. [Email]
• $CRMT — America's Car-Mart filed for Chapter 11 on November 24 and agreed to sell substantially all of its assets. [Email]
• $CAPR — Capricor shares fell nearly 80% on November 23 after the FDA again rejected its Duchenne treatment, citing trial-data integrity problems. The company disputes this and plans to appeal. [Email]
• Funds — Situational Awareness' investor letter disclosed that it has paused shorting stocks. [Email]

👋 NOTABLE EXITS
• $QMCO — Quantum terminated its Chief Revenue Officer on November 27, alleging misconduct. The company says it did not involve financial reporting.
• $PODD — Insulet's CFO will be replaced December 7. The incoming CFO is the third in under three years. The company cites no disagreements.
• $NTNX — Nutanix's CEO will leave in the coming months, after its President and Chief Commercial Officer stepped down October 2.
• $BMY — Bristol Myers Squibb's CFO will step down March 1. An internal successor is named.
• $LIF — Life360's Executive Chairman retires from the executive role December 31 and stays on as a director. He sold 180,000 shares on November 24 and 25.

💬 WORTH A LOOK (commentary, no new report)
• The Bear Cave — Issue 354 called it a quiet week with no new activist reports. Its next special investigation is due Thursday, December 3. [Email] (https://thebearcave.substack.com/p/the-bear-cave-354)

Not investment advice. Sources: X + Rob's research inbox + firm research pages.`;

describe("Short Selling News parser", () => {
  it("parses the December 1 catch-up report into exact sections, counts, labels, firms and links", () => {
    const report = parseShortSellingReport(DEC_1_RAW, "2026-12-01T12:20:00Z");

    expect(report.dateKey).toBe("2026-12-01");
    expect(report.dateLabel).toBe("Tuesday, December 1, 2026");
    expect(report.edition).toBe("Catch-up for the week of November 24");
    expect(report.headline).toBe(
      "Nine new short reports in a catch-up week, from Nvidia to IndiGo",
    );
    expect(report.summary).toBe(
      "Plus Viceroy's latest on Blue Moon's Norway permits, Taiwan's new limits on short sales, and nine executive exits.",
    );
    expect(report.notes).toEqual([]);
    expect(report.disclaimer).toBe(REPORT_DISCLAIMER);
    expect(report.disclaimer).not.toContain("Sources:");

    expect(report.sections.map((s) => [s.id, s.title, s.items.length])).toEqual([
      ["new", "New short reports", 9],
      ["followups", "Follow-ups and company responses", 8],
      ["rules", "Rules, borrow and market structure", 5],
      ["exits", "Notable exits", 9],
      ["look", "Worth a look", 2],
    ]);

    const [newSec, followSec, rulesSec, exitsSec, lookSec] = report.sections;
    expect(newSec.items[0]).toEqual({
      label: "INDIGO",
      sub: "NSE, India",
      firm: "GMT Research",
      text: 'A sell report on InterGlobe Aviation titled "Flying on Illusions," posted November 27.',
      links: [
        {
          url: "https://www.gmtresearch.com/en/research/interglobe-aviation-indigo-in-nov-26/",
          site: "GMT Research",
        },
      ],
    });
    expect(newSec.items[6]).toEqual({
      label: "DEZ",
      sub: "XETRA",
      firm: "NINGI Research",
      text: "Questions how Deutz accounted for its FFG purchase. Deutz called the conclusions unfounded.",
      links: [{ url: "https://ningiresearch.com/", site: "NINGI Research" }],
    });
    expect(followSec.items[5]).toEqual({
      label: "SIVE",
      sub: "",
      firm: "NINGI Research",
      text: "A November 30 post says Sivers restated its financials for the third time in 12 months.",
      links: [{ url: "https://ningiresearch.com/", site: "NINGI Research" }],
    });
    expect(rulesSec.items.map((i) => i.label)).toEqual([
      "Taiwan",
      "TradeZero",
      "NVDA",
      "Car-Mart",
      "CAPR",
    ]);
    expect(rulesSec.items[1].links).toEqual([
      { url: "https://tradezero.com/en-us/locates", site: "TradeZero" },
    ]);
    expect(exitsSec.items.map((i) => i.label)).toEqual([
      "PODD",
      "QMCO",
      "NTNX",
      "BMY",
      "LIF",
      "PYPL",
      "ECVT",
      "ACIW",
      "WGS",
    ]);
    expect(lookSec.items[0]).toEqual({
      label: "Jim Chanos",
      sub: "",
      firm: "",
      text: "On the expected Tesla and SpaceX share-swap merger, and how well retail investors understand the swap mechanics.",
      links: [
        {
          url: "https://x.com/RealJimChanos/status/2125624314766791048",
          site: "X",
        },
      ],
    });

    // Source tags and URLs never appear in any item text
    for (const section of report.sections) {
      for (const item of section.items) {
        expect(item.text).not.toMatch(/\[(X|Email|Web|X \+ Email|X \+ Email \+ Web)\]/i);
        expect(item.text).not.toMatch(/https?:\/\//i);
        expect(item.text).not.toMatch(/Firm site:/i);
      }
    }
  });

  it("parses the November 30 daily report accurately", () => {
    const report = parseShortSellingReport(NOV_30_RAW, "2026-11-30T12:20:00Z");

    expect(report.dateKey).toBe("2026-11-30");
    expect(report.dateLabel).toBe("Monday, November 30, 2026");
    expect(report.edition).toBe("Daily report");
    expect(report.headline).toBe(
      "IndiGo draws a sell report, and Viceroy says Blue Moon's Norway permits were revoked",
    );
    expect(report.sections.map((s) => [s.id, s.items.length])).toEqual([
      ["new", 1],
      ["followups", 3],
      ["rules", 4],
      ["exits", 5],
      ["look", 1],
    ]);

    const followSec = report.sections[1];
    expect(followSec.items[0].links).toEqual([
      {
        url: "https://viceroyresearch.org/publications/blue-moon-metals-the-permit-gets-revoked",
        site: "Viceroy Research",
      },
    ]);
    expect(followSec.items[2].label).toBe("NVDA");
    expect(followSec.items[2].sub).toBe("with SMCI and APLD");
    expect(followSec.items[2].firm).toBe("Muddy Waters Research");

    const rulesSec = report.sections[2];
    expect(rulesSec.items[0]).toEqual({
      label: "Taiwan",
      sub: "",
      firm: "",
      text: "Taiwan tightened its short-sale rules: short sales are barred below the prior day's close, with some hedging exceptions, and margin requirements are higher.",
      links: [],
    });

    const lookSec = report.sections[4];
    expect(lookSec.items[0].label).toBe("The Bear Cave");
    expect(lookSec.items[0].links).toEqual([
      { url: "https://thebearcave.substack.com/p/the-bear-cave-354", site: "The Bear Cave" },
    ]);
  });

  it("handles tickers without $, dotted tickers, joined tickers, and NINGI Firm site with multiple links", () => {
    const raw = `📉 SHORT SELLING NEWS — Tue Dec 1
NEW SHORT REPORTS
• INDIGO (NSE) — GMT Research: Sell report on InterGlobe. [X + Email + Web] (https://www.gmtresearch.com/report)
• $DEZ.DE (XETRA) — NINGI Research: Questions accounting. [X] (https://x.com/ningiresearch/status/123)  Firm site: https://ningiresearch.com/
• $NVDA / $SMCI / $APLD (Nasdaq) — Muddy Waters Research: Cross-company links examined. [X] (https://x.com/muddywatersre/status/456) (https://x.com/muddywatersre/status/456)`;

    const report = parseShortSellingReport(raw, "2026-12-01T13:00:00Z");
    const items = report.sections[0].items;

    expect(items[0].label).toBe("INDIGO");
    expect(items[0].sub).toBe("NSE");
    expect(items[0].text).toBe("Sell report on InterGlobe.");

    expect(items[1].label).toBe("DEZ.DE");
    expect(items[1].sub).toBe("XETRA");
    expect(items[1].firm).toBe("NINGI Research");
    expect(items[1].text).toBe("Questions accounting.");
    expect(items[1].links).toEqual([
      { url: "https://x.com/ningiresearch/status/123", site: "X" },
      { url: "https://ningiresearch.com/", site: "NINGI Research" },
    ]);

    expect(items[2].label).toBe("NVDA / SMCI / APLD");
    expect(items[2].sub).toBe("Nasdaq");
    expect(items[2].links).toHaveLength(1); // de-duplicated
  });

  it("builds headline and summary when preamble lines are absent", () => {
    const raw = `📉 SHORT SELLING NEWS — Wed Dec 2
Email digest unavailable today.

🆕 NEW SHORT REPORTS
• $AAA (NYSE) — Firm One: Claim one.
• $BBB (Nasdaq) — Firm Two: Claim two.
• $CCC (NYSE) — Firm Three: Claim three.
• $DDD (Nasdaq) — Firm Four: Claim four.
• $EEE (TSX) — Firm Five: Claim five.

🔁 FOLLOW-UPS & COMPANY RESPONSES
• $FFF — Firm Six: Follow up one.
• $GGG — Firm Seven: Follow up two.
• $HHH — Firm Eight: Follow up three.

⚖️ RULES, BORROW & MARKET STRUCTURE
• Taiwan barred short sales below close.

👋 NOTABLE EXITS
• $III — CFO stepped down.
• $JJJ — CEO resigned.`;

    const report = parseShortSellingReport(raw, "2026-12-02T12:20:00Z");
    expect(report.notes).toEqual(["Email digest unavailable today."]);
    expect(report.headline).toBe("5 new short reports: AAA, BBB, CCC and 2 more");
    expect(report.summary).toBe(
      "Plus 3 follow-ups, 1 rule and market change and 2 executive exits.",
    );
  });

  it("starts every item with a capital and never cuts a sentence apart on a guessed name", () => {
    const raw = `📉 SHORT SELLING NEWS — Tue Dec 1

🆕 NEW SHORT REPORTS
• $BETA (NYSE) — Gotham City Research: says the maker overstates range. [Email] (https://thebearcave.substack.com/p/x)
• INDIGO (NSE) — GMT Research: report titled "Flying on Illusions," posted Nov 27. [Web]

⚖️ RULES, BORROW & MARKET STRUCTURE
• Taiwan barred short sales below the prior day's close.
• Situational Awareness' investor letter disclosed it has paused shorting stocks. [Email]
• Regulators in Korea extended the short-sale ban.
• $CRMT (America's Car-Mart) filed Chapter 11 on Nov 24.

💬 WORTH A LOOK (commentary, no new report)
• Jim Chanos on the expected merger. (https://x.com/RealJimChanos/status/2125624314766791048)
• Edwin Dorsey: a note on audit resignations.

Not investment advice.`;
    const report = parseShortSellingReport(raw, "2026-12-01T12:20:00Z");
    const byId = (id: string) => report.sections.find((s) => s.id === id)!.items;

    expect(byId("new").map((i) => i.text)).toEqual([
      "Says the maker overstates range.",
      'Report titled "Flying on Illusions," posted Nov 27.',
    ]);
    expect(byId("rules").map((i) => [i.label, i.text])).toEqual([
      ["Taiwan", "Taiwan barred short sales below the prior day's close."],
      ["Situational Awareness", "Situational Awareness' investor letter disclosed it has paused shorting stocks."],
      ["Regulators", "Regulators in Korea extended the short-sale ban."],
      ["CRMT", "Filed Chapter 11 on Nov 24."],
    ]);
    expect(byId("look").map((i) => [i.label, i.text])).toEqual([
      ["Jim Chanos", "On the expected merger."],
      ["Edwin Dorsey", "A note on audit resignations."],
    ]);
    expect(report.hasOwnHeadline).toBe(false);
  });

  it("gives the first two reports their own headlines, and only when the post has none", () => {
    const noHeadline = parseShortSellingReport(
      "📉 SHORT SELLING NEWS — Mon Nov 30\n\n🆕 NEW SHORT REPORTS\n• $ACME — Firm: claim.\n\nNot investment advice.",
      "2026-11-30T14:26:00Z",
    );
    expect(noHeadline.headline).toBe("1 new short report: ACME");
    expect(withFirstReportHeadline(noHeadline).headline).toBe(
      "IndiGo draws a sell report, and Viceroy says Blue Moon's Norway permits were revoked",
    );

    const ownHeadline = parseShortSellingReport(
      "📉 SHORT SELLING NEWS — Mon Nov 30\nA headline the writer wrote\nAnd its summary.\n\n🆕 NEW SHORT REPORTS\n• $ACME — Firm: claim.\n\nNot investment advice.",
      "2026-11-30T14:26:00Z",
    );
    expect(ownHeadline.hasOwnHeadline).toBe(true);
    expect(withFirstReportHeadline(ownHeadline).headline).toBe("A headline the writer wrote");

    const laterDay = parseShortSellingReport(
      "📉 SHORT SELLING NEWS — Wed Dec 2\n\n🆕 NEW SHORT REPORTS\n• $ACME — Firm: claim.\n\nNot investment advice.",
      "2026-12-02T12:20:00Z",
    );
    expect(withFirstReportHeadline(laterDay).headline).toBe("1 new short report: ACME");
  });

  it("handles a quiet morning and a follow-ups-only morning", () => {
    const quiet = parseShortSellingReport(
      `📉 SHORT SELLING NEWS — Thu Dec 3\nQuiet morning: no new short reports.\nNot investment advice. Sources: X`,
      "2026-12-03T12:20:00Z",
    );
    expect(quiet.headline).toBe("A quiet morning");
    expect(quiet.summary).toBe("");
    expect(quiet.notes).toEqual(["Quiet morning: no new short reports."]);
    expect(quiet.sections).toEqual([]);

    const followOnly = parseShortSellingReport(
      `📉 SHORT SELLING NEWS — Fri Dec 4\n🔁 FOLLOW-UPS & COMPANY RESPONSES\n• $BMM — Viceroy Research: Update on Norway permits.`,
      "2026-12-04T12:20:00Z",
    );
    expect(followOnly.headline).toBe("1 follow-up: BMM");
    expect(followOnly.summary).toBe("");
  });

  it("keeps unknown headings and unplaceable lines without dropping content", () => {
    const raw = `📉 SHORT SELLING NEWS — Mon Dec 7
Headline line
Summary line
Extra preamble note that should not be lost.

📌 ACTIVIST WATCH
• $XYZ — Activist letter published. (https://example.org/letter)
An unbulleted paragraph explaining context for readers.

Not investment advice. Sources: X + Email`;

    const report = parseShortSellingReport(raw, "2026-12-07T12:20:00Z");
    expect(report.headline).toBe("Headline line");
    expect(report.summary).toBe("Summary line");
    expect(report.notes).toEqual(["Extra preamble note that should not be lost."]);
    expect(report.sections).toHaveLength(1);
    expect(report.sections[0].title).toBe("ACTIVIST WATCH");
    expect(report.sections[0].items).toHaveLength(2);
    expect(report.sections[0].items[0].links).toEqual([
      { url: "https://example.org/letter", site: "example.org" },
    ]);
    expect(report.sections[0].items[1].text).toBe(
      "An unbulleted paragraph explaining context for readers.",
    );
  });

  it("lets the later same-day message win and joins consecutive split messages within 2 minutes", () => {
    const reports = parseShortSellingReports([
      // Earlier same-day run for Nov 30 (should be replaced by later run)
      {
        id: "1",
        author_label: "Short Selling News",
        created_at: "2026-11-30T12:20:00Z",
        body: `📉 SHORT SELLING NEWS — Mon Nov 30\nFirst draft headline\n🆕 NEW SHORT REPORTS\n• $OLD — Draft Firm: Old draft.`,
      },
      // Later same-day re-run for Nov 30 (wins)
      {
        id: "2",
        author_label: "Short Selling News",
        created_at: "2026-11-30T12:45:00Z",
        body: `📉 SHORT SELLING NEWS — Mon Nov 30\nCorrected headline\n🆕 NEW SHORT REPORTS\n• $NEW — Final Firm: Final version.`,
      },
      // Split message across 2 consecutive messages 45 seconds apart for Dec 1
      {
        id: "3",
        author_label: "Short Selling News",
        created_at: "2026-12-01T12:20:00Z",
        body: `📉 SHORT SELLING NEWS — Tue Dec 1\n🆕 NEW SHORT REPORTS\n• $PART1 — Firm A: First half.`,
      },
      {
        id: "4",
        author_label: "Short Selling News",
        created_at: "2026-12-01T12:20:45Z",
        body: `👋 NOTABLE EXITS\n• $PART2 — CFO left in second half.`,
      },
    ]);

    expect(reports.map((r) => r.dateKey)).toEqual(["2026-12-01", "2026-11-30"]);
    expect(reports[0].sections.map((s) => s.id)).toEqual(["new", "exits"]);
    expect(reports[0].sections[0].items[0].label).toBe("PART1");
    expect(reports[0].sections[1].items[0].label).toBe("PART2");
    expect(reports[1].headline).toBe("Corrected headline");
    expect(reports[1].sections[0].items[0].label).toBe("NEW");
  });

  it("keeps only https:// links and maps known sites cleanly", () => {
    const raw = `📉 SHORT SELLING NEWS — Tue Dec 1
🆕 NEW SHORT REPORTS
• $SAFE — Research Firm: Mixed links (http://insecure.example.com/a) (javascript:alert(1)) (https://www.unknown-firm.io/note) (https://x.com/test/status/1)`;

    const report = parseShortSellingReport(raw, "2026-12-01T12:20:00Z");
    expect(report.sections[0].items[0].links).toEqual([
      { url: "https://www.unknown-firm.io/note", site: "unknown-firm.io" },
      { url: "https://x.com/test/status/1", site: "X" },
    ]);
    expect(siteNameForUrl("https://www.gmtresearch.com/x")).toBe("GMT Research");
    expect(siteNameForUrl("https://thebearcave.substack.com/p/1")).toBe("The Bear Cave");
  });

  it("escapes <script> in body text via React rendering and never uses dangerouslySetInnerHTML", () => {
    const raw = `📉 SHORT SELLING NEWS — Tue Dec 1
<script>alert("xss")</script>
🆕 NEW SHORT REPORTS
• $XSS — Firm: Claims <script>window.pwn=1</script> was filed.`;

    const report = parseShortSellingReport(raw, "2026-12-01T12:20:00Z");
    const html = renderToStaticMarkup(createElement(ReportArticle, { report, isLatest: true }));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;script&gt;window.pwn=1&lt;/script&gt;");

    for (const rel of [
      "app/chat/short-selling-news/page.tsx",
      "app/chat/short-selling-news/[date]/page.tsx",
      "app/chat/short-selling-news/ReportArticle.tsx",
    ]) {
      const source = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(source).not.toContain("dangerouslySetInnerHTML");
    }
  });
});

describe("Short Selling News in-room report link helper (#586)", () => {
  const baseReport = {
    room: SHORT_SELLING_NEWS_ROOM,
    author_label: SHORT_SELLING_NEWS_AUTHOR,
    body: "📉 SHORT SELLING NEWS — Tue Dec 1\n\n🆕 NEW SHORT REPORTS\n• $ACME — Firm: Claim.",
    created_at: "2026-12-01T12:20:00Z",
  };

  it("matches reports posted by the Short Selling News bot in short-selling-news and agrees with parser dateKey", () => {
    expect(shortSellingReportPageDateKey(baseReport)).toBe("2026-12-01");
    expect(shortSellingReportPageHref(baseReport)).toBe("/chat/short-selling-news/2026-12-01");
    expect(shortSellingReportPageDateKey(baseReport)).toBe(
      parseShortSellingReport(baseReport.body, baseReport.created_at).dateKey,
    );

    // Leading blank lines or title without emoji still match
    expect(
      shortSellingReportPageDateKey({
        ...baseReport,
        body: "\n\nSHORT SELLING NEWS: Wed Dec 2\n• $XYZ — Note.",
      }),
    ).toBe("2026-12-01");

    // Re-run on the same US Central date resolves to the same page
    const rerun = {
      ...baseReport,
      created_at: "2026-12-01T15:05:00Z",
    };
    expect(shortSellingReportPageHref(rerun)).toBe("/chat/short-selling-news/2026-12-01");
  });

  it("rejects non-report notes and split-message continuations", () => {
    // Bot note that does not start with the title line
    expect(
      shortSellingReportPageDateKey({
        ...baseReport,
        body: "Today's report is running a few minutes late.",
      }),
    ).toBeNull();

    // Continuation half of a split report (does not start with title line)
    expect(
      shortSellingReportPageDateKey({
        ...baseReport,
        body: "👋 NOTABLE EXITS\n• $PART2 — CFO left in second half.",
      }),
    ).toBeNull();

    // Title phrase appearing later in the message (not the first non-empty line)
    expect(
      shortSellingReportPageDateKey({
        ...baseReport,
        body: "Quick note:\n📉 SHORT SELLING NEWS — Tue Dec 1",
      }),
    ).toBeNull();

    expect(isShortSellingReportTitleLine("📉 SHORT SELLING NEWS — Mon Nov 30")).toBe(true);
    expect(isShortSellingReportTitleLine("Heads up from Short Selling News")).toBe(false);
  });

  it("computes US Central dateKey accurately across midnight in both CST and CDT", () => {
    // Winter (CST = UTC-6): 05:59:59Z is 23:59:59 CST on Nov 30; 06:00:00Z is 00:00:00 CST on Dec 1
    expect(
      shortSellingReportPageDateKey({
        ...baseReport,
        created_at: "2026-12-01T05:59:59Z",
      }),
    ).toBe("2026-11-30");
    expect(
      shortSellingReportPageDateKey({
        ...baseReport,
        created_at: "2026-12-01T06:00:00Z",
      }),
    ).toBe("2026-12-01");

    // Summer (CDT = UTC-5): 04:59:59Z is 23:59:59 CDT on Jul 14; 05:00:00Z is 00:00:00 CDT on Jul 15
    expect(
      shortSellingReportPageDateKey({
        ...baseReport,
        created_at: "2026-07-15T04:59:59Z",
      }),
    ).toBe("2026-07-14");
    expect(
      shortSellingReportPageDateKey({
        ...baseReport,
        created_at: "2026-07-15T05:00:00Z",
      }),
    ).toBe("2026-07-15");

    expect(shortSellingReportDateKey("not-a-date")).toBeNull();
  });

  it("returns null for other rooms, other authors, agents, bot_slug, or deleted/removed/pending posts", () => {
    // Other rooms (even when the Short Selling News bot posts there, e.g. shortscout)
    expect(shortSellingReportPageDateKey({ ...baseReport, room: "shortscout" })).toBeNull();
    expect(shortSellingReportPageDateKey({ ...baseReport, room: "ic-chat" })).toBeNull();
    expect(shortSellingReportPageDateKey({ ...baseReport, room: null })).toBeNull();

    // Other authors in short-selling-news (e.g. admin note even if it quotes the title)
    expect(shortSellingReportPageDateKey({ ...baseReport, author_label: "Admin Host" })).toBeNull();
    expect(shortSellingReportPageDateKey({ ...baseReport, author_label: "Longboard Bot" })).toBeNull();
    expect(shortSellingReportPageDateKey({ ...baseReport, author_label: "" })).toBeNull();

    // System bot_slug or user-owned agent
    expect(shortSellingReportPageDateKey({ ...baseReport, bot_slug: "longboard" })).toBeNull();
    expect(shortSellingReportPageDateKey({ ...baseReport, agent: { id: "a1", name: "Helper" } })).toBeNull();

    // Deleted, removed, or pending messages
    expect(
      shortSellingReportPageDateKey({ ...baseReport, deleted_at: "2026-12-01T13:00:00Z" }),
    ).toBeNull();
    expect(shortSellingReportPageDateKey({ ...baseReport, removed: true })).toBeNull();
    expect(shortSellingReportPageDateKey({ ...baseReport, pending: true })).toBeNull();
  });
});

describe("Short Selling News stocks mentioned helper (#586 addendum)", () => {
  it("extracts tickers in first-appearance order, de-duplicated, without $ or exchange prefixes", () => {
    const dec1 = parseShortSellingReport(DEC_1_RAW, "2026-12-01T12:20:00Z");
    expect(extractShortSellingReportTickers(dec1)).toEqual([
      "INDIGO",
      "NVDA",
      "BETA",
      "BLLN",
      "ABVX",
      "FCCN",
      "DEZ",
      "GRGD",
      "EMAT",
      "BMM",
      "SIVE",
      "ZM",
      "CAPR",
      "PODD",
      "QMCO",
      "NTNX",
      "BMY",
      "LIF",
      "PYPL",
      "ECVT",
      "ACIW",
      "WGS",
    ]);
  });

  it("splits joined tickers, reads $TICKER in item text, and handles dotted symbols", () => {
    const raw = `📉 SHORT SELLING NEWS — Wed Dec 2
🆕 NEW SHORT REPORTS
• $AAA / $BBB (NASDAQ) — Firm One: Compares them with $CCC and $BRK.B.
• $DEZ.DE (XETRA) — NINGI Research: Follow-up on $AAA's supplier ($F) and $XYZ.1.
💬 WORTH A LOOK
• Spruce Point on SoftBank's involvement with $TEM amid circular-financing talk, citing $220M and $7.27M figures.`;

    const report = parseShortSellingReport(raw, "2026-12-02T12:20:00Z");
    expect(extractShortSellingReportTickers(report)).toEqual([
      "AAA",
      "BBB",
      "CCC",
      "BRK.B",
      "DEZ.DE",
      "F",
      "XYZ.1",
      "TEM",
    ]);
  });

  it("ignores firm names, ordinary capitalised words, all-caps non-ticker labels, and malformed symbols", () => {
    const raw = `📉 SHORT SELLING NEWS — Thu Dec 3
🔁 FOLLOW-UPS & COMPANY RESPONSES
• NINGI — Posted a general comment with no dollar-sign ticker or exchange.
• SEC — Issued new guidance on short disclosures.
• Muddy Waters — Published a year-end review.
• The Bear Cave — Issue 355 covered macro themes, mentioning $ABCDEFG and $AAA.BBBB.
⚖️ RULES, BORROW & MARKET STRUCTURE
• Taiwan barred short sales below close.
• TradeZero lowered locate prices.
• Car-Mart — America's Car-Mart filed Chapter 11.
• $REAL (NYSE) — Actual ticker mention with $ok.`;

    const report = parseShortSellingReport(raw, "2026-12-03T12:20:00Z");
    expect(extractShortSellingReportTickers(report)).toEqual(["REAL", "OK"]);
  });

  it("returns an empty list on a quiet morning report", () => {
    const quiet = parseShortSellingReport(
      "📉 SHORT SELLING NEWS — Thu Dec 3\nQuiet morning: no new short reports.\nNot investment advice. Sources: X",
      "2026-12-03T12:20:00Z",
    );
    expect(extractShortSellingReportTickers(quiet)).toEqual([]);
  });

  it("renders Stocks mentioned on the server without JS and omits it on a quiet morning", () => {
    const dec1 = parseShortSellingReport(DEC_1_RAW, "2026-12-01T12:20:00Z");
    const htmlWithStocks = renderToStaticMarkup(
      createElement(ReportArticle, { report: dec1, isLatest: true }),
    );
    expect(htmlWithStocks).toContain("Stocks mentioned");
    expect(htmlWithStocks).toContain("INDIGO, NVDA, BETA");
    expect(htmlWithStocks).toContain(">Copy<");

    const quiet = parseShortSellingReport(
      "📉 SHORT SELLING NEWS — Thu Dec 3\nQuiet morning: no new short reports.\nNot investment advice. Sources: X",
      "2026-12-03T12:20:00Z",
    );
    const htmlQuiet = renderToStaticMarkup(
      createElement(ReportArticle, { report: quiet, isLatest: true }),
    );
    expect(htmlQuiet).not.toContain("Stocks mentioned");
    expect(htmlQuiet).not.toContain("data-ssn-stocks");
  });
});
