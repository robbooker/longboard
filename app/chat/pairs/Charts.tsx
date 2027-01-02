import { useEffect, useRef, useState } from "react";
import { createChart, ColorType, type Logical } from "lightweight-charts";
import type { Stats } from "@/lib/pairs/stats";
import { num, type Pair } from "./display";
import s from "./pairs.module.css";

const titles = ["Prices starting at 100", "How stretched", "Moves together over 60 days"];
export default function Charts({ pair, t }: { pair: Pair; t: Stats }) {
  const [year, setYear] = useState(true);
  const [hover, setHover] = useState<number>();
  const root = useRef<HTMLDivElement>(null);
  const start = year ? t.year : 0;
  const first = t.days[start];
  const current = t.days[hover ?? t.days.length - 1];
  useEffect(() => {
    const el = root.current!;
    const days = t.days.slice(start);
    const colors = getComputedStyle(el);
    const color = (name: string) => colors.getPropertyValue("--" + name).trim();
    const a = days.map((d) => (100 * d.a) / first.a),
      b = days.map((d) => (100 * d.b) / first.b);
    const values = [a, days.map((d) => d.stretch), days.map((d) => d.rolling)];
    const panels = Array.from(el.querySelectorAll<HTMLElement>("[role=img]"));
    const plots = panels.map((panel, i) => {
      const host = panel.querySelector("div")!;
      const chart = createChart(host, {
        width: panel.clientWidth,
        height: panel.clientHeight,
        handleScroll: false,
        handleScale: false,
        layout: {
          background: { type: ColorType.Solid, color: "transparent" },
          textColor: color("text-secondary"),
          fontSize: 11,
        },
        rightPriceScale: {
          minimumWidth: 62,
          borderVisible: false,
          scaleMargins: { top: 0.09, bottom: 0.09 },
        },
        grid: { vertLines: { visible: false }, horzLines: { color: color("border") } },
        timeScale: { visible: i === 2, borderVisible: false, minBarSpacing: 0.01 },
        crosshair: { vertLine: { visible: false }, horzLine: { visible: false } },
      });
      const extent = Math.max(2.5, ...values[1].map((x) => Math.abs(x ?? 0)));
      function line(series: (number | null)[], ink: string) {
        const limit = i === 1 ? extent : 1;
        const curve = chart.addLineSeries({
          color: ink,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          ...(i
            ? { autoscaleInfoProvider: () => ({ priceRange: { minValue: -limit, maxValue: limit } }) }
            : {}),
        });
        curve.setData(
          series.map((v, j) => (v === null ? { time: days[j].date } : { time: days[j].date, value: v })),
        );
        return curve;
      }
      const main = line(values[i], color(i === 0 ? "accent" : "text-primary"));
      const second = i === 0 ? line(b, color("danger")) : null;
      if (i === 1) {
        // A symmetric scale leaves 9% clear at each edge, so ±2 is 82/extent percent from center.
        panel.style.setProperty("--zone", 50 - 82 / extent + "%");
        for (const price of [-2, 2])
          main.createPriceLine({ price, color: color("danger"), lineVisible: false, axisLabelVisible: true });
      }
      function resize() {
        chart.resize(panel.clientWidth, panel.clientHeight, true);
        chart.timeScale().fitContent();
      }
      const observer = new ResizeObserver(resize);
      observer.observe(panel);
      resize();
      return { chart, observer, main, second };
    });
    // All three plots have a point (or a blank) for every shared date.
    const cursors = panels.map((panel) => ({
      vertical: panel.querySelector("i")!,
      horizontal: panel.querySelector("u")!,
    }));
    function move(e: PointerEvent) {
      const panel = panels.find((p) => p.contains(e.target as Node));
      if (!panel) return leave();
      const scale = plots[0].chart.timeScale();
      const logical = scale.coordinateToLogical(e.clientX - panel.getBoundingClientRect().left);
      if (logical === null || logical > days.length) return leave();
      const j = Math.max(0, Math.min(days.length - 1, Math.round(logical)));
      setHover(start + j);
      cursors.forEach(({ vertical, horizontal }, i) => {
        const value = values[i][j];
        const y = value === null ? null : plots[i].main.priceToCoordinate(value);
        horizontal.hidden = y === null;
        if (y !== null) horizontal.style.top = y + "px";
        vertical.style.left = plots[i].chart.timeScale().logicalToCoordinate(j as Logical) + "px";
        vertical.hidden = false;
      });
    }
    function leave() {
      setHover(undefined);
      cursors.forEach(({ vertical, horizontal }) => {
        vertical.hidden = horizontal.hidden = true;
      });
    }
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    function label() {
      const [x, y] = [
        plots[0].main.priceToCoordinate(a.at(-1)!),
        plots[0].second!.priceToCoordinate(b.at(-1)!),
      ];
      if (x === null || y === null) return;
      const offset = Math.max(0, (22 - Math.abs(x - y)) / 2) * (x <= y ? -1 : 1);
      const labels = panels[0].querySelectorAll("b");
      labels[0].style.top = x + offset + "px";
      labels[1].style.top = y - offset + "px";
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(label);
    });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      plots.forEach(({ observer, chart }) => {
        observer.disconnect();
        chart.remove();
      });
    };
  }, [start, t, first]);
  return (
    <div className={s.charts} ref={root}>
      <div className={s.controls}>
        {[true, false].map((one) => (
          <button
            key={String(one)}
            aria-pressed={year === one}
            onClick={() => {
              setYear(one);
              setHover(undefined);
            }}
          >
            {one ? "1 year" : "3 years"}
          </button>
        ))}
        <time>{current.date}</time>
      </div>
      {titles.map((title, i) => (
        <div key={title}>
          <h4>
            {title}{" "}
            {i === 0 ? (
              <span>
                <span className={s.a}>
                  {pair.a} {num((100 * current.a) / first.a)}
                </span>{" "}
                ·{" "}
                <span className={s.b}>
                  {pair.b} {num((100 * current.b) / first.b)}
                </span>
              </span>
            ) : (
              <span>{num(i === 1 ? current.stretch : current.rolling)}</span>
            )}
          </h4>
          <div
            className={s.plot}
            role="img"
            aria-label={title + " for " + pair.first + " and " + pair.second}
          >
            <div />
            {i === 0 && (
              <>
                <b className={s.a}>{pair.a}</b>
                <b className={s.b}>{pair.b}</b>
              </>
            )}
            {i === 1 && (
              <>
                <em />
                <em />
              </>
            )}
            <i hidden />
            <u hidden />
          </div>
        </div>
      ))}
    </div>
  );
}
