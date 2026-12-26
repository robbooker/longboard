import type { DesignVoteEntry, DesignVoteScreen } from "@/content/designVote";
import { replayBracket, type Bracket } from "./bracket";
import type { DesignVoteState, PublicEntry } from "./types";

// A voter's whole ballot (every screen's knockout), what the voting page is sent about it, and the
// check a pick must pass before it is saved. Pure: no database, no network.

export type DesignVoteContent = { screens: readonly DesignVoteScreen[]; entries: readonly DesignVoteEntry[] };
export type DesignVoteFlags = { open: boolean; reveal: boolean; rulesFinal: boolean };
export type VoterPick = { screen: string; a: string; b: string; winner: string | null };

export const DESIGN_VOTE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const IMAGE = /^\/design-vote\/[a-z0-9][a-z0-9-]{0,39}\.(jpg|jpeg|png|webp)$/;

/** Everything wrong with the content file, in plain words. Empty when it is fine. */
export function designVoteContentProblems(content: DesignVoteContent): string[] {
  const problems: string[] = [];
  const screens = new Set<string>();
  for (const screen of content.screens) {
    if (!DESIGN_VOTE_ID.test(screen.id)) problems.push(`Screen id "${screen.id}" must be lower-case letters, digits and dashes.`);
    if (screens.has(screen.id)) problems.push(`Screen id "${screen.id}" is used twice.`);
    if (!screen.label.trim()) problems.push(`Screen "${screen.id}" has no label.`);
    screens.add(screen.id);
  }
  const entries = new Set<string>();
  const images = new Set<string>();
  for (const entry of content.entries) {
    if (!DESIGN_VOTE_ID.test(entry.id)) problems.push(`Entry id "${entry.id}" must be lower-case letters, digits and dashes.`);
    if (entries.has(entry.id)) problems.push(`Entry id "${entry.id}" is used twice.`);
    if (!screens.has(entry.screen)) problems.push(`Entry "${entry.id}" names a screen that is not listed: "${entry.screen}".`);
    if (!entry.style.trim()) problems.push(`Entry "${entry.id}" has no style.`);
    if (!IMAGE.test(entry.image)) problems.push(`Entry "${entry.id}": the image must be a jpg, png or webp under /design-vote/.`);
    if (images.has(entry.image)) problems.push(`Image "${entry.image}" is used by two entries.`);
    // The vote is blind: neither the id nor the file name may give the style away.
    const words = entry.style.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 4);
    const telling = words.find((word) => entry.id.includes(word) || entry.image.toLowerCase().includes(word));
    if (telling) problems.push(`Entry "${entry.id}": its id or image name contains "${telling}", a word from its style.`);
    entries.add(entry.id);
    images.add(entry.image);
  }
  for (const screen of content.screens) {
    const count = content.entries.filter((entry) => entry.screen === screen.id).length;
    if (count < 2) problems.push(`Screen "${screen.id}" needs at least two entries to vote on (it has ${count}).`);
  }
  return problems;
}

export type BallotScreen = { screen: DesignVoteScreen; entries: DesignVoteEntry[]; bracket: Bracket };
export type Ballot = {
  screens: BallotScreen[];
  /** The screen being voted on (its place in `screens`), or -1 when every screen is finished. */
  current: number;
  completed: number;
  done: boolean;
};

/** The screens that can be voted on, in the content file's order, each with its designs. */
export function votableScreens(content: DesignVoteContent): Array<{ screen: DesignVoteScreen; entries: DesignVoteEntry[] }> {
  return content.screens
    .map((screen) => ({ screen, entries: content.entries.filter((entry) => entry.screen === screen.id) }))
    .filter((item) => item.entries.length >= 2);
}

