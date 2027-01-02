"use client";
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { AutoscaleInfo, CustomSeriesOptions, Logical, LogicalRange, MouseEventParams, Time, UTCTimestamp } from "lightweight-charts";
import { candleLeft, decimalsOf, easternClock, easternDay, FIRST_FRAMES, frameName, frameOf, FRAMES, SYMBOL, symbolOf, todayWithStudies, type Candle, type Frame } from "@/lib/liveChart/bars";
import { watchChart, type Chart, type Status, type Watch } from "@/lib/liveChart/watch";
import type { Kind, Point } from "@/lib/liveChart/drawings";
import { chartPage, linkedChart } from "@/lib/liveChart/link";
import { attachCardSwipe } from "../cards/cardStackExtras";
import { handDrawings, type Drawn } from "./draw";
import { AlertMenu, Bell, type Menu } from "./AlertMenu";
import type { AlertHooks, Level } from "./alertLines";
import { dealLabel, secUrl, warrantLabel, type DilutionView } from "@/lib/chatGainersDilution";
import CompanyFacts, { useCompanyFacts } from "./CompanyFacts";
import Notes, { type Pen } from "./Notes";
import { pictureOf, pngOf, type Named } from "./picture";
import { hours, long, MARKS, plushEdge, plushView, STUDIES, type Item, type Placed, type Rgb, type Scene, type Study } from "./plush";
import s from "./LiveChart.module.css";

/** `counted` is the newest candle with volume: the candle still being made has none until its first minute is finished. */
type Now = { symbol: string; price: number; sma: number | null; daily: number | null; vwap: number | null; ema: number | null; pivot: number | null; day: number; volume: number; before: number | null; rvol: number | null; counted: number; at: number; willy: number | null; dayWilly: number | null };
type Shown = Record<Study, boolean>;
/** The candle being read: under the pointer, or held by a tap or the buttons. */
type Reading = { candle: Candle; /** The volume of the candle before it. */ before: number | null; held: boolean };
type Hooks = AlertHooks & { read: (reading: Reading | null) => void; away: (away: boolean) => void; drawn: (drawn: Drawn) => void; write: (at: Point) => void; redrawn: () => void };
const RETRY_MS = 5_000;
/** The Willy strip is never lower than this, and never takes the candles under this share of the height. */
const STRIP_MIN = 64, CANDLE_SHARE = 0.47;
/** Candles open at least this wide, so a body and its rim can be told apart. */
const COMFORT_PX = 6;

const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const date = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });
const dated = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const time = (t: number) => (easternClock(t) / 1000) as UTCTimestamp;
const item = (candle: Candle): Item => ({ time: time(candle.t), candle });
const same = (a: Candle, b: Candle) => a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v && a.sma === b.sma && a.daily === b.daily && a.vwap === b.vwap
  && a.ema === b.ema && a.willy === b.willy && a.dayWilly === b.dayWilly && a.mark === b.mark && a.heavy === b.heavy && a.rvol === b.rvol;
/** A whole number below zero, with a real minus sign. */
const depth = (willy: number | null) => (willy === null ? "–" : Math.round(willy) === 0 ? "0" : `−${Math.abs(Math.round(willy))}`);
const times = (rvol: number | null) => (rvol === null ? null : `${rvol.toFixed(1)}×`);

/** Which studies are switched on. The choice is kept on this device; without storage everything is on. */
const KEPT = "liveChart.off";
const allOn = () => Object.fromEntries(STUDIES.map((id) => [id, true])) as Shown;
function kept(): Shown {
  const on = allOn();
  try {
    const off: unknown = JSON.parse(localStorage.getItem(KEPT) ?? "[]");
    if (Array.isArray(off)) for (const id of STUDIES) if (off.includes(id)) on[id] = false;
  } catch { /* no storage, or not ours: everything stays on */ }
  return on;
}
function keep(on: Shown) {
  try {
    localStorage.setItem(KEPT, JSON.stringify(STUDIES.filter((id) => !on[id])));
  } catch { /* the choice lasts until the page is closed */ }
}
/** How strong the watermark is, from 0 (none) to 100. One choice for every chart on this device. */
const WATERMARK = "liveChart.watermark", FAINT = 18;
function keptShade(): number {
  try {
    const shade = localStorage.getItem(WATERMARK);
    return shade === null || !(Number(shade) >= 0 && Number(shade) <= 100) ? FAINT : Number(shade);
  } catch {
    return FAINT;
  }
}
function keepShade(shade: number) {
  try {
    localStorage.setItem(WATERMARK, String(shade));
  } catch { /* the choice lasts until the page is closed */ }
}
/** The stock each place was left on ("page", or a card's spot), and the last one chosen anywhere. Kept on this device. */
const CHOSEN = "liveChart.symbols";
export function chosenSymbols(): Record<string, string> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(CHOSEN) ?? "{}");
    return all && typeof all === "object" ? (all as Record<string, string>) : {};
  } catch {
    return {};
  }
}
function firstSymbol(place: string): string {
  const all = chosenSymbols();
  return symbolOf(String(all[place] ?? all.last ?? SYMBOL)) ?? SYMBOL;
}
function keepSymbol(place: string, symbol: string) {
  const all = chosenSymbols();
  if (all[place] === symbol && all.last === symbol) return;
  try {
    localStorage.setItem(CHOSEN, JSON.stringify({ ...all, [place]: symbol, last: symbol }));
  } catch { /* the choice lasts until the page is closed */ }
}
/** The two charts of each place, by how long a candle is, and which of them is on show. Kept on this device. */
const TURNS = "liveChart.frames";
type Turn = { frames: readonly [Frame, Frame]; at: 0 | 1 };
function turnOf(place: string): Turn {
  try {
    const { frames, at } = JSON.parse(localStorage.getItem(TURNS) ?? "{}")[place];
    const [one, two] = [frameOf(frames[0]), frameOf(frames[1])];
    if (one && two && one !== two) return { frames: [one, two], at: at === 1 ? 1 : 0 };
  } catch { /* nothing kept, or not ours */ }
  return { frames: FIRST_FRAMES, at: 0 };
}
function keepTurn(place: string, turn: Turn) {
  try {
    localStorage.setItem(TURNS, JSON.stringify({ ...JSON.parse(localStorage.getItem(TURNS) ?? "{}"), [place]: turn }));
  } catch { /* the choice lasts until the page is closed */ }
}
/** The chart a link asked for, on the page the link opened. A card in a view with several keeps its own. */
const asked = (place: string) => (place !== "page" || typeof window === "undefined" ? null : linkedChart(new URL(window.location.href).searchParams.get("page")));
/** A linked time frame: one of the two charts when it is there already, or else in place of the first. */
function turnTo({ frames }: Turn, frame: Frame): Turn {
  if (frames.includes(frame)) return { frames, at: frames[0] === frame ? 0 : 1 };
  return { frames: [frame, frames[1]], at: 0 };
}
/** A study or the watermark was changed: every chart on this page follows. */
const LOOK = "liveChart.look";
type Look = { on?: Shown; shade?: number };
const tellLook = (detail: Look) => window.dispatchEvent(new CustomEvent<Look>(LOOK, { detail }));
const clamp = (n: number, low: number, high: number) => Math.min(Math.max(n, low), high);

