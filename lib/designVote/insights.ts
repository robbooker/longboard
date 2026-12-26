import { buildBallot, votableScreens, type Ballot, type DesignVoteContent } from "./ballot";
import { groupByVoter, type SavedPick, type StyleRow } from "./results";

// The deeper numbers on the admin results page: how long choices took, which match-ups were hard,
// left against right, devices, drop-off, style against style, votes over time, and how voters'
// favourites hang together. Pure: no database, no network. Counts and rates only: nothing here
// names or identifies a voter.
//
// Like the main results, every voter's picks are replayed through their bracket and only the picks
// that belong to it are counted.

export const MATCHUP_MIN_DECISIONS = 10;
const DEVICES = ["phone", "tablet", "desktop", "unknown"] as const;
export type DeviceName = (typeof DEVICES)[number];

export type Matchup = {
  /** The two styles, in name order. */
  a: string;
  b: string;
  aWins: number;
  bWins: number;
  skips: number;
  /** Picks with a winner. */
  decisions: number;
  /** 0 is a dead heat, 1 is one-sided. */
  gap: number;
  medianMs: number | null;
  skipRate: number;
};
export type ScreenInsight = { id: string; label: string; timed: number; medianMs: number | null; p90Ms: number | null; hardest: Matchup[]; easiest: Matchup[] };
export type HeadToHeadCell = { wins: number; decisions: number; rate: number | null };
export type Insights = {
  screens: ScreenInsight[];
  /** Picks won by the design shown on the left and on the right. An even split means no side bias. */
  sides: { left: number; right: number; leftShare: number | null };
  devices: Array<{ device: DeviceName; voters: number; picks: number; styles: StyleRow[] }>;
  /** Voters who started, who finished screen 1, 2, 3..., and who entered the draw. */
  dropOff: { started: number; finishedScreen: number[]; entered: number };
  /** cells[row][column]: how often the row's style beat the column's. Null on the diagonal. */
  headToHead: { styles: string[]; cells: Array<Array<HeadToHeadCell | null>> };
  overTime: { byDay: Array<{ day: string; picks: number; voters: number }>; byHour: Array<{ hour: string; picks: number }>; hourOfDay: number[] };
  finishing: { finishers: number; medianElapsedMs: number | null; averageDecidingMs: number | null };
  /** How alike signed-in members and everyone else are: 1 is identical favourites, 0 is nothing in common. */
  agreement: { overall: number | null; screens: Array<{ id: string; label: string; overlap: number | null; membersTop: string[]; othersTop: string[]; sameTop: boolean | null }> };
  consistency: { voters: number; allSame: number; someSame: number; trios: Array<{ styles: string[]; voters: number }> };
};

/** The value a share `p` (0 to 1) of the list is at or below. Null for an empty list. */
export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const index = (sorted.length - 1) * Math.min(1, Math.max(0, p));
  const low = Math.floor(index);
  const high = Math.ceil(index);
  return Math.round(sorted[low] + (sorted[high] - sorted[low]) * (index - low));
}
export const median = (values: readonly number[]) => percentile(values, 0.5);

const TIME_ZONE = "America/New_York";
/** "2026-12-26" and the hour (0 to 23) of a moment, in Eastern time. */
export function easternDayAndHour(at: string): { day: string; hour: number } | null {
  const time = Date.parse(at);
  if (Number.isNaN(time)) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(time)).map((part) => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24 };
}

const top = (counts: Map<string, number>): string[] => {
  const best = Math.max(0, ...counts.values());
  return best ? [...counts].filter(([, count]) => count === best).map(([style]) => style).sort() : [];
};

type Replayed = { voter: string; member: boolean; ballot: Ballot };

