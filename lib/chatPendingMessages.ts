/** Local delivery state is deliberately separate from server message/read cursors. */
export type PendingChatMessage = {
  ownerId: string;
  scope: string;
  clientId: string;
  action: "send" | "request";
  targetId: string;
  body: string;
  attachmentIds: string[];
  createdAt: string;
  /** "waiting": typed offline, kept in the device outbox (lib/chatOutbox) until the signal returns. */
  status: "sending" | "failed" | "sent" | "waiting";
  /** Also saved in the device outbox, so it survives a reload. */
  stored?: boolean;
  /** True while a queued/waiting message is actively attempting delivery. */
  retrying?: boolean;
  /** True when failed permanently (non-retryable 4xx). */
  permanent?: boolean;
  /** True when failed due to HTTP 401 (signed out); offers "Try again". */
  authRequired?: boolean;
  error?: string;
  serverId?: string;
  /** "Make clearer" metadata; sent only with the sender's own request and stored sender-only. */
  clarity?: {
    original: string;
    suggested: string | null;
    intent: string | null;
    whyChanged: string | null;
    ambiguityNote: string | null;
    usedSuggestion: boolean;
  };
};
export type ConfirmedChatMessage = { id: string; client_id?: string | null; revision?: number };
export function pendingForScope(rows: PendingChatMessage[], ownerId: string, scope: string | null) {
  return rows.filter((row) => row.ownerId === ownerId && row.scope === scope);
}
export function reconcilePendingMessages(
  rows: PendingChatMessage[],
  ownerId: string,
  scope: string,
  confirmed: ConfirmedChatMessage[],
) {
  const ids = new Set(confirmed.map((message) => message.id));
  const clients = new Set(confirmed.map((message) => message.client_id).filter(Boolean));
  return rows.filter(
    (row) =>
      row.ownerId !== ownerId ||
      row.scope !== scope ||
      (!clients.has(row.clientId) && (!row.serverId || !ids.has(row.serverId))),
  );
}
export function mergeConfirmedMessages<T extends ConfirmedChatMessage>(current: T[], incoming: T[]): T[] {
  const merged = new Map(current.map((message) => [message.id, message]));
  for (const incomingMessage of incoming) {
    const previous = merged.get(incomingMessage.id);
    if ((previous?.revision ?? 0) > (incomingMessage.revision ?? 0)) continue;
    // #436: a realtime or catch-up row never carries the Gainers headline (only history reads
    // attach it): an unchanged alert keeps the one it has.
    const news = (previous as { gainers_news?: unknown } | undefined)?.gainers_news;
    const message =
      news &&
      !("gainers_news" in incomingMessage) &&
      (previous?.revision ?? 0) === (incomingMessage.revision ?? 0)
        ? { ...incomingMessage, gainers_news: news }
        : incomingMessage;
    // An unchanged message keeps its object, so a refresh of a long conversation does not
    // re-render every row that shows one.
    if (
      previous &&
      (previous.revision ?? 0) === (message.revision ?? 0) &&
      JSON.stringify(previous) === JSON.stringify(message)
    )
      continue;
    merged.set(message.id, message);
  }
  return [...merged.values()];
}
