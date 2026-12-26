import { buildBallot, votableScreens, type DesignVoteContent, type VoterPick } from "./ballot";

// The design vote's numbers for the admin results page. Pure: no database, no network.
//
// Every voter's saved picks are replayed through their bracket (lib/designVote/bracket.ts), and only
// the picks that belong to it are counted. For each pair shown, both styles were "shown" once; the
// one picked gets a win; a skip is a win for neither. Win rate is wins divided by times shown.
// A screen's "knockout winner" for a voter is the design left at the end of their knockout.
// No names, emails or voter ids come out of here: counts only.

/**
 * A saved pick with what was measured about it: how long it took (ms), which side the winner was
 * on, the device class, and when it was made (an ISO time). Any of the four may be missing.
 */
export type SavedPick = VoterPick & { voter: string; member: boolean; ms?: number | null; side?: "left" | "right" | null; device?: "phone" | "tablet" | "desktop" | null; at?: string | null };
export type StyleRow = { style: string; wins: number; shown: number; rate: number | null };
export type WinnerRow = { style: string; voters: number };
export type ScreenResult = {
  id: string;
  label: string;
  styles: StyleRow[];
  /** How many voters finished this screen with a favourite, by the style of that favourite. */
  winners: WinnerRow[];
  /** The style(s) most often left standing. More than one means a tie; empty means nobody yet. */
  mostCommonWinner: string[];
  finished: number;
};
export type GroupResult = {
  voters: number;
  finishedAll: number;
  picks: number;
  skips: number;
  overall: StyleRow[];
  screens: ScreenResult[];
};
export type DesignVoteResults = { all: GroupResult; members: GroupResult; others: GroupResult };

type Tally = Map<string, { wins: number; shown: number }>;

function rows(tally: Tally, styles: readonly string[]): StyleRow[] {
  return styles
    .map((style) => {
      const { wins, shown } = tally.get(style) ?? { wins: 0, shown: 0 };
      return { style, wins, shown, rate: shown ? wins / shown : null };
    })
    .sort((x, y) => (y.rate ?? -1) - (x.rate ?? -1) || y.wins - x.wins || x.style.localeCompare(y.style));
}

function bump(tally: Tally, style: string, won: boolean) {
  const row = tally.get(style) ?? { wins: 0, shown: 0 };
  row.shown += 1;
  if (won) row.wins += 1;
  tally.set(style, row);
}

function groupResult(content: DesignVoteContent, byVoter: Map<string, SavedPick[]>): GroupResult {
  const screens = votableScreens(content);
  const styleOf = new Map(content.entries.map((entry) => [entry.id, entry.style]));
  const allStyles = [...new Set(screens.flatMap((item) => item.entries.map((entry) => entry.style)))];
  const overall: Tally = new Map();
  const perScreen = screens.map(() => ({ tally: new Map() as Tally, winners: new Map<string, number>(), finished: 0 }));
  let voters = 0;
  let finishedAll = 0;
  let picks = 0;
  let skips = 0;
  for (const [voter, saved] of byVoter) {
    const ballot = buildBallot(content, voter, saved);
    const played = ballot.screens.reduce((sum, item) => sum + item.bracket.steps.length, 0);
    if (!played) continue;
    voters += 1;
    if (ballot.done) finishedAll += 1;
    ballot.screens.forEach((item, index) => {
      const here = perScreen[index];
      for (const step of item.bracket.steps) {
        picks += 1;
        if (step.winner === null) skips += 1;
        for (const id of [step.a, step.b]) {
          const style = styleOf.get(id) as string;
          bump(here.tally, style, step.winner === id);
          bump(overall, style, step.winner === id);
        }
      }
      if (item.bracket.finished) here.finished += 1;
      if (item.bracket.champion) {
        const style = styleOf.get(item.bracket.champion) as string;
        here.winners.set(style, (here.winners.get(style) ?? 0) + 1);
      }
    });
  }
  return {
    voters,
    finishedAll,
    picks,
    skips,
    overall: rows(overall, allStyles),
    screens: screens.map((item, index) => {
      const here = perScreen[index];
      const winners = [...here.winners].map(([style, count]) => ({ style, voters: count })).sort((x, y) => y.voters - x.voters || x.style.localeCompare(y.style));
      const top = winners[0]?.voters ?? 0;
      return {
        id: item.screen.id,
        label: item.screen.label,
        styles: rows(here.tally, [...new Set(item.entries.map((entry) => entry.style))]),
        winners,
        mostCommonWinner: winners.filter((row) => row.voters === top).map((row) => row.style),
        finished: here.finished,
      };
    }),
  };
}

export function groupByVoter(picks: readonly SavedPick[]): Map<string, SavedPick[]> {
  const byVoter = new Map<string, SavedPick[]>();
  for (const pick of picks) byVoter.set(pick.voter, [...(byVoter.get(pick.voter) ?? []), pick]);
  return byVoter;
}

/**
 * The voters who finished every screen and chose at least one design (the ones a draw entry needs
 * to be eligible). A ballot of nothing but skips does not count.
 */
export function votersWhoFinished(content: DesignVoteContent, picks: readonly SavedPick[]): Set<string> {
  const finished = new Set<string>();
  for (const [voter, saved] of groupByVoter(picks)) if (buildBallot(content, voter, saved).complete) finished.add(voter);
  return finished;
}

/**
 * Results for everyone, and split into signed-in members and everyone else. A voter counts as a
 * member when any of their picks was made while signed in to the chat.
 */
export function designVoteResults(content: DesignVoteContent, picks: readonly SavedPick[]): DesignVoteResults {
  const byVoter = groupByVoter(picks);
  const members = new Map<string, SavedPick[]>();
  const others = new Map<string, SavedPick[]>();
  for (const [voter, saved] of byVoter) (saved.some((pick) => pick.member) ? members : others).set(voter, saved);
  return { all: groupResult(content, byVoter), members: groupResult(content, members), others: groupResult(content, others) };
}
