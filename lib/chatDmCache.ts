import type { DirectMessage } from "./chatDirectMessages";
export type DmSnapshot = { messages: DirectMessage[]; hasMore: boolean; draft: string; scrollTop: number };
/**
 * A read of one conversation answered "signed out" (401), "not allowed" (403) or "not there" (404)
 * in the chat's own words: this member may not see it now, so nothing kept from it may stay on
 * screen or in the cache. Everything else is a failed load and the rows and draft stay:
 * - offline, busy, a server error;
 * - a 401/403/404 that is not the chat's own answer (appError false: a firewall, proxy or
 *   mid-deploy page);
 * - "message_not_found": one message is gone (the unread marker on open, say), not the conversation.
 */
export const dmReadRefused = (status: number | null | undefined, appError = true, error = "") =>
  appError && error !== "message_not_found" && (status === 401 || status === 403 || status === 404);
/**
 * Which answer about a conversation is newer. Each read takes a number when it starts; a refusal
 * that started before the latest good read of the same conversation is out of date and is ignored,
 * so a slow "not allowed" cannot wipe what a later read was allowed to show.
 */
export class DmReadOrder {
  private clock = 0;
  private good = new Map<string, number>();
  start() {
    return ++this.clock;
  }
  answered(id: string, started: number) {
    if ((this.good.get(id) ?? 0) < started) this.good.set(id, started);
  }
  outdated(id: string, started: number) {
    return (this.good.get(id) ?? 0) > started;
  }
  reset() {
    this.good.clear();
  }
}
/** Private, component-owned LRU. Reads never extend the five-minute freshness lease. */
export class ChatDmCache {
  private owner: string;
  private rows = new Map<string, { value: DmSnapshot; expires: number }>();
  constructor(
    owner: string,
    private readonly limit = 6,
    private readonly ttl = 300_000,
  ) {
    this.owner = owner;
  }
  reset(owner: string) {
    this.rows.clear();
    this.owner = owner;
  }
  get(owner: string, id: string, now = Date.now()): DmSnapshot | undefined {
    if (owner !== this.owner) {
      this.reset(owner);
      return;
    }
    const row = this.rows.get(id);
    if (!row) return;
    this.rows.delete(id);
    if (row.expires <= now) return;
    this.rows.set(id, row);
    return { ...row.value, messages: [...row.value.messages] };
  }
  put(owner: string, id: string, value: DmSnapshot, now = Date.now()) {
    if (owner !== this.owner) this.reset(owner);
    this.rows.delete(id);
    this.rows.set(id, {
      value: {
        ...value,
        messages: value.messages.slice(-300),
        hasMore: value.hasMore || value.messages.length > 300,
      },
      expires: now + this.ttl,
    });
    while (this.rows.size > this.limit) this.rows.delete(this.rows.keys().next().value!);
  }
  delete(id: string) {
    this.rows.delete(id);
  }
  retain(ids: Set<string>) {
    for (const id of this.rows.keys()) if (!ids.has(id)) this.rows.delete(id);
  }
}
