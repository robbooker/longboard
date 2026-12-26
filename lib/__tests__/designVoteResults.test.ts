import { describe, expect, it } from "vitest";
import { buildBallot, type DesignVoteContent, type VoterPick } from "../designVote/ballot";
import { designVoteResults, votersWhoFinished, type SavedPick } from "../designVote/results";

const content: DesignVoteContent = {
  screens: [{ id: "room", label: "The room", width: 800, height: 500 }, { id: "inbox", label: "The inbox", width: 800, height: 500 }],
  entries: [
    { id: "r1", screen: "room", style: "Alpha", image: "/design-vote/r1.jpg" },
    { id: "r2", screen: "room", style: "Bravo", image: "/design-vote/r2.jpg" },
    { id: "r3", screen: "room", style: "Charlie", image: "/design-vote/r3.jpg" },
    { id: "i1", screen: "inbox", style: "Alpha", image: "/design-vote/i1.jpg" },
    { id: "i2", screen: "inbox", style: "Bravo", image: "/design-vote/i2.jpg" },
    { id: "i3", screen: "inbox", style: "Charlie", image: "/design-vote/i3.jpg" },
  ],
};
const styleOf = (id: string) => content.entries.find((entry) => entry.id === id)?.style as string;

/** A voter who always prefers styles in the given order (first is best); `screens` limits how far they get. */
function voter(id: string, preference: string[], options: { member?: boolean; picks?: number; skipAll?: boolean } = {}): SavedPick[] {
  const picks: VoterPick[] = [];
  for (let i = 0; i < (options.picks ?? 99); i++) {
    const ballot = buildBallot(content, id, picks);
    const now = ballot.current >= 0 ? ballot.screens[ballot.current] : null;
    if (!now?.bracket.next) break;
    const [a, b] = now.bracket.next;
    const winner = options.skipAll ? null : preference.indexOf(styleOf(a)) <= preference.indexOf(styleOf(b)) ? a : b;
    picks.push({ screen: now.screen.id, a, b, winner });
  }
  return picks.map((pick) => ({ ...pick, voter: id, member: options.member ?? false }));
}
const row = (rows: Array<{ style: string; wins: number; shown: number; rate: number | null }>, style: string) => rows.find((item) => item.style === style);

