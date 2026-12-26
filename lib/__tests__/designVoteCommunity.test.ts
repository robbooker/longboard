import { describe, expect, it } from "vitest";
import { buildBallot, type DesignVoteContent } from "../designVote/ballot";
import { cachedFor, CLOSEST_MIN_DECISIONS, COMMUNITY_MIN_FINISHED, communityResults } from "../designVote/community";
import type { SavedPick } from "../designVote/results";

// "How everyone voted". Screen "one" has two designs, so its numbers can be checked by hand.
const content: DesignVoteContent = {
  screens: [{ id: "one", label: "Screen one", width: 800, height: 500 }, { id: "two", label: "Screen two", width: 800, height: 500 }],
  entries: [
    { id: "a1", screen: "one", style: "Alpha", image: "/design-vote/a1.jpg" },
    { id: "b1", screen: "one", style: "Bravo", image: "/design-vote/b1.jpg" },
    { id: "a2", screen: "two", style: "Alpha", image: "/design-vote/a2.jpg" },
    { id: "b2", screen: "two", style: "Bravo", image: "/design-vote/b2.jpg" },
    { id: "c2", screen: "two", style: "Charlie", image: "/design-vote/c2.jpg" },
  ],
};
const styleOf = (id: string) => content.entries.find((entry) => entry.id === id)?.style as string;
function voter(id: string, preference: string[], options: { picks?: number; skip?: boolean } = {}): SavedPick[] {
  const picks: SavedPick[] = [];
  for (let i = 0; i < (options.picks ?? 99); i++) {
    const ballot = buildBallot(content, id, picks);
    const now = ballot.current >= 0 ? ballot.screens[ballot.current] : null;
    if (!now?.bracket.next) break;
    const [left, right] = now.bracket.next;
    picks.push({ screen: now.screen.id, a: left, b: right, winner: options.skip ? null : preference.indexOf(styleOf(left)) <= preference.indexOf(styleOf(right)) ? left : right, voter: id, member: false });
  }
  return picks;
}
const AB = ["Alpha", "Bravo", "Charlie"];
const BA = ["Bravo", "Alpha", "Charlie"];
const crowd = (alpha: number, bravo: number) => [...Array.from({ length: alpha }, (_, i) => voter(`alpha-voter-${i}`, AB)), ...Array.from({ length: bravo }, (_, i) => voter(`bravo-voter-${i}`, BA))].flat();
const ready = (picks: SavedPick[], reveal = true) => {
  const results = communityResults(content, picks, reveal);
  if (!results.ready) throw new Error("expected results");
  return results;
};

