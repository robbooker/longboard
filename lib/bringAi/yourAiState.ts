import { CHAT_ROOMS } from "@/lib/publicChat";

export type YourAiWake = {
  host: string;
  setAt: string;
  ok: boolean | null;
};

export type YourAiReplyMode = "off" | "ask" | "post";

export type YourAiDraftState = "waiting" | "posted" | "discarded" | "expired";

export type YourAiChatDraft = {
  root: string;
  room: string;
  link: string;
  state: YourAiDraftState;
  message?: string;
  replyLink?: string;
};

export type YourAiAdminAgent = {
  id: string;
  owner: string;
  name: string;
  connectedApp: string | null;
  replies: YourAiReplyMode;
  replies7d: number;
  lastSeen: string | null;
  paused: boolean;
  adminPaused: boolean;
};

export type YourAiStatus = {
  botId?: string | null;
  originalBot?: boolean;
  picture?: string | null;
  bots?: YourAiStatus[];
  disconnected?: Array<Pick<YourAiStatus, "botId" | "name" | "picture"> & Partial<YourAiStatus>>;
  lastHost?: string | null;
  wasConnected?: boolean;
  replacementId?: string | null;
  adminHold?: boolean;
  name: string | null;
  owner: string | null;
  rooms: string[];
  disabledRooms: string[];
  paused: boolean;
  adminPaused: boolean;
  connected: boolean;
  lastSeen: string | null;
  connectedApp?: string | null;
  lapsed?: boolean;
  unread?: number;
  wake?: YourAiWake | null;
  replies?: YourAiReplyMode;
};

export type YourAiScreen =
  | "intro"
  | "name"
  | "waiting"
  | "connected"
  | "settings"
  | "replaced"
  | "ineligible"
  | "signed_out"
  | "unavailable";

export const WAITING_STORAGE_KEY = "your-ai-waiting";
export const WAITING_TTL_MS = 60 * 60 * 1000;

const ROOM_LABELS = new Map<string, string>(CHAT_ROOMS.map((room) => [room.slug, room.label]));

/** Display name for a room slug from CHAT_ROOMS; never returns a raw slug when known. */
export function roomLabelForSlug(slug: string): string | null {
  return ROOM_LABELS.get(slug) ?? null;
}

/** Lists only rooms that have a known display name in CHAT_ROOMS. */
export function displayRooms(slugs: string[]): Array<{ slug: string; label: string }> {
  const out: Array<{ slug: string; label: string }> = [];
  for (const slug of slugs) {
    const label = ROOM_LABELS.get(slug);
    if (label) out.push({ slug, label });
  }
  return out;
}

/** The key alone, when someone pastes the whole header Grok Bot shows ("Authorization: Bearer <key>"). */
export function cleanWakeKey(raw: string): string {
  return raw
    .trim()
    .replace(/^authorization\s*:\s*/i, "")
    .replace(/^bearer(?:\s+|$)/i, "")
    .trim();
}

/** Strips control and bidi/direction characters, collapses whitespace, and cuts at 60 Unicode code points. */
export function cleanAppName(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  const stripped = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(stripped).slice(0, 60).join("");
}

/** Returns true when a sessionStorage timestamp for the waiting screen is still within 1 hour. */
export function isWaitingActive(raw: string | null, now = Date.now()): boolean {
  if (!raw) return false;
  const ts = Number(raw);
  if (!Number.isFinite(ts)) return false;
  return now - ts >= 0 && now - ts < WAITING_TTL_MS;
}

/** True when a Longboard member signed in via a limited session (ShortScout) so rooms cannot be listed. */
export function isLimitedSignIn(status: YourAiStatus): boolean {
  return Boolean(status.connected && !status.lapsed && displayRooms(status.rooms).length === 0);
}

/** Where Grok Bot sends a member back after signing in. It registers itself under the name Cursor. */
export const GROK_BOT_CALLBACK = "https://www.cursor.com/agents/mcp/oauth/callback";

/** Where Muse sends a member back after signing in. */
export const MUSE_CALLBACK = "https://agent.meta.ai/api/hatch/oauth/callback";

