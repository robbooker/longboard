// Live direct messages over Ably ("instant DMs for every sign-in").
//
// Rooms have had live updates over Ably for a while; DMs rode Supabase Realtime, which a
// ShortScout (cookie) sign-in cannot use, so those members polled. Now every sign-in hears of a
// DM change the same way:
//
// - Each member has ONE private channel, named by their member id (chatDmSignalChannel). The
//   token a member gets (/api/chat/realtime-token) grants "subscribe" on exactly that one name,
//   never a pattern and never anyone else's, and nobody may publish on it from a browser.
// - When a DM changes, the SERVER works out who is in that conversation at that moment and
//   publishes a signal to each of those members' channels. Who hears of a change is decided per
//   event on the server, not by a list of conversations baked into a token: a conversation that
//   began after the token was issued needs no new token, and there is no conversation right to
//   take back when someone is blocked.
// - The signal carries no message text, no names and no ids of people or messages: only "this
//   conversation changed, and roughly how" (ChatDmSignal). The window then reads through the
//   existing signed-in DM routes, which decide what this person may see.
//
// Kept out of the DMs area (docs/chat-area-walls.md): this is shared realtime plumbing that the
// token route, the publish helper and the chat's update provider all use.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Inside the chat key's `private:chat:room:*` capability, and not a room, typing or `dm.` name. */
export const CHAT_DM_SIGNAL_PREFIX = "private:chat:room:inbox.";
/** One member's private DM signal channel. */
export const chatDmSignalChannel = (memberId: string) => `${CHAT_DM_SIGNAL_PREFIX}${memberId.toLowerCase()}`;
export const isChatDmSignalChannel = (channel: string) =>
  channel.startsWith(CHAT_DM_SIGNAL_PREFIX) && UUID.test(channel.slice(CHAT_DM_SIGNAL_PREFIX.length));

/** CHAT_DM_LIVE=off: no DM signal is published and new tokens carry no DM signal channel. */
export const chatDmLiveEnabled = (value: string | undefined) => value !== "off";

export const CHAT_DM_SIGNAL_EVENT = "dm";
/**
 * What changed, coarsely. "message": a new DM (or a new request). "conversation": a request was
 * accepted, declined, or a block changed. "read": this member's own read position moved.
 */
export const CHAT_DM_CHANGES = ["message", "edit", "delete", "reaction", "read", "conversation"] as const;
export type ChatDmChange = (typeof CHAT_DM_CHANGES)[number];
/** Everything a DM signal carries. No text, no names, no member or message ids. */
export type ChatDmSignal = { kind: "dm"; conversationId: string; change: ChatDmChange };

/** The signal for one change, built from scratch so nothing else can ride along; null if invalid. */
export function chatDmSignal(conversationId: unknown, change: unknown): ChatDmSignal | null {
  if (typeof conversationId !== "string" || !UUID.test(conversationId)) return null;
  if (!CHAT_DM_CHANGES.includes(change as ChatDmChange)) return null;
  return { kind: "dm", conversationId: conversationId.toLowerCase(), change: change as ChatDmChange };
}

/** A received signal, or null for anything that is not one (it is only ever a reason to re-read). */
export function parseChatDmSignal(data: unknown): ChatDmSignal | null {
  const value = data as Partial<ChatDmSignal> | null;
  return value && typeof value === "object" && value.kind === "dm" ? chatDmSignal(value.conversationId, value.change) : null;
}

/**
 * Who hears of a change. The other member is told only of changes they are meant to see: a
 * message, an edit, a delete, a reaction, an accepted request. A read position, a decline and a
 * block are the actor's own business: only their own windows are told, so the moment someone
 * reads, declines or blocks is never signalled to the other member.
 */
export type ChatDmAudience = "both" | "actor";
export function chatDmAudience(action: string): { change: ChatDmChange; audience: ChatDmAudience } | null {
  switch (action) {
    case "request":
    case "send":
      return { change: "message", audience: "both" };
    case "edit":
      return { change: "edit", audience: "both" };
    case "delete":
      return { change: "delete", audience: "both" };
    case "reaction":
      return { change: "reaction", audience: "both" };
    case "accept":
      return { change: "conversation", audience: "both" };
    case "decline":
    case "block":
    case "unblock":
      return { change: "conversation", audience: "actor" };
    case "read":
      return { change: "read", audience: "actor" };
    default:
      // "report" and "settings" change nothing either member's DM list shows.
      return null;
  }
}

