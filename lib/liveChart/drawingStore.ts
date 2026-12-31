import { symbolOf } from "./bars";
import { BATCH, drawing, uuid, type Change, type Drawing } from "./drawingTypes";

const KEPT = "liveChart.drawings", PATH = "/api/chat/live-chart/drawings";
type Waiting = Change & { revision: string };
type Lists = Record<string, Drawing[]>;
type Copy = { lists: Lists; changes: Waiting[] };
type Device = { accounts: Record<string, Copy> };
const empty = (): Copy => ({ lists: {}, changes: [] });
let me: string | null = null, copy = empty(), held: Device | null = null;
const before = new Map<string, Drawing[][]>();
type Listener = (symbol: string | null, switched?: boolean) => void;
const heard = new Set<Listener>();
const tell = (symbol: string | null) => heard.forEach((hear) => hear(symbol));

function read(): Device | Lists {
  if (held) return held;
  try {
    const value = JSON.parse(localStorage.getItem(KEPT) ?? "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* the copy on this page still works */ }
  return {};
}

/** `taken`: the lists with no owner are in the copy already. Taken in twice, an old id would become two drawings. */
function save(taken = false) {
  if (!me) return;
  const device = read();
  const accounts = "accounts" in device && device.accounts && !Array.isArray(device.accounts) ? device.accounts : {};
  if (!taken) adopt(device, copy);
  accounts[me] = copy;
  try {
    localStorage.setItem(KEPT, JSON.stringify({ accounts }));
  } catch {
    held = { accounts };
  }
}

const waiting = (symbol: string, id: string, drawing: Drawing | null): Waiting => ({ symbol, id, drawing, revision: crypto.randomUUID() });
function owned(owner: string): Copy {
  const device = read();
  if ("accounts" in device && device.accounts && !Array.isArray(device.accounts)) {
    const data = device.accounts[owner], kept = empty();
    for (const [symbol, list] of Object.entries(data?.lists ?? {})) {
      if (Array.isArray(list)) kept.lists[symbol] = list.filter(drawing);
    }
    if (Array.isArray(data?.changes)) kept.changes = data.changes.filter((one) =>
      one && typeof one.revision === "string" && typeof one.symbol === "string" && symbolOf(one.symbol) === one.symbol &&
      uuid(one.id) && (one.drawing === null || (drawing(one.drawing) && one.drawing.id === one.id)));
    adopt(device, kept);
    return kept;
  }
  const old = empty();
  adopt(device, old);
  return old;
}
/**
 * Lists by stock with no owner: from before accounts, or from a window that still runs that version. They are the work of whoever is
 * signed in. Every stock at once, also the ones whose chart is not open. True: there were some.
 */
function adopt(device: Device | Lists, into: Copy): boolean {
  const used = new Set<string>();
  let some = false;
  for (const [key, list] of Object.entries(device)) {
    const symbol = key === "accounts" ? null : symbolOf(key);
    if (!symbol || !Array.isArray(list)) continue;
    for (const item of list.filter(drawing)) {
      const one = uuid(item.id) && !used.has(item.id.toLowerCase()) ? item : { ...item, id: crypto.randomUUID() };
      used.add(one.id.toLowerCase());
      into.lists[symbol] = overlay(into.lists[symbol] ?? [], [{ symbol, id: one.id, drawing: one }]);
      into.changes = [...into.changes.filter(({ id }) => id !== one.id), waiting(symbol, one.id, one)];
      some = true;
    }
  }
  return some;
}

export const drawingsOf = (symbol: string): Drawing[] => copy.lists[symbol] ?? [];
// The database can return the same fields in a different order.
function same(a: Drawing, b: Drawing) {
  if (a.kind !== b.kind || a.id !== b.id) return false;
  if (a.kind === "text") return b.kind === "text" && a.text === b.text && a.x === b.x && a.y === b.y && a.w === b.w && a.of?.w === b.of?.w && a.of?.h === b.of?.h && a.at?.t === b.at?.t && a.at?.price === b.at?.price;
  return b.kind !== "text" && a.a.t === b.a.t && a.a.price === b.a.price && a.b.t === b.b.t && a.b.price === b.b.price;
}
function overlay(list: Drawing[], changes: Change[]) {
  const all = new Map(list.map((one) => [one.id, one]));
  for (const { id, drawing } of changes) {
    if (drawing) all.set(id, drawing);
    else all.delete(id);
  }
  return [...all.values()];
}

function keep(symbol: string, list: Drawing[]) {
  const old = new Map(drawingsOf(symbol).map((one) => [one.id, one]));
  const changes = new Map(copy.changes.map((one) => [one.id, one]));
  for (const one of list) {
    const was = old.get(one.id);
    if (!was || !same(was, one)) changes.set(one.id, waiting(symbol, one.id, one));
    old.delete(one.id);
  }
  for (const id of old.keys()) changes.set(id, waiting(symbol, id, null));
  copy.changes = [...changes.values()];
  copy.lists[symbol] = list;
  save();
  tell(symbol);
  void syncDrawings(symbol);
}

/** A change that is not the member's own doing: nothing to step back to. */
export const settleDrawings = keep;
export function changeDrawings(symbol: string, list: Drawing[]) {
  before.set(symbol, [...(before.get(symbol) ?? []).slice(-49), drawingsOf(symbol)]);
  keep(symbol, list);
}
export const canUndo = (symbol: string) => !!before.get(symbol)?.length;
export function undoDrawings(symbol: string) {
  const last = before.get(symbol)?.pop();
  if (last) keep(symbol, last);
}

function identify(owner: string) {
  if (owner === me) return;
  const early = me ? [] : copy.changes;
  const switched = !!me;
  if (switched) before.clear();
  me = owner;
  copy = owned(owner);
  for (const symbol of new Set(early.map((one) => one.symbol))) {
    const list = drawingsOf(symbol);
    if (list.length) before.delete(symbol);
    copy.lists[symbol] = overlay(list, early.filter((one) => one.symbol === symbol));
  }
  copy.changes.push(...early);
  save(true);
  heard.forEach((hear) => hear(null, switched));
}

async function request(symbols: string[], sent: Waiting[] = []) {
  const answer = await fetch(PATH + (sent.length ? "" : "?symbols=" + symbols.join(",")), {
    cache: "no-store", signal: AbortSignal.timeout(10_000),
    ...(sent.length && { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ me, changes: sent.map(({ symbol, id, drawing }) => ({ symbol, id, drawing })) }) }),
  });
  const said = await answer.json();
  // Nobody named, so nobody else signed in: what is here stays, and waits for the next time.
  if (typeof said?.me !== "string") throw new Error();
  const changed = me !== said.me;
  identify(said.me);
  if (sent.length && changed) return null;
  if (!answer.ok) throw new Error();
  return said;
}

