"use client";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { unpack } from "@/lib/pairs/payload";
import { groups } from "@/lib/pairs/favorites";
import type { Stats } from "@/lib/pairs/stats";
import Detail from "./Detail";
import s from "./pairs.module.css";

import { num, side, type Pair } from "./display";
const columns = [
  "Pair",
  "Stretch · 250 days",
  "Moves together · all",
  "Last 60 days",
  "How stretched",
  "Which side is high",
  "Past cases",
  "Came back",
  "Usual days back",
];
function key(p: Pair, index: number) {
  const t = p.stats;
  if (!index) return p.first + p.second;
  if (!t) return null;
  return [
    null,
    Math.abs(t.stretch),
    t.correlation,
    t.recent,
    Math.abs(t.stretch),
    side(p, t),
    t.cases.length,
    t.completed ? t.back / t.completed : null,
    t.median,
  ][index];
}
function Spark({ stats }: { stats: Stats }) {
  const values = stats.days.slice(-250).map((d) => d.stretch);
  const scale = 15 / Math.max(3, ...values.map((x) => Math.abs(x ?? 0)));
  return (
    <svg
      role="img"
      aria-label="Stretch over the last 250 days"
      viewBox="0 0 249 36"
      preserveAspectRatio="none"
    >
      <path stroke="var(--border)" d="M0 18H249" />
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        vectorEffect="non-scaling-stroke"
        points={values.map((x, i) => (x === null ? "" : i + "," + (18 - x * scale))).join(" ")}
      />
    </svg>
  );
}
function Cells({ p }: { p: Pair }) {
  const t = p.stats;
  if (!t) return <td colSpan={8}>Prices unavailable</td>;
  const width = Math.min(50, (Math.abs(t.stretch) * 50) / 3);
  return (
    <>
      <td data-label={columns[1]}>
        <Spark stats={t} />
      </td>
      <td data-label={columns[2]}>{num(t.correlation)}</td>
      <td data-label={columns[3]}>{num(t.recent)}</td>
      <td data-label={columns[4]}>
        <div>
          <strong>{num(t.stretch)}</strong>
          <div className={s.meter} aria-label="Scale from −3 to +3">
            <i style={{ left: (t.stretch < 0 ? 50 - width : 50) + "%", width: width + "%" }} />
          </div>
        </div>
      </td>
      <td data-label={columns[5]}>{side(p, t)}</td>
      <td data-label={columns[6]}>{t.cases.length}</td>
      <td data-label={columns[7]}>
        {t.back} of {t.completed}
      </td>
      <td data-label={columns[8]}>{t.median ?? "—"}</td>
    </>
  );
}
export default function Board() {
  const [data, setData] = useState<Pair[]>();
  const [error, setError] = useState(false);
  const [group, setGroup] = useState("All");
  const [sort, setSort] = useState({ index: 4, asc: false });
  const id = useSearchParams().get("pair");
  const selected = data?.find((p) => p.id === id);
  const previous = useRef<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/chat/pairs", { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(unpack)
      .then((rows) => {
        if (!Array.isArray(rows) || !rows.length) throw Error();
        setData(rows);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!id) {
      if (previous.current) document.getElementById(previous.current)?.focus();
      previous.current = null;
      return;
    }
    document.getElementById("close-pair")?.focus();
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") closeDetail();
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [id, data]);
  function closeDetail() {
    if (previous.current) window.history.back();
    else window.history.replaceState(null, "", "/chat/pairs");
  }
  function open(p: Pair) {
    previous.current = p.id;
    window.history.pushState(null, "", "?pair=" + p.id);
    window.scrollTo(0, 0);
  }
  function order(index: number) {
    setSort({ index, asc: index === sort.index ? !sort.asc : index === 0 || index === 5 });
  }
  const rows = data
    ?.filter((p) => group === "All" || group === p.group)
    .sort((a, b) => {
      const x = key(a, sort.index),
        y = key(b, sort.index);
      if (x === null || y === null) return Number(x === null) - Number(y === null);
      return (x < y ? -1 : x > y ? 1 : 0) * (sort.asc ? 1 : -1);
    });
  const date = selected
    ? selected.stats?.days.at(-1)?.date
    : data
        ?.map((p) => p.stats?.days.at(-1)?.date)
        .sort()
        .filter(Boolean)
        .at(-1);
  return (
    <main className={s.page}>
      <header>
        <div>
          <h1>Pairs</h1>
          <p>Past behaviour, before costs. Pairs can stay apart for a long time.</p>
        </div>
        {date && <small>Prices through {date}</small>}
      </header>
      {error ? (
        <p role="alert">
          Couldn’t load prices. <button onClick={() => location.reload()}>Try again</button>
        </p>
      ) : !data ? (
        <p role="status">Loading prices…</p>
      ) : id ? (
        <>
          <button id="close-pair" onClick={closeDetail}>
            ← Back to pairs
          </button>
          {selected?.stats ? (
            <Detail pair={selected} t={selected.stats} />
          ) : (
            <p>{selected ? "Prices unavailable" : "Pair not found"}</p>
          )}
        </>
      ) : (
        <>
          <div className={s.controls}>
            {["All", ...groups].map((g) => (
              <button key={g} aria-pressed={g === group} onClick={() => setGroup(g)}>
                {g}
              </button>
            ))}
            <label>
              Sort by{" "}
              <select value={sort.index} onChange={(e) => order(Number(e.target.value))}>
                {columns.map((c, i) => (
                  <option key={c} value={i}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <button className={s.reverse} aria-label="Reverse order" onClick={() => order(sort.index)}>
              {sort.asc ? "↑" : "↓"}
            </button>
          </div>
          <table className={s.board}>
            <thead>
              <tr>
                {columns.map((c, i) => (
                  <th key={c} aria-sort={sort.index === i ? (sort.asc ? "ascending" : "descending") : "none"}>
                    <button onClick={() => order(i)}>
                      {c}
                      {sort.index === i ? (sort.asc ? " ↑" : " ↓") : ""}
                      {i === 4 && <small>−3 to +3</small>}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows?.map((p) => (
                <tr
                  key={p.id}
                  id={p.id}
                  tabIndex={0}
                  onClick={() => open(p)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    // Without this the same key press lands on the Close button that takes focus, and closes it again.
                    e.preventDefault();
                    open(p);
                  }}
                >
                  <th scope="row">
                    <span className={s.a}>{p.first}</span> / <span className={s.b}>{p.second}</span>
                    <small>
                      {p.a} / {p.b}
                    </small>
                    {p.stats && p.stats.days.at(-1)?.date !== date && (
                      <small>Through {p.stats.days.at(-1)?.date}</small>
                    )}
                  </th>
                  <Cells p={p} />
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            Most stretched means furthest from zero. Cases still waiting for an answer are left out of “Came
            back”.
          </p>
        </>
      )}
    </main>
  );
}
