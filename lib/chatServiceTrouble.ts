/**
 * Whether the chat's background reads (POST /api/chat/updates) have kept failing for a while.
 *
 * One failed read means nothing: a deploy, a slow moment, a phone changing networks. The notice
 * is for trouble that lasts: at least CHAT_TROUBLE_MIN_FAILURES failed reads in a row, with no
 * good one between them, over at least CHAT_TROUBLE_AFTER_MS. The first good read clears it.
 *
 * A failure here is the server not answering, or answering 5xx. "Signed out" and "not allowed"
 * answers are real answers and are not counted either way. Display only: it changes no access.
 */
export const CHAT_TROUBLE_AFTER_MS = 45_000;
export const CHAT_TROUBLE_MIN_FAILURES = 3;
export const CHAT_TROUBLE_NOTICE =
  "The chat is having trouble on our side. New messages may be late. Your account is fine.";

export type ChatServiceTrouble = ReturnType<typeof createChatServiceTrouble>;

export function createChatServiceTrouble({ now = () => Date.now() }: { now?: () => number } = {}) {
  let firstFailureAt: number | null = null;
  let failures = 0;
  let trouble = false;
  const listeners = new Set<() => void>();
  const set = (next: boolean) => {
    if (next === trouble) return;
    trouble = next;
    listeners.forEach((listener) => listener());
  };
  return {
    /** One background read finished: true when the server answered it, false when it could not. */
    record(ok: boolean) {
      if (ok) {
        firstFailureAt = null;
        failures = 0;
        set(false);
        return;
      }
      const at = now();
      firstFailureAt ??= at;
      failures++;
      set(failures >= CHAT_TROUBLE_MIN_FAILURES && at - firstFailureAt >= CHAT_TROUBLE_AFTER_MS);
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
