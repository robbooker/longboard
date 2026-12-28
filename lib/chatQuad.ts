import type { ChatRoom } from "./publicChat";
import { CHAT_ROOMS } from "./publicChat";
import type { DirectConversation } from "./chatDirectMessages";
import { chatAppsIn, type ChatAppId } from "./chatApps";
import { emptyStack, isStackShape, stackAdd, stackFilter, stackOf, stackRemove, stackReplace, type CardStack } from "./chatCardStacks";
export type QuadChoice = {
  key: string;
  label: string;
  room?: ChatRoom;
  /** #406: an app from the sidebar's Apps section (the Reader), keyed "app:<id>". */
  app?: ChatAppId;
  conversationId?: string;
  otherId?: string;
  /** #506: just this room's live video (the webinar), keyed "video:<room>". No chat. */
  video?: ChatRoom;
  /** #660: the member's whole Direct messages list, keyed "dms". */
  dms?: true;
  /** The Gainers Table, keyed "gainers-table", as Six has it. */
  gainersTable?: true;
};
/** #660: the Direct messages list on a pane or card. */
export const DMS_QUAD_KEY = "dms";
export const DMS_CARD_LABEL = "Direct messages";
/** The Gainers Table on a pane. */
export const GAINERS_TABLE_QUAD_KEY = "gainers-table";
export const GAINERS_TABLE_LABEL = "Gainers Table";
/**
 * A conversation the Direct messages card lists and can open: not blocked, gone or declined. The
 * room summaries thread is one of them (it carries unread of its own, counted by the Unread DMs button).
 */
export const dmOpensInCard = (c: DirectConversation) => !c.unavailable && !c.blockedByMe && c.status !== "declined";
/** A conversation a pane or card of its own can show: those, without the summaries thread. */
export const dmOpensInPane = (c: DirectConversation) => !c.system && dmOpensInCard(c);
/** #506: the name of a room's live video choice, in the pickers and on the card. */
export const liveVideoLabel = (roomLabel: string) => `${roomLabel} live video`;
export function quadChoices(
  rooms: ChatRoom[],
  conversations: DirectConversation[],
  apps: readonly string[] = [],
  /** #506: live video is set up on the server: each room the member can read also offers its video. */
  liveVideo = false,
  /** #660: the member can use direct messages, so a pane may show the whole DM list. */
  dms = false,
): QuadChoice[] {
  return [
    ...CHAT_ROOMS.filter((r) => rooms.includes(r.slug)).map((r) => ({
      key: `room:${r.slug}`,
      label: r.label,
      room: r.slug,
    })),
    ...(dms ? [{ key: DMS_QUAD_KEY, label: DMS_CARD_LABEL, dms: true as const }] : []),
    // Whoever can open the Gainers room: the rule of the table's own route and of Six's card.
    ...(rooms.includes("gainers") ? [{ key: GAINERS_TABLE_QUAD_KEY, label: GAINERS_TABLE_LABEL, gainersTable: true as const }] : []),
    ...conversations
      .filter(dmOpensInPane)
      .map((c) => ({ key: `dm:${c.id}`, label: c.otherName, conversationId: c.id, otherId: c.otherId })),
    ...chatAppsIn(apps).map((app) => ({ key: `app:${app.id}`, label: app.label, app: app.id })),
    ...(liveVideo ? CHAT_ROOMS.filter((r) => rooms.includes(r.slug)) : []).map((r) => ({
      key: `video:${r.slug}`,
      label: liveVideoLabel(r.label),
      video: r.slug,
    })),
  ];
}
/**
 * #492: Dual view uses the same layout with two panes. One key per pane: what that pane shows.
 * The same room, DM or app may be on more than one pane (card stacks made that safe), so repeats stay.
 * Keys the member can't open (a room they left, a DM that was blocked) become "" in place.
 */
export function validateQuadLayout(value: unknown, choices: QuadChoice[], panes = 4): string[] {
  const allowed = new Set(choices.map((c) => c.key));
  return Array.from({ length: panes }, (_, i) => {
    const key = Array.isArray(value) ? value[i] : null;
    return typeof key === "string" && allowed.has(key) ? key : "";
  });
}

