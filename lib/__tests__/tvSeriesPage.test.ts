import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { auth } = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));

import TvSeriesPage, { metadata } from "@/app/tv/series/page";
import TvHome from "@/components/tv/TvHome";
import { TV_EPISODES, TV_SEASON, TV_SERIES, TV_SERIES_PICTURE } from "@/content/tv/financialTomfoolery";
import { tvEpisodeBySlug } from "@/lib/tv/episodes";
import { tvThumbnailUrl } from "@/lib/tv/stream";

const MEMBER = { ok: true, user: { id: "11111111-2222-4333-8444-555555555555", email: "", role: "user" }, access: { longboard: true, shortscout: false, admin: false, boardroom: false, shortscoutMember: false }, serverSession: true };
const html = async () => renderToStaticMarkup(await TvSeriesPage());
// React writes `&#x27;` and `&quot;` into attributes; compare against plain text.
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

beforeEach(() => {
  auth.mockReset();
  delete process.env.TV_AUDIENCE;
});

describe("the Series page (/tv/series, /series on tv.robbooker.com)", () => {
  it("has its own title, description, canonical address and share picture (the series picture)", () => {
    const picture = tvEpisodeBySlug(TV_SERIES_PICTURE.slug)!;
    const still = tvThumbnailUrl(picture.streamUid, TV_SERIES_PICTURE.time, 1280);
    expect(metadata.title).toBe(`${TV_SERIES.title}: Season ${TV_SEASON.number}, ${TV_SEASON.title} | Rob Booker TV`);
    expect(metadata.description).toBe(`${TV_SERIES.tagline} ${TV_SERIES.description}`);
    expect(metadata.alternates).toEqual({ canonical: "/series" });
    expect(metadata.openGraph).toMatchObject({ url: "/series", siteName: "Rob Booker TV", images: [{ url: still, width: 1280, height: 720 }] });
    expect(metadata.twitter).toMatchObject({ card: "summary_large_image", images: [still] });
  });

  it("shows the series, the season and every episode, each linking to its own page", async () => {
    const markup = await html();
    const words = text(markup);
    for (const line of [`A series by ${TV_SERIES.host}`, TV_SERIES.title, TV_SERIES.tagline, `Season ${TV_SEASON.number}: ${TV_SEASON.title}`])
      expect(words).toContain(line);
    for (const e of TV_EPISODES) {
      expect(markup).toContain(`href="/tv/e/${e.slug}" data-tv-series-episode="${e.slug}"`);
      expect(words).toContain(`${e.number}. ${e.title}`);
      expect(words).toContain(`${e.subject} · ${e.setting} · ${e.runtime}`);
    }
    // The series picture heads the page.
    const picture = tvEpisodeBySlug(TV_SERIES_PICTURE.slug)!;
    expect(markup).toContain(`src="${tvThumbnailUrl(picture.streamUid, TV_SERIES_PICTURE.time, 1280).replace(/&/g, "&amp;")}"`);
    // The header: the short logo (named for screen readers) and Series marked as the page you are on.
    expect(markup).toMatch(/aria-label="RBTV, Rob Booker TV home"[^>]*>RB<span>TV<\/span><\/a>/);
    expect(markup).toMatch(/<a href="\/tv\/series" aria-current="page"[^>]*>Series<\/a>/);
    expect(markup).toMatch(/<a href="\/tv">Home<\/a>/);
    expect(markup).not.toContain("<dialog");
    expect(words).not.toContain("—");
    expect(auth).not.toHaveBeenCalled();
  });

  it("members only: the same sign-in gate as the other TV pages", async () => {
    process.env.TV_AUDIENCE = "members";
    auth.mockResolvedValueOnce({ ok: false, status: 401, error: "unauthorized" });
    expect(text(await html())).toContain("Sign in to watch");
    auth.mockResolvedValueOnce({ ...MEMBER, agent: { id: "a" } });
    expect(text(await html())).toContain("For Rob Booker members");
    auth.mockResolvedValueOnce(MEMBER);
    const markup = await html();
    expect(markup).toContain("data-tv-series-episode");
  });
});

describe("the home page's Series buttons are links to that page", () => {
  it("nav Series, hero Series info: plain links; no series box", () => {
    const markup = renderToStaticMarkup(createElement(TvHome));
    expect(markup).toMatch(/<a href="\/tv\/series"[^>]*data-tv-nav-series[^>]*>Series<\/a>/);
    expect(markup).toMatch(/<a class="[^"]*" href="\/tv\/series" data-tv-hero-series[^>]*>(<svg.*?<\/svg> )?Series info<\/a>/);
    expect(markup).toMatch(/<a href="\/tv" aria-current="page">Home<\/a>/);
    expect(markup).toMatch(/aria-label="RBTV, Rob Booker TV home"[^>]*>RB<span>TV<\/span><\/a>/);
    expect(markup).not.toContain("data-tv-series-box");
    // The "About the series" band stays on the home page.
    expect(markup).toContain('aria-label="About the series"');
  });
});