async function sync(symbols: string[]) {
  const { drawings } = await request(symbols);
  for (const symbol of symbols) {
    const list = drawings[symbol], current = drawingsOf(symbol);
    if (!Array.isArray(list) || !list.every(drawing)) return;
    const next = overlay(list, copy.changes.filter((one) => one.symbol === symbol));
    if (current.length === next.length && current.every((one, i) => same(one, next[i]))) continue;
    copy.lists[symbol] = next;
    // Several inserts can have one timestamp and come back in id order.
    const previous = new Map(current.map((one) => [one.id, one]));
    if (current.length !== next.length || next.some((one) => !previous.has(one.id) || !same(previous.get(one.id)!, one))) before.delete(symbol);
    save();
    tell(symbol);
  }
  // One full stock must not block saves for the others.
  for (const symbol of new Set(copy.changes.map((one) => one.symbol))) {
    const queue = copy.changes.filter((one) => one.symbol === symbol).sort((a, b) => Number(!!a.drawing) - Number(!!b.drawing));
    while (queue.length) {
      const revisions = new Set(copy.changes.map((one) => one.revision));
      const sent = queue.splice(0, BATCH).filter((one) => revisions.has(one.revision));
      if (!sent.length) continue;
      const result = await request([], sent).catch(() => false);
      if (result === null) { void syncDrawings(...symbols); return; }
      if (!result) break;
      // A newer edit of this same drawing may have arrived during the save.
      const done = new Set(sent.map((one) => one.revision));
      copy.changes = copy.changes.filter((one) => !done.has(one.revision));
      save();
    }
  }
}

let talk = Promise.resolve();
const open = new Map<string, number>();
export function syncDrawings(...symbols: string[]) {
  const visible = [...new Set([...symbols, ...open.keys()])].slice(0, 2);
  return (talk = talk.then(() => sync(visible)).catch(() => { /* retry on the next visit or change */ }));
}

export function openDrawings(symbol: string) {
  open.set(symbol, (open.get(symbol) ?? 0) + 1);
  const back = () => { if (!document.hidden) void syncDrawings(symbol); };
  window.addEventListener("online", back);
  document.addEventListener("visibilitychange", back);
  void syncDrawings(symbol);
  return () => {
    const others = (open.get(symbol) ?? 1) - 1;
    if (others) open.set(symbol, others);
    else open.delete(symbol);
    window.removeEventListener("online", back);
    document.removeEventListener("visibilitychange", back);
  };
}

function other(event: StorageEvent) {
  if (event.key === KEPT || event.key === null) refresh();
}
/** Take over what another tab wrote. */
function refresh() {
  if (!me || held) return;
  const next = owned(me);
  for (const symbol of before.keys()) {
    if (JSON.stringify(drawingsOf(symbol)) !== JSON.stringify(next.lists[symbol] ?? [])) before.delete(symbol);
  }
  copy = next;
  if (adopt(read(), empty())) {
    save(true);
    void syncDrawings();
  }
  tell(null);
}
export function hearDrawings(tell: Listener): () => void {
  // Nobody listened while no chart was open: a save from the old copy would undo another tab's work.
  if (!heard.size) refresh();
  heard.add(tell);
  addEventListener("storage", other);
  return () => {
    heard.delete(tell);
    if (!heard.size) removeEventListener("storage", other);
  };
}