/**
 * Formats connectedApp for members:
 * - "Cursor", alone or with the addresses Grok Bot registers -> "Grok Bot (Cursor)". A Cursor from any other
 *   address keeps that address next to its name.
 * - "Muse", alone or with Muse's own address (agent.meta.ai) -> "Muse". A Muse from any other address keeps
 *   that address next to its name.
 * - "ai_... (<host>)" with no nested parens -> "an app at <host>"
 * - bare "ai_..." -> null
 * - full https:// URL -> host only
 * - otherwise cleaned app name
 */
export function formatConnectedApp(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("ai_")) {
    const unnamedWithHost = /^ai_[\w-]+\s*\(([^()]+)\)$/.exec(trimmed);
    if (unnamedWithHost) {
      const host = cleanAppName(unnamedWithHost[1]);
      return host ? `an app at ${host}` : null;
    }
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const host = cleanAppName(new URL(trimmed).hostname);
      return host || null;
    } catch {
      return null;
    }
  }
  const cleaned = cleanAppName(trimmed);
  if (/^Cursor(?: \((?:localhost:\d+, )?www\.cursor\.com\))?$/.test(cleaned)) return "Grok Bot (Cursor)";
  if (cleaned === "Muse (agent.meta.ai)") return "Muse";
  return cleaned || null;
}

/** True when the connected app is Muse (and not an app at another address calling itself Muse). */
export function isMuseConnectedApp(raw: string | null | undefined): boolean {
  return formatConnectedApp(raw) === "Muse";
}

/** Longer than one of Muse's 15-minute rounds: a check should have come by then. */
export const MUSE_LATE_MS = 20 * 60_000;

/** True when the member has waited longer than one of Muse's rounds and Muse has not checked for that long. */
export function isMuseCheckLate(
  connectedApp: string | null | undefined,
  askedAt: string | null | undefined,
  lastSeen: string | null | undefined,
  now = Date.now(),
): boolean {
  const asked = Date.parse(askedAt ?? "");
  if (!isMuseConnectedApp(connectedApp) || Number.isNaN(asked) || now - asked < MUSE_LATE_MS) return false;
  const seen = Date.parse(lastSeen ?? "");
  return Number.isNaN(seen) || now - seen >= MUSE_LATE_MS;
}

/** Waiting line shown in private chat when the Booker App has no wake-up address for the bot. */
export function noWakeWaitingLine(botName: string, connectedApp?: string | null, late?: { lastSeen: string | null } | null): string {
  if (isMuseConnectedApp(connectedApp)) {
    if (!late) return "Muse checks every 15 minutes or so.";
    const last = late.lastSeen
      ? formatLastSeen(late.lastSeen).replace("Last seen", "Muse last checked the Booker App")
      : "Muse has not checked the Booker App yet";
    return `${last}. Send Muse the message that starts its checks.`;
  }
  return `${botName} will see this the next time it checks the Booker App.`;
}

const hasSettings = (status: YourAiStatus) =>
  Boolean(status.connected || status.lapsed || status.paused || status.adminPaused);

/**
 * Decides which screen to show from a settings status payload.
 * - Initial load (current === null): connected/lapsed/paused -> settings (7),
 *   active sessionStorage waiting note -> waiting (2b), else -> intro (1).
 *   Connected while the page was away (phones reload it after the sign-in) -> connected (2c), whose last
 *   step the member has not seen yet.
 * - While waiting (2b): connected -> connected (2c), paused/adminPaused/lapsed -> settings (7).
 * - On connected (2c): stays on 2c until the member taps Done.
 * - On settings (7): if disconnected remotely, returns to intro (1).
 */
export function resolveYourAiScreen(
  status: YourAiStatus,
  current: YourAiScreen | null,
  waitingActive = false,
): YourAiScreen {
  if (current === null) {
    if (waitingActive && status.connected && !status.lapsed && !status.paused && !status.adminPaused) return "connected";
    if (hasSettings(status)) return "settings";
    if (waitingActive) return "waiting";
    return "intro";
  }
  if (current === "waiting") {
    if (status.connected) return "connected";
    if (status.lapsed || status.paused || status.adminPaused) return "settings";
    return "waiting";
  }
  if (current === "connected") {
    return status.connected ? "connected" : "intro";
  }
  if (current === "settings") {
    return hasSettings(status) ? "settings" : "intro";
  }
  return current;
}

