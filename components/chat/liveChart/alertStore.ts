import type { Alert, Alerts } from "@/lib/liveChart/alerts";

const path = "/api/chat/live-chart/alerts";
const listeners = new Set<() => void>();
let state: Alerts = { me: "", waiting: [], fired: [] };
let revision = 0;
let stale = false;
export const needsRead = () => stale || state.waiting.length > 0;
export const alerts = () => state;
export function listen(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function replace(next: Alerts) {
  state = next;
  listeners.forEach((fn) => fn());
}

export function account(me: string) {
  revision++;
  replace({ me, waiting: [], fired: [] });
}

// An older answer must not bring back a line that has just fired or moved.
export async function readAlerts() {
  const turn = ++revision;
  stale = true;
  try {
    const response = await fetch(path, { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (turn !== revision) return false;
    if (response.status === 404) account(state.me);
    if (!response.ok) return false;
    const next: Alerts = await response.json();
    if (turn !== revision) return false;
    if (next.me !== state.me) {
      account(state.me);
      return false;
    }
    stale = false;
    replace(next);
    return true;
  } catch { return false; }
}

export const changed = "liveChart.alerts";
export function hide(id: string) {
  revision++;
  replace({ ...state, fired: state.fired.filter((one) => one.id !== id) });
}

export async function change(method: "POST" | "PATCH" | "DELETE", value: Alert | string) {
  const { me } = state;
  if (method === "PATCH") hide(String(value));
  try {
    const response = await fetch(method === "DELETE" ? path + "?id=" + value : path, {
      method, headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(12000),
      body: method === "DELETE" ? undefined : JSON.stringify(typeof value === "string" ? { me, seen: [value] } : { me, ...value }),
    });
    const result = await response.json();
    if (me !== state.me) return;
    if (result.error === "full") return "You have 50 alerts already. Remove one first.";
    if (!response.ok || result.me !== me) throw new Error();
    if (method === "DELETE") {
      revision++;
      replace({ ...state, waiting: state.waiting.filter((one) => one.id !== value) });
    }
    try {
      localStorage.setItem(changed, JSON.stringify({ me, closed: method === "PATCH" ? value : null, n: Date.now() }));
    } catch { /* Each window also reads when it comes back. */ }
    await readAlerts();
  } catch {
    if (me === state.me) void readAlerts();
    return "The alert could not be saved. Try again.";
  }
}
