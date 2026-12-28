// #379 Six view: the card registry. A card is what one spot of a multi-card view shows (Six today;
// Quad keeps its own saved format, see quadKeyToCard below). A spot may hold a stack of cards. Each card type says what it is, which sources a
// member may pick for it, and how to check a saved source. Rendering lives in
// components/chat/cards/cardComponents.tsx, keyed by the same type, so this file stays free of
// React and the server route (app/api/chat/card-layout) validates with exactly these rules.
//
// Adding a card type (e.g. "shortscout-stock" or "chart"):
//   1. add its key to CARD_TYPES and a definition to CARD_DEFINITIONS below;
//   2. say what it needs to know about the member in CardOptions (and fill that in
//      lib/chatCardOptions.server.ts, the one place the server decides access);
//   3. add its component to CARD_COMPONENTS (TypeScript fails until you do).
import { CHAT_ROOMS, type ChatRoom } from "./publicChat";
import type { DirectConversation } from "./chatDirectMessages";
import { DMS_CARD_LABEL, DMS_QUAD_KEY, GAINERS_TABLE_LABEL, GAINERS_TABLE_QUAD_KEY, liveVideoLabel, quadChoices } from "./chatQuad";
import { chatAppsIn, type ChatAppId } from "./chatApps";
import { STACK_CAP, emptyStack, stackFilter, stackOf, type CardStack } from "./chatCardStacks";

/** Card types in this release. Future: "shortscout-stock" (source: ticker), "chart" (source: ticker + timeframe). */
export const CARD_TYPES = ["room", "dms", "dm", "video", "gainers-table", "news", "app"] as const;
export type CardType = (typeof CARD_TYPES)[number];

/** One filled slot. `source` is what the card shows: a room slug, a conversation id, "" for a one-of-a-kind card. */
export type CardSlot = { type: CardType; source: string };
/**
 * A saved spot. `type` and `source` are the card it shows. A spot holding more than one card (a
 * card stack, lib/chatCardStacks.ts) also carries the whole stack in order and which one is shown
 * (`at`); a spot with one card is saved exactly as it was before stacks.
 */
export type SavedCardSlot = CardSlot & { stack?: CardSlot[]; at?: number };
/** A saved layout: one entry per slot, null for an empty slot. */
export type CardLayout = (SavedCardSlot | null)[];

/** What the member can reach, as the server decided it. Every card type reads only this. */
export type CardOptions = {
  rooms: ChatRoom[];
  conversations: DirectConversation[];
  /**
   * Same rule as /api/chat/gainers/table: the members who can open the Gainers room. #383: the
   * News Feed card uses the same rule (its route, /api/chat/news/feed, checks the same thing).
   */
  gainersTable: boolean;
  /** #406: the apps (lib/chatApps.ts) this member may use, e.g. ["reader"]. */
  apps: ChatAppId[];
  /** #506: live video (LiveKit) is set up on the server, so a card may show a room's live video. */
  stageVideo?: boolean;
  /** #660: the member can use direct messages, so a card may show their whole DM list. */
  dms?: boolean;
  // Future: shortscout?: boolean (ShortScout stock details), charts?: boolean.
};

/** One pickable source for a card type. */
export type CardSource = { source: string; label: string; otherId?: string };

export type CardDefinition = {
  type: CardType;
  /** Shown in the card type picker. */
  label: string;
  /** One line under the label in the picker. */
  description: string;
  /** False when the type has nothing to choose (one per view, source ""). */
  hasSource: boolean;
  /** Which sources this member may pick. Empty: the type is not offered to this member. */
  sources: (options: CardOptions) => CardSource[];
};

