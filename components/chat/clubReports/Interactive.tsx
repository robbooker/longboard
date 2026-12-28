"use client";
import { useEffect, useState, useRef } from "react";
import { calculate, type Inputs } from "./calculation";
import s from "./Report.module.css";

export type ChartData = {
  kind: "bars" | "columns" | "segmented";
  title: string;
  sub: string;
  note?: string;
  callout?: string;
  sources: number[];
  format: string;
  rows: [string, number, string?][];
};
/** src is our own Cloudflare Stream address; captions is the WebVTT text, sent with the report. */
export type ReportVideo = { src: string; poster: string; captions?: string };
export type ReportData = {
  tiles: [string, string][];
  calculator?: Inputs;
  video?: ReportVideo;
  [key: string]: ChartData | Inputs | ReportVideo | [string, string][] | undefined;
};

export function Video({ video, title }: { video: ReportVideo; title: string }) {
  const [track, setTrack] = useState("");
  useEffect(() => {
    if (!video.captions) return;
    const url = URL.createObjectURL(new Blob([video.captions], { type: "text/vtt" }));
    setTrack(url);
    return () => URL.revokeObjectURL(url);
  }, [video.captions]);
  return (
    <video className={s.video} controls playsInline preload="none" poster={video.poster} src={video.src} aria-label={"Video: " + title}>
      {track && <track kind="captions" src={track} srcLang="en" label="English" />}
    </video>
  );
}

export function Contents({ sections }: { sections: { id: string; label: string }[] }) {
  const [active, setActive] = useState(sections[0].id);
  const nav = useRef<HTMLElement>(null);
  const mobile = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const page = nav.current!.closest<HTMLElement>("[data-research]")!;
    const headings = sections.map(({ id }) => page.querySelector("#" + id)!);
    const update = () => {
      const line = page.getBoundingClientRect().top + 80;
      setActive(headings.filter((h) => h.getBoundingClientRect().top <= line).pop()?.id ?? sections[0].id);
    };
    update();
    page.addEventListener("scroll", update, { passive: true });
    return () => page.removeEventListener("scroll", update);
  }, [sections]);
  useEffect(() => {
    const link = nav.current?.querySelector<HTMLElement>("[aria-current]");
    if (link && nav.current) nav.current.scrollTop = link.offsetTop - nav.current.clientHeight / 2;
  }, [active]);
  const links = sections.map(({ id, label }) => (
    <a
      key={id}
      href={"#" + id}
      aria-current={active === id ? "location" : undefined}
      onClick={() => {
        if (mobile.current) mobile.current.open = false;
      }}
    >
      {label}
    </a>
  ));
  return (
    <>
      <nav ref={nav} className={s.desktop} aria-label="In this report">
        <strong>In this report</strong>
        {links}
      </nav>
      <details ref={mobile} className={s.mobile}>
        <summary>In this report</summary>
        <nav>{links}</nav>
      </details>
    </>
  );
}

