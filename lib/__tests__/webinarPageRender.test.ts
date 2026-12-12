import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/fonts/gainersFonts", () => ({
  gainersHead: { variable: "font-head" },
  gainersBody: { variable: "font-body" },
}));

import WebinarPage, { metadata } from "@/app/webinar/page";
import WebinarLanding from "@/components/webinar/WebinarLanding";
import type { WebinarConfig } from "@/lib/webinar/secondPaycheck";

const NULL_TIME_CONFIG: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol',
  dateLabel: "Wednesday, December 16",
  startsAtIso: null,
  timeLabel: null,
  durationMinutes: 90,
  joinPath: "/join/webinar?stage=1",
  registrationOpen: true,
  googleTagId: null,
  metaPixelId: null,
};

const SET_TIME_CONFIG: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol',
  dateLabel: "Wednesday, December 16",
  startsAtIso: "2026-12-16T17:00:00Z",
  timeLabel: "12:00 PM Eastern",
  durationMinutes: 90,
  joinPath: "/join/webinar?stage=1",
  registrationOpen: true,
  googleTagId: null,
  metaPixelId: null,
};

function decodeEntities(html: string): string {
  return html
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

describe("WebinarPage render", () => {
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

    expect(decoded).toContain("Reserve my seat for Wednesday →");
    expect(decoded).toContain("Available for a limited time only.");
    expect(decoded).toContain("Save my free seat for Wednesday →");
    expect(rawHtml).toContain('src="/webinar/rob-booker.jpg"');
    expect(rawHtml).toContain('alt="Rob Booker"');
    expect(rawHtml).toContain('name="wb_hp"');
    expect(rawHtml).not.toContain('name="company"');
    expect(rawHtml).not.toContain(">Company<");
    expect(rawHtml).not.toContain("Add to calendar");
  });

  it("renders Time to be announced when timeLabel is null", () => {
    const html = decodeEntities(
      renderToStaticMarkup(createElement(WebinarLanding, { config: NULL_TIME_CONFIG })),
    );
    expect(html).toContain("Time to be announced");
    expect(html).not.toContain("12:00 PM Eastern");
  });

  it("renders the configured timeLabel when provided", () => {
    const html = decodeEntities(
      renderToStaticMarkup(createElement(WebinarLanding, { config: SET_TIME_CONFIG })),
    );
    expect(html).toContain("12:00 PM Eastern");
    expect(html).not.toContain("Time to be announced");
  });

  it("sets public, indexable metadata using bookerTitle", () => {
    expect(metadata.title).toBe('BOOKER · The "Second Paycheck" Protocol');
    expect(metadata.description).toContain("small-cap momentum");
    expect(metadata.openGraph).toMatchObject({
      title: 'BOOKER · The "Second Paycheck" Protocol',
    });
    expect(metadata.robots).toEqual({ index: true, follow: true });
  });
});
