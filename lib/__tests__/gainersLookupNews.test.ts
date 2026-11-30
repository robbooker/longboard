import { describe, expect, it } from "vitest";
import {
  DT_NEWS_EXPRESSION,
  dtCardItemId,
  dtItemId,
  dtNewsSettled,
  dtNewsTime,
  newsPayload,
  parseDtNews,
  NEWS_MAX_ITEMS,
} from "../../scripts/gainers-lookup/parse.mjs";
import { createNewsSchedule, easternDay, newsDue, NEWS_TRIES } from "../../scripts/gainers-lookup/lookup.mjs";

// #387: small synthetic rows in the shape the News tab snapshot returns (never saved pages):
// meta = the item's header spans (relative time, exact New York time, wire), links = its anchors.
const NOW = Date.parse("2026-11-08T17:00:00Z");
const row = (when: string, wire: string, title: string, href: string, rel = "2 days ago") => ({ meta: [rel, `${when} `, wire], links: [{ href, text: title }] });

describe("DilutionTracker news times", () => {
  it("reads New York time in winter (EST) and summer (EDT)", () => {
    expect(dtNewsTime("11/6/2026, 9:15:00 AM")).toBe("2026-11-06T14:15:00.000Z");
    expect(dtNewsTime("10/1/2026, 4:08:00 PM ")).toBe("2026-10-01T20:08:00.000Z");
    expect(dtNewsTime("11/4/2026, 12:00:00 PM")).toBe("2026-11-04T17:00:00.000Z");
    expect(dtNewsTime("11/4/2026, 12:30:00 AM")).toBe("2026-11-04T05:30:00.000Z");
    expect(dtNewsTime("11/4/2026, 9:30 PM")).toBe("2026-11-05T02:30:00.000Z");
  });
  it("refuses anything else", () => {
    for (const bad of ["2 days ago", "ACCESS Newswire", "13/1/2026, 9:00:00 AM", "11/6/2026, 13:15:00 PM", "", null]) expect(dtNewsTime(bad)).toBeNull();
  });
  it("takes DilutionTracker's id from its dilution.news link only", () => {
    expect(dtItemId("https://dilution.news/bdd806ef20e2f0afc6aa4a9f68db15c9")).toBe("bdd806ef20e2f0afc6aa4a9f68db15c9");
    expect(dtItemId("https://dilution.news/2UndnT")).toBe("2UndnT");
    expect(dtItemId("https://www.globenewswire.com/news-release/1")).toBeNull();
    expect(dtItemId("https://dilution.news/a/b")).toBeNull();
    expect(dtItemId("not a url")).toBeNull();
  });
});