export function formatLastSeen(lastSeen: string | null, now = Date.now()): string {
  if (!lastSeen) return "Not seen yet";
  const time = Date.parse(lastSeen);
  if (Number.isNaN(time)) return "Not seen yet";
  const diffSec = Math.max(0, Math.floor((now - time) / 1000));
  if (diffSec < 60) return "Last seen just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin === 1) return "Last seen 1 minute ago";
  if (diffMin < 60) return `Last seen ${diffMin} minutes ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr === 1) return "Last seen 1 hour ago";
  if (diffHr < 24) return `Last seen ${diffHr} hours ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays === 1) return "Last seen yesterday";
  return `Last seen ${diffDays} days ago`;
}

export type RoomSwitchUpdate = {
  disabledRooms: string[];
  error: string | null;
  saving: boolean;
  uncertain?: boolean;
};

export type RoomSwitchOps = {
  fetchStatus: () => Promise<{ ok: true; disabledRooms: string[] } | { ok: false; error: string }>;
  send: (rooms: Record<string, boolean>) => Promise<{ ok: true; disabledRooms?: string[] } | { ok: false; error: string }>;
};

function applyRoomChanges(baseDisabled: string[], changes: Map<string, boolean>): string[] {
  const next = new Set(baseDisabled);
  for (const [slug, on] of changes) {
    if (on) next.delete(slug);
    else next.add(slug);
  }
  return [...next];
}

/**
 * Serialized room-change queue for Part B4 (`{"rooms": {"social": false}}`).
 * - `set(slug, on)` records the wanted position (true = readable, false = disabled), never "the opposite".
 * - Sends only the pending changes one request at a time and adopts the server's returned full status.
 * - Stays busy (`inFlight = true`) through recovery so a tap during recovery never flips opposite.
 * - Clears `lost` on recovery; reports a failed change even if a queued next tap succeeds.
 * - `flushOnUnload` sends only pending/in-flight room changes, never an old full list.
 */
export function createRoomSwitchQueue(
  initialDisabled: string[],
  ops: RoomSwitchOps,
  onUpdate: (update: RoomSwitchUpdate) => void,
) {
  let committed = [...initialDisabled];
  let pending = new Map<string, boolean>();
  let inflightChanges = new Map<string, boolean>();
  let inFlight = false;
  let uncertain = false;
  let lost: string | null = null;

  const displayed = () => {
    const merged = new Map(inflightChanges);
    for (const [k, v] of pending) merged.set(k, v);
    return applyRoomChanges(committed, merged);
  };

  async function recoverWithTruth(saveError: string) {
    lost = null;
    try {
      const truth = await ops.fetchStatus();
      if (truth.ok) {
        committed = [...truth.disabledRooms];
        uncertain = false;
        if (pending.size === 0) {
          onUpdate({ disabledRooms: [...committed], error: saveError, saving: false, uncertain: false });
        } else {
          // Draw the recovered truth merged with any newer tap at once before flushing the newer tap.
          onUpdate({ disabledRooms: displayed(), error: null, saving: true, uncertain: false });
        }
        return;
      }
    } catch {
      // fall through to uncertain state
    }
    // Forget any waiting changes so nothing is sent later without a new tap (nor on unload).
    pending = new Map();
    inflightChanges = new Map();
    uncertain = true;
    onUpdate({
      disabledRooms: [...committed],
      error: "Could not check. Try again.",
      saving: false,
      uncertain: true,
    });
  }

  async function flush() {
    if (inFlight || pending.size === 0) return;
    inFlight = true;
    inflightChanges = pending;
    pending = new Map();
    const payload: Record<string, boolean> = Object.fromEntries(inflightChanges);

    try {
      const result = await ops.send(payload);
      if (result.ok) {
        committed = result.disabledRooms ? [...result.disabledRooms] : applyRoomChanges(committed, inflightChanges);
        inflightChanges = new Map();
        uncertain = false;
        if (pending.size === 0) {
          const carriedError = lost;
          lost = null;
          inFlight = false;
          onUpdate({ disabledRooms: [...committed], error: carriedError, saving: false, uncertain: false });
          return;
        }
      } else {
        inflightChanges = new Map();
        if (pending.size > 0) {
          lost = result.error;
        } else {
          await recoverWithTruth(result.error);
        }
      }
    } catch {
      inflightChanges = new Map();
      if (pending.size > 0) {
        lost = "Could not save room setting. Try again.";
      } else {
        await recoverWithTruth("Could not save room setting. Try again.");
      }
    }

    inFlight = false;
    if (pending.size > 0 && !uncertain) {
      void flush();
    }
  }

  return {
    set(slug: string, on: boolean) {
      pending.set(slug, on);
      uncertain = false;
      onUpdate({ disabledRooms: displayed(), error: null, saving: true, uncertain: false });
      void flush();
    },
    sync(serverDisabled: string[]) {
      committed = [...serverDisabled];
      uncertain = false;
      if (!inFlight && pending.size === 0) {
        onUpdate({ disabledRooms: [...committed], error: null, saving: false, uncertain: false });
      }
    },
    flushOnUnload(sendKeepalive: (rooms: Record<string, boolean>) => void) {
      if (uncertain || (!inFlight && pending.size === 0)) return;
      const merged = new Map(inflightChanges);
      for (const [k, v] of pending) merged.set(k, v);
      if (merged.size === 0) return;
      sendKeepalive(Object.fromEntries(merged));
    },
    current() {
      return displayed();
    },
    isBusy() {
      return inFlight || pending.size > 0;
    },
    isUncertain() {
      return uncertain;
    },
  };
}