export function designVoteInsights(content: DesignVoteContent, picks: readonly SavedPick[], entered = 0): Insights {
  const screens = votableScreens(content);
  const styleOf = new Map(content.entries.map((entry) => [entry.id, entry.style]));
  const allStyles = [...new Set(screens.flatMap((item) => item.entries.map((entry) => entry.style)))].sort();
  const replayed: Replayed[] = [];
  for (const [voter, saved] of groupByVoter(picks)) {
    const ballot = buildBallot(content, voter, saved);
    if (ballot.screens.some((item) => item.bracket.steps.length)) replayed.push({ voter, member: saved.some((pick) => pick.member), ballot });
  }

  const perScreen = screens.map(() => ({ times: [] as number[], matchups: new Map<string, { a: string; b: string; aWins: number; bWins: number; skips: number; times: number[] }>() }));
  const sides = { left: 0, right: 0 };
  const perDevice = new Map<DeviceName, { voters: Set<string>; picks: number; tally: Map<string, { wins: number; shown: number }> }>(DEVICES.map((device) => [device, { voters: new Set(), picks: 0, tally: new Map() }]));
  const duel = new Map<string, { wins: number; decisions: number }>();
  const days = new Map<string, { picks: number; voters: Set<string> }>();
  const hours = new Map<string, number>();
  const hourOfDay = Array.from({ length: 24 }, () => 0);
  const finishedScreen = screens.map(() => 0);
  const elapsed: number[] = [];
  const deciding: number[] = [];
  const champions = screens.map(() => ({ members: new Map<string, number>(), others: new Map<string, number>() }));
  const trios = new Map<string, { styles: string[]; voters: number }>();
  const consistency = { voters: 0, allSame: 0, someSame: 0 };

  for (const { voter, member, ballot } of replayed) {
    const stamps: number[] = [];
    let decided = 0;
    let timedAll = true;
    ballot.screens.forEach((item, index) => {
      const here = perScreen[index];
      if (item.bracket.finished) finishedScreen[index] += 1;
      for (const step of item.bracket.steps) {
        const saved = step.pick as SavedPick;
        const [styleA, styleB] = [styleOf.get(step.a) as string, styleOf.get(step.b) as string];
        const [first, second] = styleA < styleB ? [styleA, styleB] : [styleB, styleA];
        const key = `${first}|${second}`;
        const matchup = here.matchups.get(key) ?? { a: first, b: second, aWins: 0, bWins: 0, skips: 0, times: [] };
        const winnerStyle = step.winner ? (styleOf.get(step.winner) as string) : null;
        if (winnerStyle === null) matchup.skips += 1;
        else if (winnerStyle === first) matchup.aWins += 1;
        else matchup.bWins += 1;
        if (typeof saved.ms === "number") {
          here.times.push(saved.ms);
          matchup.times.push(saved.ms);
          decided += saved.ms;
        } else timedAll = false;
        here.matchups.set(key, matchup);
        if (winnerStyle !== null) {
          if (saved.side === "left") sides.left += 1;
          if (saved.side === "right") sides.right += 1;
          const loserStyle = winnerStyle === styleA ? styleB : styleA;
          for (const [row, column, won] of [[winnerStyle, loserStyle, 1], [loserStyle, winnerStyle, 0]] as Array<[string, string, number]>) {
            const cell = duel.get(`${row}|${column}`) ?? { wins: 0, decisions: 0 };
            cell.wins += won;
            cell.decisions += 1;
            duel.set(`${row}|${column}`, cell);
          }
        }
        const device = perDevice.get(saved.device ?? "unknown") as NonNullable<ReturnType<typeof perDevice.get>>;
        device.voters.add(voter);
        device.picks += 1;
        for (const [style, id] of [[styleA, step.a], [styleB, step.b]]) {
          const row = device.tally.get(style) ?? { wins: 0, shown: 0 };
          row.shown += 1;
          if (step.winner === id) row.wins += 1;
          device.tally.set(style, row);
        }
        const when = saved.at ? easternDayAndHour(saved.at) : null;
        if (saved.at && when) {
          stamps.push(Date.parse(saved.at));
          const day = days.get(when.day) ?? { picks: 0, voters: new Set<string>() };
          day.picks += 1;
          day.voters.add(voter);
          days.set(when.day, day);
          const hour = `${when.day} ${String(when.hour).padStart(2, "0")}:00`;
          hours.set(hour, (hours.get(hour) ?? 0) + 1);
          hourOfDay[when.hour] += 1;
        }
      }
      if (item.bracket.champion) {
        const side = member ? champions[index].members : champions[index].others;
        const style = styleOf.get(item.bracket.champion) as string;
        side.set(style, (side.get(style) ?? 0) + 1);
      }
    });
    if (ballot.done) {
      if (stamps.length >= 2) elapsed.push(Math.max(...stamps) - Math.min(...stamps));
      if (timedAll) deciding.push(decided);
      const favourites = ballot.screens.map((item) => (item.bracket.champion ? (styleOf.get(item.bracket.champion) as string) : null));
      if (favourites.length >= 2 && favourites.every((style) => style !== null)) {
        const styles = favourites as string[];
        consistency.voters += 1;
        if (new Set(styles).size === 1) consistency.allSame += 1;
        if (new Set(styles).size < styles.length) consistency.someSame += 1;
        const trio = trios.get(styles.join("|")) ?? { styles, voters: 0 };
        trio.voters += 1;
        trios.set(styles.join("|"), trio);
      }
    }
  }

  const overlaps: number[] = [];
  return {
    screens: screens.map((item, index) => {
      const here = perScreen[index];
      const matchups: Matchup[] = [...here.matchups.values()]
        .map((row) => {
          const decisions = row.aWins + row.bWins;
          return { a: row.a, b: row.b, aWins: row.aWins, bWins: row.bWins, skips: row.skips, decisions, gap: decisions ? Math.abs(row.aWins - row.bWins) / decisions : 0, medianMs: median(row.times), skipRate: row.skips / (decisions + row.skips) };
        })
        .filter((row) => row.decisions >= MATCHUP_MIN_DECISIONS);
      const byGap = (x: Matchup, y: Matchup) => x.gap - y.gap || y.decisions - x.decisions || x.a.localeCompare(y.a) || x.b.localeCompare(y.b);
      return { id: item.screen.id, label: item.screen.label, timed: here.times.length, medianMs: median(here.times), p90Ms: percentile(here.times, 0.9), hardest: [...matchups].sort(byGap).slice(0, 8), easiest: [...matchups].sort((x, y) => -byGap(x, y)).slice(0, 5) };
    }),
    sides: { ...sides, leftShare: sides.left + sides.right ? sides.left / (sides.left + sides.right) : null },
    devices: DEVICES.map((device) => {
      const here = perDevice.get(device) as NonNullable<ReturnType<typeof perDevice.get>>;
      const styles = allStyles.map((style) => {
        const { wins, shown } = here.tally.get(style) ?? { wins: 0, shown: 0 };
        return { style, wins, shown, rate: shown ? wins / shown : null };
      });
      return { device, voters: here.voters.size, picks: here.picks, styles: styles.sort((x, y) => (y.rate ?? -1) - (x.rate ?? -1) || y.wins - x.wins || x.style.localeCompare(y.style)) };
    }).filter((row) => row.picks > 0 || row.device !== "unknown"),
    dropOff: { started: replayed.length, finishedScreen, entered },
    headToHead: {
      styles: allStyles,
      cells: allStyles.map((row) => allStyles.map((column) => {
        if (row === column) return null;
        const cell = duel.get(`${row}|${column}`) ?? { wins: 0, decisions: 0 };
        return { ...cell, rate: cell.decisions ? cell.wins / cell.decisions : null };
      })),
    },
    overTime: {
      byDay: [...days].sort(([x], [y]) => x.localeCompare(y)).map(([day, row]) => ({ day, picks: row.picks, voters: row.voters.size })),
      byHour: [...hours].sort(([x], [y]) => x.localeCompare(y)).map(([hour, count]) => ({ hour, picks: count })),
      hourOfDay,
    },
    finishing: { finishers: replayed.filter((item) => item.ballot.done).length, medianElapsedMs: median(elapsed), averageDecidingMs: deciding.length ? Math.round(deciding.reduce((sum, value) => sum + value, 0) / deciding.length) : null },
    agreement: {
      screens: screens.map((item, index) => {
        const { members, others } = champions[index];
        const total = (counts: Map<string, number>) => [...counts.values()].reduce((sum, value) => sum + value, 0);
        const [m, o] = [total(members), total(others)];
        // The share of favourites the two groups have in common, style by style.
        const overlap = m && o ? allStyles.reduce((sum, style) => sum + Math.min((members.get(style) ?? 0) / m, (others.get(style) ?? 0) / o), 0) : null;
        if (overlap !== null) overlaps.push(overlap);
        const [membersTop, othersTop] = [top(members), top(others)];
        return { id: item.screen.id, label: item.screen.label, overlap, membersTop, othersTop, sameTop: m && o ? membersTop.some((style) => othersTop.includes(style)) : null };
      }),
      overall: overlaps.length ? overlaps.reduce((sum, value) => sum + value, 0) / overlaps.length : null,
    },
    consistency: { ...consistency, trios: [...trios.values()].sort((x, y) => y.voters - x.voters || x.styles.join("|").localeCompare(y.styles.join("|"))).slice(0, 5) },
  };
}