describe("parseDtNews", () => {
  it("keeps each release with its wire, time, headline and link, newest first", () => {
    const items = parseDtNews(
      [
        row("11/5/2026, 10:30:00 AM", "ACCESS Newswire", "Good Intentions Don't Count; Measured Plastic Does", "https://dilution.news/c92d0001", "3 days ago"),
        row("11/6/2026, 9:15:00 AM", "ACCESS Newswire", "Plastic Recycling has a New Passport; SMX is the Stamp", "https://dilution.news/bdd80001"),
        row("10/30/2026, 3:00:00 PM", "GlobeNewswire", "  A   headline\nwith odd spacing ", "https://www.globenewswire.com/x", "9 days ago"),
      ],
      { now: NOW },
    );
    expect(items).toEqual([
      { publishedAt: "2026-11-06T14:15:00.000Z", source: "ACCESS Newswire", title: "Plastic Recycling has a New Passport; SMX is the Stamp", url: "https://dilution.news/bdd80001", dtItemId: "bdd80001" },
      { publishedAt: "2026-11-05T15:30:00.000Z", source: "ACCESS Newswire", title: "Good Intentions Don't Count; Measured Plastic Does", url: "https://dilution.news/c92d0001", dtItemId: "c92d0001" },
      { publishedAt: "2026-10-30T19:00:00.000Z", source: "GlobeNewswire", title: "A headline with odd spacing", url: "https://www.globenewswire.com/x", dtItemId: null },
    ]);
  });
  it("keeps the last 30 days only, each release once, at most 50", () => {
    const old = row("4/29/2024, 9:00:00 AM", "GlobeNewswire", "Two years back", "https://dilution.news/old00001", "2 years ago");
    const dup = row("11/6/2026, 9:15:00 AM", "ACCESS Newswire", "Same", "https://dilution.news/same0001");
    expect(parseDtNews([old, dup, dup], { now: NOW }).map((i) => i.title)).toEqual(["Same"]);
    const many = Array.from({ length: 80 }, (_, i) => row(`11/${1 + (i % 7)}/2026, 9:${String(i % 60).padStart(2, "0")}:00 AM`, "W", `T${i}`, `https://dilution.news/id${String(i).padStart(4, "0")}`));
    expect(parseDtNews(many, { now: NOW })).toHaveLength(NEWS_MAX_ITEMS);
  });
  it("skips rows without a usable link, headline or time, and odd input", () => {
    expect(
      parseDtNews(
        [
          row("11/6/2026, 9:15:00 AM", "W", "Script link", "javascript:alert(1)"),
          row("11/6/2026, 9:15:00 AM", "W", "   ", "https://dilution.news/empt0001"),
          row("yesterday", "W", "No time", "https://dilution.news/noti0001"),
          { meta: "x", links: null },
          null,
        ],
        { now: NOW },
      ),
    ).toEqual([]);
    expect(parseDtNews(null as unknown as [], { now: NOW })).toEqual([]);
  });
  it("finds the time even when the relative time is missing, and leaves an unknown wire empty", () => {
    expect(parseDtNews([{ meta: ["11/6/2026, 9:15:00 AM"], links: [{ href: "https://dilution.news/only0001", text: "Only a time" }] }], { now: NOW })[0]).toMatchObject({ source: "", title: "Only a time" });
  });
  it("counts a read finished once the tab shows releases, or has drawn and waited", () => {
    expect(dtNewsSettled({ active: false, headings: [], rows: [] }, 99_000)).toBe(false);
    expect(dtNewsSettled({ active: true, headings: ["Chart Explorer", "PR Releases"], rows: [{}] }, 0)).toBe(true);
    expect(dtNewsSettled({ active: true, headings: ["Chart Explorer"], rows: [] }, 2_000)).toBe(false);
    expect(dtNewsSettled({ active: true, headings: ["Chart Explorer"], rows: [] }, 9_000)).toBe(true);
    expect(dtNewsSettled({ active: true, headings: [], rows: [] }, 99_000)).toBe(false);
  });
  it("keeps a post under 30 KB by dropping the oldest", () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ publishedAt: "2026-11-06T14:15:00.000Z", source: "W", title: "x".repeat(700), url: `https://dilution.news/id${i}`, dtItemId: `id${i}xx` }));
    const body = newsPayload("SMX", items);
    expect(body.kind).toBe("news");
    expect(JSON.stringify(body).length).toBeLessThanOrEqual(30_000);
    expect(body.items[0]).toEqual(items[0]);
    expect(body.items.length).toBeLessThan(50);
  });
});