export const CARD_DEFINITIONS: Record<CardType, CardDefinition> = {
  room: {
    type: "room",
    label: "Room",
    description: "A chat room you're in",
    hasSource: true,
    sources: (options) =>
      CHAT_ROOMS.filter((room) => options.rooms.includes(room.slug)).map((room) => ({
        source: room.slug,
        label: room.label,
      })),
  },
  // #660: the member's whole DM list; a conversation opens inside the card. Several cards may show
  // it (each opens its own conversation).
  dms: {
    type: "dms",
    label: DMS_CARD_LABEL,
    description: "All your private conversations; open one right in this card",
    hasSource: false,
    sources: (options) => (options.dms ? [{ source: "", label: DMS_CARD_LABEL }] : []),
  },
  dm: {
    type: "dm",
    label: "Direct message",
    description: "One of your existing private conversations",
    hasSource: true,
    // The same conversations Quad offers: no blocked, gone, declined or summary threads.
    sources: (options) =>
      quadChoices([], options.conversations).map((choice) => ({
        source: choice.conversationId!,
        label: choice.label,
        otherId: choice.otherId,
      })),
  },
  // #506: only a room's live video (the webinar), for the rooms the member can read. A different
  // card from the room's chat, so both can be open at once.
  video: {
    type: "video",
    label: "Live video",
    description: "Just a room's live video, playing when the room is live",
    hasSource: true,
    sources: (options) =>
      options.stageVideo
        ? CHAT_ROOMS.filter((room) => options.rooms.includes(room.slug)).map((room) => ({
            source: room.slug,
            label: liveVideoLabel(room.label),
          }))
        : [],
  },
  "gainers-table": {
    type: "gainers-table",
    label: GAINERS_TABLE_LABEL,
    description: "Today's gainers with price, volume and company facts",
    hasSource: false,
    sources: (options) => (options.gainersTable ? [{ source: "", label: GAINERS_TABLE_LABEL }] : []),
  },
  // #383: the News Feed page on a card, for the members with Gainers.
  news: {
    type: "news",
    label: "News Feed",
    description: "Live headlines, today's gainers first",
    hasSource: false,
    sources: (options) => (options.gainersTable ? [{ source: "", label: "News Feed" }] : []),
  },
  // #406: an app from the sidebar's Apps section (the Reader), for the members who may use it.
  app: {
    type: "app",
    label: "Apps",
    description: "The Reader, Gainer Balloons and other apps, right in this card",
    hasSource: true,
    sources: (options) => chatAppsIn(options.apps).map((app) => ({ source: app.id, label: app.label })),
  },
  // "shortscout-stock": { label: "ShortScout stock", hasSource: true, sources: tickers the member follows… },
  // "chart": { label: "Chart", hasSource: true, sources: … },
};

export const SIX_SLOTS = 6;

export function isCardType(value: unknown): value is CardType {
  return typeof value === "string" && (CARD_TYPES as readonly string[]).includes(value);
}

/** Card types this member can use, in picker order. */
export function availableCardTypes(options: CardOptions): CardDefinition[] {
  return CARD_TYPES.map((type) => CARD_DEFINITIONS[type]).filter((d) => d.sources(options).length > 0);
}

export const cardKey = (slot: CardSlot) => `${slot.type}:${slot.source}`;

/** The source's label, or null when this member can't (or can no longer) use it. */
export function cardSource(slot: CardSlot, options: CardOptions): CardSource | null {
  return CARD_DEFINITIONS[slot.type].sources(options).find((s) => s.source === slot.source) ?? null;
}

/**
 * Checks a saved or submitted layout against what the member can reach now. Bad entries become
 * empty slots in place, so the cards around them don't move: unknown types, sources the member
 * can't reach (rooms they left, DMs that were blocked, Gainers Table without Gainers), and anything
 * that isn't a card. In a spot holding a stack, the cards the member can't reach are dropped from
 * the stack and the rest stay. The same card may be in more than one spot. Always returns exactly
 * `size` slots.
 */
export function validateCardLayout(value: unknown, options: CardOptions, size = SIX_SLOTS): CardLayout {
  const allowed = new Map(CARD_TYPES.map((type) => [type, new Set(CARD_DEFINITIONS[type].sources(options).map((s) => s.source))]));
  const card = (entry: unknown): CardSlot | null => {
    if (!entry || typeof entry !== "object") return null;
    const { type, source } = entry as { type?: unknown; source?: unknown };
    return isCardType(type) && typeof source === "string" && allowed.get(type)!.has(source) ? { type, source } : null;
  };
  return Array.from({ length: size }, (_, i) => {
    const entry: unknown = Array.isArray(value) ? value[i] : null;
    if (!entry || typeof entry !== "object") return null;
    const saved = (entry as { stack?: unknown }).stack;
    if (!Array.isArray(saved)) return card(entry);
    // A stack: `at` is counted in the saved list, so the card being shown is found before any are dropped.
    const whole = stackOf(saved.filter((c): c is CardSlot => !!c && typeof c === "object" && isCardType((c as CardSlot).type) && typeof (c as CardSlot).source === "string"), (entry as { at?: unknown }).at, cardKey);
    return stackToSavedSlot(stackFilter(whole, (c) => !!card(c)));
  });
}

