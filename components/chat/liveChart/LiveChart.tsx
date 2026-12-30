"use client";
import { useEffect, useRef, useState } from "react";
import type { AutoscaleInfo, CustomSeriesOptions, Logical, LogicalRange, MouseEventParams, Time, UTCTimestamp } from "lightweight-charts";
import { easternClock, easternDay, todayWithStudies, type Candle } from "@/lib/liveChart/bars";
import { watchChart, type Chart, type Status } from "@/lib/liveChart/watch";
import { HOURS, hours, plushView, VOLUME_SHARE, type Item, type Placed, type Rgb, type Scene } from "./plush";
import s from "./LiveChart.module.css";

type Now = { symbol: string; price: number; sma: number | null; vwap: number | null; pivot: number | null; day: number };
/** The candle being read, and the side its card sits on (away from the candle). */
type Reading = { candle: Candle; side: "left" | "right"; held: boolean };
type Hooks = { read: (reading: Reading | null) => void; away: (away: boolean) => void };
const RETRY_MS = 5_000;
/** Candles open at least this wide, so a body and its rim can be told apart. */
const COMFORT_PX = 6;

const decimals = (price: number) => (price < 10 ? 3 : 2);
const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const date = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const time = (t: number) => (easternClock(t) / 1000) as UTCTimestamp;
const item = (candle: Candle): Item => ({ time: time(candle.t), candle });
const same = (a: Candle, b: Candle) => a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v && a.sma === b.sma && a.vwap === b.vwap;
const clamp = (n: number, low: number, high: number) => Math.min(Math.max(n, low), high);

function said({ state, at }: Status): string {
  if (state === "closed") return "Market closed";
  if (state === "live") return "Live";
  if (state === "quiet") return at === null ? "No price yet" : `No new price since ${clock.format(at)} ET`;
  return state === "connecting" ? "Connecting" : "Reconnecting";
}