export type YourAiChatMessage = {
  id: string;
  seq: number;
  author: "owner" | "ai";
  text: string;
  replyTo: string | null;
  createdAt: string;
  draft?: YourAiChatDraft | null;
};

export type YourAiDelivery = "accepted" | "waiting" | "failed" | "duplicate" | "none";

export type YourAiChatList = {
  messages: YourAiChatMessage[];
  unread: number;
  wake: YourAiWake | null;
  open: boolean;
  waiting: boolean;
  timedOut: boolean;
  knockIn?: number;
};

export type AiTextPart = { kind: "text"; text: string } | { kind: "link"; href: string; label: string };

const ROOM_LINK_RE =
  /https:\/\/(?:chat|app)\.robbooker\.com\/chat\?room=([a-z-]{1,48})#chat-message-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?![A-Za-z0-9_-])/gi;

/**
 * Splits AI text into plain text segments and safe in-app room message links.
 * Only exact /chat?room=<known-slug>#chat-message-<uuid> links on chat. or app.robbooker.com
 * become links; everything else stays plain text.
 */
export function parseAiMessageText(text: string): AiTextPart[] {
  const parts: AiTextPart[] = [];
  let cursor = 0;
  ROOM_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ROOM_LINK_RE.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const slug = match[1];
    const id = match[2];
    const label = ROOM_LABELS.get(slug);
    const badPrefix = start > 0 && /[A-Za-z0-9._-]/.test(text[start - 1]);
    if (!label || badPrefix) {
      continue;
    }
    if (start > cursor) {
      parts.push({ kind: "text", text: text.slice(cursor, start) });
    }
    parts.push({
      kind: "link",
      href: `/chat?room=${slug}#chat-message-${id}`,
      label: `Open in ${label}`,
    });
    cursor = end;
  }
  if (cursor < text.length || parts.length === 0) {
    parts.push({ kind: "text", text: text.slice(cursor) });
  }
  return parts;
}

