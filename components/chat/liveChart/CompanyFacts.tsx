"use client";
import { useEffect, useRef, useState } from "react";
import { CFP, CFP_WORDS, type ChartFacts } from "@/lib/chatGainersFacts";
import { flagLabels, type DilutionView } from "@/lib/chatGainersDilution";
import s from "./LiveChart.module.css";

const preference = "liveChart.factsCollapsed";
function initiallyCollapsed() {
  if (typeof window === "undefined") return true;
  try {
    const saved = localStorage.getItem(preference);
    if (saved !== null) return saved === "1";
  } catch { /* Browser storage is optional. */ }
  return window.matchMedia("(max-width: 640px)").matches;
}

export type CompanyData = { facts?: ChartFacts; dilution?: DilutionView };

function Flags({ flags }: Pick<DilutionView, "flags">) {
  const [expanded, expand] = useState(false);
  return (
    <div className={s.flags}>
      <strong>Dilution</strong>
      {flags.slice(0, expanded ? flags.length : 4).map(({ key, label, detail, filed, url }) => (
        <details key={key + url}>
          <summary>{label || flagLabels[key]}</summary>
          {detail && <div>{detail}</div>}
          <a href={url} target="_blank" rel="noopener noreferrer">Filed {filed} ↗</a>
        </details>
      ))}
      {flags.length > 4 && <button type="button" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        {expanded ? "Show less" : `+${flags.length - 4} more`}
      </button>}
    </div>
  );
}

type Props = CompanyData & { symbol: string; price: number | null; visible: boolean; empty: boolean };

export default function CompanyFacts({ symbol, price, visible, empty, facts: supplied, dilution }: Props) {
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  const [answer, setAnswer] = useState<{ symbol: string; facts: ChartFacts } | null>(null);
  const latest = useRef(price);
  useEffect(() => { latest.current = price; }, [price]);
  const ready = !supplied && visible && (price !== null || empty);
  // Asks again the moment a first price arrives, so market cap doesn't wait for the next round.
  const priced = price !== null;
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      const query = new URLSearchParams({ symbol });
      if (latest.current !== null) query.set("price", String(latest.current));
      try {
        const response = await fetch(`/api/chat/gainers/facts/one?${query}`, { signal, cache: "no-store" });
        // A passing server error keeps the card it has and asks again; only a refusal or "no facts" removes it.
        const failed = !response.ok && response.status >= 500;
        const facts: ChartFacts | null = response.ok ? await response.json() : null;
        if (signal.aborted) return;
        if (!failed) setAnswer(facts ? { symbol, facts } : null);
        // Sample the latest candle at the table's cadence, never once per tick.
        if (facts || failed) timer = setTimeout(read, 15_000);
      } catch {
        if (!signal.aborted) timer = setTimeout(read, 15_000);
      }
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [symbol, ready, priced]);

  // Never another stock's facts over this chart.
  const facts = supplied ?? (answer?.symbol === symbol ? answer.facts : null);
  if (!facts) return null;
  function toggle() {
    setCollapsed(!collapsed);
    try { localStorage.setItem(preference, collapsed ? "0" : "1"); } catch { /* Keep this pane's choice. */ }
  }
  const rows = [
    ["Country", facts.country], ["Cash left", facts.cash], ["Market cap", facts.marketCap],
    ["Inst. ownership", facts.instOwn], ["Float", facts.float],
  ];
  return (
    <div className={s.facts} data-chart-facts={symbol}>
      {collapsed ? <button type="button" aria-expanded="false" onClick={toggle}>Facts</button> : (
        <div className={s.factsPanel}>
          <div className={s.factsHeading}>
            <strong>{symbol} facts</strong>
            <button type="button" aria-label="Hide facts" aria-expanded="true" onClick={toggle}>×</button>
          </div>
          <dl>
            {rows.map(([label, value]) => value && (
              <div key={label}>
                <dt>{label}</dt>
                <dd title={label === "Cash left" && value.includes(CFP) ? CFP_WORDS : undefined}>{value}</dd>
              </div>
            ))}
          </dl>
          {facts.asOf && <small>as of {facts.asOf}</small>}
          {!!dilution?.flags.length && <Flags key={symbol} flags={dilution.flags} />}
        </div>
      )}
    </div>
  );
}