function said({ state, at }: Status): string {
  if (state === "closed") return "Market closed";
  if (state === "live") return "Live";
  if (state === "quiet") return at === null ? "No price yet" : `No new price since ${clock.format(at)} ET`;
  return state === "connecting" ? "Connecting" : "Reconnecting";
}

/** The chart itself: made once, then told about new candles. It reads its colors from the look around it. */
function makeChart(symbol: string, box: HTMLElement, { createChart, ColorType, CrosshairMode, LineStyle, customSeriesDefaultOptions }: typeof import("lightweight-charts"), hooks: Hooks, on: Shown, shade: number, dilution?: DilutionView) {
  // The drawing needs plain colors, so each one goes through a pixel first.
  const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!pixel) throw new Error("no canvas");
  const section = box.closest<HTMLElement>("[data-live-chart]")!;
  const part = (name: string) => section.querySelector<HTMLElement>(`[data-part="${name}"]`)!;
  const over = part("over"), band = part("band"), bead = part("bead"), ring = part("ring"), thread = part("thread"), priceTag = part("price"), pivotTag = part("pivot"), head = part("head");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  const black: Rgb = [0, 0, 0];
  const marks = part("deals").children;
  const strikes = part("strikes").children;
  const scene: Scene = {
    dilution,
    strikeLabels(labels) {
      for (let i = 0; i < strikes.length; i++) {
        const link = strikes[i] as HTMLElement;
        const label = labels.get(i);
        show(link, !!label);
        if (label) {
          link.style.top = label.top + "px";
          link.style.width = label.width + "px";
          link.style.height = label.height + "px";
        }
      }
    },
    colors: { up: black, down: black, text: black, back: black, muted: black, sma: black, daily: black, vwap: black, ema: black, breach: black, deep: black, day: black, draw: black, pre: black, post: black },
    dark: false, font: "sans-serif", fontSize: 11, digits: 2, watermark: { symbol, name: null, shade: shade / 100 }, on, frame: 2, pivot: null, missed: [], reached: null, top: 0, volume: 0, strip: 0, levels: [], placed,
    tags: () => {
      const last = shown[shown.length - 1], { colors, on: show } = scene;
      const y = (value: number | null) => (value === null ? null : series.priceToCoordinate(value));
      if (!last) return { values: [], price: null, taken: [] };
      const price = y(last.c), pivot = show.pivot ? y(scene.pivot) : null, taken: [number, number][] = [];
      if (price !== null) taken.push([price - 12, price + (priceTag.offsetHeight || 22) - 10]);
      if (pivot !== null) taken.push([besidePrice(pivot, price) - 12, besidePrice(pivot, price) + 12]);
      const lines = [[show.vwap, last.vwap, colors.vwap], [show.sma, last.sma, colors.sma], [show.daily, last.daily, colors.daily], [show.ema, last.ema, colors.ema]] as const;
      return { price, taken, values: lines.flatMap(([seen, value, color], i) => {
        const at = seen ? y(value) : null;
        return at === null ? [] : [{ y: at, value: value!, color, plain: i === 3 }];
      }) };
    },
    edge: () => {
      const last = shown[Math.min(shown.length - 1, Math.floor(scale.getVisibleLogicalRange()?.to ?? 0))];
      return last ? hours(last.t, scene.frame) : 0;
    },
  };
  const chart = createChart(box, {
    autoSize: true,
    layout: { background: { type: ColorType.Solid, color: "transparent" } },
    timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 4, minBarSpacing: 0.5, borderVisible: false },
    rightPriceScale: { borderVisible: false },
    grid: { vertLines: { visible: false } },
    crosshair: { mode: CrosshairMode.Normal, vertLine: { visible: false }, horzLine: { style: LineStyle.Dotted } },
    // A thumb moving up or down scrolls the page; sideways it moves the chart.
    handleScroll: { vertTouchDrag: false },
  });
  const scale = chart.timeScale();
  const series = chart.addCustomSeries<Item, CustomSeriesOptions>(plushView(scene, customSeriesDefaultOptions), {
    priceLineVisible: false, lastValueVisible: false,
    // Keep the pivot and the daily 200 SMA in view, each while that leaves the candles at least half the height.
    autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
      const info = original();
      if (!info?.priceRange) return info;
      const { minValue, maxValue } = info.priceRange, seen = scale.getVisibleLogicalRange();
      const daily = scene.on.daily && seen ? shown.slice(Math.max(0, Math.floor(seen.from)), Math.max(0, Math.ceil(seen.to) + 1)).flatMap((c) => c.daily ?? []) : [];
      let low = minValue, high = maxValue;
      for (const values of [scene.on.pivot && scene.pivot !== null ? [scene.pivot] : [], daily]) {
        const lower = Math.min(low, ...values), higher = Math.max(high, ...values);
        if (higher - lower <= 2 * (maxValue - minValue)) [low, high] = [lower, higher];
      }
      return { ...info, priceRange: { minValue: low, maxValue: high } };
    },
  });
  series.attachPrimitive(plushEdge(scene));
  /** A 4-hour chart has a few candles a day: too few for a VWAP that starts again each day. It has the daily 200 SMA instead. */
  const studies = (): Shown => ({ ...on, vwap: on.vwap && !long(scene.frame), daily: on.daily && long(scene.frame) });
  let shown: Candle[] = [];
  let todays = 0;
  let opened = false;
  /** The candle under the pointer, and the one held by a tap or the buttons. */
  let hover: number | null = null, held: number | null = null;
  let away = false, homeBars = 120;
  let ease = false;
  let fitted = "";

  // What floats over the drawing only moves when its place changes.
  const was = new Map<string, string>();
  function set(element: HTMLElement, name: string, value: string) {
    if (was.get(name) === value) return;
    was.set(name, value);
    element.style.setProperty(name, value);
  }
  function show(element: HTMLElement, on: boolean) {
    if (element.hidden === on) element.hidden = !on;
  }
  function placeBand() {
    const at = hover ?? held;
    const x = at === null ? null : scale.logicalToCoordinate(at as Logical);
    show(band, x !== null);
    if (x === null) return;
    set(over, "--band-x", `${x}px`);
    set(over, "--band-w", `${Math.max(scale.options().barSpacing, 14)}px`);
  }
  /** Where the pivot's tag stands: off the price's own, which has the time left under it. */
  const besidePrice = (pivot: number, price: number | null) => {
    if (price === null) return pivot;
    const under = (priceTag.offsetHeight || 22) + 2;
    return pivot < price ? Math.min(pivot, price - 24) : Math.max(pivot, price + under);
  };
  function placed({ x, price, pivot, space, height, deals }: Placed) {
    for (let i = 0; i < marks.length; i++) {
      const mark = marks[i] as HTMLElement;
      const left = deals[i];
      show(mark, left !== undefined);
      if (left !== undefined) {
        mark.style.setProperty("--deal-x", left + "px");
        const row = deals.slice(0, i).filter(x => x !== undefined && Math.abs(x - left) < 16).length;
        mark.style.setProperty("--row", String(row));
      }
    }
    // Shown from the first candle on: until there is one, nothing says where these belong.
    over.toggleAttribute("data-ready", true);
    over.toggleAttribute("data-ease", ease);
    ease = false;
    set(section, "--axis", `${chart.priceScale("right").width()}px`);
    set(section, "--foot", `${scale.height()}px`);
    const inside = (y: number | null): y is number => y !== null && y >= 0 && y <= height;
    show(priceTag, inside(price));
    show(thread, inside(price));
    show(bead, inside(price) && x !== null);
    if (inside(price)) {
      set(over, "--price-y", `${price}px`);
      // The bead floats just right of the newest candle, never on it.
      set(over, "--last-x", `${x === null ? 0 : x + space / 2 + 11}px`);
    }
    show(pivotTag, scene.on.pivot && inside(pivot));
    if (inside(pivot)) set(over, "--pivot-y", `${besidePrice(pivot, inside(price) ? price : null)}px`);
    placeBand();
  }
  function tell() {
    const at = hover ?? held;
    const candle = at === null ? undefined : shown[at];
    if (!candle) return hooks.read(null);
    hooks.read({ candle, before: shown[at! - 1]?.v ?? null, held: hover === null });
  }
  const index = ({ point, logical }: MouseEventParams<Time>) => (point && logical !== undefined && shown[Math.round(logical)] ? Math.round(logical) : null);

  // A mouse reads the candle under it. A thumb taps one to hold it, taps it again to let go, or presses and slides.
  let touch = false, heldBefore: number | null = null;
  const pressed = (event: PointerEvent) => {
    touch = event.pointerType !== "mouse";
    heldBefore = held;
  };
  box.addEventListener("pointerdown", pressed, true);
  const hand = handDrawings(chart, series, box, {
    symbol,
    candles: () => shown,
    frame: () => scene.frame,
    floor: () => box.clientHeight - scale.height() - scene.volume - scene.strip,
    colors: () => ({ line: scene.colors.draw, back: scene.colors.back }),
    digits: () => scene.digits,
    write: hooks.write, redrawn: hooks.redrawn, levels: hooks.levels, menu: hooks.menu, error: hooks.error,
  }, hooks.drawn);
  const moved = (event: MouseEventParams<Time>) => {
    const at = index(event);
    if (touch) {
      if (hand.took() || at === null || at === held) return;
      held = at;
    } else {
      if (at === hover) return;
      hover = at;
    }
    placeBand();
    tell();
  };
  const tapped = (event: MouseEventParams<Time>) => {
    if (!touch || hand.took()) return;
    const at = index(event);
    held = at === heldBefore ? null : at;
    hover = null;
    placeBand();
    tell();
  };
  chart.subscribeCrosshairMove(moved);
  chart.subscribeClick(tapped);

  function home() {
    homeBars = Math.min(Math.max(todays + 5, 120), Math.max(30, Math.floor(scale.width() / COMFORT_PX)));
    scale.setVisibleLogicalRange({ from: shown.length - homeBars, to: shown.length + 4 });
  }
  const ranged = (range: LogicalRange | null) => {
    if (!range || !opened) return;
    const next = Math.abs(range.to - (shown.length + 4)) > 1.5 || Math.abs(range.to - range.from - (homeBars + 4)) > 2;
    if (next !== away) hooks.away((away = next));
  };
  scale.subscribeVisibleLogicalRangeChange(ranged);

  /** Room at the top for the floating panels and the hour names, and at the bottom for volume and the Willy strip. */
  function fit() {
    const height = box.clientHeight - scale.height();
    if (height <= 0) return;
    // Only a new height or width counts: a panel that grows a pixel sideways with a new price moves nothing.
    const size = `${box.clientWidth} ${height} ${head.offsetTop + head.offsetHeight} ${scene.fontSize} ${STUDIES.map((id) => +scene.on[id]).join("")}`;
    if (size === fitted) return;
    fitted = size;
    scene.top = head.offsetTop + head.offsetHeight;
    const top = scene.top + scene.fontSize + 18;
    scene.volume = scene.on.volume ? Math.round(clamp(height * 0.12, 36, 100)) : 0;
    scene.strip = 0;
    // The strip is left out rather than squeezed: with it, the candles keep about half the height.
    if (scene.on.willy) {
      const strip = Math.round(clamp(height * 0.17, STRIP_MIN, 140)), volume = scene.on.volume ? Math.round(clamp(height * 0.1, 36, 100)) : 0;
      if (height - top - volume - strip >= CANDLE_SHARE * height) [scene.strip, scene.volume] = [strip, volume];
    }
    set(section, "--top", `${scene.top + 8}px`);
    set(section, "--volume", `${scene.volume}px`);
    set(section, "--strip", `${scene.strip}px`);
    section.toggleAttribute("data-strip", scene.strip > 0);
    chart.priceScale("right").applyOptions({ scaleMargins: { top: clamp(top / height, 0.06, 0.5), bottom: (scene.volume + scene.strip + 8) / height } });
    if (opened && !away) home();
  }
  const sizes = new ResizeObserver(fit);
  sizes.observe(box);
  sizes.observe(head);

  function setAll(next: Candle[]) {
    shown = next;
    const digits = (scene.digits = decimalsOf(next[next.length - 1]?.c ?? 0));
    series.applyOptions({ priceFormat: { type: "price", precision: digits, minMove: 10 ** -digits } });
    series.setData(next.map(item));
  }

  const plain = (color: string): Rgb => {
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = color;
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b] = pixel.getImageData(0, 0, 1, 1).data;
    return [r, g, b];
  };
  const read = (name: string) => plain(getComputedStyle(section.querySelector(`[data-color="${name}"]`)!).color);
  const css = ([r, g, b]: Rgb, alpha = 1) => `rgba(${r},${g},${b},${alpha})`;
  function paint() {
    const { colors } = scene;
    const [r, g, b] = read("back");
    scene.dark = 0.299 * r + 0.587 * g + 0.114 * b < 128;
    // First, because the two study lines have their own colors on a dark look.
    section.toggleAttribute("data-dark", scene.dark);
    for (const name of Object.keys(colors) as (keyof typeof colors)[]) colors[name] = read(name);
    const sized = parseFloat(getComputedStyle(section).getPropertyValue("--chat-text-scale")) || 1;
    scene.font = getComputedStyle(box).fontFamily;
    scene.fontSize = 11 * sized;
    chart.applyOptions({
      layout: { textColor: css(colors.muted), fontFamily: scene.font, fontSize: Math.round(12 * sized) },
      grid: { horzLines: { color: css(colors.text, 0.07) } },
      crosshair: { horzLine: { color: css(colors.text, 0.55), labelBackgroundColor: css(colors.text) }, vertLine: { labelBackgroundColor: css(colors.text) } },
    });
    fit();
    if (shown.length) setAll(shown);
  }
  paint();

  // A new look or palette, or the device going dark or light.
  const looks = new MutationObserver(paint);
  for (let node = box.closest<HTMLElement>("[data-theme]"); node; node = node.parentElement?.closest<HTMLElement>("[data-theme]") ?? null) looks.observe(node, { attributes: true, attributeFilter: ["data-theme", "data-palette"] });
  const dark = matchMedia("(prefers-color-scheme: dark)");
  dark.addEventListener("change", paint);

  return {
    draw({ history, frame, past, minutes, days }: Chart, change: "price" | "bars"): Candle | null {
      if (frame !== scene.frame) {
        // Another chart of the same stock: it opens on its own newest candles, with none being read.
        scene.frame = frame;
        scene.on = studies();
        hover = held = null;
        hooks.read(null);
        opened = false;
        if (away) hooks.away((away = false));
      }
      const today = todayWithStudies(past, minutes, frame, days);
      const last = today[today.length - 1] ?? past[past.length - 1] ?? null;
      const before = shown[shown.length - 1];
      todays = today.length;
      scene.missed = history.missed ?? [];
      scene.watermark.name = history.name;
      scene.reached = today.length ? [Math.min(...today.map((c) => c.l)), Math.max(...today.map((c) => c.h))] : null;
      // A new candle is not only a new price: the one before it is finished now, and may have earned a mark.
      if (change === "price" && opened && last && scene.pivot === history.pivot && shown.length === past.length + today.length) {
        // The same price again changes nothing, so nothing is drawn.
        if (before && same(before, last)) return last;
        shown = [...past, ...today];
        ease = true;
        series.update(item(last));
        // One soft ring when the price moves.
        if (before && before.t === last.t && before.c !== last.c && !calm.matches && !bead.hidden) {
          ring.animate([{ transform: "scale(1)", opacity: 0.55 }, { transform: "scale(3.2)", opacity: 0 }], { duration: 620, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" });
        }
      } else {
        scene.pivot = history.pivot;
        setAll([...past, ...today]);
      }
      if (last) bead.dataset.dir = last.c >= last.o ? "up" : "down";
      if (!opened && last) {
        opened = true;
        // Open on today, or on the latest hours when today has little yet or the chart is narrow.
        home();
      }
      if ((hover ?? held) !== null) tell();
      return last;
    },
    /** Read the candle before or after the one being read, starting from the newest. */
    step(by: number) {
      if (!shown.length) return;
      held = clamp((hover ?? held ?? shown.length - 1 - by) + by, 0, shown.length - 1);
      hover = null;
      const range = scale.getVisibleLogicalRange();
      if (range && (held < range.from + 1 || held > range.to - 1)) {
        const from = held < range.from + 1 ? held - 4 : held + 4 - (range.to - range.from);
        scale.setVisibleLogicalRange({ from, to: from + range.to - range.from });
      }
      placeBand();
      tell();
    },
    /** More or fewer candles, keeping the right edge where it is. */
    zoom(by: number) {
      const range = scale.getVisibleLogicalRange();
      if (range) scale.setVisibleLogicalRange({ from: range.to - clamp((range.to - range.from) * by, 12, shown.length + 12), to: range.to });
    },
    /** The newest candle that has volume. */
    counted: () => shown.findLast((c) => c.v > 0) ?? null,
    /** The volume of the candle before this one. */
    before: (candle: Candle) => shown[shown.lastIndexOf(candle) - 1]?.v ?? null,
    /** A study switched on or off: the room and the scale are worked out again. */
    filings(next?: DilutionView) {
      if (JSON.stringify(scene.dilution) === JSON.stringify(next)) return;
      scene.dilution = next;
      if (shown.length) setAll(shown);
    },
    show(next: Shown) {
      on = next;
      scene.on = studies();
      fit();
      if (shown.length) setAll(shown);
    },
    /** A stronger or fainter watermark. */
    shade(next: number) {
      scene.watermark.shade = next / 100;
      // The library draws again when a series is told something.
      series.applyOptions({});
    },
    release() {
      held = hover = null;
      placeBand();
      tell();
    },
    hand,
    /** The chart's own canvas and the shapes drawn on it, which the library leaves out. What floats over it is not here. */
    shot() {
      const drawing = chart.takeScreenshot(), ratio = drawing.width / box.clientWidth;
      hand.paint(drawing.getContext("2d")!, ratio, ratio, true);
      return { drawing, scene };
    },
    now() {
      this.release();
      home();
    },
    remove() {
      looks.disconnect();
      sizes.disconnect();
      dark.removeEventListener("change", paint);
      box.removeEventListener("pointerdown", pressed, true);
      over.removeAttribute("data-ready");
      hand.end();
      chart.remove();
    },
  };
}

const ICONS = {
  pencil: "M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1zM14.5 6.5l3 3",
  line: "M6.5 17.5l11-11M5 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM19 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  arrow: "M5.5 18.5l13-13M10 5.5h8.5V14",
  level: "M3 12h6M15 12h6M12 14.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z",
  box: "M5 6.5h14v11H5z",
  text: "M5 8V5h14v3M12 5v14M9 19h6",
  undo: "M9 14L4.5 9.5 9 5M5 9.5h9a5.5 5.5 0 0 1 0 11h-3",
  camera: "M4 8h3.5L9 5.5h6L16.5 8H20v11H4zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
  watermark: "M12 3.5s6 6.3 6 10.7a6 6 0 0 1-12 0C6 9.8 12 3.5 12 3.5zM12 17.2a3 3 0 0 0 3-3",
  split: "M4.5 5h15v14h-15zM12 5v14",
  full: "M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15",
  less: "M9 4.5V9H4.5M19.5 9H15V4.5M15 19.5V15h4.5M4.5 15H9v4.5",
  close: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  bin: "M4 7h16M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10.3 11v5M13.7 11v5",
} as const;
const Icon = ({ name }: { name: keyof typeof ICONS }) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>;
const TOOLS: [Kind, string][] = [["line", "Trend line"], ["arrow", "Arrow"], ["level", "Price level"], ["box", "Box"], ["text", "Text"]];

/** Today's gainers so far, A to Z, and the newest of them, asked for each time the symbol box opens. The last answer shows meanwhile. */
function useGainers(open: boolean) {
  const [gainers, setGainers] = useState<{ symbols: string[]; latest?: string | null }>({ symbols: [] });
  useEffect(() => {
    if (!open) return;
    const asking = new AbortController();
    void fetch("/api/chat/gainers/symbols", { cache: "no-store", signal: asking.signal })
      .then(async (answer) => { if (answer.ok) setGainers((await answer.json()) as { symbols: string[]; latest?: string | null }); })
      .catch(() => { /* the box still takes any symbol */ });
    return () => asking.abort();
  }, [open]);
  return gainers;
}

/**
 * The stock's symbol, which opens a box to type another one in, over a list of today's gainers with the newest
 * one first. Enter shows the one typed; Escape, or leaving the box, changes nothing. A letter typed with no
 * box to go to (`hears`) opens it too, as its first letter. A symbol never starts with a digit, so those do nothing.
 */
function SymbolPicker({ symbol, pick, hears }: { symbol: string; pick: (symbol: string) => void; hears: (target: EventTarget | null) => boolean }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  /** Opened by its first letter: the next one goes behind it, not over it. */
  const begun = useRef(false), hearing = useRef(hears);
  hearing.current = hears;
  const closed = typed === null;
  useEffect(() => {
    if (!closed) return;
    // Heard first, so a list that keeps its keys to itself does not keep these.
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing || !/^[a-z]$/i.test(event.key) || !hearing.current(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      begun.current = true;
      setTyped(event.key.toUpperCase());
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [closed]);
  const button = useRef<HTMLButtonElement>(null), form = useRef<HTMLFormElement>(null);
  const { symbols: gainers, latest } = useGainers(typed !== null);
  const close = (focus: boolean) => {
    setTyped(null);
    setWrong(false);
    if (focus) requestAnimationFrame(() => button.current?.focus());
  };
  if (typed === null)
    return (
      <h2>
        <button ref={button} type="button" className={s.symbol} title="Change the symbol" aria-label={`${symbol}, change the symbol`} onClick={() => { begun.current = false; setTyped(symbol); }}>{symbol}</button>
      </h2>
    );
  const show = (next: string) => {
    close(true);
    if (next !== symbol) pick(next);
  };
  // The symbol on show is in the box to be typed over: it narrows nothing.
  const all = typed === symbol, listed = all ? gainers : gainers.filter((one) => one.startsWith(typed.trim()));
  const row = (one: string) => <button key={one} type="button" aria-pressed={one === symbol} onClick={() => show(one)}>{one}</button>;
  /** Down and Up go from the box through the list. */
  const step = (by: 1 | -1) => {
    const stops = [...form.current!.querySelectorAll<HTMLElement>("input, button")];
    stops[stops.indexOf(document.activeElement as HTMLElement) + by]?.focus();
  };
  return (
    <form
      ref={form}
      className={s.pick}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) close(false); }}
      onKeyDown={(event) => {
        // The keys belong to this box, not to the page's shortcuts.
        event.stopPropagation();
        if (event.key === "Escape") close(true);
        else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          step(event.key === "ArrowDown" ? 1 : -1);
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        const next = symbolOf(typed);
        if (!next) return setWrong(true);
        show(next);
      }}
    >
      <input
        autoFocus value={typed} onFocus={(event) => { if (!begun.current) event.target.select(); }} aria-label="Symbol" aria-invalid={wrong} placeholder="Symbol" maxLength={12}
        autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="go"
        onChange={(event) => { setTyped(event.target.value.toUpperCase()); setWrong(false); }}
      />
      {listed.length > 0 && (
        // A press here must not take the focus from the box first: that would close it.
        <div ref={keepsSwipes} className={s.gainers} role="group" aria-label="Today's gainers" onMouseDown={(event) => event.preventDefault()}>
          {all && latest && <><small>Latest gainer</small>{row(latest)}</>}
          <small>Today&apos;s gainers</small>
          {listed.map(row)}
        </div>
      )}
    </form>
  );
}