describe("design vote results", () => {
  it("is all zeros with no picks, and still lists every screen and style", () => {
    const { all } = designVoteResults(content, []);
    expect(all).toMatchObject({ voters: 0, finishedAll: 0, picks: 0, skips: 0 });
    expect(all.overall.map((item) => item.style).sort()).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(all.overall.every((item) => item.wins === 0 && item.shown === 0 && item.rate === null)).toBe(true);
    expect(all.screens.map((screen) => [screen.id, screen.mostCommonWinner, screen.finished])).toEqual([["room", [], 0], ["inbox", [], 0]]);
  });

  it("one voter: every shown pair counts once for each style, the pick is one win", () => {
    const { all } = designVoteResults(content, voter("v1", ["Alpha", "Bravo", "Charlie"]));
    expect(all).toMatchObject({ voters: 1, finishedAll: 1, picks: 4, skips: 0 });
    // Two picks a screen: four "shown" a screen, eight in all; two wins a screen.
    expect(all.overall.reduce((sum, item) => sum + item.shown, 0)).toBe(8);
    expect(all.overall.reduce((sum, item) => sum + item.wins, 0)).toBe(4);
    // Alpha is this voter's favourite: it wins every time it is shown.
    const alpha = row(all.overall, "Alpha");
    expect(alpha?.wins).toBe(alpha?.shown);
    expect(alpha?.rate).toBe(1);
    expect(row(all.overall, "Charlie")).toMatchObject({ wins: 0, rate: 0 });
    for (const screen of all.screens) {
      expect(screen.mostCommonWinner).toEqual(["Alpha"]);
      expect(screen.winners).toEqual([{ style: "Alpha", voters: 1 }]);
      expect(screen.finished).toBe(1);
      expect(screen.styles.reduce((sum, item) => sum + item.shown, 0)).toBe(4);
    }
  });

  it("win rate is wins over times shown, and the best rate is listed first", () => {
    const picks = [...voter("v1", ["Alpha", "Bravo", "Charlie"]), ...voter("v2", ["Alpha", "Charlie", "Bravo"]), ...voter("v3", ["Bravo", "Alpha", "Charlie"])];
    const { all } = designVoteResults(content, picks);
    for (const item of all.overall) expect(item.rate).toBeCloseTo(item.wins / item.shown, 10);
    expect(all.overall[0].style).toBe("Alpha");
    expect(all.overall.map((item) => item.rate)).toEqual([...all.overall.map((item) => item.rate)].sort((x, y) => (y ?? 0) - (x ?? 0)));
    expect(all.screens[0].winners).toEqual([{ style: "Alpha", voters: 2 }, { style: "Bravo", voters: 1 }]);
    expect(all.screens[0].mostCommonWinner).toEqual(["Alpha"]);
  });

  it("names both styles when the most common knockout winner is a tie", () => {
    const { all } = designVoteResults(content, [...voter("v1", ["Alpha", "Bravo", "Charlie"]), ...voter("v2", ["Bravo", "Alpha", "Charlie"])]);
    expect(all.screens[0].mostCommonWinner).toEqual(["Alpha", "Bravo"]);
  });

  it("a skip is shown for both and a win for neither; an all-skip voter has no knockout winner", () => {
    const { all } = designVoteResults(content, voter("v1", [], { skipAll: true }));
    expect(all).toMatchObject({ voters: 1, finishedAll: 1, picks: 4, skips: 4 });
    expect(all.overall.reduce((sum, item) => sum + item.wins, 0)).toBe(0);
    expect(all.overall.reduce((sum, item) => sum + item.shown, 0)).toBe(8);
    expect(all.screens[0]).toMatchObject({ mostCommonWinner: [], winners: [], finished: 1 });
  });

  it("counts a voter who stopped part-way, but not as finished", () => {
    const { all } = designVoteResults(content, [...voter("v1", ["Alpha", "Bravo", "Charlie"]), ...voter("v2", ["Bravo", "Alpha", "Charlie"], { picks: 3 })]);
    expect(all).toMatchObject({ voters: 2, finishedAll: 1, picks: 7 });
    expect(all.screens.map((screen) => screen.finished)).toEqual([2, 1]);
  });

  it("splits signed-in members from everyone else, and the two add up to the total", () => {
    const picks = [...voter("m1", ["Alpha", "Bravo", "Charlie"], { member: true }), ...voter("m2", ["Alpha", "Charlie", "Bravo"], { member: true, picks: 1 }), ...voter("o1", ["Charlie", "Bravo", "Alpha"])];
    const { all, members, others } = designVoteResults(content, picks);
    expect([members.voters, others.voters, all.voters]).toEqual([2, 1, 3]);
    expect([members.finishedAll, others.finishedAll]).toEqual([1, 1]);
    expect(members.picks + others.picks).toBe(all.picks);
    for (const style of ["Alpha", "Bravo", "Charlie"]) {
      expect((row(members.overall, style)?.wins ?? 0) + (row(others.overall, style)?.wins ?? 0)).toBe(row(all.overall, style)?.wins);
      expect((row(members.overall, style)?.shown ?? 0) + (row(others.overall, style)?.shown ?? 0)).toBe(row(all.overall, style)?.shown);
    }
    expect(others.screens[0].mostCommonWinner).toEqual(["Charlie"]);
  });

  it("a voter who signed in part-way counts as a member, once", () => {
    const picks = voter("v1", ["Alpha", "Bravo", "Charlie"]).map((pick, i) => ({ ...pick, member: i >= 2 }));
    const { members, others } = designVoteResults(content, picks);
    expect([members.voters, others.voters]).toEqual([1, 0]);
  });

  it("leaves out picks that are not part of a voter's bracket (removed designs, forged rows)", () => {
    const good = voter("v1", ["Alpha", "Bravo", "Charlie"]);
    const junk: SavedPick[] = [{ voter: "v1", member: false, screen: "room", a: "gone", b: "r1", winner: "gone" }, { voter: "v9", member: false, screen: "nowhere", a: "x", b: "y", winner: "x" }];
    expect(designVoteResults(content, [...good, ...junk]).all).toEqual(designVoteResults(content, good).all);
  });

  it("holds nothing that names a voter", () => {
    const text = JSON.stringify(designVoteResults(content, [...voter("voter-id-one", ["Alpha", "Bravo", "Charlie"], { member: true }), ...voter("voter-id-two", ["Bravo", "Alpha", "Charlie"])]));
    expect(text).not.toContain("voter-id");
  });

  it("knows who finished every screen, for the draw", () => {
    const picks = [...voter("v1", ["Alpha", "Bravo", "Charlie"]), ...voter("v2", ["Alpha", "Bravo", "Charlie"], { picks: 3 }), ...voter("v3", [], { skipAll: true })];
    expect([...votersWhoFinished(content, picks)].sort()).toEqual(["v1"]);
    // v3 finished every screen but only ever skipped: a throwaway ballot cannot win.
    expect(buildBallot(content, "v3", picks.filter((pick) => pick.voter === "v3"))).toMatchObject({ done: true, chose: false, complete: false });
  });
});