/** The DM signal channel a token may subscribe to (there is at most one), or null. */
export function chatDmSignalChannelOf(capability: string | Record<string, unknown> | null | undefined): string | null {
  let parsed: unknown = capability;
  if (typeof capability === "string") {
    try {
      parsed = JSON.parse(capability || "{}");
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  for (const [channel, ops] of Object.entries(parsed as Record<string, unknown>))
    if (isChatDmSignalChannel(channel) && Array.isArray(ops) && ops.includes("subscribe")) return channel;
  return null;
}

/** How this window's live DM signals stand (the same words as the rooms' Ably link). */
export type ChatDmLink = "pending" | "off" | "live" | "down";

/**
 * A DM change this window just made, as the server's answer names it (`dmSignal`): the server
 * has published a signal for it, so this window's own copy should arrive within moments.
 */
export type ChatDmExpected = { conversationId: string; change: ChatDmChange };
export function parseChatDmExpected(value: unknown): ChatDmExpected | null {
  const v = value as Partial<ChatDmExpected> | null;
  const signal = v && typeof v === "object" ? chatDmSignal(v.conversationId, v.change) : null;
  return signal ? { conversationId: signal.conversationId, change: signal.change } : null;
}
/** Window event: a DM change by this window was answered with `dmSignal` (detail: ChatDmExpected). */
export const CHAT_DM_EXPECT_EVENT = "chat-dm-signal-expected";
/** Call with the parsed answer of any DM change this window made; a no-op without `dmSignal`. */
export function noteChatDmSignalExpected(result: unknown) {
  if (typeof window === "undefined" || !result || typeof result !== "object") return;
  const detail = parseChatDmExpected((result as { dmSignal?: unknown }).dmSignal);
  if (detail) window.dispatchEvent(new CustomEvent<ChatDmExpected>(CHAT_DM_EXPECT_EVENT, { detail }));
}

/** A window's own signal must come back within this long, or DM signals are not trusted. */
export const CHAT_DM_ECHO_MS = 5000;
type DmHealthEnv = {
  now: () => number;
  changed: (healthy: boolean) => void;
  setTimeout?: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout?: (timer: ReturnType<typeof setTimeout>) => void;
};
/**
 * Whether this window may trust its DM signals. An attached channel alone proves nothing: the
 * server may have stopped publishing (CHAT_DM_LIVE=off, a failing publish) while the channel
 * stays attached. Two proofs are kept:
 *  - the server's word: every batched read answers `dmLive`; false means "not publishing";
 *  - the echo: a DM change this window made (the server says it published one) must come back
 *    on the window's own channel within CHAT_DM_ECHO_MS. If it does not, signals are not trusted
 *    until one is seen again.
 * While not healthy the window is on the fast poll, exactly as when Ably is down.
 */
export class ChatDmSignalHealth {
  private pending: Array<{ key: string; due: number }> = [];
  // Signals nobody awaited yet: the signal can overtake the answer that announces it.
  private early: Array<{ key: string; at: number }> = [];
  private missed = false;
  private serverOff = false;
  private timer?: ReturnType<typeof setTimeout>;
  private last = true;
  constructor(private env: DmHealthEnv) {}
  get healthy() {
    return !this.missed && !this.serverOff;
  }
  /** The server answered a DM change by this window with `dmSignal`. */
  expect(expected: ChatDmExpected) {
    const key = `${expected.conversationId}:${expected.change}`,
      now = this.env.now();
    this.early = this.early.filter((item) => now - item.at < CHAT_DM_ECHO_MS);
    const came = this.early.findIndex((item) => item.key === key);
    if (came >= 0) return void this.early.splice(came, 1);
    this.pending.push({ key, due: now + CHAT_DM_ECHO_MS });
    this.arm();
  }
  /**
   * A signal arrived (signals flow again). True when it is this window's own "read" coming
   * back: only this member's own windows ever cause one, and the window that made it has already
   * refreshed, so it need not read again. Every other signal is a reason to read.
   */
  signal(signal: ChatDmSignal): boolean {
    const key = `${signal.conversationId}:${signal.change}`;
    const index = this.pending.findIndex((item) => item.key === key);
    if (index >= 0) this.pending.splice(index, 1);
    else {
      this.early.push({ key, at: this.env.now() });
      if (this.early.length > 20) this.early.shift();
    }
    this.missed = false;
    this.report();
    return index >= 0 && signal.change === "read";
  }
  /** The server's `dmLive` on a batched read. */
  server(live: boolean) {
    this.serverOff = !live;
    this.report();
  }
  /** The channel is not live (Ably down, not offered): nothing is expected, nothing was missed. */
  reset() {
    this.pending = [];
    this.early = [];
    this.missed = false;
    this.disarm();
    this.report();
  }
  stop() {
    this.pending = [];
    this.disarm();
  }
  private arm() {
    if (this.timer !== undefined || !this.pending.length) return;
    const wait = Math.max(0, Math.min(...this.pending.map((item) => item.due)) - this.env.now());
    this.timer = (this.env.setTimeout ?? setTimeout)(() => {
      this.timer = undefined;
      const now = this.env.now();
      const overdue = this.pending.filter((item) => item.due <= now);
      if (overdue.length) {
        this.pending = this.pending.filter((item) => item.due > now);
        this.missed = true;
        this.report();
      }
      this.arm();
    }, wait + 1);
  }
  private disarm() {
    if (this.timer !== undefined) (this.env.clearTimeout ?? clearTimeout)(this.timer);
    this.timer = undefined;
  }
  private report() {
    if (this.last === this.healthy) return;
    this.last = this.healthy;
    this.env.changed(this.last);
  }
}
