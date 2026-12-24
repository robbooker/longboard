// The Booker Stock Club card's loader (browser): every card that mounts in the same moment is
// asked for in one request, and a card already loaded on this page is not asked for again.
import { CLUB_CARDS_PER_REQUEST, type ClubPick } from "@/lib/stockClub";

const cache = new Map<string, Promise<ClubPick | null>>();
let waiting: Map<string, (pick: ClubPick | null) => void> | null = null;

function send() {
  const batch = waiting;
  waiting = null;
  if (!batch) return;
  const ids = [...batch.keys()];
  for (let i = 0; i < ids.length; i += CLUB_CARDS_PER_REQUEST) {
    const part = ids.slice(i, i + CLUB_CARDS_PER_REQUEST);
    fetch(`/api/chat/club/pick?messages=${part.join(",")}`, { cache: "no-store" })
      .then(async (response) => (response.ok ? (((await response.json()) as { picks?: Record<string, ClubPick> }).picks ?? null) : null))
      .catch(() => null)
      .then((picks) => {
        for (const id of part) batch.get(id)?.(picks?.[id] ?? null);
      });
  }
}

/** One post's card, or null when it can't be read (the post's plain text shows instead). */
export function loadClubPick(messageId: string): Promise<ClubPick | null> {
  let entry = cache.get(messageId);
  if (!entry) {
    entry = new Promise<ClubPick | null>((resolve) => {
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
  return entry;
}

export function forgetClubPicksForTests() {
  cache.clear();
  waiting = null;
}
