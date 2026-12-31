import type { Alert } from "@/lib/liveChart/alerts";
import type { Point } from "@/lib/liveChart/drawings";
import { alerts, change } from "./alertStore";
import type { Menu } from "./AlertMenu";

export type Level = { id: string; y: number; text: string; picked: boolean; /** Not on the account yet. */ saving?: boolean };
export type AlertHooks = { levels: (lines: Level[]) => void; menu: (menu: Menu | null) => void; error: (text: string) => void };

export function alertLines(symbol: string, box: HTMLElement, hooks: AlertHooks, y: (price: number) => number | null, priceAt: (p: Point) => number | undefined, digits: () => number, floor: () => number) {
  let selected: string | null = null, preview: number | undefined;
  let saving: Alert | null = null;
  let drag: { from: number; line?: Alert } | null = null;
  const list = () => alerts().waiting.filter((one) => one.symbol === symbol);
  const hit = (p: Point, reach: number) => list().find((one) => Math.abs((y(one.price) ?? -100) - p.y) <= reach);
  const price = (p: Point) => Number(priceAt(p)?.toFixed(digits()));
  function reset() {
    selected = null;
    drag = null;
    preview = undefined;
  }
  async function send(method: "POST" | "DELETE", value: Alert | string) {
    // Faint where it was let go until the account has it, so it doesn't blink or jump back.
    const mine = saving = typeof value === "string" ? null : value;
    const message = await change(method, value);
    if (saving === mine) saving = null;
    paint();
    if (message) hooks.error(message);
  }
  function remove(id: string) {
    reset();
    void send("DELETE", id);
  }
  let last = "";
  function paint() {
    const lines: Level[] = [];
    const add = (id: string, value: number, wait = false) => {
      const at = y(value);
      if (at !== null && at >= 0 && at <= floor()) lines.push({ id, y: at, text: value.toFixed(digits()), picked: id === selected, ...(wait && { saving: true }) });
    };
    for (const one of list()) if ((one.id !== drag?.line?.id || !preview) && one.id !== saving?.id) add(one.id, one.price);
    if (saving) add(saving.id, saving.price, true);
    if (preview && preview > 0) add("preview", preview);
    const key = JSON.stringify(lines);
    if (key !== last) hooks.levels(lines);
    last = key;
  }
  return {
    paint, reset, remove, hit,
    selected: () => selected,
    active: () => !!drag,
    refresh() {
      if (selected && !list().some((one) => one.id === selected)) reset();
    },
    menu(p: Point, take: () => void) {
      const id = hit(p, 6)?.id;
      const close = () => { hooks.menu(null); box.focus({ preventScroll: true }); };
      hooks.menu({ x: Math.max(0, Math.min(p.x, box.clientWidth - 184)), y: Math.max(0, Math.min(p.y, box.clientHeight - 52)), id, close,
        choose() {
          close();
          if (id) return remove(id);
          take();
          preview = price(p);
          paint();
        },
      });
    },
    start(p: Point, line?: Alert) {
      selected = line?.id ?? null;
      drag = { line, from: p.y };
      preview = line ? undefined : price(p);
    },
    move(p: Point) {
      if (drag?.line && !preview && Math.abs(p.y - drag.from) < 4) return;
      preview = price(p);
      paint();
    },
    finish() {
      if (drag && preview && preview > 0) {
        void send("POST", { id: drag.line?.id ?? crypto.randomUUID(), symbol, price: preview });
      }
      preview = undefined;
      drag = null;
    },
  };
}