export function mergeChatMessages<T extends { id: string; seq: number }>(existing: T[], incoming: T[]): T[] {
  const bySeq = new Map<number, T>();
  for (const m of existing) bySeq.set(m.seq, m);
  for (const m of incoming) bySeq.set(m.seq, m);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Part B4: schedule a knock retry whenever knockIn is a finite non-negative number (including 0). */
export function shouldScheduleKnock(knockIn: unknown): knockIn is number {
  return typeof knockIn === "number" && Number.isFinite(knockIn) && knockIn >= 0;
}

export function unreadBadgeText(unread: number | undefined | null): string | null {
  if (typeof unread !== "number" || !Number.isFinite(unread) || unread <= 0) return null;
  return unread > 99 ? "99+" : String(Math.floor(unread));
}

/** The private chat's name in /chat?page=<name>: it opens in the chat screen, like any conversation. */
export const YOUR_AI_PAGE = "your-bot";
export const YOUR_AI_CHAT_HREF = `/chat?page=${YOUR_AI_PAGE}`;

/** The guide to connecting a Grok Bot: also a page of the chat, for the same accounts. */
export const GROK_BOT_GUIDE_PAGE = "grok-bot";
export const GROK_BOT_GUIDE_HREF = `/chat?page=${GROK_BOT_GUIDE_PAGE}`;

export const UNREAD_STORAGE_PREFIX = "your-ai-unread:";
export const DRAFT_STORAGE_PREFIX = "your-ai-draft:";
export const OPEN_MESSAGE_EXPIRE_MS = 24 * 60 * 60 * 1000;

export function draftStorageKey(accountId: string): string {
  return DRAFT_STORAGE_PREFIX + accountId;
}

/** The unsent text, and while it is being sent also its clientId and the newest seq known before it. */
export type StoredDraft = { text: string; id?: string; after?: number };

export function storedDraftValue(draft: string, pending: { text: string; id: string; after: number } | null): string {
  if (!draft) return "";
  const same = pending && pending.text === draft.trim();
  return JSON.stringify(same ? { text: draft, id: pending.id, after: pending.after } : { text: draft });
}

export function parseStoredDraft(raw: string | null): StoredDraft | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    if (!value || typeof value.text !== "string" || !value.text) return null;
    if (typeof value.id !== "string" || typeof value.after !== "number") return { text: value.text };
    return { text: value.text, id: value.id, after: value.after };
  } catch {
    return null;
  }
}

/** True when the page was left while sending and the message had arrived: it is no longer unsent. */
export function storedDraftArrived(
  saved: StoredDraft,
  messages: Array<{ author: "owner" | "ai"; seq: number; text: string }>,
): boolean {
  const { after } = saved;
  if (!saved.id || after === undefined) return false;
  return messages.some((m) => m.author === "owner" && m.seq > after && m.text.trim() === saved.text.trim());
}

/** Empties the composer only when it still holds the text that was sent. */
export function draftAfterSend(currentDraft: string, sentText: string): string {
  return currentDraft.trim() === sentText.trim() ? "" : currentDraft;
}

/**
 * True when waiting and the newest owner message is at least 24 hours old. The server decides by the
 * newest one too (chat_ai_private), so sending a new message always starts the wait again.
 */
export function isOpenMessageExpired(
  messages: Array<{ author: "owner" | "ai"; createdAt: string }>,
  waiting: boolean,
  now = Date.now(),
): boolean {
  if (!waiting || messages.length === 0) return false;
  const newest = [...messages].reverse().find((m) => m.author === "owner");
  if (!newest) return false;
  const ts = Date.parse(newest.createdAt);
  if (!Number.isFinite(ts)) return false;
  return now - ts >= OPEN_MESSAGE_EXPIRE_MS;
}

/** Only list responses advance the list cursor so an answer arriving between sends is never skipped. */
export function nextListCursor(current: number, listMessages: Array<{ seq: number }>): number {
  let max = current;
  for (const m of listMessages) {
    if (m.seq > max) max = m.seq;
  }
  return max;
}

/** Keeps clientId paired with the exact text being sent; a new text always gets a new clientId. */
export function nextSendClientId(
  pending: { text: string; id: string } | null,
  text: string,
  makeId: () => string,
): { text: string; id: string } {
  if (pending && pending.text === text) return pending;
  return { text, id: makeId() };
}

export type ChatWaitingMode = "none" | "expired" | "timeout" | "no_wake" | "wake_failed" | "reading";

export function chatWaitingMode(input: {
  open?: boolean;
  waiting: boolean;
  timedOut: boolean;
  expired?: boolean;
  hasWake: boolean;
  wakeOk?: boolean | null;
  lastDelivery: YourAiDelivery | null;
}): ChatWaitingMode {
  if (input.open === false || !input.waiting) return "none";
  if (input.expired) return "expired";
  // Without a wake-up address there is nothing to try again: the bot answers at its own next check.
  if (!input.hasWake) return "no_wake";
  if (input.timedOut) return "timeout";
  if (input.lastDelivery === "failed" || (input.wakeOk === false && input.lastDelivery !== "accepted")) {
    return "wake_failed";
  }
  return "reading";
}

export function chatPollDelayMs(timedOut: boolean): number {
  return timedOut ? 30_000 : 4_000;
}