describe("once-a-day news schedule", () => {
  const at = (iso: string) => Date.parse(iso);
  it("reads a ticker once per Eastern day and never again that day", () => {
    const schedule = createNewsSchedule();
    const t = at("2026-11-09T14:30:00Z");
    expect(newsDue([{ ticker: "SMX" }, { ticker: "AEHL" }], schedule, t)).toEqual(["SMX", "AEHL"]);
    schedule.succeeded("SMX", t);
    expect(newsDue([{ ticker: "SMX" }, { ticker: "AEHL" }], schedule, t + 60_000)).toEqual(["AEHL"]);
    // Still listed by the chat hours later (say its save didn't show yet): not read again today.
    expect(newsDue([{ ticker: "SMX" }], schedule, at("2026-11-10T04:59:00Z"))).toEqual([]);
  });
  it("tries a failed read again after 5, 10, 20 minutes (#472), then stops for the day", () => {
    const schedule = createNewsSchedule();
    let t = at("2026-11-09T14:30:00Z");
    const tries: number[] = [];
    for (let minute = 0; minute < 120; minute++, t += 60_000)
      if (schedule.ready("SMX", t)) {
        tries.push(minute);
        schedule.failed("SMX", t);
      }
    expect(tries).toEqual([0, 5, 15, 35]);
    expect(tries).toHaveLength(NEWS_TRIES);
    expect(schedule.gaveUp("SMX", t)).toBe(true);
  });
  it("stops retrying once a read works", () => {
    const schedule = createNewsSchedule();
    const t = at("2026-11-09T14:30:00Z");
    schedule.failed("SMX", t);
    expect(schedule.ready("SMX", t + 299_999)).toBe(false);
    expect(schedule.ready("SMX", t + 300_000)).toBe(true);
    schedule.succeeded("SMX", t + 300_000);
    expect(schedule.ready("SMX", t + 3_600_000)).toBe(false);
    expect(schedule.gaveUp("SMX", t + 3_600_000)).toBe(false);
  });
  it("starts fresh on the next Eastern day (midnight New York, not UTC)", () => {
    const schedule = createNewsSchedule();
    const evening = at("2026-11-09T23:30:00Z"); // 6:30 PM New York, still the 9th
    schedule.succeeded("SMX", evening);
    for (let i = 0; i < NEWS_TRIES; i++) schedule.failed("AEHL", evening + i * 3_600_000);
    expect(easternDay(at("2026-11-10T01:00:00Z"))).toBe("2026-11-09");
    expect(schedule.ready("SMX", at("2026-11-10T01:00:00Z"))).toBe(false);
    expect(easternDay(at("2026-11-10T05:01:00Z"))).toBe("2026-11-10");
    expect(newsDue([{ ticker: "SMX" }, { ticker: "AEHL" }], schedule, at("2026-11-10T05:01:00Z"))).toEqual(["SMX", "AEHL"]);
  });
  it("ignores odd entries in the chat's list", () => {
    expect(newsDue([{ ticker: "bad" }, null, { ticker: 5 }, { ticker: "OK" }], createNewsSchedule(), NOW)).toEqual(["OK"]);
    expect(newsDue(null, createNewsSchedule(), NOW)).toEqual([]);
  });
});

// --- #561: minimal DOM harness to run the exact serialized DT_NEWS_EXPRESSION against HTML fixtures
// without launching a browser.
type FakeEl = {
  tag: string;
  attrs: Record<string, string>;
  children: FakeEl[];
  textParts: string[];
  parentElement: FakeEl | null;
  clicks: number;
  readonly className: string;
  readonly href: string;
  readonly textContent: string;
  readonly firstElementChild: FakeEl | null;
  getAttribute: (name: string) => string | null;
  click: () => void;
  querySelector: (selector: string) => FakeEl | null;
  querySelectorAll: (selector: string) => FakeEl[];
};

