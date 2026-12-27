import { describe, expect, it } from "vitest";
import {
  isTvViewerId,
  parseTvReactionBody,
  parseTvViewBody,
  readTvStatsResponse,
  shapeTvStats,
  tvNextReaction,
  tvViewCounts,
  tvViewsLabel,
  TV_VIEW_WINDOW_MS,
} from "@/lib/tv/engagement";
import { isTvEpisodeSlug, TV_EPISODE_SLUGS, tvChapterIndexAt, tvClock, tvEpisodeBySlug, tvNewestEpisode } from "@/lib/tv/episodes";
import { TV_EPISODES } from "@/content/tv/financialTomfoolery";
import { tvChapterStillTime, tvHlsUrl, tvThumbnailUrl } from "@/lib/tv/stream";
import { tvContinueList, tvResumeAt } from "@/lib/tv/progress";

const SLUGS = ["isaac-le-maire", "jacob-little", "jesse-livermore", "enron", "herbalife"];

describe("episode slugs", () => {
  it("are the five from the show's metadata, checked exactly", () => {
    expect(TV_EPISODE_SLUGS).toEqual(SLUGS);
    for (const slug of SLUGS) expect(isTvEpisodeSlug(slug)).toBe(true);
    for (const bad of ["", "Jacob-Little", " jacob-little", "jacob-little/", "jacob", "../chat", null, 3, {}, ["jacob-little"]])
      expect(isTvEpisodeSlug(bad), String(bad)).toBe(false);
    expect(parseTvViewBody({ slug: "jacob-little" })).toEqual({ slug: "jacob-little" });
    expect(parseTvViewBody({ slug: "nope" })).toBeNull();
    expect(parseTvViewBody(null)).toBeNull();
    expect(parseTvViewBody("jacob-little")).toBeNull();
  });

  it("carry the right Stream videos, chapters and the content note", () => {
    expect(TV_EPISODES.map((e) => [e.streamUid, e.durationSeconds, e.posterTime, e.heroTime])).toEqual([
      ["a3a31fd2d742e9a5f1448753eef8c231", 274, 30, 30],
      ["f2c15746a89053935b7f384e3ea50e99", 418, 3, 3],
      // Episode 3's hero is the full-frame Lower Broadway 1902 scene; its cards keep the 640 s frame.
      ["267d879ff8d15abf7520ea57a2bc1839", 800, 704, 20],
      // Episode 4 opens on the Enron towers at night, before the place-and-year label appears.
      ["dabe0c1e515afdfa03151e2473fc4457", 380, 1, 1],
      // Episode 5's milkshake on the diner table.
      ["b355ac6221db5b64ddefbcae1916578b", 458, 91, 91],
    ]);
    expect(TV_EPISODES.map((e) => e.chapters.length)).toEqual([5, 7, 8, 9, 9]);
    for (const e of TV_EPISODES) {
      expect(e.chapters[0].start).toBe(0);
      const starts = e.chapters.map((c) => c.start);
      expect([...starts].sort((a, b) => a - b)).toEqual(starts);
      expect(starts.at(-1)!).toBeLessThan(e.durationSeconds);
    }
    expect(tvEpisodeBySlug("jesse-livermore")?.contentNote).toBe("Brief, non-graphic mention of suicide.");
    expect(tvNewestEpisode().slug).toBe("herbalife");
  });

  it("build Stream addresses and chapter times", () => {
    expect(tvHlsUrl("a3a31fd2d742e9a5f1448753eef8c231")).toBe(
      "https://customer-sviw2kuatq9gzfo3.cloudflarestream.com/a3a31fd2d742e9a5f1448753eef8c231/manifest/video.m3u8",
    );
    expect(tvThumbnailUrl("a3a31fd2d742e9a5f1448753eef8c231", 30.7, 640)).toBe(
      "https://customer-sviw2kuatq9gzfo3.cloudflarestream.com/a3a31fd2d742e9a5f1448753eef8c231/thumbnails/thumbnail.jpg?time=30s&width=640",
    );
    expect(() => tvHlsUrl("../x")).toThrow();
    expect(tvChapterStillTime(0, 274)).toBe(3);
    expect(tvChapterStillTime(273, 274)).toBe(273);
    expect(tvClock(0)).toBe("0:00");
    expect(tvClock(75)).toBe("1:15");
    expect(tvClock(736)).toBe("12:16");
    expect(tvClock(3725)).toBe("1:02:05");
    const ep2 = tvEpisodeBySlug("jacob-little")!;
    expect(tvChapterIndexAt(ep2, 0)).toBe(0);
    expect(tvChapterIndexAt(ep2, 40.9)).toBe(0);
    expect(tvChapterIndexAt(ep2, 41)).toBe(1);
    expect(tvChapterIndexAt(ep2, 417)).toBe(6);
  });
});

describe("view de-dupe rule", () => {
  const now = Date.UTC(2026, 11, 16, 12);
  it("counts the first view and one per 6 hours after", () => {
    expect(tvViewCounts(null, now)).toBe(true);
    expect(tvViewCounts(undefined, now)).toBe(true);
    expect(tvViewCounts(now - 1000, now)).toBe(false);
    expect(tvViewCounts(now - TV_VIEW_WINDOW_MS + 1, now)).toBe(false);
    expect(tvViewCounts(now - TV_VIEW_WINDOW_MS, now)).toBe(true);
    expect(tvViewCounts(new Date(now - 7 * 3600 * 1000), new Date(now))).toBe(true);
    expect(tvViewCounts(Number.NaN, now)).toBe(true);
    expect(TV_VIEW_WINDOW_MS).toBe(6 * 60 * 60 * 1000);
  });
});

