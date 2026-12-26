import type { DesignVoteEntry, DesignVoteScreen } from "@/content/designVote";
import { replayBracket, type Bracket } from "./bracket";
import type { DesignVoteState, FinaleScreen, PublicEntry, RevealedEntry } from "./types";

// A voter's whole ballot (every screen's knockout), what the voting page is sent about it, and the
// check a pick must pass before it is saved. Pure: no database, no network.

export type DesignVoteContent = { screens: readonly DesignVoteScreen[]; entries: readonly DesignVoteEntry[] };
/** `ended`: the closing time has passed (content/designVoteRules.ts, DESIGN_VOTE_CLOSES_AT). */
export type DesignVoteFlags = { open: boolean; reveal: boolean; rulesFinal: boolean; ended: boolean };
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
    if (![screen.width, screen.height].every((size) => Number.isInteger(size) && size > 0)) problems.push(`Screen "${screen.id}" needs the width and height of its pictures, in pixels.`);
    screens.add(screen.id);
  }
  const entries = new Set<string>();
  const images = new Set<string>();
  const styleOnScreen = new Set<string>();
  for (const entry of content.entries) {
    if (!DESIGN_VOTE_ID.test(entry.id)) problems.push(`Entry id "${entry.id}" must be lower-case letters, digits and dashes.`);
    if (entries.has(entry.id)) problems.push(`Entry id "${entry.id}" is used twice.`);
    if (!screens.has(entry.screen)) problems.push(`Entry "${entry.id}" names a screen that is not listed: "${entry.screen}".`);
    if (!entry.style.trim()) problems.push(`Entry "${entry.id}" has no style.`);
    if (!IMAGE.test(entry.image)) problems.push(`Entry "${entry.id}": the image must be a jpg, png or webp under /design-vote/.`);
    if (images.has(entry.image)) problems.push(`Image "${entry.image}" is used by two entries.`);
    if (styleOnScreen.has(`${entry.screen}|${entry.style}`)) problems.push(`Screen "${entry.screen}" has two entries with the style "${entry.style}".`);
    // The vote is blind: neither the id nor the file name may give the style away.
    const words = entry.style.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3);
    const telling = words.find((word) => entry.id.includes(word) || entry.image.toLowerCase().includes(word));
    if (telling) problems.push(`Entry "${entry.id}": its id or image name contains "${telling}", a word from its style.`);
    entries.add(entry.id);
    images.add(entry.image);
    styleOnScreen.add(`${entry.screen}|${entry.style}`);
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
  /** The voter chose a design at least once (a ballot of nothing but skips says nothing). */
  chose: boolean;
  /** Every screen finished, with at least one real choice: what unlocks the names, the totals and the draw. */
  complete: boolean;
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
  const done = screens.length > 0 && current === -1;
  const chose = screens.some((item) => item.bracket.steps.some((step) => step.winner !== null));
  return { screens, current, completed, done, chose, complete: done && chose };
}

/** The only shape a design takes on its way to the page while a voter is voting: id and picture. */
function publicEntry(entry: DesignVoteEntry): PublicEntry {
  return { id: entry.id, image: entry.image };
}

/** The designs a voter knocked out last on a screen: the final's loser, then the semi-final's. */
export function runnersUp(bracket: Bracket): string[] {
  if (!bracket.finished || !bracket.steps.length) return [];
  const last = bracket.steps[bracket.steps.length - 1].round;
  const out: string[] = [];
  for (const round of [last, last - 1])
    for (const step of bracket.steps.filter((item) => item.round === round)) {
      // A skipped final has no favourite: both designs in it are runners-up.
      if (round === last && step.winner === null) out.push(step.advanced);
      out.push(step.advanced === step.a ? step.b : step.a);
    }
  return out;
}

/**
 * The finished page, built only for a voter who has finished every screen and chose at least one
 * design on the way (a ballot of nothing but skips unlocks nothing): their favourite and
 * runners-up for each screen, and every design. This is the one place a code name is put into a
 * voter's state, and only when the reveal switch is on.
 */
function finale(ballot: Ballot, reveal: boolean): FinaleScreen[] | null {
  if (!ballot.complete) return null;
  const revealed = (entry: DesignVoteEntry): RevealedEntry => ({ ...publicEntry(entry), ...(reveal ? { style: entry.style } : {}) });
  return ballot.screens.map((item) => {
    const find = (id: string) => item.entries.find((entry) => entry.id === id) as DesignVoteEntry;
    const second = runnersUp(item.bracket);
    return {
      id: item.screen.id,
      label: item.screen.label,
      shape: { width: item.screen.width, height: item.screen.height },
      favourite: item.bracket.champion ? revealed(find(item.bracket.champion)) : null,
      runnersUp: second.map((id) => revealed(find(id))),
      all: item.entries.map((entry) => ({ ...revealed(entry), mark: entry.id === item.bracket.champion ? ("favourite" as const) : second.includes(entry.id) ? ("runner-up" as const) : null })),
    };
  });
}