type CalculatorCopy = {
  title: string;
  proceeds: string;
  deductions: string;
  debt: string;
  cash: string;
  multiple: string;
  amount: string;
  share: string;
  note: string;
};
export function Calculator({ config, copy }: { config: Inputs; copy: CalculatorCopy }) {
  const [money, setMoney] = useState(config.proceeds.start);
  const [cost, setCost] = useState(config.deductions.start);
  const { debt, multiple, perShare, share } = calculate(config, money, cost);
  function slider(label: string, range: Inputs["proceeds"], value: number, set: (v: number) => void) {
    return (
      <label>
        <span>{label}</span>
        <b>C${value}M</b>
        <input
          aria-label={label}
          aria-valuetext={"C$" + value + "M"}
          type="range"
          min={range.min}
          max={range.max}
          step={1}
          value={value}
          onChange={(e) => set(e.target.valueAsNumber)}
        />
      </label>
    );
  }
  return (
    <section className={s.card} id="calculator">
      <h3>{copy.title}</h3>
      {slider(copy.proceeds, config.proceeds, money, setMoney)}
      {slider(copy.deductions, config.deductions, cost, setCost)}
      <dl aria-live="polite">
        {[
          [debt < 0 ? copy.cash : copy.debt, "C$" + Math.abs(debt).toFixed(1) + "M"],
          [copy.multiple, multiple.toFixed(1) + "x"],
          [copy.amount, "C$" + perShare.toFixed(2)],
          [copy.share, (share * 100).toFixed(1) + "%"],
        ].map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p>{copy.note}</p>
    </section>
  );
}

export function Chart({ name, chart }: { name: string; chart: ChartData }) {
  const { title, sub, rows, format, kind, note, sources, callout } = chart;
  const [tip, setTip] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const values = rows.map((row) => row[1]);
  const min = Math.min(0, ...values);
  const max = kind === "segmented" ? values.reduce((a, b) => a + b) : Math.max(...values);
  const percent = (n: number) => (100 * n) / (max - min) + "%";
  const zero = percent(-min);
  const places = format.split(".")[1]?.match(/0+/)?.[0].length ?? 0;
  const amount = (n: number) =>
    (n < 0 ? "−" : "") + format.replace(/0(?:\.0+)?/, Math.abs(n).toFixed(places));
  const description = rows.map(([label, n]) => label + ": " + amount(n));
  const columns = kind === "columns";
  const segmented = kind === "segmented";
  return (
    <figure id={name} className={s.card} data-chart={name} aria-describedby={name + "-description"}>
      <h3>{title}</h3>
      <p>{sub}</p>
      <span hidden id={name + "-description"}>
        {description.join(". ")}
      </span>
      <div className={s.plot}>
        {tip !== null && (
          <span role="tooltip" className={s.tip}>
            {description[tip]}
          </span>
        )}
        <div className={s[kind]}>
          {columns &&
            [0, 5, 10].map((n) => (
              <span
                key={n}
                className={s.grid}
                style={{ top: "calc(2em + " + (190 * (max - n)) / (max - min) + "px)" }}
              />
            ))}
          {rows.map(([label, n, series], i) => {
            const negative = n < 0;
            const color =
              series === "other"
                ? "var(--other)"
                : series === "context" || (segmented && i === 1)
                  ? "var(--context)"
                  : "var(--fill)";
            const size = percent(Math.abs(n));
            const mark = label === callout || negative || i === rows.length - 1;
            return (
              <button
                key={label}
                type="button"
                aria-label={description[i]}
                style={segmented ? { flexGrow: n } : undefined}
                onMouseEnter={() => setTip(i)}
                onMouseLeave={() => setTip(null)}
                onFocus={() => setTip(i)}
                onClick={() => setTip(i)}
                onBlur={() => setTip(null)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setTip(null);
                }}
              >
                {columns ? (
                  <>
                    <span className={s.axis}>
                      <span
                        className={s.column}
                        style={{
                          background: color,
                          height: size,
                          bottom: negative ? percent(n - min) : zero,
                        }}
                        data-negative={negative}
                      >
                        {mark && <b>{n.toFixed(places)}</b>}
                      </span>
                    </span>
                    <span>{label.split(" ")[0]}</span>
                  </>
                ) : segmented ? (
                  <span className={s.piece} style={{ background: color }} />
                ) : (
                  <>
                    <span>{label}</span>
                    <span className={s.track}>
                      <span
                        className={s.bar}
                        data-negative={negative}
                        style={{ background: color, width: size, left: percent(Math.min(0, n) - min) }}
                      >
                        <b>{amount(n)}</b>
                      </span>
                    </span>
                  </>
                )}
              </button>
            );
          })}
        </div>
        {columns && (
          <div className={s.years}>
            <span>{rows[0][0].split(" ")[1]}</span>
            <span>{rows[rows.length - 1][0].split(" ")[1]}</span>
          </div>
        )}
        {segmented && (
          <div className={s.legend}>
            {rows.map(([label, n]) => (
              <span key={label}>
                <b>{amount(n)}</b>
                {label}
              </span>
            ))}
          </div>
        )}
      </div>
      {note && <p>{note}</p>}
      <figcaption>
        Sources{" "}
        {sources.map((n) => (
          <a key={n} href={"#source-" + n}>
            [{n}]
          </a>
        ))}
      </figcaption>
      <button className={s.toggle} type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide" : "Show"} the numbers
      </button>
      {open && (
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, n]) => (
              <tr key={label}>
                <td>{label}</td>
                <td>{amount(n)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </figure>
  );
}