/** Card stacks: each pane keeps an ordered stack of these keys and shows one (lib/chatCardStacks.ts). */
export type QuadStack = CardStack<string>;
const sameKey = (key: string) => key;

/**
 * Where the stacks are saved in this browser. The older key (rb-chat-quad-v1 / rb-chat-dual-v1)
 * still gets what each pane is showing, one key per pane, as before: Six reads it for its first
 * layout, and a browser still running the version before stacks keeps working from it.
 */
export const quadStacksStorageKey = (accountId: string | undefined, dual: boolean) => `${dual ? "rb-chat-dual-stacks-v1" : "rb-chat-quad-stacks-v1"}:${accountId}`;
export const quadLayoutStorageKey = (accountId: string | undefined, dual: boolean) => `${dual ? "rb-chat-dual-v1" : "rb-chat-quad-v1"}:${accountId}`;

/** Checks stacks against what the member can open now: cards they can't are dropped from their stack. */
export function validateQuadStacks(stacks: readonly QuadStack[], choices: QuadChoice[], panes = 4): QuadStack[] {
  const allowed = new Set(choices.map((c) => c.key));
  const next = Array.from({ length: panes }, (_, i) => (stacks[i] ? stackFilter(stacks[i], (key) => allowed.has(key)) : emptyStack<string>()));
  // The same list back when nothing changed, so a routine access refresh redraws nothing.
  return stacks.length === panes && next.every((stack, i) => stack === stacks[i]) ? (stacks as QuadStack[]) : next;
}

/**
 * The stacks to open with. `savedStacks` is what this version saved; without it, `savedLayout` (one
 * key per pane, from before stacks) becomes one card per pane, so nobody's layout is lost; with
 * neither, `first` (a first layout) is used. Corrupt or missing data gives empty panes. Always
 * returns exactly `panes` stacks.
 *
 * With both saved, the older key normally just repeats the card each pane's stack is showing. Where
 * it says something else, a version from before stacks changed that pane since (an old tab, or a
 * step back to the old version), and the pane follows it: a card it chose is shown, added to the
 * stack if it is not in it; a pane it emptied loses the one card that was showing. No other card is
 * thrown away.
 */
export function quadStacksFromSaved(savedStacks: unknown, savedLayout: unknown, choices: QuadChoice[], panes = 4, first: readonly string[] = []): QuadStack[] {
  const rows = savedStacks && typeof savedStacks === "object" && !Array.isArray(savedStacks) ? (savedStacks as { panes?: unknown }).panes : null;
  const flat = Array.isArray(savedLayout) ? validateQuadLayout(savedLayout, choices, panes) : null;
  if (!Array.isArray(rows)) return (flat ?? validateQuadLayout(first, choices, panes)).map((key) => (key ? { cards: [key], at: 0 } : emptyStack<string>()));
  const read = Array.from({ length: panes }, (_, i) => {
    const row: unknown = rows[i];
    if (!isStackShape(row)) return emptyStack<string>();
    return stackOf(row.cards.filter((key): key is string => typeof key === "string" && key !== ""), row.at, sameKey);
  });
  const stacks = validateQuadStacks(read, choices, panes);
  if (!flat) return stacks;
  return stacks.map((stack, i) => {
    // What this pane was showing when the stacks were saved, and what the older key says now.
    const was = read[i].cards[read[i].at] ?? "", raw: unknown = (savedLayout as unknown[])[i] ?? "";
    if (raw === was) return stack;
    const key = flat[i];
    if (!key) return stackRemove(stack, stack.cards.indexOf(was));
    const { stack: shown, result } = stackAdd(stack, key, sameKey);
    return result === "full" ? stackReplace(stack, key, sameKey).stack : shown;
  });
}

/** What is written to storage for the stacks. A pane on its new card page is saved on its last card. */
export function quadStacksToSaved(stacks: readonly QuadStack[]): { v: 2; panes: Array<{ cards: string[]; at: number }> } {
  return { v: 2, panes: stacks.map((stack) => ({ cards: stack.cards, at: Math.min(stack.at, Math.max(0, stack.cards.length - 1)) })) };
}