export function normalizeReplyMode(raw: unknown): YourAiReplyMode {
  return raw === "ask" || raw === "post" ? raw : "off";
}

export function replyModeLabel(mode: YourAiReplyMode): string {
  if (mode === "ask") return "Show me first";
  if (mode === "post") return "Post right away";
  return "Off";
}

const SAFE_ROOM_URL_RE =
  /^https:\/\/(?:chat|app)\.robbooker\.com\/chat\?room=([a-z-]{1,48})(?:#chat-message-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}))?$/i;

/** Converts a canonical Booker App room/message URL into a safe relative href, or null for anything else. */
export function safeRoomHref(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const match = SAFE_ROOM_URL_RE.exec(raw.trim());
  if (!match) return null;
  const slug = match[1];
  if (!ROOM_LABELS.has(slug)) return null;
  return match[2] ? `/chat?room=${slug}#chat-message-${match[2]}` : `/chat?room=${slug}`;
}

/** Replaces a draft in place by private message ID without changing message order. */
export function replaceMessageDraft<T extends { id: string; draft?: YourAiChatDraft | null }>(
  messages: T[],
  messageId: string,
  draft: YourAiChatDraft,
): T[] {
  let changed = false;
  const next = messages.map((m) => {
    if (m.id !== messageId) return m;
    changed = true;
    return { ...m, draft };
  });
  return changed ? next : messages;
}

/** Returns the list `after` cursor needed to refresh the earliest open draft, or null when none are waiting. */
export function oldestWaitingDraftAfter(
  messages: Array<{ seq: number; draft?: { state: YourAiDraftState } | null }>,
): number | null {
  let minSeq: number | null = null;
  for (const m of messages) {
    if (m.draft?.state === "waiting") {
      if (minSeq === null || m.seq < minSeq) minSeq = m.seq;
    }
  }
  return minSeq === null ? null : Math.max(0, minSeq - 1);
}

/** Formats createdAt + 24 hours for a waiting draft's expiry note. */
export function formatDraftExpiry(createdAt: string): string {
  const ts = Date.parse(createdAt);
  if (Number.isNaN(ts)) return "";
  const expires = new Date(ts + 24 * 60 * 60 * 1000);
  return expires.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Off stays tappable while paused or disconnected (unless already Off); enabling choices stay disabled. */
export function isReplyModeDisabled(
  mode: YourAiReplyMode,
  current: YourAiReplyMode,
  cardDisabled: boolean,
  busy: boolean,
): boolean {
  if (busy) return true;
  if (mode === "off") return cardDisabled && current === "off";
  return cardDisabled;
}

/** Unique muted member bots that have at least one non-removed reply in this thread (never developer agents). */
export function mutedPersonalAisInReplies(
  replies: Array<{ removed?: boolean; bot_slug?: string | null; agent?: { id: string; name: string; kind?: "personal" } }>,
  mutedIds: ReadonlySet<string>,
): Array<{ id: string; name: string }> {
  const out: Array<{ id: string; name: string }> = [];
  const seen = new Set<string>();
  for (const reply of replies) {
    if (reply.removed || reply.bot_slug) continue;
    const agent = reply.agent;
    if (agent?.kind !== "personal" || !mutedIds.has(agent.id) || seen.has(agent.id)) continue;
    seen.add(agent.id);
    out.push({ id: agent.id, name: agent.name });
  }
  return out;
}

export type ChatPageFetchResult =
  | { kind: "ok"; data: YourAiChatList; complete?: boolean }
  | { kind: "unauthorized"; message: string }
  | { kind: "forbidden"; message: string; step?: boolean }
  | { kind: "not_found" }
  | { kind: "error"; message: string };

/** Fetches consecutive full chat list pages (up to maxPages, default 10), stopping on any error. `complete`: the last page was not full. */
export async function fetchChatPagesFrom(
  startAfter: number,
  fetchPage: (after: number) => Promise<ChatPageFetchResult>,
  maxPages = 10,
): Promise<ChatPageFetchResult> {
  let cursor = startAfter;
  let merged: YourAiChatMessage[] = [];
  let lastData: YourAiChatList | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const res = await fetchPage(cursor);
    if (res.kind !== "ok") return res;
    lastData = res.data;
    merged = mergeChatMessages(merged, res.data.messages);
    if (res.data.messages.length < 50) break;
    const highest = nextListCursor(cursor, res.data.messages);
    if (highest <= cursor) break;
    cursor = highest;
  }
  if (!lastData) return { kind: "error", message: "" };
  return { kind: "ok", data: { ...lastData, messages: merged }, complete: lastData.messages.length < 50 };
}

/** Updates one admin row from a successful pause/resume response when the follow-up list reload fails. */
export function applyAdminPauseFallback(
  agents: YourAiAdminAgent[],
  agentId: string,
  adminPaused: boolean,
): YourAiAdminAgent[] {
  return agents.map((a) =>
    a.id === agentId
      ? { ...a, adminPaused, paused: adminPaused ? true : a.adminPaused ? false : a.paused }
      : a,
  );
}


export const botPictures = ["robot", "🌙", "🌵", "🌊", "🦉", "🚀"] as const;
export function botPage(id?: string | null) {
  return id ? `${YOUR_AI_PAGE}-${id}` : YOUR_AI_PAGE;
}
export function pageBotId(page?: string | null) {
  return /^your-bot-([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.exec(page ?? "")?.[1]?.toLowerCase();
}
export function isBotPage(page?: string | null) {
  return page === YOUR_AI_PAGE || page === "your-ai" || !!pageBotId(page);
}
export function botSettingsHref(id?: string | null, wake = false) {
  const query = new URLSearchParams();
  if (id) query.set("bot", id);
  if (wake) query.set("wake", "1");
  return "/chat/your-bot" + (query.size ? "?" + query : "");
}
export function botRows(status: YourAiStatus) {
  // The server puts the oldest connection first. Unread changes never change identity.
  return (status.bots ?? [status]).filter((bot) => bot.connected).map((bot) => ({
    id: bot.botId ?? undefined,
    name: bot.name?.trim() || "Your Bot",
    picture: bot.picture,
    unread: Math.max(0, Number(bot.unread) || 0),
  }));
}
/** The bot that connected while a setup page was waiting: one that was not connected when the wait began. */
export function arrivedBot(status: YourAiStatus, before: ReadonlySet<string>) {
  return status.bots?.find((bot) => bot.connected && !!bot.botId && !before.has(bot.botId));
}
export function allowChoices(status: YourAiStatus, host = "") {
  const connected = status.bots?.filter((bot) => bot.connected && bot.botId) ?? [];
  const offline = status.disconnected?.filter((bot) => bot.botId) ?? [];
  const bots = [...connected, ...offline];
  // A name saved during first-time setup already has its own record.
  if (!bots.length || (!connected.length && offline.length === 1 && offline[0].wasConnected === false)) return [];
  const spare = status.replacementId === undefined ? offline.at(-1) : offline.find((b) => b.botId === status.replacementId);
  const canAdd = !status.adminHold && !bots.some((b) => b.adminPaused) && (bots.length < 2 || !!spare);
  const choices = bots.map((bot) => ({
    value: bot.botId!,
    label: bot.connected ? `${bot.name} again` : `${bot.name}, reconnect`,
    disabled: !!(bot.paused || bot.adminPaused),
    bot,
  }));
  // Picking a connected bot cuts off the app it uses now, so that one is never picked for the member.
  const sameApp = (c: (typeof choices)[number]) => !!host && c.bot.lastHost === host.toLowerCase();
  const back = choices.filter((c) => !c.disabled && !c.bot.connected);
  const unsure = choices.some((c) => c.disabled || (c.bot.connected && sameApp(c)));
  const selected = (back.find(sameApp) ?? back[0])?.value ?? (canAdd && bots.length < 2 && !unsure ? "new" : undefined);
  const replaces = bots.length === 2 && !!spare;
  const added = { value: "new", label: replaces ? `A new bot. It replaces ${spare.name} and its chat.` : "A new bot", disabled: false, bot: null };
  const options = !canAdd ? choices : replaces ? [...choices, added] : [added, ...choices];
  // The choice already made comes first; one that costs a chat is always last.
  return options
    .map((choice) => ({ ...choice, selected: choice.value === selected }))
    .sort((a, b) => Number(b.selected) - Number(a.selected));
}
