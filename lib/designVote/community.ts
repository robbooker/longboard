import { buildBallot, votableScreens, type DesignVoteContent } from "./ballot";
import { groupByVoter, type SavedPick } from "./results";
import type { PublicEntry, RevealedEntry } from "./types";

// "How everyone voted", the reward on the finished page. Pure: no database, no network.
// Totals only: shares and counts over all voters, never anything about one voter. It is handed out
// only to a voter who has finished every screen (app/api/design-vote/everyone/route.ts), and it
// holds no breakdown at all until enough voters have finished.

export const COMMUNITY_MIN_FINISHED = 20;
export const CLOSEST_MIN_DECISIONS = 10;

export type CommunityDesign = RevealedEntry & {
  /** Of the voters who finished this screen with a favourite, the share whose favourite this was. */
  finalShare: number;
  /** Of the times this design was shown, the share it was picked. Null if never shown. */
  winRate: number | null;
};
export type CommunityResults =
  | { ready: false; voters: number; needed: number }
  | {
      ready: true;
      /** Everyone who has voted at all, and those who finished every screen. */
      voters: number;
      finished: number;
      screens: Array<{ id: string; label: string; designs: CommunityDesign[] }>;
      /** The style that is the favourite most often, over all screens (only with the reveal switch on). */
      mostPopular: { style: string; share: number } | null;
      /** The pair of designs voters are most evenly split on, so far. */
      closest: { screenLabel: string; a: RevealedEntry; b: RevealedEntry; aPercent: number; bPercent: number; decisions: number } | null;
    };

export function communityResults(content: DesignVoteContent, picks: readonly SavedPick[], reveal: boolean): CommunityResults {
  const screens = votableScreens(content);
  const entryOf = new Map(content.entries.map((entry) => [entry.id, entry]));
  const shown = (id: string): RevealedEntry => {
    const entry = entryOf.get(id) as NonNullable<ReturnType<typeof entryOf.get>>;
    const design: PublicEntry = { id: entry.id, image: entry.image };
    return reveal ? { ...design, style: entry.style } : design;
  };
  const tally = new Map<string, { wins: number; shown: number; finals: number }>(content.entries.map((entry) => [entry.id, { wins: 0, shown: 0, finals: 0 }]));
  const favourites = screens.map(() => 0);
  const pairs = new Map<string, { screen: number; low: string; high: string; lowWins: number; highWins: number }>();
  const styles = new Map<string, number>();
  let voters = 0;
  let finished = 0;
  for (const [voter, saved] of groupByVoter(picks)) {
    const ballot = buildBallot(content, voter, saved);
    // A voter who has only ever skipped has said nothing: not counted, here or towards the 20.
    if (!ballot.chose) continue;
    voters += 1;
    if (ballot.complete) finished += 1;
    ballot.screens.forEach((item, index) => {
      for (const step of item.bracket.steps) {
        for (const id of [step.a, step.b]) {
          const row = tally.get(id) as { wins: number; shown: number; finals: number };
          row.shown += 1;
          if (step.winner === id) row.wins += 1;
        }
        if (step.winner === null) continue;
        const [low, high] = step.a < step.b ? [step.a, step.b] : [step.b, step.a];
        const pair = pairs.get(`${low}|${high}`) ?? { screen: index, low, high, lowWins: 0, highWins: 0 };
        if (step.winner === low) pair.lowWins += 1;
        else pair.highWins += 1;
        pairs.set(`${low}|${high}`, pair);
      }
      if (item.bracket.champion) {
        (tally.get(item.bracket.champion) as { finals: number }).finals += 1;
        favourites[index] += 1;
        const style = (entryOf.get(item.bracket.champion) as { style: string }).style;
        styles.set(style, (styles.get(style) ?? 0) + 1);
      }
    });
  }
  if (finished < COMMUNITY_MIN_FINISHED) return { ready: false, voters, needed: COMMUNITY_MIN_FINISHED };
  const allFavourites = favourites.reduce((sum, count) => sum + count, 0);
  const popular = [...styles].sort(([x, a], [y, b]) => b - a || x.localeCompare(y))[0];
  const closest = [...pairs.values()]
    .filter((pair) => pair.lowWins + pair.highWins >= CLOSEST_MIN_DECISIONS)
    .sort((x, y) => Math.abs(x.lowWins - x.highWins) / (x.lowWins + x.highWins) - Math.abs(y.lowWins - y.highWins) / (y.lowWins + y.highWins) || y.lowWins + y.highWins - (x.lowWins + x.highWins) || x.low.localeCompare(y.low))[0];
  return {
    ready: true,
    voters,
    finished,
    screens: screens.map((item, index) => ({
      id: item.screen.id,
      label: item.screen.label,
      designs: item.entries
        .map((entry) => {
          const row = tally.get(entry.id) as { wins: number; shown: number; finals: number };
          return { ...shown(entry.id), finalShare: favourites[index] ? row.finals / favourites[index] : 0, winRate: row.shown ? row.wins / row.shown : null };
        })
        .sort((x, y) => y.finalShare - x.finalShare || (y.winRate ?? -1) - (x.winRate ?? -1) || x.id.localeCompare(y.id)),
    })),
    mostPopular: reveal && popular && allFavourites ? { style: popular[0], share: popular[1] / allFavourites } : null,
    closest: closest
      ? (() => {
          const total = closest.lowWins + closest.highWins;
          // The larger share first, as "51 to 49".
          const [first, second, firstWins] = closest.lowWins >= closest.highWins ? [closest.low, closest.high, closest.lowWins] : [closest.high, closest.low, closest.highWins];
          const aPercent = Math.round((firstWins / total) * 100);
          return { screenLabel: screens[closest.screen].screen.label, a: shown(first), b: shown(second), aPercent, bPercent: 100 - aPercent, decisions: total };
        })()
      : null,
  };
}

/** Keeps one answer for a while, and lets everyone who asks meanwhile share it (and one read in flight). */
export function cachedFor<T>(ms: number, load: () => Promise<T>, now: () => number = () => Date.now()): () => Promise<T> {
  let kept: { at: number; value: T } | null = null;
  let loading: Promise<T> | null = null;
  return () => {
    if (kept && now() - kept.at < ms) return Promise.resolve(kept.value);
    if (!loading)
      loading = load()
        .then((value) => {
          kept = { at: now(), value };
          return value;
        })
        .finally(() => {
          loading = null;
        });
    return loading;
  };
}
