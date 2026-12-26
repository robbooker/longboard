import { describe, expect, it } from "vitest";
import { buildBallot, type DesignVoteContent } from "../designVote/ballot";
import { csvCell, designVoteCsv } from "../designVote/csv";
import { designVoteInsights, easternDayAndHour, median, percentile } from "../designVote/insights";
import { designVoteResults, type SavedPick } from "../designVote/results";

// Screen "one" has two designs, so every voter meets the same match-up there (Alpha against Bravo)
// and the numbers can be checked by hand. Screen "two" has three.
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
type Options = { member?: boolean; picks?: number; skip?: boolean; ms?: number | null; device?: SavedPick["device"]; start?: string; gapMs?: number; left?: boolean };

/** A voter who prefers styles in the given order, with what was measured about each pick. */
function voter(id: string, preference: string[], options: Options = {}): SavedPick[] {
  const picks: SavedPick[] = [];
  for (let i = 0; i < (options.picks ?? 99); i++) {
    const ballot = buildBallot(content, id, picks);
    const now = ballot.current >= 0 ? ballot.screens[ballot.current] : null;
    if (!now?.bracket.next) break;
    const [left, right] = now.bracket.next;
    const winner = options.skip ? null : options.left ? left : preference.indexOf(styleOf(left)) <= preference.indexOf(styleOf(right)) ? left : right;
    picks.push({ screen: now.screen.id, a: left, b: right, winner, voter: id, member: options.member ?? false, ms: options.ms === undefined ? null : options.ms, side: winner === null ? null : winner === left ? "left" : "right", device: options.device ?? null, at: options.start ? new Date(Date.parse(options.start) + i * (options.gapMs ?? 10_000)).toISOString() : null });
  }
  return picks;
}
const AB = ["Alpha", "Bravo", "Charlie"];
const BA = ["Bravo", "Alpha", "Charlie"];
const crowd = (alpha: number, bravo: number, options: Options = {}) => [...Array.from({ length: alpha }, (_, i) => voter(`alpha-${i}`, AB, options)), ...Array.from({ length: bravo }, (_, i) => voter(`bravo-${i}`, BA, options))].flat();

describe("design vote insights: the maths", () => {
  it("median and percentile", () => {
    expect([median([]), percentile([], 0.9)]).toEqual([null, null]);
    expect(median([5])).toBe(5);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(3); // 2.5, rounded to a whole millisecond
    const ten = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(ten, 0.9)).toBe(91);
    expect(percentile(ten, 0)).toBe(10);
    expect(percentile(ten, 1)).toBe(100);
    expect(percentile([...ten].reverse(), 0.5)).toBe(55);
  });

  it("a moment's day and hour are Eastern time", () => {
    expect(easternDayAndHour("2026-12-27T03:30:00Z")).toEqual({ day: "2026-12-26", hour: 22 });
    expect(easternDayAndHour("2026-12-27T05:00:00Z")).toEqual({ day: "2026-12-27", hour: 0 });
    expect(easternDayAndHour("2026-07-04T16:15:00Z")).toEqual({ day: "2026-07-04", hour: 12 });
    expect(easternDayAndHour("nonsense")).toBeNull();
  });
});

