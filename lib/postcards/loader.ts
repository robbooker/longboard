import { CARDS_PER_REQUEST } from "./card";
export const CARDS_RETRY_MS = 2000;

// Each endpoint gets its own queue, retry state and cache.
export function cardLoader<Card>(endpoint: string) {
  const cache = new Map<string, Promise<Card | null>>();
  /** For each card being loaded: whether a card that asked for it is still mounted. */
  const wanted = new Map<string, Array<() => boolean>>();
  let waiting: Map<string, (pick: Card | null) => void> | null = null;

  /** The cards of one request by message id, or null when the request failed. */
  const ask = (ids: string[]): Promise<Record<string, Card> | null> =>
    fetch(`${endpoint}?messages=${ids.join(",")}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return null;
        const body = (await response.json()) as {
          picks?: Record<string, Card>;
          postcards?: Record<string, Card>;
        };
        return { ...body.postcards, ...body.picks };
      })
      .catch(() => null);

  function send() {
    const batch = waiting;
    waiting = null;
    if (!batch) return;
    const ids = [...batch.keys()];
    for (let i = 0; i < ids.length; i += CARDS_PER_REQUEST) {
      const part = ids.slice(i, i + CARDS_PER_REQUEST);
      void ask(part)
        .then(async (picks) => {
          if (picks) return picks;
          // One more try, and only one: for the cards still mounted, while the tab is being looked at.
          await new Promise((resolve) => setTimeout(resolve, CARDS_RETRY_MS));
          const visible = typeof document !== "undefined" && document.visibilityState === "visible";
          const again = visible ? part.filter((id) => wanted.get(id)?.some((mounted) => mounted())) : [];
          return again.length ? ask(again) : null;
        })
        .then((picks) => {
          for (const id of part) {
            wanted.delete(id);
            batch.get(id)?.(picks?.[id] ?? null);
          }
        });
    }
  }

  /**
   * One post's card, or null when it can't be read (the post's plain text shows instead).
   * `mounted` says whether the card asking is still on the page, for the one retry after a failure.
   */
  function load(messageId: string, mounted: () => boolean = () => true): Promise<Card | null> {
    let entry = cache.get(messageId);
    if (!entry) {
      wanted.set(messageId, []);
      entry = new Promise<Card | null>((resolve) => {
        if (!waiting) {
          waiting = new Map();
          setTimeout(send, 0);
        }
        waiting.set(messageId, resolve);
      });
      // A failure is tried again the next time the card mounts.
      entry.then((pick) => {
        if (!pick) cache.delete(messageId);
      });
      cache.set(messageId, entry);
    }
    wanted.get(messageId)?.push(mounted);
    return entry;
  }

  function forget() {
    cache.clear();
    wanted.clear();
    waiting = null;
  }
  return { load, forget };
}
