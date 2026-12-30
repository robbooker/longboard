import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/fonts/gainersFonts", () => ({
  gainersHead: { variable: "font-head" },
  gainersBody: { variable: "font-body" },
}));

import WebinarPage, { generateMetadata } from "@/app/webinar/page";
import WebinarLanding from "@/components/webinar/WebinarLanding";
import type { WebinarConfig } from "@/lib/webinar/secondPaycheck";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";

const BASE_PUBLIC_FIELDS = {
  watchPath: "/webinar/watch",
  registrationOpen: true,
  googleTagId: null,
  metaPixelId: null,
};

const NULL_TIME_CONFIG: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol',
  dateLabel: "Wednesday, December 16",
  startsAtIso: null,
  timeLabel: null,
  durationMinutes: 90,
  ...BASE_PUBLIC_FIELDS,
};

const SET_TIME_CONFIG: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol',
  dateLabel: "Wednesday, December 16",
  startsAtIso: "2026-12-16T17:00:00Z",
  timeLabel: "12:00 PM Eastern",
  durationMinutes: 90,
  ...BASE_PUBLIC_FIELDS,
};

const originalMediaSnapshot = { ...SECOND_PAYCHECK_MEDIA };

afterEach(() => {
  Object.assign(SECOND_PAYCHECK_MEDIA, originalMediaSnapshot);
});

function decodeEntities(html: string): string {
  return html
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

describe("WebinarPage render", () => {
  // The page switches to "Watch now" wording at the premiere; these checks are about the pre-premiere page.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders exactly one h1, all six section headings, the risk disclosure, and wb_hp honeypot", () => {
    const rawHtml = renderToStaticMarkup(createElement(WebinarPage));
    const decoded = decodeEntities(rawHtml);

    const h1Matches = rawHtml.match(/<h1\b[^>]*>/g) ?? [];
    expect(h1Matches).toHaveLength(1);

    const headings = [
      'The "Second Paycheck" Protocol',
      "AI Can’t Fire You From Your Own Brokerage Account.",
      "Here Is the Exact Breakdown You’ll Get:",
      "Who This Is For (And Who Should Skip It)",
      "Hosted by Rob Booker",
      'Don’t Wait for Your Industry to "Restructure."',
    ];
    for (const heading of headings) {
      expect(decoded).toContain(heading);
    }

    expect(decoded).toContain(
      "Standard Risk Disclosure: Trading micro-cap and small-cap stocks involves substantial risk of loss and is not suitable for every investor. Nothing presented in this briefing is personalized financial advice or a guarantee of future results. We’re here to teach process, risk management, and market mechanics—not magic.",
    );

    expect(decoded).toContain("Reserve my seat for Friday →");
    expect(decoded).toContain("Available for a limited time only.");
    expect(decoded).toContain("Save my free seat for Friday →");
    expect(rawHtml).toContain('src="/webinar/rob-booker.jpg"');
    expect(rawHtml).toContain('alt="Rob Booker"');
    expect(rawHtml).toContain('name="wb_hp"');
    expect(rawHtml).not.toContain('name="company"');
    expect(rawHtml).not.toContain(">Company<");
    expect(rawHtml).not.toContain("Add to calendar");
  });

  it("never leaks server-only media or offer URLs into the public landing page HTML", () => {
    SECOND_PAYCHECK_MEDIA.introVideoUrl = "https://secret-cdn.example.test/intro-private.mp4";
    SECOND_PAYCHECK_MEDIA.mainVideoUrl = "https://secret-cdn.example.test/main-private.mp4";
    SECOND_PAYCHECK_MEDIA.mainVideoVerticalUrl = "https://secret-cdn.example.test/main-vertical-private.mp4";
    SECOND_PAYCHECK_MEDIA.offerUrl = "https://secret-offer.example.test/club-deal";
    SECOND_PAYCHECK_MEDIA.offerAtSeconds = 1234;
    SECOND_PAYCHECK_MEDIA.offerAtSecondsVertical = 1111;
    SECOND_PAYCHECK_MEDIA.captions = [
      {
        lang: "en",
        label: "English",
        introUrl: "https://secret-captions.example.test/intro-en.vtt",
        mainUrl: "https://secret-captions.example.test/main-en.vtt",
        mainVerticalUrl: "https://secret-captions.example.test/vertical-en.vtt",
      },
    ];

    const rawHtml = renderToStaticMarkup(createElement(WebinarPage));
    expect(rawHtml).not.toContain("secret-cdn.example.test");
    expect(rawHtml).not.toContain("intro-private.mp4");
    expect(rawHtml).not.toContain("main-private.mp4");
    expect(rawHtml).not.toContain("main-vertical-private.mp4");
    expect(rawHtml).not.toContain("secret-offer.example.test");
    expect(rawHtml).not.toContain("club-deal");
    expect(rawHtml).not.toContain("secret-captions.example.test");
    expect(rawHtml).not.toContain("main-en.vtt");
  });

  it("ensures no client component under components/webinar/ imports server-only watch or media modules", () => {
    const dir = path.resolve(process.cwd(), "components/webinar");
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const source = readFileSync(path.join(dir, file), "utf8");
      const trimmed = source.trimStart();
      if (!trimmed.startsWith('"use client"') && !trimmed.startsWith("'use client'")) continue;
      expect(source, `${file} must not import secondPaycheckMedia`).not.toMatch(
        /secondPaycheckMedia/,
      );
      expect(source, `${file} must not import server lib/webinar/watch`).not.toMatch(
        /lib\/webinar\/watch["']/,
      );
    }
  });

  it("renders Time to be announced when timeLabel is null", () => {
    const html = decodeEntities(
      renderToStaticMarkup(createElement(WebinarLanding, { config: NULL_TIME_CONFIG, now: new Date("2026-12-15T12:00:00Z") })),
    );
    expect(html).toContain("Time to be announced");
    expect(html).not.toContain("12:00 PM Eastern");
  });

  it("renders the configured timeLabel when provided", () => {
    const html = decodeEntities(
      renderToStaticMarkup(createElement(WebinarLanding, { config: SET_TIME_CONFIG, now: new Date("2026-12-15T12:00:00Z") })),
    );
    expect(html).toContain("12:00 PM Eastern");
    expect(html).not.toContain("Time to be announced");
  });

  it("asks search engines to drop the page once the briefing has closed", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2027-01-01T05:00:00Z");
    expect(generateMetadata()).toMatchObject({ title: 'BOOKER · The "Second Paycheck" Protocol', robots: { index: false, follow: true } });
    vi.useRealTimers();
  });

  it("sets public, indexable metadata using bookerTitle", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-12-30T12:00:00Z");
    const metadata = generateMetadata();
    vi.useRealTimers();
    expect(metadata.title).toBe('BOOKER · The "Second Paycheck" Protocol');
    expect(metadata.description).toContain("small-cap momentum");
    expect(metadata.openGraph).toMatchObject({
      title: 'BOOKER · The "Second Paycheck" Protocol',
    });
    expect(metadata.robots).toEqual({ index: true, follow: true });
  });
});