/** Where one voter is, worked out from their saved picks (lib/designVote/bracket.ts explains how). */
export function buildBallot(content: DesignVoteContent, voterId: string, picks: readonly VoterPick[]): Ballot {
  const screens = votableScreens(content).map(({ screen, entries }) => ({
    screen,
    entries,
    bracket: replayBracket(entries.map((entry) => entry.id), picks.filter((pick) => pick.screen === screen.id), `${voterId}:${screen.id}`),
  }));
  const current = screens.findIndex((item) => !item.bracket.finished);
  const completed = screens.filter((item) => item.bracket.finished).length;
  return { screens, current, completed, done: screens.length > 0 && current === -1 };
}

/** The only shape a design ever takes on its way to the voting page: id and picture, nothing else. */
function publicEntry(entry: DesignVoteEntry): PublicEntry {
  return { id: entry.id, image: entry.image };
}

/**
 * What the voting page is sent. A style name is included in one case only: on the voter's own
 * favourites, when the reveal switch is on.
 */
export function publicState(ballot: Ballot, flags: Pick<DesignVoteFlags, "reveal" | "rulesFinal">, viewer: { admin: boolean; entered: boolean }, prizeLine: string): DesignVoteState {
  const now = ballot.current >= 0 ? ballot.screens[ballot.current] : null;
  const find = (item: BallotScreen, id: string) => item.entries.find((entry) => entry.id === id) as DesignVoteEntry;
  return {
    screens: ballot.screens.length,
    completed: ballot.completed,
    done: ballot.done,
    turn:
      now && now.bracket.next
        ? {
            screenId: now.screen.id,
            screenLabel: now.screen.label,
            screenNumber: ballot.current + 1,
            pick: now.bracket.steps.length + 1,
            picks: now.bracket.total,
            left: publicEntry(find(now, now.bracket.next[0])),
            right: publicEntry(find(now, now.bracket.next[1])),
          }
        : null,
    favourites: ballot.screens
      .filter((item) => item.bracket.finished)
      .map((item) => {
        const favourite = item.bracket.champion ? find(item, item.bracket.champion) : null;
        return {
          screen: item.screen.label,
          entry: favourite ? publicEntry(favourite) : null,
          ...(flags.reveal && favourite ? { style: favourite.style } : {}),
        };
      }),
    // Draft rules: the form is for admins only. Otherwise it is offered once a whole screen is done.
    draw: { offered: (flags.rulesFinal || viewer.admin) && ballot.completed >= 1, entered: viewer.entered, prizeLine },
  };
}

export type PickCheck = { ok: true; pick: VoterPick } | { ok: false; status: 400 | 409; error: string };

/**
 * Whether a pick sent by a browser may be saved. Both designs must exist, belong to that screen and
 * differ; the winner must be one of them (or nobody, for a skip); and the pair must be exactly the
 * one this voter's bracket shows next. That last rule is what stops a script from stuffing results:
 * a voter can only ever answer the question they were asked.
 */
export function checkPick(content: DesignVoteContent, ballot: Ballot, body: unknown): PickCheck {
  const bad = (error: string, status: 400 | 409 = 400): PickCheck => ({ ok: false, status, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("bad_request");
  const { screen, a, b, winner } = body as Record<string, unknown>;
  if (typeof screen !== "string" || typeof a !== "string" || typeof b !== "string") return bad("bad_request");
  if (winner !== null && typeof winner !== "string") return bad("bad_request");
  if (!content.screens.some((item) => item.id === screen)) return bad("unknown_screen");
  const first = content.entries.find((entry) => entry.id === a);
  const second = content.entries.find((entry) => entry.id === b);
  if (!first || !second) return bad("unknown_entry");
  if (first.screen !== screen || second.screen !== screen) return bad("wrong_screen");
  if (a === b) return bad("same_entry");
  if (winner !== null && winner !== a && winner !== b) return bad("bad_winner");
  const now = ballot.current >= 0 ? ballot.screens[ballot.current] : null;
  if (!now || !now.bracket.next) return bad("finished", 409);
  const [left, right] = now.bracket.next;
  const samePair = (a === left && b === right) || (a === right && b === left);
  if (now.screen.id !== screen || !samePair) return bad("not_next", 409);
  return { ok: true, pick: { screen, a, b, winner } };
}