describe("design vote insights", () => {
  it("is empty but whole with no picks", () => {
    const insights = designVoteInsights(content, []);
    expect(insights.screens).toEqual([{ id: "one", label: "Screen one", timed: 0, medianMs: null, p90Ms: null, hardest: [], easiest: [] }, { id: "two", label: "Screen two", timed: 0, medianMs: null, p90Ms: null, hardest: [], easiest: [] }]);
    expect(insights.sides).toEqual({ left: 0, right: 0, leftShare: null });
    expect(insights.dropOff).toEqual({ started: 0, finishedScreen: [0, 0], entered: 0 });
    expect(insights.headToHead.styles).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(insights.finishing).toEqual({ finishers: 0, medianElapsedMs: null, averageDecidingMs: null });
    expect(insights.agreement.overall).toBeNull();
    expect(insights.consistency).toEqual({ voters: 0, allSame: 0, someSame: 0, trios: [] });
    expect(insights.overTime.hourOfDay.length).toBe(24);
  });

  it("decision time: median and 90th percentile for each screen, from the picks that were timed", () => {
    const picks = Array.from({ length: 12 }, (_, i) => voter(`v${i}`, AB, { ms: (i + 1) * 1000, picks: 1 })).flat();
    const untimed = voter("untimed", AB, { picks: 1 });
    const [one, two] = designVoteInsights(content, [...picks, ...untimed]).screens;
    expect(one).toMatchObject({ timed: 12, medianMs: 6500, p90Ms: 10900 });
    expect(two).toMatchObject({ timed: 0, medianMs: null, p90Ms: null });
  });

  it("hardest choices: a match-up needs 10 decisions, and is listed with its split, time and skip rate", () => {
    const nine = designVoteInsights(content, crowd(5, 4, { ms: 2000 }));
    expect(nine.screens[0].hardest).toEqual([]);
    const picks = [...crowd(7, 5, { ms: 2000 }), ...voter("skip-1", [], { skip: true, ms: 9000 }), ...voter("skip-2", [], { skip: true, ms: 9000 })];
    const [one] = designVoteInsights(content, picks).screens;
    expect(one.hardest).toEqual([{ a: "Alpha", b: "Bravo", aWins: 7, bWins: 5, skips: 2, decisions: 12, gap: 2 / 12, medianMs: 2000, skipRate: 2 / 14 }]);
    expect(one.easiest).toEqual(one.hardest);
  });

  it("sorts match-ups by how close they were: closest first in hardest, most one-sided first in easiest", () => {
    // 30 voters: Alpha against Bravo is close, Charlie loses to everyone.
    const { hardest, easiest } = designVoteInsights(content, crowd(16, 14)).screens[1];
    expect(hardest.length).toBeGreaterThan(0);
    expect(hardest.map((row) => row.gap)).toEqual([...hardest.map((row) => row.gap)].sort((x, y) => x - y));
    expect(easiest.map((row) => row.gap)).toEqual([...easiest.map((row) => row.gap)].sort((x, y) => y - x));
    for (const row of hardest) {
      expect(row.decisions).toBeGreaterThanOrEqual(10);
      expect(row.gap).toBeCloseTo(Math.abs(row.aWins - row.bWins) / row.decisions, 10);
      expect(row.a < row.b).toBe(true);
    }
    const lopsided = easiest.find((row) => row.b === "Charlie");
    expect(lopsided?.bWins).toBe(0);
    expect(lopsided?.gap).toBe(1);
  });

  it("left against right: counts which side each chosen design was on, skips left out", () => {
    const lefties = Array.from({ length: 6 }, (_, i) => voter(`left-${i}`, [], { left: true })).flat();
    expect(designVoteInsights(content, lefties).sides).toEqual({ left: 18, right: 0, leftShare: 1 });
    const mixed = [...crowd(20, 20), ...voter("skipper", [], { skip: true })];
    const { left, right, leftShare } = designVoteInsights(content, mixed).sides;
    expect(left + right).toBe(120);
    expect(leftShare).toBeCloseTo(left / 120, 10);
    // Sides are a coin per voter and pair, so preferences do not line up with a side.
    expect(leftShare).toBeGreaterThan(0.3);
    expect(leftShare).toBeLessThan(0.7);
  });

  it("devices: voters, picks and style results for each class, and 'unknown' only when there are some", () => {
    const picks = [...voter("p1", AB, { device: "phone" }), ...voter("p2", AB, { device: "phone" }), ...voter("d1", BA, { device: "desktop" })];
    const devices = designVoteInsights(content, picks).devices;
    expect(devices.map((row) => [row.device, row.voters, row.picks])).toEqual([["phone", 2, 6], ["tablet", 0, 0], ["desktop", 1, 3]]);
    expect(devices[0].styles[0]).toMatchObject({ style: "Alpha", rate: 1 });
    expect(devices[2].styles[0]).toMatchObject({ style: "Bravo", rate: 1 });
    for (const row of devices) expect(row.styles.reduce((sum, style) => sum + style.shown, 0)).toBe(row.picks * 2);
    expect(designVoteInsights(content, voter("x", AB)).devices.map((row) => [row.device, row.voters])).toContainEqual(["unknown", 1]);
  });

  it("drop-off: started, finished each screen in turn, entered the draw", () => {
    const picks = [...voter("all", AB), ...voter("also-all", BA), ...voter("one-screen", AB, { picks: 2 }), ...voter("one-pick", AB, { picks: 1 }), ...voter("part", AB, { picks: 0 })];
    expect(designVoteInsights(content, picks, 2).dropOff).toEqual({ started: 4, finishedScreen: [4, 2], entered: 2 });
    const junk: SavedPick[] = [{ voter: "forger", member: false, screen: "one", a: "a1", b: "c2", winner: "a1" }];
    expect(designVoteInsights(content, junk).dropOff.started).toBe(0);
  });

  it("style against style: each cell is wins over decisions, the two sides of a pair add up, skips left out", () => {
    const picks = [...crowd(7, 5), ...voter("skipper", [], { skip: true })];
    const { styles, cells } = designVoteInsights(content, picks).headToHead;
    const cell = (row: string, column: string) => cells[styles.indexOf(row)][styles.indexOf(column)];
    for (const style of styles) expect(cell(style, style)).toBeNull();
    for (const row of styles)
      for (const column of styles.filter((style) => style !== row)) {
        const [here, there] = [cell(row, column), cell(column, row)];
        expect(here?.decisions).toBe(there?.decisions);
        expect((here?.wins ?? 0) + (there?.wins ?? 0)).toBe(here?.decisions);
        // Counted by hand from the picks.
        const met = picks.filter((pick) => pick.winner && [styleOf(pick.a), styleOf(pick.b)].sort().join() === [row, column].sort().join());
        expect(here?.decisions).toBe(met.length);
        expect(here?.wins).toBe(met.filter((pick) => styleOf(pick.winner as string) === row).length);
        if (here?.decisions) expect(here.rate).toBeCloseTo(here.wins / here.decisions, 10);
      }
    expect(cell("Charlie", "Alpha")?.wins).toBe(0);
    expect(cell("Alpha", "Bravo")?.wins).toBeGreaterThan(cell("Bravo", "Alpha")?.wins ?? 0);
  });

  it("votes over time: by day, by hour and by time of day, in Eastern time", () => {
    const picks = [...voter("late", AB, { start: "2026-12-27T03:59:40Z" }), ...voter("morning", AB, { start: "2026-12-27T14:00:00Z" }), ...voter("no-time", AB)];
    const { byDay, byHour, hourOfDay } = designVoteInsights(content, picks).overTime;
    // The late voter's three picks are at 22:59:40, 22:59:50 and 23:00:00 on the 26th.
    expect(byDay).toEqual([{ day: "2026-12-26", picks: 3, voters: 1 }, { day: "2026-12-27", picks: 3, voters: 1 }]);
    expect(byHour).toEqual([{ hour: "2026-12-26 22:00", picks: 2 }, { hour: "2026-12-26 23:00", picks: 1 }, { hour: "2026-12-27 09:00", picks: 3 }]);
    expect([hourOfDay[22], hourOfDay[23], hourOfDay[9], hourOfDay.reduce((sum, count) => sum + count, 0)]).toEqual([2, 1, 3, 6]);
  });

  it("finishing: the median time from first pick to last, and the average time spent choosing", () => {
    const picks = [...voter("quick", AB, { start: "2026-12-27T14:00:00Z", gapMs: 5_000, ms: 1000 }), ...voter("slow", AB, { start: "2026-12-27T14:00:00Z", gapMs: 60_000, ms: 3000 }), ...voter("middle", AB, { start: "2026-12-27T15:00:00Z", gapMs: 20_000, ms: 2000 }), ...voter("left-early", AB, { start: "2026-12-27T15:00:00Z", picks: 2, ms: 500 }), ...voter("untimed", AB)];
    expect(designVoteInsights(content, picks).finishing).toEqual({ finishers: 4, medianElapsedMs: 40_000, averageDecidingMs: 6000 });
  });

  it("members and everyone else: the share of favourites the two groups have in common", () => {
    const members = [...Array.from({ length: 3 }, (_, i) => voter(`member-a-${i}`, AB, { member: true })), ...voter("member-b", BA, { member: true })].flat();
    const same = [...members, ...crowd(6, 2)];
    const alike = designVoteInsights(content, same).agreement;
    expect(alike.overall).toBeCloseTo(1, 10);
    expect(alike.screens[0]).toMatchObject({ overlap: 1, membersTop: ["Alpha"], othersTop: ["Alpha"], sameTop: true });
    const opposite = [...voter("m1", AB, { member: true }), ...voter("o1", BA)];
    expect(designVoteInsights(content, opposite).agreement).toMatchObject({ overall: 0, screens: [{ overlap: 0, membersTop: ["Alpha"], othersTop: ["Bravo"], sameTop: false }, { overlap: 0, sameTop: false }] });
    // Members split evenly, others all Alpha: half in common.
    const half = [...voter("m1", AB, { member: true }), ...voter("m2", BA, { member: true }), ...voter("o1", AB), ...voter("o2", AB)];
    expect(designVoteInsights(content, half).agreement.screens[0]).toMatchObject({ overlap: 0.5, membersTop: ["Alpha", "Bravo"], othersTop: ["Alpha"], sameTop: true });
    // With only one group there is nothing to compare.
    expect(designVoteInsights(content, voter("o1", AB)).agreement).toMatchObject({ overall: null, screens: [{ overlap: null, sameTop: null }, { overlap: null, sameTop: null }] });
  });

  it("favourites across screens: how many voters chose one style throughout, and the most common sets", () => {
    const mixed = (id: string): SavedPick[] => {
      // Alpha on screen one, Bravo on screen two.
      const first = voter(id, AB, { picks: 1 });
      const rest: SavedPick[] = [...first];
      for (;;) {
        const now = buildBallot(content, id, rest).screens[1].bracket.next;
        if (!now) break;
        const [left, right] = now;
        rest.push({ screen: "two", a: left, b: right, winner: BA.indexOf(styleOf(left)) <= BA.indexOf(styleOf(right)) ? left : right, voter: id, member: false });
      }
      return rest;
    };
    const picks = [...crowd(3, 2), ...mixed("mix-1"), ...voter("skipper", [], { skip: true }), ...voter("unfinished", AB, { picks: 2 })];
    const { voters, allSame, someSame, trios } = designVoteInsights(content, picks).consistency;
    expect([voters, allSame, someSame]).toEqual([6, 5, 5]);
    expect(trios).toEqual([{ styles: ["Alpha", "Alpha"], voters: 3 }, { styles: ["Bravo", "Bravo"], voters: 2 }, { styles: ["Alpha", "Bravo"], voters: 1 }]);
  });

  it("counts only picks that belong to a voter's bracket, and names no voter", () => {
    const good = crowd(6, 6, { ms: 1500, device: "desktop", start: "2026-12-27T14:00:00Z" });
    const junk: SavedPick[] = [{ voter: "alpha-0", member: false, screen: "one", a: "gone", b: "a1", winner: "gone", ms: 5, side: "left", device: "phone", at: "2026-12-27T14:00:00Z" }, { voter: "forger", member: true, screen: "two", a: "a1", b: "b2", winner: "a1", ms: 5, side: "left", device: "phone", at: "2026-12-27T14:00:00Z" }];
    expect(designVoteInsights(content, [...good, ...junk])).toEqual(designVoteInsights(content, good));
    const text = JSON.stringify(designVoteInsights(content, good));
    expect(text).not.toMatch(/alpha-\d|bravo-\d|voter_id|voterId|"voter"/);
  });
});

