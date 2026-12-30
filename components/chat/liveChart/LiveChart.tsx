"use client";
import { useEffect, useRef, useState } from "react";
import type { AutoscaleInfo, IPriceLine, UTCTimestamp } from "lightweight-charts";
import { easternClock, extended, todayWithStudies, tradingHours, type Candle } from "@/lib/liveChart/bars";
import { watchChart, type Chart, type Feed } from "@/lib/liveChart/watch";
import s from "./LiveChart.module.css";

type Now = { symbol: string; price: number; sma: number | null; vwap: number | null; pivot: number | null };
/** No price for this long and the chart says so, with the time of the last one (a halt looks like this). */
const QUIET_MS = 30_000;

const decimals = (price: number) => (price < 10 ? 3 : 2);
const money = (value: number | null) => (value === null ? "–" : value.toFixed(decimals(value)));
const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", second: "2-digit" });
const time = (t: number) => (easternClock(t) / 1000) as UTCTimestamp;

function status(feed: Feed, now: number): { state: string; text: string } {
  if (!tradingHours(now)) return { state: "closed", text: "Market closed" };
  if (!feed.up) return { state: "off", text: "Reconnecting" };
  if (feed.at !== null && now - feed.at > QUIET_MS) return { state: "quiet", text: `No new price since ${clock.format(feed.at)} ET` };
  return { state: "live", text: "Live" };
}

