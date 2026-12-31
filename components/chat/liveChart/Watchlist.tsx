"use client";
import { useEffect, useRef, useState } from "react";
import { decimalsOf, symbolOf } from "@/lib/liveChart/bars";
import { MOST_WATCHED, type Quote } from "@/lib/liveChart/quotes";
import s from "./Charts.module.css";

/** The member's own list of stocks, in the order they were added, and whether it is open. Kept on this device. */
const WATCH = "liveChart.watchlist", CHANGED = "liveChart.watchlist.changed";
type Watch = { symbols: string[]; open: boolean };
export function keptWatch(): Watch {
  try {
    const { symbols, open } = JSON.parse(localStorage.getItem(WATCH) ?? "{}");
    const good = Array.isArray(symbols) ? symbols.flatMap((one) => (typeof one === "string" && symbolOf(one)) || []) : [];
    return { symbols: [...new Set(good)].slice(0, MOST_WATCHED), open: open === true };
  } catch {
    return { symbols: [], open: false };
  }
}

const EVERY_MS = 3_000;
/** The newest price of each stock, while the list is open and looked at. */
function useQuotes(symbols: string[], listening: boolean) {
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const names = symbols.join(",");
  useEffect(() => {
    if (!listening || !names) return;
    const gone = new AbortController();
    let next: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      if (!document.hidden) {
        try {
          const answer = await fetch(`/api/chat/live-chart/quotes?symbols=${encodeURIComponent(names)}`, { cache: "no-store", signal: gone.signal });
          if (answer.ok) setQuotes(((await answer.json()) as { quotes: Record<string, Quote> }).quotes);
        } catch { /* the last prices stay until the next answer */ }
      }
      if (!gone.signal.aborted) next = setTimeout(ask, EVERY_MS);
    };
    void ask();
    return () => { gone.abort(); clearTimeout(next); };
  }, [names, listening]);
  return quotes;
}

const percent = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(Math.abs(value) < 100 ? 2 : 0)}%`;

/** A tab at the lower left of the chart that opens the member's watchlist. A press on a stock shows it. */
export function Watchlist({ visible, symbol, pick }: { visible: boolean; symbol: string | undefined; pick: (symbol: string) => void }) {
  const [{ symbols, open }, setWatch] = useState<Watch>({ symbols: [], open: false });
  const [typed, setTyped] = useState("");
  const [wrong, setWrong] = useState<string | null>(null);
  const tab = useRef<HTMLButtonElement>(null);
  // After the first paint, and again when another chart on the page changes it.
  useEffect(() => {
    const read = () => setWatch(keptWatch());
    read();
    window.addEventListener(CHANGED, read);
    window.addEventListener("storage", read);
    return () => { window.removeEventListener(CHANGED, read); window.removeEventListener("storage", read); };
  }, []);
  const quotes = useQuotes(symbols, open && visible);
  const change = (next: Partial<Watch>) => {
    const all = { symbols, open, ...next };
    setWatch(all);
    try {
      localStorage.setItem(WATCH, JSON.stringify(all));
      window.dispatchEvent(new Event(CHANGED));
    } catch { /* the list lasts until the page is closed */ }
  };
  const add = (one: string) => {
    if (symbols.includes(one)) return setWrong(`${one} is on the list already.`);
    if (symbols.length >= MOST_WATCHED) return setWrong(`The list holds ${MOST_WATCHED} stocks.`);
    setTyped("");
    setWrong(null);
    change({ symbols: [...symbols, one] });
  };
  const close = () => {
    change({ open: false });
    requestAnimationFrame(() => tab.current?.focus());
  };
  if (!open)
    return <button ref={tab} type="button" className={s.tab} aria-expanded={false} onClick={() => change({ open: true })}>Watchlist<i aria-hidden="true">▴</i></button>;
  return (
    <section
      className={s.watch} aria-label="Watchlist"
      onKeyDown={(event) => {
        // The keys belong to this box, not to the page's shortcuts.
        event.stopPropagation();
        if (event.key === "Escape") close();
      }}
    >
      <header>
        <h3>Watchlist</h3>
        <button type="button" aria-label="Minimize the watchlist" title="Minimize" onClick={close}>–</button>
      </header>
      {symbols.length > 0 ? (
        <ul>
          {symbols.map((one) => {
            const quote = quotes[one];
            return (
              <li key={one} data-on={one === symbol || undefined}>
                <button type="button" aria-label={`Show ${one}`} onClick={() => pick(one)}>
                  <b>{one}</b>
                  {quote && <span>{quote.price === null ? "No price" : quote.price.toFixed(decimalsOf(quote.price))}</span>}
                  {quote && quote.change !== null && <em data-dir={quote.change < 0 ? "down" : "up"}>{percent(quote.change)}</em>}
                </button>
                <button type="button" aria-label={`Remove ${one}`} title={`Remove ${one}`} onClick={() => { setWrong(null); change({ symbols: symbols.filter((other) => other !== one) }); }}>×</button>
              </li>
            );
          })}
        </ul>
      ) : <p>No stocks yet. Type a symbol to add one.</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const next = symbolOf(typed);
          if (next) add(next);
          else setWrong("That is not a symbol.");
        }}
      >
        <input
          value={typed} aria-label="Add a symbol" placeholder="Add a symbol" maxLength={12} autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="done"
          onChange={(event) => { setTyped(event.target.value.toUpperCase()); setWrong(null); }}
        />
        {typed ? <button type="submit">Add</button> : symbol && !symbols.includes(symbol) && <button type="button" onClick={() => add(symbol)}>Add {symbol}</button>}
      </form>
      {wrong && <p role="status">{wrong}</p>}
    </section>
  );
}
