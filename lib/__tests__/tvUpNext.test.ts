import { describe, expect, it } from "vitest";
import { TV_EPISODES, type TvEpisode } from "@/content/tv/financialTomfoolery";
import {
  tvNextEpisode,
  tvUpNextAnnouncement,
  tvUpNextCountdown,
  tvUpNextSpokenSeconds,
  tvUpNextStartsAt,
  TV_UP_NEXT_DEFAULT_SECONDS,
} from "@/lib/tv/upNext";

const ordered = [...TV_EPISODES].sort((a, b) => a.number - b.number);
const [ep1, ep2] = ordered;
const last = ordered[ordered.length - 1];
const withCredits = (creditsAtSeconds: number | null | undefined): Pick<TvEpisode, "creditsAtSeconds"> => ({ creditsAtSeconds });

describe("Up next: the next episode in the series", () => {
  it("is the one numbered after it", () => {
    expect(tvNextEpisode(TV_EPISODES, ep1.slug)?.slug).toBe(ep2.slug);
    for (let i = 0; i < ordered.length - 1; i++) expect(tvNextEpisode(TV_EPISODES, ordered[i].slug)?.number).toBe(ordered[i].number + 1);
  });

  it("follows the episode numbers, not the list order", () => {
    expect(tvNextEpisode([...TV_EPISODES].reverse(), ep1.slug)?.slug).toBe(ep2.slug);
  });

  it("is none after the last episode, or for an unknown slug", () => {
    expect(tvNextEpisode(TV_EPISODES, last.slug)).toBeNull();
    expect(tvNextEpisode(TV_EPISODES, "not-a-show")).toBeNull();
  });

  it("Episode 5's card waits for the scene after its credits; the others have no credits time yet", () => {
    expect(TV_EPISODES.map((e) => e.creditsAtSeconds ?? null)).toEqual([null, null, null, null, 451]);
  });
});

describe("Up next: when the card appears", () => {
  it("without a credits time: the last 15 seconds", () => {
    expect(TV_UP_NEXT_DEFAULT_SECONDS).toBe(15);
    expect(tvUpNextStartsAt(withCredits(null), 274)).toBe(259);
    expect(tvUpNextStartsAt(withCredits(undefined), 274)).toBe(259);
    expect(tvUpNextStartsAt(withCredits(null), 10)).toBe(0);
  });

  it("with a credits time: when the credits start", () => {
    expect(tvUpNextStartsAt(withCredits(240), 274)).toBe(240);
  });

  it("ignores a credits time that is not inside the video", () => {
    for (const bad of [0, -5, 274, 300, Number.NaN]) expect(tvUpNextStartsAt(withCredits(bad), 274)).toBe(259);
  });
});

describe("Up next: the countdown", () => {
  it("is not due before the credits", () => {
    expect(tvUpNextCountdown(withCredits(null), 274, 258.9)).toBeNull();
    expect(tvUpNextCountdown(withCredits(240), 274, 239)).toBeNull();
  });

  it("runs from the credits to the end of the video", () => {
    expect(tvUpNextCountdown(withCredits(null), 274, 259)).toEqual({ left: 15, total: 15, shown: 15 });
    expect(tvUpNextCountdown(withCredits(null), 274, 263.4)).toEqual({ left: 274 - 263.4, total: 15, shown: 11 });
    expect(tvUpNextCountdown(withCredits(240), 274, 250)).toEqual({ left: 24, total: 34, shown: 24 });
  });

  it("ends at 0 and never goes below it", () => {
    expect(tvUpNextCountdown(withCredits(null), 274, 274)).toEqual({ left: 0, total: 15, shown: 0 });
    expect(tvUpNextCountdown(withCredits(null), 274, 280)?.left).toBe(0);
  });

  it("needs a real time and length", () => {
    expect(tvUpNextCountdown(withCredits(null), 274, Number.NaN)).toBeNull();
    expect(tvUpNextCountdown(withCredits(null), Number.NaN, 270)).toBeNull();
    expect(tvUpNextCountdown(withCredits(null), 0, 0)).toBeNull();
  });
});

describe("Up next: what a screen reader hears", () => {
  it("the countdown when the card appears, then again at 5 seconds, not every second", () => {
    let spoken: number | null = null;
    const heard: number[] = [];
    for (let shown = 15; shown >= 0; shown--) {
      spoken = tvUpNextSpokenSeconds(spoken, shown);
      if (heard.at(-1) !== spoken) heard.push(spoken);
    }
    expect(heard).toEqual([15, 5]);
  });

  it("a card that appears with 5 seconds or less says so once", () => {
    expect(tvUpNextSpokenSeconds(null, 4)).toBe(4);
    expect(tvUpNextSpokenSeconds(4, 3)).toBe(4);
  });

  it("names the episode and the seconds", () => {
    expect(tvUpNextAnnouncement(ep2, 15)).toBe(`Up next: Episode 2, ${ep2.title}. Next episode starts in 15 seconds.`);
    expect(tvUpNextAnnouncement(ep2, 1)).toMatch(/starts in 1 second\.$/);
    expect(tvUpNextAnnouncement(ep2, 15)).not.toMatch(/—/);
  });
});
