// The member's watchlist on this device. The account keeps the list itself; here are a copy, and the
// changes the account has not got yet. A change is one stock added or removed, never the whole list,
// so two devices do not undo each other. The copy belongs to one account: it is not shown, and nothing
// is sent, until the account that is signed in has said who it is.
import { MOST_CHANGES, watchable, withChanges, type Change } from "./quotes";

const WATCH = "liveChart.watchlist", CHANGED = "liveChart.watchlist.changed", PATH = "/api/chat/live-chart/watchlist";
type Waiting = Change & { id: string };
type Kept = { owner: string | null; symbols: string[]; changes: Waiting[]; open: boolean };
export type Watch = { symbols: string[]; open: boolean };

let me: string | null = null;
/** Changes made on this page before the account had said who it is: they are that account's. */
const early = new Set<string>();
/** Used instead of the device's storage once that refused a change: the list then lasts until the page is closed. */
let held: Kept | null = null;

const waiting = (one: unknown): one is Waiting => {
  const c = one as Waiting | null;
  return !!c && typeof c.id === "string" && typeof c.add === "boolean" && !!watchable([c.symbol]);
};
function kept(): Kept {
  if (held) return held;
  try {
    const { owner, symbols, changes, open } = JSON.parse(localStorage.getItem(WATCH) ?? "{}");
    return { owner: typeof owner === "string" ? owner : null, symbols: watchable(symbols) ?? [], changes: Array.isArray(changes) ? changes.filter(waiting) : [], open: open === true };
  } catch {
    return { owner: null, symbols: [], changes: [], open: false };
  }
}
function keep(next: Partial<Kept>) {
  const all = { ...kept(), ...next };
  try {
    localStorage.setItem(WATCH, JSON.stringify(all));
    held = null;
  } catch {
    held = all;
  }
  window.dispatchEvent(new Event(CHANGED));
}

export function keptWatch(): Watch {
  const { owner, symbols, open } = kept();
  return { symbols: me && owner === me ? symbols : [], open };
}
export const openWatch = (open: boolean) => keep({ open });
/** Hear of any change to the list on this device, until the returned function is called. */
export function hearWatch(tell: () => void): () => void {
  window.addEventListener(CHANGED, tell);
  window.addEventListener("storage", tell);
  return () => {
    window.removeEventListener(CHANGED, tell);
    window.removeEventListener("storage", tell);
  };
}

/** One stock on or off the list, here at once and then on the account. */
export function changeWatch(symbol: string, add: boolean) {
  const { symbols, changes } = kept();
  const id = crypto.randomUUID();
  if (!me) early.add(id);
  // Only the last word on a stock counts.
  keep({ symbols: withChanges(symbols, [{ symbol, add }]), changes: [...changes.filter((one) => one.symbol !== symbol), { id, symbol, add }] });
  void syncWatch();
}

/** One talk with the account at a time. */
let talk: Promise<void> = Promise.resolve();
/** Send the account the changes made here, or else take its list, which another device may have changed. */
export function syncWatch(): Promise<void> {
  return (talk = talk.then(async () => {
    for (let turn = 0; turn < 5; turn++) {
      const { owner, changes } = kept(), sent = me && owner === me ? changes.slice(0, MOST_CHANGES) : [];
      const answer = await fetch(PATH, {
        cache: "no-store", signal: AbortSignal.timeout(10_000),
        ...(sent.length && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ me, changes: sent.map(({ symbol, add }) => ({ symbol, add })) }) }),
      });
      const said = (await answer.json().catch(() => null)) as { me?: unknown; symbols?: unknown } | null;
      if (typeof said?.me !== "string") return;
      me = said.me;
      // What an account before this one left on the device is not theirs to see or to send.
      if (kept().owner !== me) {
        const own = kept().changes.filter(({ id }) => early.has(id));
        keep({ owner: me, symbols: withChanges([], own), changes: own });
      }
      else if (!answer.ok) keep({});
      early.clear();
      const theirs = answer.ok ? watchable(said.symbols) : null;
      if (!theirs) {
        // Someone else signed in meanwhile: ask again as them.
        if (answer.status === 409) continue;
        return;
      }
      const gone = new Set(sent.map(({ id }) => id)), left = kept().changes.filter(({ id }) => !gone.has(id));
      keep({ symbols: withChanges(theirs, left), changes: left });
      if (!left.length) return;
    }
  }).catch(() => { /* the changes stay here, and are sent the next time */ }));
}
