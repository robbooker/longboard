import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: vi.fn() }));
import TvHome from "@/components/tv/TvHome";
import { metadata } from "@/app/tv/page";
import { TV_EPISODES, TV_SERIES, type TvEpisode } from "@/content/tv/financialTomfoolery";
import { tvHeroAction, tvHeroActionLabel, tvSeriesHeroStill, tvSeriesPreviewClips, TV_SERIES_PREVIEW } from "@/lib/tv/hero";
import { clearTvFinished, readTvFinished, saveTvFinished, saveTvPosition } from "@/lib/tv/progress";
import { tvThumbnailUrl } from "@/lib/tv/stream";

// The first three episodes (Season 1 grows: these tests hold whatever comes after them).
const THREE = TV_EPISODES.filter((e) => e.number <= 3);
const [ep1, ep2, ep3] = THREE;
const none = { positions: {}, last: null, finished: [] };
const at = (slug: string, seconds: number) => ({ [slug]: seconds });
// A fourth episode, as the Enron episode will be once it is added.
const ep4: TvEpisode = TV_EPISODES.find((e) => e.slug === "enron") ?? { ...ep3, id: "S01E04", number: 4, slug: "enron", title: "The Company Has No Clothes", streamUid: "dabe0c1e515afdfa03151e2473fc4457", durationSeconds: 900 };

describe("the TV home hero: what the main button does", () => {
  it("a new viewer starts at Episode 1", () => {
    const action = tvHeroAction(TV_EPISODES, none);
    expect([action.kind, action.episode.slug, action.at]).toEqual(["start", ep1.slug, 0]);
    expect(tvHeroActionLabel(action)).toBe("Play Episode 1");
  });

  it("a returning viewer resumes the episode they watched last when it is part-way through", () => {
    const action = tvHeroAction(TV_EPISODES, { positions: at(ep2.slug, 120), last: ep2.slug, finished: [ep1.slug] });
    expect([action.kind, action.episode.slug, action.at]).toEqual(["resume", ep2.slug, 120]);
    expect(tvHeroActionLabel(action)).toBe("Resume Episode 2");
  });

  it("otherwise the first episode, in order, they have not finished", () => {
    // Watched Episode 3 (the newest) to the end first: Episode 1 is next.
    expect(tvHeroAction(TV_EPISODES, { positions: {}, last: ep3.slug, finished: [ep3.slug] }).episode.slug).toBe(ep1.slug);
    const action = tvHeroAction(TV_EPISODES, { positions: {}, last: ep1.slug, finished: [ep1.slug] });
    expect([action.kind, action.episode.slug, action.at]).toEqual(["next", ep2.slug, 0]);
    expect(tvHeroActionLabel(action)).toBe("Play Episode 2");
    // A spot too early to resume (under 15 s) is still a returning viewer, from the start.
    expect(tvHeroAction(TV_EPISODES, { positions: at(ep1.slug, 5), last: ep1.slug, finished: [] }).kind).toBe("next");
  });

  it("an unfinished earlier episode that was left part-way resumes", () => {
    const action = tvHeroAction(TV_EPISODES, { positions: { [ep1.slug]: 200, [ep2.slug]: 3 }, last: ep2.slug, finished: [] });
    expect([action.kind, action.episode.slug, action.at]).toEqual(["resume", ep1.slug, 200]);
  });

  it("finished them all: watch again from Episode 1", () => {
    const action = tvHeroAction(TV_EPISODES, { positions: {}, last: ep3.slug, finished: TV_EPISODES.map((e) => e.slug) });
    expect([action.kind, action.episode.slug, action.at]).toEqual(["again", ep1.slug, 0]);
    expect(tvHeroActionLabel(action)).toBe("Watch again from Episode 1");
  });

  it("works for any number of episodes; a new episode is next for someone who finished the rest", () => {
    const four = [...THREE, ep4];
    const action = tvHeroAction(four, { positions: {}, last: ep3.slug, finished: [ep1.slug, ep2.slug, ep3.slug] });
    expect([action.kind, action.episode.slug]).toEqual(["next", "enron"]);
    expect(tvHeroAction([ep1], none).episode.slug).toBe(ep1.slug);
    // Unknown slugs (an episode taken down) are ignored.
    expect(tvHeroAction(TV_EPISODES, { positions: { gone: 100 }, last: "gone", finished: ["gone"] }).kind).toBe("start");
  });
});