/**
 * What the voting page is sent. While a voter is still voting: ids and pictures only. Code names
 * are included in one case only: in `finale`, for a voter who has finished every screen, when the
 * reveal switch is on.
 */
export function publicState(ballot: Ballot, flags: Pick<DesignVoteFlags, "reveal" | "rulesFinal">, viewer: { admin: boolean; entered: boolean; commented?: boolean; preview?: boolean; offerUrl?: string | null }, prizeLine: string): DesignVoteState {
  const now = ballot.current >= 0 ? ballot.screens[ballot.current] : null;
  const find = (item: BallotScreen, id: string) => item.entries.find((entry) => entry.id === id) as DesignVoteEntry;
  return {
    preview: viewer.preview === true,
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
            shape: { width: now.screen.width, height: now.screen.height },
            left: publicEntry(find(now, now.bracket.next[0])),
            right: publicEntry(find(now, now.bracket.next[1])),
          }
        : null,
    finale: finale(ballot, flags.reveal),
    // Draft rules: the form is for admins only. Otherwise it is offered once a whole screen is done.
    // A finished ballot of nothing but skips cannot win, so it is not offered the form.
    draw: { offered: (flags.rulesFinal || viewer.admin) && ballot.completed >= 1 && !(ballot.done && !ballot.chose), entered: viewer.entered, prizeLine },
    // Only on the finished page, never before or during voting.
    offer: ballot.complete && viewer.offerUrl ? { href: viewer.offerUrl } : null,
    skippedAll: ballot.done && !ballot.chose,
    commented: viewer.commented === true,
  };
}

/**
 * The picks an admin's preview page holds and sends back (nothing is saved while the vote is
 * closed). Anything that is not a well formed pick is dropped; checkPick and the bracket then treat
 * them exactly like saved picks, so the preview behaves like the real vote.
 */
export function readPreviewPicks(value: unknown): VoterPick[] {
  if (!Array.isArray(value)) return [];
  const picks: VoterPick[] = [];
  for (const item of value.slice(0, 500)) {
    if (!item || typeof item !== "object") continue;
    const { screen, a, b, winner } = item as Record<string, unknown>;
    if (typeof screen === "string" && typeof a === "string" && typeof b === "string" && (winner === null || typeof winner === "string")) picks.push({ screen, a, b, winner });
  }
  return picks;
}

export type PickSide = "left" | "right";
export type DeviceClass = "phone" | "tablet" | "desktop";
/** What is measured about a pick, worked out or checked by the server. Null where it is not known. */
export type PickMeasure = { decisionMs: number | null; winnerSide: PickSide | null; device: DeviceClass | null };
export type PickCheck = { ok: true; pick: VoterPick; measure: PickMeasure } | { ok: false; status: 400 | 409; error: string };

export const MAX_DECISION_MS = 600_000;

/** How long the voter took, as the page measured it: a whole number from 0 to ten minutes, or null. */
export function readDecisionMs(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(MAX_DECISION_MS, Math.max(0, Math.round(value)));
}

/** Phone, tablet or desktop, from the width of the page when the pick was made. No browser name is read. */
export function deviceClass(width: unknown): DeviceClass | null {
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0 || width > 20_000) return null;
  return width < 640 ? "phone" : width < 1024 ? "tablet" : "desktop";
}

/**
 * Whether a pick sent by a browser may be saved. Both designs must exist, belong to that screen and
 * differ; the winner must be one of them (or nobody, for a skip); and the pair must be exactly the
 * one this voter's bracket shows next. That last rule is what stops a script from stuffing results:
 * a voter can only ever answer the question they were asked.
 * The side the winner was on comes from the bracket, not from the browser. The time taken
 * (`decisionMs`) and the page width (`width`) are the browser's word, kept within limits.
 */
export function checkPick(content: DesignVoteContent, ballot: Ballot, body: unknown): PickCheck {
  const bad = (error: string, status: 400 | 409 = 400): PickCheck => ({ ok: false, status, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("bad_request");
  const { screen, a, b, winner, decisionMs, width } = body as Record<string, unknown>;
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
  return { ok: true, pick: { screen, a, b, winner }, measure: { decisionMs: readDecisionMs(decisionMs), winnerSide: winner === null ? null : winner === left ? "left" : "right", device: deviceClass(width) } };
}