/** The chart itself: made once, then told about new candles. It reads its colors from the look around it. */
async function makeChart(box: HTMLElement) {
  const { createChart, ColorType, LineStyle } = await import("lightweight-charts");
  const chart = createChart(box, {
    autoSize: true,
    timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 4, minBarSpacing: 0.2 },
    rightPriceScale: { scaleMargins: { top: 0.06, bottom: 0.22 } },
  });
  const quiet = { priceLineVisible: false, lastValueVisible: false } as const;
  const shade = chart.addHistogramSeries({ ...quiet, priceScaleId: "hours" });
  chart.priceScale("hours").applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
  const volume = chart.addHistogramSeries({ ...quiet, priceScaleId: "volume", priceFormat: { type: "volume" } });
  chart.priceScale("volume").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 }, visible: false });
  const line = { ...quiet, lineWidth: 2 as const, crosshairMarkerVisible: false };
  const sma = chart.addLineSeries(line);
  const vwap = chart.addLineSeries(line);
  let pivot: number | null = null;
  let pivotLine: IPriceLine | undefined;
  const candles = chart.addCandlestickSeries({
    borderVisible: false,
    // Keep the pivot in view while that leaves the candles at least half the height.
    autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
      const info = original();
      if (!info?.priceRange || pivot === null) return info;
      const { minValue, maxValue } = info.priceRange;
      const low = Math.min(minValue, pivot), high = Math.max(maxValue, pivot);
      return high - low <= 2 * (maxValue - minValue) ? { ...info, priceRange: { minValue: low, maxValue: high } } : info;
    },
  });
  const colors = { up: "", down: "", shade: "", text: "" };
  let shown: Candle[] = [];

  const parts = (c: Candle) => ({
    candle: { time: time(c.t), open: c.o, high: c.h, low: c.l, close: c.c },
    volume: { time: time(c.t), value: c.v, color: `${c.c >= c.o ? colors.up : colors.down}66` },
    shade: { time: time(c.t), value: 1, color: extended(c.t) ? colors.shade : "transparent" },
    sma: c.sma === null ? { time: time(c.t) } : { time: time(c.t), value: c.sma },
    vwap: c.vwap === null ? { time: time(c.t) } : { time: time(c.t), value: c.vwap },
  });
  function setAll(next: Candle[]) {
    shown = next;
    const all = next.map(parts);
    candles.setData(all.map((p) => p.candle));
    volume.setData(all.map((p) => p.volume));
    shade.setData(all.map((p) => p.shade));
    sma.setData(all.map((p) => p.sma));
    vwap.setData(all.map((p) => p.vwap));
    const digits = decimals(next[next.length - 1]?.c ?? 0);
    candles.applyOptions({ priceFormat: { type: "price", precision: digits, minMove: 10 ** -digits } });
  }
  function setLast(c: Candle) {
    const p = parts(c);
    candles.update(p.candle);
    volume.update(p.volume);
    shade.update(p.shade);
    sma.update(p.sma);
    vwap.update(p.vwap);
  }
  function setPivot(price: number | null) {
    if (price === pivot && pivotLine) return;
    if (pivotLine) candles.removePriceLine(pivotLine);
    pivot = price;
    pivotLine = price === null ? undefined : candles.createPriceLine({ price, color: colors.text, lineWidth: 2, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "Monthly pivot" });
  }

  // The chart library reads plain colors only, so each one goes through a pixel first.
  const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const plain = (color: string) => {
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = color;
    pixel.fillRect(0, 0, 1, 1);
    return [...pixel.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const section = box.closest<HTMLElement>("[data-live-chart]")!;
  const read = (name: string) => plain(getComputedStyle(section.querySelector(`[data-color="${name}"]`)!).color);
  const color = (name: string) => `#${read(name).map((n) => n.toString(16).padStart(2, "0")).join("")}`;
  function paint() {
    const [r, g, b] = read("back");
    section.toggleAttribute("data-dark", 0.299 * r + 0.587 * g + 0.114 * b < 128);
    colors.up = color("up");
    colors.down = color("down");
    colors.shade = color("shade");
    colors.text = color("text");
    chart.applyOptions({
      layout: { background: { type: ColorType.Solid, color: color("back") }, textColor: color("muted"), fontFamily: getComputedStyle(box).fontFamily },
      grid: { vertLines: { visible: false }, horzLines: { color: color("line") } },
      rightPriceScale: { borderColor: color("line") },
      timeScale: { borderColor: color("line") },
    });
    candles.applyOptions({ upColor: colors.up, downColor: colors.down, wickUpColor: colors.up, wickDownColor: colors.down });
    sma.applyOptions({ color: color("sma") });
    vwap.applyOptions({ color: color("vwap") });
    pivotLine?.applyOptions({ color: colors.text });
    if (shown.length) setAll(shown);
  }
  paint();

  // A new look or palette, or the device going dark or light.
  const looks = new MutationObserver(paint);
  for (let node = box.closest<HTMLElement>("[data-theme]"); node; node = node.parentElement?.closest<HTMLElement>("[data-theme]") ?? null) looks.observe(node, { attributes: true, attributeFilter: ["data-theme", "data-palette"] });
  const dark = matchMedia("(prefers-color-scheme: dark)");
  dark.addEventListener("change", paint);

  let opened = false;
  return {
    draw({ history, past, minutes }: Chart, change: "price" | "bars"): Candle | null {
      const today = todayWithStudies(past, minutes);
      const last = today[today.length - 1] ?? past[past.length - 1] ?? null;
      if (change === "price" && opened && last) {
        shown = [...past, ...today];
        setLast(last);
      } else setAll([...past, ...today]);
      setPivot(history.pivot);
      if (!opened && last) {
        opened = true;
        // Open on today, or on the latest hours when today has little yet.
        const bars = Math.max(today.length + 5, 120);
        chart.timeScale().setVisibleLogicalRange({ from: shown.length - bars, to: shown.length + 4 });
      }
      return last;
    },
    remove() {
      looks.disconnect();
      dark.removeEventListener("change", paint);
      chart.remove();
    },
  };
}

/** A live 2-minute chart with its VWAP, 200 SMA and current monthly pivot (lib/liveChart/bars.ts says how each is worked out). */
export default function LiveChart({ visible = true }: { visible?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState<Now | null>(null);
  const [failed, setFailed] = useState(false);
  const [feed, setFeed] = useState<Feed>({ up: false, at: null });
  const [clockNow, setClock] = useState(0);

  useEffect(() => {
    const element = box.current;
    if (!element || !visible) return;
    let gone = false;
    let stop = () => {};
    void makeChart(element).then((chart) => {
      if (gone) return chart.remove();
      const end = watchChart({
        draw(data, change) {
          const last = chart.draw(data, change);
          setFailed(false);
          if (last) setNow({ symbol: data.history.symbol, price: last.c, sma: last.sma, vwap: last.vwap, pivot: data.history.pivot });
        },
        feed(next) {
          setFeed(next);
          setClock(Date.now());
        },
        failed: () => setFailed(true),
      });
      stop = () => {
        end();
        chart.remove();
      };
    }, () => setFailed(true));
    const tick = setInterval(() => setClock(Date.now()), 1000);
    return () => {
      gone = true;
      clearInterval(tick);
      stop();
    };
  }, [visible]);

  const state = now ? status(feed, clockNow) : null;
  return (
    <section className={s.chart} aria-label="Live chart" data-live-chart data-state={state?.state ?? "loading"}>
      <header className={s.top}>
        <h2>{now?.symbol ?? "Live chart"}</h2>
        {now && <strong className={s.price} data-live-price>{money(now.price)}</strong>}
        {state && <span className={s.state} data-live-state={state.state}>{state.text}</span>}
        <span className={s.about}>2-minute, Eastern time</span>
      </header>
      {now && (
        <ul className={s.values}>
          <li data-line="vwap">VWAP <b>{money(now.vwap)}</b></li>
          <li data-line="sma">200 SMA <b>{money(now.sma)}</b></li>
          <li data-line="pivot">Monthly pivot <b>{money(now.pivot)}</b></li>
        </ul>
      )}
      <div className={s.plot}>
        <div ref={box} className={s.box} />
        <div data-colors hidden>
          {["up", "down", "shade", "text", "back", "muted", "line", "sma", "vwap"].map((name) => <i key={name} data-color={name} />)}
        </div>
        {!now && <p className={s.note} role="status">{failed ? "The chart could not load. Trying again." : "Loading the chart"}</p>}
      </div>
    </section>
  );
}