describe("reaction toggle", () => {
  it("same thumb clears, the other switches", () => {
    expect(tvNextReaction(0, 1)).toBe(1);
    expect(tvNextReaction(1, 1)).toBe(0);
    expect(tvNextReaction(1, -1)).toBe(-1);
    expect(tvNextReaction(-1, -1)).toBe(0);
    expect(tvNextReaction(-1, 1)).toBe(1);
    expect(tvNextReaction(0, -1)).toBe(-1);
  });
  it("accepts only 1, -1 or 0 for a known episode", () => {
    expect(parseTvReactionBody({ slug: "jacob-little", reaction: 1 })).toEqual({ slug: "jacob-little", reaction: 1 });
    expect(parseTvReactionBody({ slug: "jacob-little", reaction: 0 })).toEqual({ slug: "jacob-little", reaction: 0 });
    for (const reaction of [2, "1", true, null, undefined, 0.5]) expect(parseTvReactionBody({ slug: "jacob-little", reaction })).toBeNull();
    expect(parseTvReactionBody({ slug: "nope", reaction: 1 })).toBeNull();
  });
  it("viewer ids are UUIDs", () => {
    expect(isTvViewerId("36880000-0000-4000-8000-000000000001")).toBe(true);
    for (const bad of ["", "x", "36880000-0000-4000-8000-00000000000", null, 1]) expect(isTvViewerId(bad)).toBe(false);
  });
});

describe("stats shaping", () => {
  it("covers every known episode, drops unknown ones, never shows dislikes", () => {
    const raw = {
      views: { "jacob-little": 12, "isaac-le-maire": "3", "old-episode": 99 },
      likes: { "jacob-little": 2 },
      dislikes: { "jacob-little": 5 },
      mine: { "jacob-little": -1, "isaac-le-maire": 0, "old-episode": 1 },
    };
    expect(shapeTvStats(raw, SLUGS)).toEqual({
      episodes: {
        "isaac-le-maire": { views: 3, likes: 0 },
        "jacob-little": { views: 12, likes: 2 },
        "jesse-livermore": { views: 0, likes: 0 },
        enron: { views: 0, likes: 0 },
        herbalife: { views: 0, likes: 0 },
      },
      mine: { "jacob-little": -1 },
    });
    expect(JSON.stringify(shapeTvStats(raw, SLUGS))).not.toContain("5");
  });
  it("turns junk into zeros, never negative or fractional counts", () => {
    expect(shapeTvStats({ views: { "jacob-little": -4 }, likes: { "jacob-little": 1.5 } }, ["jacob-little"])).toEqual({
      episodes: { "jacob-little": { views: 0, likes: 0 } },
      mine: {},
    });
    expect(shapeTvStats(null, ["jacob-little"]).episodes["jacob-little"]).toEqual({ views: 0, likes: 0 });
    expect(shapeTvStats([], ["jacob-little"]).mine).toEqual({});
  });
  it("the page reads the route's answer, or shows nothing when it is broken", () => {
    const good = { episodes: { "isaac-le-maire": { views: 1234, likes: 2 }, "jacob-little": { views: 0, likes: 0 }, "jesse-livermore": { views: 5, likes: 1 }, enron: { views: 0, likes: 0 }, herbalife: { views: 0, likes: 0 } }, mine: { "jesse-livermore": 1, "jacob-little": 7 } };
    expect(readTvStatsResponse(good, SLUGS)).toEqual({ episodes: good.episodes, mine: { "jesse-livermore": 1 } });
    expect(readTvStatsResponse({ episodes: { "isaac-le-maire": { views: 1, likes: 0 } } }, SLUGS)).toBeNull();
    expect(readTvStatsResponse({ episodes: { ...good.episodes, "jacob-little": { views: -1, likes: 0 } } }, SLUGS)).toBeNull();
    expect(readTvStatsResponse({ error: "tv_unavailable" }, SLUGS)).toBeNull();
    expect(readTvStatsResponse(null, SLUGS)).toBeNull();
  });
  it("formats view counts", () => {
    expect(tvViewsLabel(0)).toBe("0 views");
    expect(tvViewsLabel(1)).toBe("1 view");
    expect(tvViewsLabel(1234)).toBe("1,234 views");
    expect(tvViewsLabel(1234567)).toBe("1,234,567 views");
  });
});

describe("continue watching", () => {
  it("resumes only a real part-way spot", () => {
    expect(tvResumeAt(418, 0)).toBe(0);
    expect(tvResumeAt(418, 14)).toBe(0);
    expect(tvResumeAt(418, 15.9)).toBe(15);
    expect(tvResumeAt(418, 398)).toBe(398);
    expect(tvResumeAt(418, 399)).toBe(0);
    expect(tvResumeAt(418, null)).toBe(0);
    expect(tvResumeAt(418, Number.NaN)).toBe(0);
  });
  it("lists the last episode first, then the others part-way through", () => {
    const list = tvContinueList(TV_EPISODES, { "isaac-le-maire": 100, "jacob-little": 5, "jesse-livermore": 300 }, "jesse-livermore");
    expect(list.map((i) => [i.episode.slug, i.at])).toEqual([["jesse-livermore", 300], ["isaac-le-maire", 100]]);
    expect(tvContinueList(TV_EPISODES, {}, null)).toEqual([]);
  });
});