/** The chart itself: made once, then told about new candles. It reads its colors from the look around it. */
function makeChart(box: HTMLElement, { createChart, ColorType, CrosshairMode, LineStyle, customSeriesDefaultOptions }: typeof import("lightweight-charts"), hooks: Hooks) {
  // The drawing needs plain colors, so each one goes through a pixel first.
  const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!pixel) throw new Error("no canvas");
  const section = box.closest<HTMLElement>("[data-live-chart]")!;
  const part = (name: string) => section.querySelector<HTMLElement>(`[data-part="${name}"]`)!;
  const over = part("over"), band = part("band"), bead = part("bead"), ring = part("ring"), thread = part("thread"), priceTag = part("price"), pivotTag = part("pivot"), head = part("head");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  const black: Rgb = [0, 0, 0];
  const scene: Scene = { colors: { up: black, down: black, text: black, back: black, muted: black, sma: black, vwap: black }, dark: false, font: "sans-serif", fontSize: 11, pivot: null, top: 0, placed };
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
    // Keep the pivot in view while that leaves the candles at least half the height.
    autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
      const info = original();
      if (!info?.priceRange || scene.pivot === null) return info;
      const { minValue, maxValue } = info.priceRange;
      const low = Math.min(minValue, scene.pivot), high = Math.max(maxValue, scene.pivot);
      return high - low <= 2 * (maxValue - minValue) ? { ...info, priceRange: { minValue: low, maxValue: high } } : info;
    },
  });
  let shown: Candle[] = [];
  let todays = 0;
  let opened = false;
  /** The candle under the pointer, and the one held by a tap or the buttons. */
  let hover: number | null = null, held: number | null = null;
  let away = false, homeBars = 120;
  let ease = false;
  let side: Reading["side"] = "left";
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
  function placed({ x, price, pivot, space, height }: Placed) {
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
    show(pivotTag, inside(pivot));
    if (inside(pivot)) set(over, "--pivot-y", `${inside(price) && Math.abs(pivot - price) < 24 ? price + (pivot >= price ? 24 : -24) : pivot}px`);
    placeBand();
  }
  function tell() {
    const at = hover ?? held;
    const candle = at === null ? undefined : shown[at];
    if (!candle) return hooks.read(null);
    // The card changes sides only well past the middle, so a pointer resting there does not send it back and forth.
    const x = (scale.logicalToCoordinate(at as Logical) ?? 0) / scale.width();
    if (x > 0.6) side = "left";
    else if (x < 0.4) side = "right";
    hooks.read({ candle, side, held: hover === null });
  }
  const index = ({ point, logical }: MouseEventParams<Time>) => (point && logical !== undefined && shown[Math.round(logical)] ? Math.round(logical) : null);

  // A mouse reads the candle under it. A thumb taps one to hold it, taps it again to let go, or presses and slides.
  let touch = false, heldBefore: number | null = null;
  const pressed = (event: PointerEvent) => {
    touch = event.pointerType !== "mouse";
    heldBefore = held;
  };
  box.addEventListener("pointerdown", pressed, true);
  const moved = (event: MouseEventParams<Time>) => {
    const at = index(event);
    if (touch) {
      if (at === null || at === held) return;
      held = at;
    } else {
      if (at === hover) return;
      hover = at;
    }
    placeBand();
    tell();
  };
  const tapped = (event: MouseEventParams<Time>) => {
    if (!touch) return;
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

  /** Room at the top for the floating panels and the hour names, and at the bottom for volume. */
  function fit() {
    const height = box.clientHeight - scale.height();
    if (height <= 0) return;
    // Only a new height or width counts: a panel that grows a pixel sideways with a new price moves nothing.
    const size = `${box.clientWidth} ${height} ${head.offsetTop + head.offsetHeight} ${scene.fontSize}`;
    if (size === fitted) return;
    fitted = size;
    scene.top = head.offsetTop + head.offsetHeight;
    set(section, "--top", `${scene.top + 8}px`);
    chart.priceScale("right").applyOptions({ scaleMargins: { top: clamp((scene.top + scene.fontSize + 18) / height, 0.06, 0.5), bottom: VOLUME_SHARE + 0.04 } });
    if (opened && !away) home();
  }
  const sizes = new ResizeObserver(fit);
  sizes.observe(box);
  sizes.observe(head);

  function setAll(next: Candle[]) {
    shown = next;
    const digits = decimals(next[next.length - 1]?.c ?? 0);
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
  over.toggleAttribute("data-ready", true);

  // A new look or palette, or the device going dark or light.
  const looks = new MutationObserver(paint);
  for (let node = box.closest<HTMLElement>("[data-theme]"); node; node = node.parentElement?.closest<HTMLElement>("[data-theme]") ?? null) looks.observe(node, { attributes: true, attributeFilter: ["data-theme", "data-palette"] });
  const dark = matchMedia("(prefers-color-scheme: dark)");
  dark.addEventListener("change", paint);

  return {
    draw({ history, past, minutes }: Chart, change: "price" | "bars"): Candle | null {
      const today = todayWithStudies(past, minutes);
      const last = today[today.length - 1] ?? past[past.length - 1] ?? null;
      const before = shown[shown.length - 1];
      todays = today.length;
      if (change === "price" && opened && last && scene.pivot === history.pivot) {
        // The same price again changes nothing, so nothing is drawn.
        if (before && shown.length === past.length + today.length && same(before, last)) return last;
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
    release() {
      held = hover = null;
      placeBand();
      tell();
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
      chart.remove();
    },
  };
}

/** A live 2-minute chart with its VWAP, 200 SMA and current monthly pivot (lib/liveChart/bars.ts says how each is worked out). */
export default function LiveChart({ visible = true }: { visible?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const made = useRef<ReturnType<typeof makeChart> | null>(null);
  const [now, setNow] = useState<Now | null>(null);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState<Status>({ state: "connecting", at: null });
  const [reading, setReading] = useState<Reading | null>(null);
  const [away, setAway] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const element = box.current;
    if (!element || !visible) return;
    let gone = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    void import("lightweight-charts").then((library) => {
      if (gone) return;
      const chart = (made.current = makeChart(element, library, {
        read: (next) => setReading((before) => (before && next && same(before.candle, next.candle) && before.side === next.side && before.held === next.held ? before : next)),
        away: setAway,
      }));
      const end = watchChart({
        draw(data, change) {
          const last = chart.draw(data, change);
          setFailed(false);
          if (!last) return;
          const next: Now = { symbol: data.history.symbol, price: last.c, sma: last.sma, vwap: last.vwap, pivot: data.history.pivot, day: easternDay(last.t) };
          setNow((before) => (before && (Object.keys(next) as (keyof Now)[]).every((key) => before[key] === next[key]) ? before : next));
        },
        status: (next) => setStatus((before) => (before.state === next.state && before.at === next.at ? before : next)),
        failed: () => setFailed(true),
      });
      stop = () => {
        end();
        chart.remove();
        made.current = null;
      };
    }).catch(() => {
      if (gone) return;
      setFailed(true);
      again = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
    });
    return () => {
      gone = true;
      clearTimeout(again);
      stop();
      setNow(null);
      setFailed(false);
      setReading(null);
      setAway(false);
      setStatus({ state: "connecting", at: null });
    };
  }, [visible, attempt]);

  const money = (value: number | null) => (value === null ? "–" : value.toFixed(decimals(now!.price)));
  const read = now && reading ? reading.candle : null;
  return (
    <section className={s.chart} aria-label="Live chart" data-live-chart data-state={now ? status.state : "loading"}>
      <div className={s.plot}>
        <div ref={box} className={s.box} />
        <div className={s.over} data-part="over" aria-hidden="true">
          <i className={s.band} data-part="band" />
          <i className={s.thread} data-part="thread" />
          <i className={s.bead} data-part="bead"><i data-part="ring" /></i>
          <span className={s.tag} data-part="pivot"><small>Pivot</small>{now && money(now.pivot)}</span>
          <span className={s.tag} data-part="price">{now && money(now.price)}</span>
        </div>
        <div data-colors hidden>
          {["up", "down", "shade", "text", "back", "muted", "line", "sma", "vwap"].map((name) => <i key={name} data-color={name} />)}
        </div>
        {!now && <p className={s.note} role="status">{failed ? "The chart could not load. Trying again." : "Loading the chart"}</p>}
      </div>
      <div className={s.head} data-part="head">
        <header className={s.top}>
          <h2>{now?.symbol ?? "Live chart"}</h2>
          {now && <strong className={s.price} data-live-price>{money(now.price)}</strong>}
          {now && <span className={s.state} data-live-state={status.state}>{said(status)}</span>}
          <span className={s.about}>2-minute, Eastern time</span>
        </header>
        {now && (
          <ul className={s.values}>
            <li data-line="vwap">VWAP <b>{money(now.vwap)}</b></li>
            <li data-line="sma">200 SMA <b>{money(now.sma)}</b></li>
            <li data-line="pivot">Monthly pivot <b>{money(now.pivot)}</b></li>
          </ul>
        )}
      </div>
      {read && (
        <div className={s.card} data-side={reading!.side} data-read={read.c >= read.o ? "up" : "down"}>
          <p role="status">
            <i aria-hidden="true">{read.c >= read.o ? "▲" : "▼"}</i>
            <b>{clock.format(read.t)}</b>
            <span>{[easternDay(read.t) === now!.day ? "" : date.format(read.t), HOURS[hours(read.t)]].filter(Boolean).join(", ")}</span>
            <span className={s.spoken}>{read.c >= read.o ? "closed up" : "closed down"}</span>
          </p>
          <dl>
            <div><dt>Open</dt><dd>{money(read.o)}</dd></div>
            <div><dt>High</dt><dd>{money(read.h)}</dd></div>
            <div><dt>Low</dt><dd>{money(read.l)}</dd></div>
            <div><dt>Close</dt><dd>{money(read.c)}</dd></div>
            <div><dt>Volume</dt><dd>{compact.format(read.v)}</dd></div>
            <div className={s.extra}><dt>VWAP</dt><dd>{money(read.vwap)}</dd></div>
            <div className={s.extra}><dt>200 SMA</dt><dd>{money(read.sma)}</dd></div>
          </dl>
          {reading!.held && <button type="button" aria-label="Stop reading this candle" onClick={() => made.current?.release()}>×</button>}
        </div>
      )}
      {now && (
        <div className={s.tools}>
          <button type="button" aria-label="Read the candle before" title="Candle before" onClick={() => made.current?.step(-1)}>‹</button>
          <button type="button" aria-label="Read the candle after" title="Candle after" onClick={() => made.current?.step(1)}>›</button>
          <button type="button" aria-label="Show more time" title="Show more time" onClick={() => made.current?.zoom(1.5)}>−</button>
          <button type="button" aria-label="Show less time" title="Show less time" onClick={() => made.current?.zoom(1 / 1.5)}>+</button>
        </div>
      )}
      {now && away && <button type="button" className={s.now} onClick={() => made.current?.now()}>Now <i aria-hidden="true">→</i></button>}
    </section>
  );
}