describe("design vote: how everyone voted", () => {
  it("needs 20 finished voters, and until then holds nothing but the count", () => {
    expect(COMMUNITY_MIN_FINISHED).toBe(20);
    expect(communityResults(content, [], true)).toEqual({ ready: false, voters: 0, needed: 20 });
    // 19 finished and any number part-way is still not enough.
    const nearly = [...crowd(12, 7), ...Array.from({ length: 30 }, (_, i) => voter(`part-${i}`, AB, { picks: 2 })).flat()];
    const waiting = communityResults(content, nearly, true);
    expect(waiting).toEqual({ ready: false, voters: 49, needed: 20 });
    expect(JSON.stringify(waiting)).not.toMatch(/Alpha|Bravo|a1|b1|design-vote/);
    expect(communityResults(content, [...nearly, ...voter("the-twentieth", AB)], true).ready).toBe(true);
  });

  it("a ballot of nothing but skips is not counted: not as a voter, not towards the 20, not in the totals", () => {
    const skippers = Array.from({ length: 5 }, (_, i) => voter(`skipper-${i}`, [], { skip: true })).flat();
    expect(communityResults(content, [...crowd(10, 9), ...skippers], true)).toEqual({ ready: false, voters: 19, needed: 20 });
    expect(communityResults(content, [...crowd(15, 5), ...skippers], true)).toEqual(communityResults(content, crowd(15, 5), true));
    // One real choice among the skips is a real ballot.
    const mostly = voter("mostly-skipped", [], { skip: true }).map((pick, i) => (i === 0 ? { ...pick, winner: pick.a } : pick));
    expect(ready([...crowd(10, 9), ...mostly])).toMatchObject({ voters: 20, finished: 20 });
  });

  it("share of favourites and how often each design was picked, most favourites first", () => {
    const results = ready(crowd(15, 5));
    expect(results).toMatchObject({ voters: 20, finished: 20 });
    const [one, two] = results.screens;
    expect(one).toEqual({ id: "one", label: "Screen one", designs: [{ id: "a1", image: "/design-vote/a1.jpg", style: "Alpha", finalShare: 0.75, winRate: 0.75 }, { id: "b1", image: "/design-vote/b1.jpg", style: "Bravo", finalShare: 0.25, winRate: 0.25 }] });
    expect(two.designs.map((design) => [design.id, design.finalShare])).toEqual([["a2", 0.75], ["b2", 0.25], ["c2", 0]]);
    expect(two.designs[2].winRate).toBe(0);
    for (const screen of results.screens) expect(screen.designs.reduce((sum, design) => sum + design.finalShare, 0)).toBeCloseTo(1, 10);
    expect(results.mostPopular).toEqual({ style: "Alpha", share: 0.75 });
  });

  it("shares are of voters with a favourite: skippers and voters part-way do not water them down", () => {
    const picks = [...crowd(15, 5), ...voter("skipper", [], { skip: true }), ...voter("part", BA, { picks: 1 })];
    const results = ready(picks);
    expect(results).toMatchObject({ voters: 21, finished: 20 });
    // The voter part-way finished screen one with Bravo: 15 Alpha, 6 Bravo there, 15 and 5 on screen two.
    expect(results.screens[0].designs.map((design) => design.finalShare)).toEqual([15 / 21, 6 / 21]);
    expect(results.screens[1].designs.map((design) => design.finalShare)).toEqual([0.75, 0.25, 0]);
    expect(results.screens[0].designs[0].winRate).toBeCloseTo(15 / 21, 10);
  });

  it("the closest call: the most even pair with at least 10 decisions, larger share first, as whole percents", () => {
    expect(CLOSEST_MIN_DECISIONS).toBe(10);
    const results = ready(crowd(11, 10));
    expect(results.closest).toEqual({ screenLabel: "Screen one", a: { id: "a1", image: "/design-vote/a1.jpg", style: "Alpha" }, b: { id: "b1", image: "/design-vote/b1.jpg", style: "Bravo" }, aPercent: 52, bPercent: 48, decisions: 21 });
    const other = ready(crowd(8, 13)).closest;
    expect([other?.a.id, other?.b.id, other?.aPercent, other?.bPercent]).toEqual(["b1", "a1", 62, 38]);
    expect((other?.aPercent ?? 0) + (other?.bPercent ?? 0)).toBe(100);
  });

  it("with the reveal switch off: the same numbers, no names", () => {
    const results = ready(crowd(15, 5), false);
    expect(JSON.stringify(results)).not.toMatch(/Alpha|Bravo|Charlie|style/);
    expect(results.mostPopular).toBeNull();
    expect(results.screens[0].designs.map((design) => [design.id, design.finalShare])).toEqual([["a1", 0.75], ["b1", 0.25]]);
    expect(Object.keys(results.closest?.a ?? {}).sort()).toEqual(["id", "image"]);
  });

  it("is totals only: nothing in it names a voter, and forged picks are not counted", () => {
    const good = crowd(15, 5);
    const junk: SavedPick[] = [{ voter: "alpha-voter-0", member: true, screen: "one", a: "gone", b: "a1", winner: "gone" }, { voter: "forger", member: false, screen: "two", a: "a1", b: "b2", winner: "a1" }];
    expect(communityResults(content, [...good, ...junk], true)).toEqual(communityResults(content, good, true));
    expect(JSON.stringify(ready(good))).not.toMatch(/voter-\d|member|"voter"/);
  });
});

describe("design vote: the 60-second copy", () => {
  it("keeps one answer for the time given, then reads again", async () => {
    let now = 1_000_000;
    let loads = 0;
    const read = cachedFor(60_000, async () => ++loads, () => now);
    expect([await read(), await read()]).toEqual([1, 1]);
    now += 59_999;
    expect(await read()).toBe(1);
    now += 1;
    expect(await read()).toBe(2);
    expect(loads).toBe(2);
  });

  it("many asks at once share one read", async () => {
    let loads = 0;
    let release: (value: number) => void = () => undefined;
    const read = cachedFor(60_000, () => new Promise<number>((resolve) => ((loads += 1), (release = resolve))), () => 0);
    const asks = [read(), read(), read()];
    release(7);
    expect(await Promise.all(asks)).toEqual([7, 7, 7]);
    expect(loads).toBe(1);
  });

  it("a read that fails is not kept: the next ask tries again", async () => {
    let loads = 0;
    const read = cachedFor(60_000, async () => {
      loads += 1;
      if (loads === 1) throw new Error("down");
      return "fine";
    }, () => 0);
    await expect(read()).rejects.toThrow("down");
    expect(await read()).toBe("fine");
  });
});