describe("the series preview", () => {
  it("is a montage of 6 s moments from each episode on the site, in order", () => {
    expect(tvSeriesPreviewClips(THREE)).toEqual([
      { streamUid: ep1.streamUid, start: 30, seconds: 6 },
      { streamUid: ep2.streamUid, start: 278, seconds: 6 },
      { streamUid: ep3.streamUid, start: 20, seconds: 6 },
    ]);
    // Episode 4's moment joins once the episode is on the site.
    expect(tvSeriesPreviewClips([...THREE, ep4]).at(-1)).toEqual({ streamUid: ep4.streamUid, start: 1, seconds: 6 });
    expect(tvSeriesPreviewClips()).toHaveLength(TV_EPISODES.some((e) => e.slug === "enron") ? 4 : 3);
  });

  it("can be one trailer video instead", () => {
    const trailer = { streamUid: "0123456789abcdef0123456789abcdef", seconds: 45 };
    expect(tvSeriesPreviewClips(TV_EPISODES, { ...TV_SERIES_PREVIEW, trailer })).toEqual([{ streamUid: trailer.streamUid, start: 0, seconds: 45 }]);
  });

  it("the hero still and the home page's share picture are Episode 1's hero frame", () => {
    const still = tvSeriesHeroStill();
    expect([still.episode.slug, still.time]).toEqual([ep1.slug, ep1.heroTime]);
    expect(metadata.openGraph).toMatchObject({ images: [{ url: tvThumbnailUrl(ep1.streamUid, ep1.heroTime, 1280), width: 1280, height: 720 }] });
  });
});

describe("the hero as the server sends it (a new viewer's, until the browser's progress is read)", () => {
  it("features the series with Play Episode 1 and the sound off", () => {
    const markup = renderToStaticMarkup(createElement(TvHome));
    const hero = markup.slice(markup.indexOf('aria-label="Featured series"'), markup.indexOf("</section>"));
    expect(hero).toMatch(new RegExp(`<h1[^>]*>${TV_SERIES.title}</h1>`));
    expect(hero).toContain(TV_SERIES.tagline);
    expect(hero).toContain("Season 1: Short Selling");
    expect(hero).toMatch(/data-tv-hero-play="true" data-tv-hero-action="start" data-tv-hero-episode="isaac-le-maire"[^>]*>.*Play Episode 1<\/button>/);
    expect(hero).toMatch(/data-tv-hero-next="start"><span>Start with<\/span> Episode 1 · The Man Who Sold Something He Didn’t Have/);
    expect(hero).toMatch(/aria-pressed="false" aria-label="Turn sound on" data-tv-sound="true"/);
    expect(hero).not.toContain(ep3.title);
    expect(hero).not.toContain("—");
  });
});

describe("finished episodes in this browser", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stubStorage = () => {
    const data = new Map<string, string>();
    const localStorage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
    vi.stubGlobal("window", { localStorage });
    return data;
  };

  it("are marked at the end, also read from a saved 0 (how older visits remembered a finish), and cleared for Watch again", () => {
    const data = stubStorage();
    saveTvFinished(ep2.slug);
    saveTvPosition(ep1.slug, 0);
    saveTvPosition(ep3.slug, 100);
    expect(readTvFinished(TV_EPISODES)).toEqual([ep1.slug, ep2.slug]);
    clearTvFinished(TV_EPISODES);
    expect(readTvFinished(TV_EPISODES)).toEqual([]);
    expect(data.get(`rbtv-pos-${ep3.slug}`)).toBe("100");
  });
});