/** One spot's stack as it is saved: null when empty, the plain card when it holds one. */
export function stackToSavedSlot(stack: CardStack<CardSlot>): SavedCardSlot | null {
  const cards = stack.cards.map(({ type, source }) => ({ type, source }));
  if (!cards.length) return null;
  const at = Math.min(stack.at, cards.length - 1);
  return cards.length === 1 ? cards[0] : { ...cards[at], stack: cards, at };
}

/** A saved spot as a stack. */
export function savedSlotToStack(slot: SavedCardSlot | null): CardStack<CardSlot> {
  if (!slot) return emptyStack<CardSlot>();
  return Array.isArray(slot.stack) && slot.stack.length ? stackOf(slot.stack, slot.at, cardKey) : { cards: [{ type: slot.type, source: slot.source }], at: 0 };
}
export const layoutToStacks = (layout: CardLayout): CardStack<CardSlot>[] => layout.map(savedSlotToStack);
export const stacksToLayout = (stacks: readonly CardStack<CardSlot>[]): CardLayout => stacks.map(stackToSavedSlot);

const isPlainCardShape = (entry: unknown, keys: readonly string[]) =>
  !!entry &&
  typeof entry === "object" &&
  !Array.isArray(entry) &&
  typeof (entry as CardSlot).type === "string" &&
  typeof (entry as CardSlot).source === "string" &&
  (entry as CardSlot).source.length <= 80 &&
  Object.keys(entry).every((k) => keys.includes(k));

/**
 * Strict shape check for what a browser sends: a list of at most `size` cards or nulls. A card may
 * carry its stack: up to STACK_CAP plain cards and the place of the one shown.
 */
export function isCardLayoutShape(value: unknown, size = SIX_SLOTS): value is unknown[] {
  return (
    Array.isArray(value) &&
    value.length <= size &&
    value.every((entry) => {
      if (entry === null) return true;
      if (!isPlainCardShape(entry, ["type", "source", "stack", "at"])) return false;
      const { stack, at } = entry as { stack?: unknown; at?: unknown };
      if (stack === undefined) return at === undefined;
      return (
        Array.isArray(stack) &&
        stack.length >= 1 &&
        stack.length <= STACK_CAP &&
        stack.every((c) => isPlainCardShape(c, ["type", "source"])) &&
        typeof at === "number" &&
        Number.isInteger(at) &&
        at >= 0 &&
        at < stack.length
      );
    })
  );
}

/** Quad compat: Quad still saves "room:main" / "dm:<id>" / "app:reader" (#406) / "video:main" (#506) / "dms" (#660) / "gainers-table" keys in this browser. */
export function quadKeyToCard(key: unknown): CardSlot | null {
  if (typeof key !== "string") return null;
  if (key === DMS_QUAD_KEY) return { type: "dms", source: "" };
  if (key === GAINERS_TABLE_QUAD_KEY) return { type: "gainers-table", source: "" };
  const [type, ...rest] = key.split(":");
  const source = rest.join(":");
  return (type === "room" || type === "dm" || type === "app" || type === "video") && source ? { type, source } : null;
}

/**
 * The first layout for someone opening Six with nothing saved: their Quad cards in the same order,
 * then the Gainers Table, then rooms they haven't placed yet.
 */
export function defaultSixLayout(quadSaved: unknown, options: CardOptions): CardLayout {
  const wanted: CardSlot[] = Array.isArray(quadSaved) ? quadSaved.map(quadKeyToCard).filter((c): c is CardSlot => !!c) : [];
  wanted.push({ type: "gainers-table", source: "" });
  for (const room of CARD_DEFINITIONS.room.sources(options)) wanted.push({ type: "room", source: room.source });
  // Each card once here: this is a first layout, so a repeat would only waste a spot.
  const seen = new Set<string>();
  const valid = validateCardLayout(wanted, options, wanted.length).filter((c): c is CardSlot => {
    if (!c || (c.type !== "dms" && seen.has(cardKey(c)))) return false;
    seen.add(cardKey(c));
    return true;
  });
  return validateCardLayout(valid.slice(0, SIX_SLOTS), options);
}