describe("design vote CSV export", () => {
  it("quotes what needs quoting and never lets a cell start a spreadsheet formula", () => {
    expect([csvCell("plain"), csvCell(12), csvCell(0.5), csvCell(null)]).toEqual(["plain", "12", "0.5", ""]);
    expect(csvCell('a "quoted", cell')).toBe('"a ""quoted"", cell"');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
    expect([csvCell("=SUM(A1)"), csvCell("+1"), csvCell("-1"), csvCell("@x")]).toEqual(["'=SUM(A1)", "'+1", "'-1", "'@x"]);
    // A number is a number, negative or not.
    expect(csvCell(-3)).toBe("-3");
  });

  it("is the page's totals as tables, with nothing about any one voter", () => {
    const picks = [...crowd(7, 5, { ms: 2000, device: "phone", start: "2026-12-27T14:00:00Z", member: true }), ...voter("someone-else", BA, { device: "desktop" })];
    const csv = designVoteCsv(designVoteResults(content, picks), designVoteInsights(content, picks, 4));
    const lines = csv.split("\n");
    expect(lines).toContain("Everyone,13,13,39,0");
    expect(lines).toContain("Signed-in members,12,12,36,0");
    expect(lines).toContain("Everyone else,1,1,3,0");
    expect(lines).toContain("Screen one,12,2000,2000");
    expect(lines).toContain("Screen one,Alpha,Bravo,7,6,13,0,0,2000");
    expect(lines).toContain("Started,13");
    expect(lines).toContain("Finished screen 1,13");
    expect(lines).toContain("Entered the draw,4");
    expect(lines).toContain("Style,Alpha,Bravo,Charlie");
    expect(lines).toContain("2026-12-27,36,12");
    expect(lines).toContain("Alpha / Alpha,7");
    expect(csv).not.toMatch(/alpha-\d|bravo-\d|someone-else|@/);
    for (const entry of content.entries) expect(csv).not.toContain(entry.id);
  });
});
