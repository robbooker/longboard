"use client";
import { useEffect, useRef, useState } from "react";
import { decimalsOf, symbolOf, tradingHours } from "@/lib/liveChart/bars";
import { MOST_WATCHED, type Quote } from "@/lib/liveChart/quotes";
import { changeWatch, hearWatch, keptWatch, openWatch, syncWatch, type Watch } from "@/lib/liveChart/watchlist";
import s from "./Charts.module.css";

const EVERY_MS = 3_000;
/** While the market is closed prices hardly move. */
const CLOSED_MS = 60_000;
/** Every open list on the page has the same stocks, so one question serves them all. */
let asked: { names: string; at: number; answer: Promise<Record<string, Quote> | null> } | null = null;
function newest(names: string) {
  if (asked?.names !== names || Date.now() - asked.at > EVERY_MS - 500) {
    const answer = fetch(`/api/chat/live-chart/quotes?symbols=${encodeURIComponent(names)}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) })
      .then(async (r) => (r.ok ? ((await r.json()) as { quotes: Record<string, Quote> }).quotes : null)).catch(() => null);
    asked = { names, at: Date.now(), answer };
  }
  return asked.answer;
}
/** The newest price of each stock, while the list is open and looked at. */
function useQuotes(symbols: string[], listening: boolean) {
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const names = symbols.join(",");
  useEffect(() => {
    if (!listening || !names) return;
    let gone = false, next: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      clearTimeout(next);
      // Without an answer the last prices stay until the next one.
      const answer = document.hidden ? null : await newest(names);
      if (gone) return;
      if (answer) setQuotes(answer);
      clearTimeout(next);
      next = setTimeout(ask, answer && !tradingHours(Date.now()) ? CLOSED_MS : EVERY_MS);
    };
    void ask();
    return () => { gone = true; clearTimeout(next); };
  }, [names, listening]);
  return quotes;
}

const percent = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(Math.abs(value) < 100 ? 2 : 0)}%`;

/** A tab at the lower left of the chart that opens the member's watchlist. A press on a stock shows it. */
export function Watchlist({ visible, symbol, pick }: { visible: boolean; symbol: string | undefined; pick: (symbol: string) => void }) {
  const [{ symbols, open }, setWatch] = useState<Watch>({ symbols: [], open: false });
  const [typed, setTyped] = useState("");
  const [wrong, setWrong] = useState<string | null>(null);
  const tab = useRef<HTMLButtonElement>(null), box = useRef<HTMLElement>(null);
  /** Opened from this chart, so the keyboard goes along. */
  const mine = useRef(false);
  // After the first paint, and again when another chart on the page changes it.
  useEffect(() => {
    const read = () => setWatch(keptWatch());
    const back = () => { if (!document.hidden) void syncWatch(); };
    read();
    void syncWatch();
    const deaf = hearWatch(read);
    document.addEventListener("visibilitychange", back);
    return () => { deaf(); document.removeEventListener("visibilitychange", back); };
  }, []);
  const quotes = useQuotes(symbols, open && visible);
  useEffect(() => {
    if (open && mine.current) box.current?.focus();
    mine.current = false;
  }, [open]);
  const show = (next: boolean) => {
    mine.current = next;
    openWatch(next);
    if (next) void syncWatch();
  };
  const add = (one: string) => {
    if (symbols.includes(one)) return setWrong(`${one} is on the list already.`);
    if (symbols.length >= MOST_WATCHED) return setWrong(`The list holds ${MOST_WATCHED} stocks.`);
    setTyped("");
    setWrong(null);
    changeWatch(one, true);
    // The button that was pressed is gone now: the keyboard stays in the box.
    requestAnimationFrame(() => { if (!box.current?.contains(document.activeElement)) box.current?.focus(); });
  };
  const close = () => {
    show(false);
    requestAnimationFrame(() => tab.current?.focus());
  };
  if (!open)
    return <button ref={tab} type="button" className={s.tab} aria-expanded={false} onClick={() => show(true)}>Watchlist<i aria-hidden="true">▴</i></button>;
  return (
    <section
      ref={box} tabIndex={-1} className={s.watch} aria-label="Watchlist"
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
                <button type="button" data-watch={one} title={`Show ${one}`} onClick={() => pick(one)}>
                  <b>{one}</b>
                  {quote && <span>{quote.price === null ? "No price" : quote.price.toFixed(decimalsOf(quote.price))}</span>}
                  {quote && quote.change !== null && <em data-dir={quote.change < 0 ? "down" : "up"}>{percent(quote.change)}</em>}
                </button>
                <button type="button" aria-label={`Remove ${one}`} title={`Remove ${one}`} onClick={() => { setWrong(null); changeWatch(one, false); box.current?.focus(); }}>×</button>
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