function matchesSimple(el: FakeEl, sel: string): boolean {
  const s = sel.trim();
  const tagMatch = s.match(/^[a-z0-9]+/i);
  if (tagMatch && el.tag !== tagMatch[0].toLowerCase()) return false;
  const idMatch = s.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && el.attrs.id !== idMatch[1]) return false;
  for (const cm of s.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    const classes = (el.attrs.class ?? "").split(/\s+/).filter(Boolean);
    if (!classes.includes(cm[1])) return false;
  }
  for (const am of s.matchAll(/\[([A-Za-z0-9_-]+)(?:=(?:'([^']*)'|"([^"]*)"|([^\]]*)))?\]/g)) {
    const attr = am[1];
    const want = am[2] ?? am[3] ?? am[4];
    if (!(attr in el.attrs)) return false;
    if (want !== undefined && el.attrs[attr] !== want) return false;
  }
  return true;
}

function parseFixtureHtml(html: string) {
  const makeEl = (tag: string, attrs: Record<string, string>, parent: FakeEl | null): FakeEl => {
    const el: FakeEl = {
      tag,
      attrs,
      children: [],
      textParts: [],
      parentElement: parent,
      clicks: 0,
      get className() {
        return el.attrs.class ?? "";
      },
      get href() {
        return el.attrs.href ?? "";
      },
      get textContent() {
        return el.textParts.join("");
      },
      get firstElementChild() {
        return el.children[0] ?? null;
      },
      getAttribute: (name: string) => (name in el.attrs ? el.attrs[name] : null),
      click: () => {
        el.clicks++;
      },
      querySelector: (selector: string) => el.querySelectorAll(selector)[0] ?? null,
      querySelectorAll: (selector: string) => {
        const parts = selector.split(",").map((p) => p.trim()).filter(Boolean);
        const out: FakeEl[] = [];
        const walk = (node: FakeEl, directOnly: boolean) => {
          for (const child of node.children) {
            if (
              parts.some((p) => {
                const direct = p.startsWith(":scope > ");
                const clean = direct ? p.slice(":scope > ".length) : p;
                return (!direct || directOnly) && matchesSimple(child, clean);
              })
            ) {
              out.push(child);
            }
            if (!parts.every((p) => p.startsWith(":scope > "))) walk(child, false);
          }
        };
        walk(el, true);
        return out;
      },
    };
    return el;
  };

  const root = makeEl("document", {}, null);
  const stack: FakeEl[] = [root];
  const tokenRe = /<(\/?)([a-z0-9]+)([^>]*?)(\/?)>|([^<]+)/gi;
  for (const m of html.matchAll(tokenRe)) {
    const [, close, tagName, rawAttrs, selfClose, text] = m;
    if (text !== undefined) {
      for (const ancestor of stack) ancestor.textParts.push(text);
      continue;
    }
    if (close) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of rawAttrs.matchAll(/([a-z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'))?/gi)) {
      attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? "";
    }
    const parent = stack[stack.length - 1];
    const node = makeEl(tagName.toLowerCase(), attrs, parent === root ? null : parent);
    parent.children.push(node);
    if (!selfClose && !["svg", "br", "hr", "img", "input"].includes(node.tag)) stack.push(node);
  }
  return root;
}

const runSnapshot = (html: string) => {
  const doc = parseFixtureHtml(html);
  const result = new Function("document", `return ${DT_NEWS_EXPRESSION}`)(doc);
  return { doc, result };
};

const NEW_LAYOUT_HTML = `
<div class="dt-tabs-search-result-tab-container dt-rail-hide-scrollbar">
  <button type="button" id="result-tab-dilution" class="dt-popular-search-result-heading-selection-tab cursor-pointer " aria-pressed="false">Dilution</button>
  <button type="button" id="result-tab-news" data-tour="tab-news" class="dt-popular-search-result-heading-selection-tab cursor-pointer dt-popular-active-selection-tab" aria-pressed="true">News</button>
</div>
<div class="dt-pane-wide dt-news-ws">
  <div class="dt-news-filters">
    <button type="button" class="dt-news-filter" aria-pressed="false">All<span class="dt-news-filter__n">18</span></button>
    <button type="button" class="dt-news-filter" aria-pressed="true">PR<span class="dt-news-filter__n">5</span></button>
  </div>
  <div class="dt-news-ws__feed">
    <div class="dt-news-card dt-news-card--compact" role="button" tabindex="0" aria-current="false"><span class="dt-news-card__meta"><span class="dt-news-tag dt-news-tag--periodic">6-K</span><span class="dt-news-card__stamp">Nov 30, 7:00 AM ET</span><span class="dt-news-card__stamp">· 39m ago</span></span><span class="dt-news-card__title">Foreign issuer report</span></div>
    <div class="dt-news-card dt-news-card--compact" role="button" tabindex="0" aria-current="false"><span class="dt-news-card__meta"><span class="dt-news-tag dt-news-tag--pr">PR</span><span class="dt-news-card__stamp">Nov 30, 7:00 AM ET</span><span class="dt-news-card__stamp">· 39m ago</span></span><span class="dt-news-card__title">Announces Positive Top-Line Results from Pivotal Phase 3 Clinical Trial of SGT-610 (Patidegib Gel, 2%) in Gorlin Syndrome</span><span class="dt-news-card__teaser">Primary endpoint met with statistical significance.</span></div>
    <div class="dt-news-card dt-news-card--compact" role="button" tabindex="0" aria-current="false"><span class="dt-news-card__meta"><span class="dt-news-tag dt-news-tag--pr">PR</span><span class="dt-news-card__stamp">Sep 17, 8:30 AM ET</span><span class="dt-news-card__stamp">· 2mo ago</span></span><span class="dt-news-card__title">Announces Last Patient Last Visit in Pivotal Phase 3 Clinical Trial of SGT-610 in Gorlin Syndrome</span></div>
    <span class="dt-news-note">Showing the last 3 months.</span>
  </div>
</div>`;

const OLD_LAYOUT_HTML = `
<div>
  <div class="tab search-result-heading-selection-tab">Dilution</div>
  <div class="tab search-result-heading-selection-tab active-selection-tab">News</div>
</div>
<div>
  <p class="heading-filing-category">PR Releases</p>
  <div class="callout2Wrapper">
    <div><span>2 days ago</span><svg/><span>11/6/2026, 9:15:00 AM </span><svg/><span>ACCESS Newswire</span></div>
    <div class="mt-2 newsTitle"><a href="https://dilution.news/bdd806ef20e2f0afc6aa4a9f68db15c9">Plastic Recycling Passport</a></div>
  </div>
</div>`;

describe("#561 redesigned DilutionTracker News layout", () => {
  const NOV30 = Date.parse("2026-11-30T12:39:00Z"); // Nov 30 2026, 7:39 AM EST

  it("parses year-less Eastern stamps accurately in EST, EDT, and across January year rollover", () => {
    // EST (UTC-5)
    expect(dtNewsTime("Nov 30, 7:00 AM ET", { now: NOV30 })).toBe("2026-11-30T12:00:00.000Z");
    // EDT (UTC-4): Sep 17 is still Daylight Time even when read in November
    expect(dtNewsTime("Sep 17, 8:30 AM ET", { now: NOV30 })).toBe("2026-09-17T12:30:00.000Z");
    expect(dtNewsTime("Jul 15, 4:15 PM ET", { now: Date.parse("2026-07-16T12:00:00Z") })).toBe("2026-07-15T20:15:00.000Z");
    // January rollover: "Dec 30" read on Jan 2, 2027 must resolve to Dec 30, 2026 (not future 2027)
    const JAN2 = Date.parse("2027-01-02T14:00:00Z");
    expect(dtNewsTime("Dec 30, 8:00 AM ET", { now: JAN2 })).toBe("2026-12-30T13:00:00.000Z");
    expect(dtNewsTime("Jan 2, 7:30 AM ET", { now: JAN2 })).toBe("2027-01-02T12:30:00.000Z");
    // Rejects relative stamps and impossible dates
    for (const bad of ["· 39m ago", "· 2mo ago", "Feb 30, 7:00 AM ET", "Apr 31, 9:00 AM ET"]) {
      expect(dtNewsTime(bad, { now: NOV30 })).toBeNull();
    }
  });

  it("finds and clicks only the News tab when inactive in BOTH old and new layouts", () => {
    const newInactive = NEW_LAYOUT_HTML.replace("dt-popular-active-selection-tab", "").replace('aria-pressed="true">News', 'aria-pressed="false">News');
    const r1 = runSnapshot(newInactive);
    expect(r1.result).toMatchObject({ tab: true, active: false, rows: [] });
    expect(r1.doc.querySelector("#result-tab-news")?.clicks).toBe(1);
    // Never clicks cards or filter buttons
    expect(r1.doc.querySelectorAll(".dt-news-card").every((c) => c.clicks === 0)).toBe(true);
    expect(r1.doc.querySelectorAll(".dt-news-filter").every((b) => b.clicks === 0)).toBe(true);

    const oldInactive = OLD_LAYOUT_HTML.replace("active-selection-tab", "");
    const r2 = runSnapshot(oldInactive);
    expect(r2.result).toMatchObject({ tab: true, active: false, rows: [] });
    const oldTab = r2.doc.querySelectorAll(".search-result-heading-selection-tab").find((e) => e.textContent.trim() === "News");
    expect(oldTab?.clicks).toBe(1);
  });

  it("reads new-layout cards (tag, pr, stamps, title, teaser) without clicking anything when active, and parses PR cards only", () => {
    const { doc, result } = runSnapshot(NEW_LAYOUT_HTML);
    expect(doc.querySelector("#result-tab-news")?.clicks).toBe(0);
    expect(doc.querySelectorAll(".dt-news-card").every((c) => c.clicks === 0)).toBe(true);
    expect(doc.querySelectorAll(".dt-news-filter").every((b) => b.clicks === 0)).toBe(true);
    expect(result).toMatchObject({ tab: true, active: true, layout: "new", feed: true });
    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]).toMatchObject({ tag: "6-K", pr: false, title: "Foreign issuer report" });
    expect(result.rows[1]).toMatchObject({
      tag: "PR",
      pr: true,
      stamps: ["Nov 30, 7:00 AM ET", "· 39m ago"],
      teaser: "Primary endpoint met with statistical significance.",
    });

    // Only the Nov 30 PR card survives (6-K filing ignored; Sep 17 PR is > 30 days old).
    const items = parseDtNews(result.rows, { now: NOV30, ticker: "SLGL" });
    expect(items).toEqual([
      {
        publishedAt: "2026-11-30T12:00:00.000Z",
        source: "",
        title: "Announces Positive Top-Line Results from Pivotal Phase 3 Clinical Trial of SGT-610 (Patidegib Gel, 2%) in Gorlin Syndrome",
        url: "",
        dtItemId: dtCardItemId("SLGL", "2026-11-30T12:00:00.000Z", "Announces Positive Top-Line Results from Pivotal Phase 3 Clinical Trial of SGT-610 (Patidegib Gel, 2%) in Gorlin Syndrome"),
      },
    ]);
    expect(items[0].dtItemId).toMatch(/^pr_[0-9a-f]{24}$/);
  });

  it("still reads and parses the old layout identically via DT_NEWS_EXPRESSION", () => {
    const { doc, result } = runSnapshot(OLD_LAYOUT_HTML);
    const oldTab = doc.querySelectorAll(".search-result-heading-selection-tab").find((e) => e.textContent.trim() === "News");
    expect(oldTab?.clicks).toBe(0);
    expect(result).toMatchObject({ tab: true, active: true, layout: "old", feed: false, headings: ["PR Releases"] });
    expect(parseDtNews(result.rows, { now: NOW, ticker: "SMX" })).toEqual([
      {
        publishedAt: "2026-11-06T14:15:00.000Z",
        source: "ACCESS Newswire",
        title: "Plastic Recycling Passport",
        url: "https://dilution.news/bdd806ef20e2f0afc6aa4a9f68db15c9",
        dtItemId: "bdd806ef20e2f0afc6aa4a9f68db15c9",
      },
    ]);
  });

  it("handles zero PR cards and dtNewsSettled for the new layout", () => {
    const filingsOnlyHtml = `
      <button type="button" id="result-tab-news" class="dt-popular-search-result-heading-selection-tab dt-popular-active-selection-tab" aria-pressed="true">News</button>
      <div class="dt-news-ws__feed">
        <div class="dt-news-card"><span class="dt-news-card__meta"><span class="dt-news-tag dt-news-tag--periodic">6-K</span><span class="dt-news-card__stamp">Nov 30, 7:00 AM ET</span></span><span class="dt-news-card__title">Foreign issuer report</span></div>
      </div>`;
    const { result: filingsOnly } = runSnapshot(filingsOnlyHtml);
    expect(parseDtNews(filingsOnly.rows, { now: NOV30, ticker: "SLGL" })).toEqual([]);
    // Zero PR cards: not settled before settleMs, valid 0-release read after settleMs.
    expect(dtNewsSettled(filingsOnly, 2_000)).toBe(false);
    expect(dtNewsSettled(filingsOnly, 8_000)).toBe(true);

    // Empty .dt-news-ws__feed: same settle rule.
    expect(dtNewsSettled({ active: true, layout: "new", feed: true, headings: [], rows: [] }, 2_000)).toBe(false);
    expect(dtNewsSettled({ active: true, layout: "new", feed: true, headings: [], rows: [] }, 8_000)).toBe(true);

    // PR card present: settled immediately.
    const { result: withPr } = runSnapshot(NEW_LAYOUT_HTML);
    expect(dtNewsSettled(withPr, 0)).toBe(true);

    // Feed not drawn yet: never settled.
    expect(dtNewsSettled({ active: true, layout: "old", feed: false, headings: [], rows: [] }, 99_000)).toBe(false);
  });
});