/** A swipe on an open list is for the list, not for the charts behind it. The swipe is heard on the page itself, so this is too. */
const keepsSwipes = (list: HTMLElement | null) => { list?.addEventListener("pointerdown", (event) => event.stopPropagation()); };

/** A list that a button in `all` opens. A press elsewhere, or Escape, closes it. */
function useList(all: RefObject<HTMLElement | null>) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const elsewhere = (event: PointerEvent) => { if (!(event.target instanceof Node && all.current?.contains(event.target))) setOpen(false); };
    document.addEventListener("pointerdown", elsewhere, true);
    return () => document.removeEventListener("pointerdown", elsewhere, true);
  }, [open, all]);
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    setOpen(false);
    all.current?.querySelector<HTMLElement>("[aria-expanded]")?.focus();
  };
  return { open, setOpen, escape };
}

/** A phone hands the picture to its own share sheet, which also saves it. A computer saves the file. */
const canShare = () => matchMedia("(pointer: coarse)").matches && !!navigator.canShare?.({ files: [new File([], "chart.png", { type: "image/png" })] });
const isAbort = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

/** The camera: a picture of this chart to copy, save or share, or a link to it. */
function Camera({ take, link }: { take: () => { picture: Promise<Blob>; name: string }; link: () => string }) {
  const all = useRef<HTMLDivElement>(null);
  const { open, setOpen, escape } = useList(all);
  const [did, setDid] = useState<{ what: string; ok: boolean } | null>(null);
  useEffect(() => {
    if (!did) return;
    const later = setTimeout(() => { setDid(null); if (did.ok) setOpen(false); }, did.ok ? 1_100 : 3_000);
    return () => clearTimeout(later);
  }, [did, setOpen]);
  const run = (what: string, act: () => Promise<unknown>) => async () => {
    try {
      await act();
      setDid({ what, ok: true });
    } catch (error) {
      if (!isAbort(error)) setDid({ what, ok: false });
    }
  };
  const save = async (share: boolean) => {
    const { picture, name } = take(), file = new File([await picture], name, { type: "image/png" });
    if (share) return navigator.share({ files: [file] });
    const url = URL.createObjectURL(file), a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  // The browser wants the promise itself, inside the press: waiting for the picture first would lose the right to copy.
  const copy = async () => navigator.clipboard.write([new ClipboardItem({ "image/png": take().picture })]);
  const shares = open && canShare();
  const items: [string, string, () => Promise<unknown>][] = [
    ["Copy picture", "Copied", copy],
    shares ? ["Share picture", "Shared", () => save(true)] : ["Save picture", "Saved", () => save(false)],
    ["Copy link", "Copied", async () => navigator.clipboard.writeText(link())],
  ];
  return (
    <div ref={all} className={s.turn} role="group" aria-label="Picture or link" onKeyDown={escape}>
      <button type="button" aria-expanded={open} aria-label="Picture or link" title="Picture or link" onClick={() => { setDid(null); setOpen(!open); }}><Icon name="camera" /></button>
      {open && (
        <div className={s.frames}>
          {items.map(([name, done, act]) => <button key={name} type="button" onClick={run(name, act)}>{did?.what === name ? (did.ok ? done : "Not possible here") : name}</button>)}
          <span className={s.spoken} role="status">{did ? (did.ok ? "Done" : "Not possible here") : ""}</span>
        </div>
      )}
    </div>
  );
}

/** The faint name behind the chart: how strong it is, down to none. */
function Watermark({ shade, change }: { shade: number; change: (shade: number) => void }) {
  const all = useRef<HTMLDivElement>(null);
  const { open, setOpen, escape } = useList(all);
  return (
    <div ref={all} className={s.turn} role="group" aria-label="Watermark" onKeyDown={escape}>
      <button type="button" aria-expanded={open} aria-label="Watermark shade" title="Watermark shade" onClick={() => setOpen(!open)}><Icon name="watermark" /></button>
      {open && (
        <div className={s.frames}>
          <label className={s.shade}>
            Watermark
            <input type="range" min={0} max={100} step={1} value={shade} aria-valuetext={shade ? `${shade}%` : "Off"} onChange={(event) => change(Number(event.target.value))} onKeyDown={(event) => { if (event.key !== "Escape") event.stopPropagation(); }} />
            <span aria-hidden="true"><b>Off</b><b>Darker</b></span>
          </label>
        </div>
      )}
    </div>
  );
}

/** Which of the two charts is on show, with an arrow either side. Its name opens the list of the other lengths. */
function FramePicker({ all, turn, flip, pick }: { all: RefObject<HTMLDivElement | null>; turn: Turn; flip: (by: 1 | -1) => void; pick: (frame: Frame) => void }) {
  const { open, setOpen, escape } = useList(all);
  const frame = turn.frames[turn.at], other = frameName(turn.frames[turn.at ? 0 : 1]);
  return (
    <div ref={all} className={s.turn} role="group" aria-label="Time frame" data-frame={frame} onKeyDown={escape}>
      <button type="button" aria-label={`Chart before: ${other}`} title={other} onClick={() => flip(-1)}>‹</button>
      <button type="button" className={s.frame} aria-expanded={open} aria-label={`${frameName(frame)} candles, change the time frame`} title="Change the time frame" onClick={() => setOpen(!open)}>{frameName(frame)}</button>
      <button type="button" aria-label={`Next chart: ${other}`} title={other} onClick={() => flip(1)}>›</button>
      {open && (
        <div ref={keepsSwipes} className={s.frames}>
          {FRAMES.map((one) => (
            <button key={one} type="button" aria-pressed={one === frame} onClick={() => { setOpen(false); pick(one); }}>{frameName(one)}</button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The time left until the candle being made is finished. */
function Left({ frame, time }: { frame: Frame; time: () => number }) {
  const [left, setLeft] = useState<number | null>(null);
  const ask = useRef(time);
  ask.current = time;
  useEffect(() => {
    const tell = () => setLeft(Math.ceil(candleLeft(ask.current(), frame) / 1000));
    tell();
    const each = setInterval(tell, 250);
    return () => clearInterval(each);
  }, [frame]);
  const two = (n: number) => String(n).padStart(2, "0"), minutes = left === null ? 0 : Math.floor(left / 60);
  return <small data-left>{left === null ? "" : `${minutes >= 60 ? `${Math.floor(minutes / 60)}:${two(minutes % 60)}` : minutes}:${two(left % 60)}`}</small>;
}

/** A stock to show, asked for from outside the chart. `n` tells one press from the next. */
export type Asked = { symbol: string; n: number };
type Props = {
  visible: boolean;
  /** Where this chart stands: its stock and its two time frames are kept under this name. */
  place: string;
  asked: Asked | null;
  /** The stock to open on when this is not to be the one last chosen anywhere. */
  first?: () => string | undefined;
  showing: (symbol: string) => void;
  /** Whether a letter typed there is the start of a symbol for this chart. */
  hears: (target: EventTarget | null) => boolean;
  /** The button for a second chart, or on the second chart the one that closes it. */
  split?: { on: boolean; second: boolean; turn: (on: boolean) => void };
  /** The charts over the whole window. The second of two has no button of its own. */
  full?: { on: boolean; turn: (on: boolean) => void };
};

/** A live chart of one stock with its studies, each with its own switch (lib/liveChart/bars.ts and willy.ts say how each is worked out). */
export default function Pane({ visible, place, asked: wants, first, showing, hears, split, full }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const made = useRef<ReturnType<typeof makeChart> | null>(null);
  const [symbol, setSymbol] = useState(() => asked(place)?.symbol ?? symbolOf(first?.() ?? "") ?? firstSymbol(place));
  const shows = useRef(showing);
  shows.current = showing;
  useEffect(() => shows.current(symbol), [symbol]);
  /** One that was asked for before this chart was here is not news. */
  const heard = useRef(wants);
  useEffect(() => {
    if (!wants || heard.current === wants) return;
    heard.current = wants;
    setSymbol(wants.symbol);
  }, [wants]);
  /** Two charts of the stock, each with its own candle length: the arrows, or a swipe on them, go from one to the other. */
  const [turn, setTurn] = useState(() => { const link = asked(place); return link ? turnTo(turnOf(place), link.frame) : turnOf(place); });
  // The link has done its work: from here on the address is the page's own, and a reload keeps what is chosen now.
  useEffect(() => {
    const link = asked(place);
    if (!link) return;
    keepTurn(place, turnTo(turnOf(place), link.frame));
    const url = new URL(window.location.href);
    url.searchParams.set("page", "live-chart");
    window.history.replaceState(window.history.state, "", url);
  }, [place]);
  const frame = turn.frames[turn.at];
  /** The candle length that is drawn: the one before stays until the next one's bars are here. */
  const [drawnFrame, setDrawnFrame] = useState<Frame | null>(null);
  const [peek, setPeek] = useState<"next" | "prev" | null>(null);
  const watch = useRef<Watch | null>(null);
  const plot = useRef<HTMLDivElement>(null), title = useRef<HTMLElement>(null), arrows = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState<Now | null>(null);
  /** Nothing to show: the chart could not be read, or this symbol has no prices. */
  const [trouble, setTrouble] = useState<"failed" | "empty" | null>(null);
  const facts = useCompanyFacts(symbol, now?.symbol === symbol ? now.price : null, visible, !!trouble);
  const dilution = facts?.dilution ?? undefined;
  const latestDilution = useRef(dilution);
  latestDilution.current = dilution;
  const [status, setStatus] = useState<Status>({ state: "connecting", at: null });
  const [reading, setReading] = useState<Reading | null>(null);
  const [away, setAway] = useState(false);
  const [levels, setLevels] = useState<Level[]>([]);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [failure, setFailure] = useState("");
  useEffect(() => {
    if (!failure) return;
    const timer = setTimeout(() => setFailure(""), 5000);
    return () => clearTimeout(timer);
  }, [failure]);
  useEffect(() => {
    if (place !== "page") return;
    const open = (event: Event) => {
      const next = symbolOf(String((event as CustomEvent).detail));
      if (!next) return;
      setSymbol(next);
      const url = new URL(window.location.href);
      url.searchParams.set("page", "live-chart");
      window.history.replaceState(window.history.state, "", url);
    };
    window.addEventListener("liveChart.open", open);
    return () => window.removeEventListener("liveChart.open", open);
  }, [place]);
  const [drawing, setDrawing] = useState(false);
  const [drawn, setDrawn] = useState<Drawn>({ tool: null, picked: null, count: 0, back: false });
  const pen = useRef<Pen>(null);
  const [writing, setWriting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [on, setOn] = useState<Shown>(allOn);
  const chosen = useRef(on);
  const [shade, setShade] = useState(FAINT);
  const shaded = useRef(shade);
  // After the first paint, so the server and the browser start from the same page.
  useEffect(() => {
    const look = ({ on: next, shade: strong }: Look) => {
      if (next) {
        setOn((chosen.current = next));
        made.current?.show(next);
      }
      if (strong !== undefined) {
        setShade((shaded.current = strong));
        made.current?.shade(strong);
      }
    };
    look({ on: kept(), shade: keptShade() });
    const hear = (event: Event) => look((event as CustomEvent<Look>).detail);
    window.addEventListener(LOOK, hear);
    return () => window.removeEventListener(LOOK, hear);
  }, []);
  const changeShade = (next: number) => {
    keepShade(next);
    tellLook({ shade: next });
  };
  const flip = (id: Study) => {
    const next = { ...chosen.current, [id]: !chosen.current[id] };
    keep(next);
    tellLook({ on: next });
  };

  const from = useRef<1 | -1>(1);
  const change = (next: Turn, by: 1 | -1) => {
    from.current = by;
    setTurn(next);
    keepTurn(place, next);
  };
  const turnBy = (by: 1 | -1) => change({ ...turn, at: turn.at ? 0 : 1 }, by);
  /** Another candle length for the chart on show. The other chart has it already: go there instead. */
  const pickFrame = (next: Frame) => {
    if (next === frame) return;
    const other = turn.at ? 0 : 1;
    if (turn.frames[other] === next) return turnBy(1);
    change({ at: turn.at, frames: turn.at ? [turn.frames[0], next] : [next, turn.frames[1]] }, 1);
  };
  const wanted = useRef(frame);
  useEffect(() => {
    wanted.current = frame;
    setTrouble((before) => (before === "failed" ? null : before));
    watch.current?.show(frame);
  }, [frame]);
  // A thumb swipes on the arrows or the title, as on a card's top bar. On the chart itself a swipe moves the candles.
  const swiped = useRef(turnBy);
  swiped.current = turnBy;
  useEffect(() => attachCardSwipe([title.current!, arrows.current!], plot.current!, () => ({ at: 0, can: { prev: true, next: true }, go: (at) => { swiped.current(at < 0 ? -1 : 1); return true; }, peek: setPeek })), []);
  // The other chart comes in from the side it was asked for. The first one is simply there.
  const drawnBefore = useRef<Frame | null>(null);
  useEffect(() => {
    const first = drawnBefore.current === null;
    drawnBefore.current = drawnFrame;
    if (first || drawnFrame === null || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    plot.current?.animate([{ transform: `translateX(${from.current * 36}px)`, opacity: 0.35 }, { transform: "none", opacity: 1 }], { duration: 200, easing: "ease-out" });
  }, [drawnFrame]);

  useEffect(() => {
    const element = box.current;
    if (!element || !visible) return;
    let gone = false, kept = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    void import("lightweight-charts").then((library) => {
      if (gone) return;
      const chart = (made.current = makeChart(symbol, element, library, {
        read: (next) => setReading((before) => (before && next && same(before.candle, next.candle) && before.held === next.held && before.before === next.before ? before : next)),
        away: setAway,
        drawn: setDrawn, levels: setLevels, menu: setMenu, error: setFailure,
        write: (at) => pen.current?.write(at),
        redrawn: () => pen.current?.place(),
      }, chosen.current, shaded.current, latestDilution.current));
      const watching = (watch.current = watchChart(symbol, wanted.current, {
        draw(data, change) {
          const last = chart.draw(data, change);
          setDrawnFrame(data.frame);
          setTrouble(last ? null : "empty");
          // No candle of this length: the numbers of the one before would be wrong here.
          if (!last) return setNow(null);
          if (!kept) keepSymbol(place, symbol);
          kept = true;
          const counted = chart.counted() ?? last;
          const next: Now = { symbol, price: last.c, sma: last.sma, daily: last.daily, vwap: last.vwap, ema: last.ema, pivot: data.history.pivot, day: easternDay(last.t), volume: counted.v, before: chart.before(counted), rvol: counted.rvol, counted: counted.t, at: last.t, willy: last.willy, dayWilly: last.dayWilly };
          setNow((before) => (before && (Object.keys(next) as (keyof Now)[]).every((key) => before[key] === next[key]) ? before : next));
        },
        status: (next) => setStatus((before) => (before.state === next.state && before.at === next.at ? before : next)),
        failed: () => setTrouble("failed"),
      }));
      stop = () => {
        watching.stop();
        watch.current = null;
        chart.remove();
        made.current = null;
      };
    }).catch(() => {
      if (gone) return;
      setTrouble("failed");
      again = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
    });
    return () => {
      gone = true;
      clearTimeout(again);
      stop();
      setNow(null);
      setTrouble(null);
      setReading(null);
      setAway(false);
      setStatus({ state: "connecting", at: null });
    };
  }, [visible, attempt, symbol, place]);
  useEffect(() => { made.current?.filings(dilution); }, [dilution]);

  /** Left and Right read one candle at a time, Escape lets go. */
  const readKeys = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") made.current?.step(event.key === "ArrowLeft" ? -1 : 1);
    else if (event.key === "Escape" && reading?.held && !drawn.tool && !drawn.alert) made.current?.release();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const waiting = now !== null && drawnFrame !== frame;
  const money = (value: number | null) => (value === null ? "–" : value.toFixed(decimalsOf(now!.price)));
  const read = now && reading ? reading.candle : null;
  // The numbers beside the names are the newest ones, or those of the candle being read.
  const at = now && (read ? { ...read, volume: read.v, before: reading!.before } : now);
  const counted = !now ? null : read ? read.t : now.counted !== now.at ? now.counted : null;
  /** One drawing is picked, or a note is being written: the bin is for that one. */
  const one = writing || drawn.picked !== null || !!drawn.alert;
  const bin = drawn.alert ? "Remove alert" : one ? "Delete this drawing" : "Delete all drawings";
  const isLong = long(drawnFrame ?? frame);
  const lines: Named[] = !at ? [] : [
    ...(isLong ? [] : [{ id: "vwap", name: "VWAP", value: money(at.vwap) }]),
    { id: "sma", name: "200 SMA", value: money(at.sma) },
    ...(isLong ? [{ id: "daily", name: "Daily 200 SMA", value: money(at.daily) }] : []),
    { id: "ema", name: "9 EMA", value: money(at.ema) },
    { id: "pivot", name: "Monthly pivot", value: money(now!.pivot) },
    { id: "missed", name: "Missed pivots" },
    ...(dilution ? [{ id: "dilution", name: "Dilution" }] : []),
    ...(isLong ? [] : [{ id: "session", name: "Market hours" }]),
  ];
  const parts: Named[] = !at ? [] : [
    { id: "volume", name: "Volume", value: compact.format(at.volume), more: [times(at.rvol) && `${times(at.rvol)} average`, at.before !== null && `${compact.format(at.before)} before`, counted !== null && clock.format(counted)].filter(Boolean).join(", ") },
    { id: "willy", name: "Free Willy", value: depth(at.willy), more: isLong ? null : `day ${depth(at.dayWilly)}` },
  ];
  const chip = ({ id, name, value, more }: Named) => (
    <button type="button" className={s.chip} data-study={id} aria-pressed={on[id as Study]} onClick={() => flip(id as Study)}>
      <i aria-hidden="true" />{name}{value && <b>{value}</b>}{more && <span className={s.extra}>{more}</span>}
    </button>
  );
  const take = () => {
    const { drawing, scene } = made.current!.shot(), length = frameName(drawnFrame ?? frame), time = Date.now();
    const seen = ({ id }: Named) => on[id as Study];
    const title = { symbol, frame: length, price: money(now!.price), when: `${dated.format(time)}, ${clock.format(time)} ET` };
    return { picture: pngOf(pictureOf(plot.current!.closest("section")!, drawing, scene, title, lines.filter((one) => seen(one) && one.id !== "session"), parts.filter(seen))), name: `${symbol} ${length} ${dated.format(time)}.png` };
  };
  return (
    <section className={s.chart} aria-label="Live chart" data-live-chart data-state={now ? status.state : "loading"}>
      {peek && <div className={s.peek} data-side={peek} aria-hidden="true">{frameName(turn.frames[turn.at ? 0 : 1])}</div>}
      <div ref={plot} className={s.plot} data-waiting={waiting || undefined}>
        <div ref={box} className={s.box} tabIndex={0} role="group" aria-label={`${symbol}, ${frameName(frame)} candles. Left and Right read one candle at a time.`} onKeyDown={readKeys} />
        <div className={s.over} data-part="over" aria-hidden="true">
          <i className={s.band} data-part="band" />
          <i className={s.thread} data-part="thread" />
          <i className={s.bead} data-part="bead"><i data-part="ring" /></i>
          <span className={s.tag} data-part="pivot"><small>Pivot</small>{now && money(now.pivot)}</span>
          <span className={s.tag} data-part="price"><span>{now && money(now.price)}</span>{now && status.state !== "closed" && <Left frame={drawnFrame ?? frame} time={() => watch.current?.time() ?? Date.now()} />}</span>
        </div>
        <div data-part="strikes" className={s.strikes} hidden={!on.dilution || waiting || now?.symbol !== symbol}>
          {dilution?.warrants.map((w, i) => <a key={symbol+i} hidden aria-label={warrantLabel(w)} href={secUrl(w.url) ? w.url : undefined} target="_blank" rel="noopener noreferrer" />)}
        </div>
        <div data-part="deals" className={s.deals} hidden={!on.dilution || waiting || now?.symbol !== symbol}>
          {dilution?.deals.map((deal, i) => deal.unadjusted ? <span hidden key={symbol + i} /> : (
            <a key={symbol + i} hidden aria-label={dealLabel(deal)} href={secUrl(deal.url) ? deal.url : undefined} target="_blank" rel="noopener noreferrer">
              <span role="tooltip">{dealLabel(deal)}</span>
            </a>
          ))}
        </div>
        {levels.map(({ id, y, text, picked, saving }) => (
          <div key={id} className={s.alertLine} data-alert-line={id} data-picked={picked || undefined} data-saving={saving || undefined} style={{ top: y }}>
            <Bell /><b>{text}</b>
          </div>
        ))}
        <div data-colors hidden>
          {["up", "down", "shade", "text", "back", "muted", "line", "sma", "daily", "vwap", "ema", "breach", "deep", "day", "draw", "pre", "post"].map((name) => <i key={name} data-color={name} />)}
        </div>
        {!now && <p className={s.note} role="status">{trouble === "empty" ? `No prices for ${symbol} at ${frameName(frame)}. Check the symbol, or try a longer time frame.` : trouble ? "The chart could not load. Trying again." : "Loading the chart"}</p>}
        {waiting && <p className={s.note} role="status">{trouble ? "The chart could not load. Trying again." : `Loading ${frameName(frame)}`}</p>}
      </div>
      {menu && <AlertMenu menu={menu} />}
      {failure && <p className={s.note} role="alert">{failure}</p>}
      {now && <Notes key={symbol} ref={pen} chart={() => made.current?.hand} symbol={symbol} picked={drawn.picked} pick={(id) => made.current?.hand.pick(id)} drawing={drawn.tool !== null} writes={setWriting} />}
      <div className={s.head} data-part="head">
        <header ref={title} className={s.top}>
          <SymbolPicker symbol={symbol} pick={setSymbol} hears={hears} />
          {now && <strong className={s.price} data-live-price>{money(now.price)}</strong>}
          {now && <span className={s.state} data-live-state={status.state}>{said(status)}</span>}
        </header>
        <FramePicker all={arrows} turn={turn} flip={turnBy} pick={pickFrame} />
        {now && <Camera take={take} link={() => `${window.location.origin}/chat?page=${chartPage(symbol, frame)}`} />}
        {now && <Watermark shade={shade} change={changeShade} />}
        {(split || full) && (
          <div className={s.turn} role="group" aria-label="Chart size">
            {split && (split.second
              ? <button type="button" aria-label="Close this chart" title="Close this chart" onClick={() => split.turn(false)}><Icon name="close" /></button>
              : <button type="button" aria-pressed={split.on} aria-label="Two stocks side by side" title="Two stocks side by side" onClick={() => split.turn(!split.on)}><Icon name="split" /></button>)}
            {full && <button type="button" aria-label={full.on ? "Leave full page" : "Full page"} title={full.on ? "Leave full page (Esc)" : "Full page"} onClick={() => full.turn(!full.on)}><Icon name={full.on ? "less" : "full"} /></button>}
          </div>
        )}
        {now && (
          <div className={s.draw} role="group" aria-label="Drawing">
            <button type="button" aria-label="Drawing tools" title="Drawing tools" aria-expanded={drawing} onClick={() => { if (drawing) made.current?.hand.take(null); setDrawing(!drawing); }}><Icon name="pencil" /></button>
            {drawing && TOOLS.map(([kind, name]) => (
              <button key={kind} type="button" aria-label={name} title={name} aria-pressed={drawn.tool === kind} onClick={() => made.current?.hand.take(drawn.tool === kind ? null : kind)}><Icon name={kind} /></button>
            ))}
            {drawing && <button type="button" aria-label="Alert" title="Alert" aria-pressed={drawn.tool === "alert"} onClick={() => made.current?.hand.take(drawn.tool === "alert" ? null : "alert")}><Bell /></button>}
            {drawing && <button type="button" aria-label="Undo" title="Undo" disabled={!drawn.back} onClick={() => made.current?.hand.undo()}><Icon name="undo" /></button>}
            {(drawing || one) && (
              // While a note is written the press must not take the keyboard from it: that would finish it, and the bin would then mean all of them.
              <button type="button" aria-label={bin} title={bin} disabled={!drawn.count && !writing && !drawn.alert}
                onMouseDown={(event) => { if (writing) event.preventDefault(); }} onClick={() => { if (!pen.current?.drop()) made.current?.hand.remove(); }}><Icon name="bin" /></button>
            )}
          </div>
        )}
        {now && (
          <ul className={s.values}>
            {lines.map((line) => <li key={line.id} data-line={line.id}>{chip(line)}</li>)}
          </ul>
        )}
      </div>
      <CompanyFacts facts={facts} symbol={symbol} />
      {read && (
        <div className={s.card} data-read={read.c >= read.o ? "up" : "down"}>
          <p role="status">
            <i aria-hidden="true">{read.c >= read.o ? "▲" : "▼"}</i>
            <b>{easternDay(read.t) === now!.day ? "" : `${(now!.at - read.t > 300 * 86_400_000 ? dated : date).format(read.t)}, `}{clock.format(read.t)}</b>
            <span className={s.spoken}>{read.c >= read.o ? "closed up" : "closed down"}</span>
          </p>
          <dl>
            {([["O", "Open", read.o], ["H", "High", read.h], ["L", "Low", read.l], ["C", "Close", read.c]] as const).map(([letter, name, value]) => (
              <div key={letter}><dt><abbr title={name}>{letter}</abbr></dt><dd>{money(value)}</dd></div>
            ))}
            <div><dt><abbr title="Volume">Vol</abbr></dt><dd>{compact.format(read.v)}</dd></div>
            <div className={s.lines}><dt>VWAP</dt><dd>{money(read.vwap)}</dd></div>
            <div className={s.lines}><dt>200</dt><dd>{money(read.sma)}</dd></div>
          </dl>
          {read.mark && <span className={s.mark} data-mark={read.mark}>{MARKS[read.mark].words}</span>}
          {reading!.held && <button type="button" aria-label="Stop reading this candle" onClick={() => made.current?.release()}>×</button>}
        </div>
      )}
      {now && (
        <div className={s.low}>
          {parts.map((one) => (
            <div key={one.id}>
              {chip(one)}
              {/* The day is rebuilt from every real trade overnight, and the marks with it. */}
              {one.id === "willy" && on.willy && <p className={s.hint}>Live marks can shift by the next day</p>}
            </div>
          ))}
        </div>
      )}
      {now && (
        <div className={s.tools}>
          <button type="button" aria-label="Show more time" title="Show more time" onClick={() => made.current?.zoom(1.5)}>−</button>
          <button type="button" aria-label="Show less time" title="Show less time" onClick={() => made.current?.zoom(1 / 1.5)}>+</button>
        </div>
      )}
      {now && away && <button type="button" className={s.now} onClick={() => made.current?.now()}>Now <i aria-hidden="true">→</i></button>}
    </section>
  );
}
