import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: vi.fn() }));
import TvHome from "@/components/tv/TvHome";
import { metadata } from "@/app/tv/page";
import { TV_EPISODES, TV_SERIES, type TvEpisode } from "@/content/tv/financialTomfoolery";
import { tvHeroAction, tvHeroActionLabel, tvSeriesTrailerStill, TV_SERIES_TRAILER } from "@/lib/tv/hero";
import { clearTvFinished, readTvFinished, saveTvFinished, saveTvPosition, tvCountsAsFinished, tvPlaceToSave } from "@/lib/tv/progress";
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

describe("the series trailer behind the title", () => {
  it("is Rob's 30 s trailer; its 3 s frame is the hero still and the home page's share picture", () => {
    expect(TV_SERIES_TRAILER).toEqual({ streamUid: "3ae277936540ac10be4281b3c950742f", seconds: 30, stillTime: 3, loopAt: 26 });
    const still = tvThumbnailUrl(TV_SERIES_TRAILER.streamUid, 3, 1280);
    expect(tvSeriesTrailerStill(1280)).toBe(still);
    expect(metadata.openGraph).toMatchObject({ images: [{ url: still, width: 1280, height: 720 }] });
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
    expect(hero).toMatch(/aria-pressed="false" aria-label="Sound" data-tv-sound="true"/);
    expect(hero).toContain(`src="${tvSeriesTrailerStill(1280).replace(/&/g, "&amp;")}"`);
    expect(hero).toMatch(/<video[^>]*loop=""[^>]*data-tv-preview/);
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

  it("come only from the finished mark (a saved 0 is not proof), and are cleared for Watch again", () => {
    const data = stubStorage();
    saveTvFinished(ep2.slug);
    saveTvPosition(ep1.slug, 0);
    saveTvPosition(ep3.slug, 100);
    expect(readTvFinished(TV_EPISODES)).toEqual([ep2.slug]);
    clearTvFinished(TV_EPISODES);
    expect(readTvFinished(TV_EPISODES)).toEqual([]);
    expect(data.get(`rbtv-pos-${ep3.slug}`)).toBe("100");
  });
});

describe("what counts as finishing an episode", () => {
  it("reaching the end credits after real playing, not a jump to the end", () => {
    // Episode 3 (800 s): a minute of real playing, then into the last 20 s.
    expect(tvCountsAsFinished(800, 780, 60)).toBe(true);
    expect(tvCountsAsFinished(800, 800, 600)).toBe(true);
    // Scrubbed to the end and played a few seconds there.
    expect(tvCountsAsFinished(800, 790, 10)).toBe(false);
    expect(tvCountsAsFinished(800, 800, 0)).toBe(false);
    // Not near the end yet.
    expect(tvCountsAsFinished(800, 700, 700)).toBe(false);
    // A short episode needs a quarter of its length.
    expect(tvCountsAsFinished(200, 190, 50)).toBe(true);
    expect(tvCountsAsFinished(200, 190, 49)).toBe(false);
  });
});

describe("what is saved when the viewer stops", () => {
  it("resuming within the last minute and playing to the end finishes the episode (the resumed spot counts)", () => {
    // Episode 3 (800 s), resumed at 760 s, played 40 s to the end: 760 + 40 watched.
    expect(tvPlaceToSave(800, 800, true, 760 + 40)).toEqual({ save: 0, finished: true });
    // Without the resumed spot it would not count: 40 s of playing alone.
    expect(tvPlaceToSave(800, 800, true, 40)).toEqual({ save: null, finished: false });
  });

  it("a jump to the end keeps the spot they had (nothing is overwritten) and does not finish it", () => {
    expect(tvPlaceToSave(800, 790, false, 10)).toEqual({ save: null, finished: false });
    expect(tvPlaceToSave(800, 800, true, 5)).toEqual({ save: null, finished: false });
  });

  it("part-way saves the spot; under a whole second saves nothing", () => {
    expect(tvPlaceToSave(800, 300.6, false, 300)).toEqual({ save: 300.6, finished: false });
    expect(tvPlaceToSave(800, 0.4, false, 0.4)).toEqual({ save: null, finished: false });
    expect(tvPlaceToSave(800, 0, false, 0)).toEqual({ save: null, finished: false });
    expect(tvPlaceToSave(800, Number.NaN, false, 0)).toEqual({ save: null, finished: false });
  });
});

