/**
 * Whether the chat's background reads (POST /api/chat/updates) have kept failing for a while.
 *
 * One failed read means nothing: a deploy, a slow moment, a phone changing networks. The notice
 * is for trouble that lasts: at least CHAT_TROUBLE_MIN_FAILURES failed reads in a row, with no
 * good one between them, over at least CHAT_TROUBLE_AFTER_MS. The first good read clears it.
 *
 * A failure here is the server answering 5xx: the chat itself saying it has trouble. A request
 * that got no answer at all (or timed out) is not counted either way, because that is just as
 * likely the member's own connection (dead Wi-Fi, a sign-in page in a hotel) and the notice says
 * "on our side". "Signed out" and "not allowed" answers are not counted either.
 *
 * Failures only add up while they keep coming: one more than CHAT_TROUBLE_MAX_GAP_MS after the
 * last starts the count again, and so does the tab coming back into view (reset), so an old
 * failure from before a sleep cannot combine with two quick ones on waking.
 * Display only: it changes no access.
 */
export const CHAT_TROUBLE_MAX_GAP_MS = 60_000;
export const CHAT_TROUBLE_AFTER_MS = 45_000;
export const CHAT_TROUBLE_MIN_FAILURES = 3;
export const CHAT_TROUBLE_NOTICE =
  "The chat is having trouble on our side. New messages may be late. Your account is fine.";

export type ChatServiceTrouble = ReturnType<typeof createChatServiceTrouble>;

export function createChatServiceTrouble({ now = () => Date.now() }: { now?: () => number } = {}) {
  let firstFailureAt: number | null = null;
  let lastFailureAt = 0;
  let failures = 0;
  let trouble = false;
  const listeners = new Set<() => void>();
  const set = (next: boolean) => {
    if (next === trouble) return;
    trouble = next;
    listeners.forEach((listener) => listener());
  };
  return {
    /** One background read was answered: true for a good answer, false for a 5xx. */
    record(ok: boolean) {
      if (ok) {
        firstFailureAt = null;
        failures = 0;
        set(false);
        return;
      }
      const at = now();
      if (firstFailureAt !== null && at - lastFailureAt > CHAT_TROUBLE_MAX_GAP_MS) {
        firstFailureAt = null;
        failures = 0;
      }
      firstFailureAt ??= at;
      lastFailureAt = at;
      failures++;
      set(failures >= CHAT_TROUBLE_MIN_FAILURES && at - firstFailureAt >= CHAT_TROUBLE_AFTER_MS);
    },
    /** Start again from nothing (the tab came back into view): what was counted before is too old. */
    reset() {
      firstFailureAt = null;
      failures = 0;
      set(false);
    },
    current: () => trouble,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
