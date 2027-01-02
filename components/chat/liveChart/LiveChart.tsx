"use client";
import { Fragment, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useChatIdentity } from "../ChatUpdates";
import { account, needsRead, readAlerts } from "./alertStore";
import { CardPlace } from "../cards/cardPlace";
import { Divider, keptShare } from "./Divider";
import type { CompanyData } from "./CompanyFacts";
import Pane, { chosenSymbols, type Asked } from "./Pane";
import { keptWatch } from "@/lib/liveChart/watchlist";
import { Watchlist } from "./Watchlist";
import s from "./Charts.module.css";

/** Two charts side by side need this much width. With less there is one, and the second comes back with the room. */
const WIDE_PX = 700;
/** The places that show two stocks. Kept on this device. */
const SPLIT = "liveChart.split";
function splitPlaces(): Record<string, boolean> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(SPLIT) ?? "{}");
    return all && typeof all === "object" ? (all as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** The live chart: one stock, or two side by side, with a watchlist at the lower left that opens its stocks in the chart used last. */
export default function LiveChart({ visible = true, companies }: { visible?: boolean; companies?: Record<string, CompanyData> }) {
  const place = useContext(CardPlace), second = `${place}:2`;
  const room = useRef<HTMLDivElement>(null);
  const me = useChatIdentity()?.accountId;
  // A pop-out has the lines but no page-wide pop-ups or sound.
  useEffect(() => {
    if (!me || !room.current?.closest('[data-popout="true"]')) return;
    account(me);
    const read = () => { void readAlerts(); };
    read();
    window.addEventListener("focus", read);
    window.addEventListener("chart-alert", read);
    const timer = setInterval(() => { if (needsRead()) read(); }, 30000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", read);
      window.removeEventListener("chart-alert", read);
      account("");
    };
  }, [me]);
  const [wide, setWide] = useState(false);
  const [split, setSplit] = useState(false);
  const [share, setShare] = useState(0.5);
  const [active, setActive] = useState<0 | 1>(0);
  const [symbols, setSymbols] = useState<Record<string, string>>({});
  const [asked, setAsked] = useState<(Asked & { place: string }) | null>(null);
  useEffect(() => {
    setSplit(splitPlaces()[place] === true);
    setShare(keptShare(place));
    const size = new ResizeObserver(([{ contentRect }]) => setWide(contentRect.width >= WIDE_PX));
    size.observe(room.current!);
    return () => size.disconnect();
  }, [place]);
  // Over the whole window, in the browser's top layer: no card or menu around the chart can cover it or cut it off.
  const [full, setFull] = useState(false);
  const whole = full && visible;
  useEffect(() => { if (!visible) setFull(false); }, [visible]);
  useLayoutEffect(() => {
    const all = room.current;
    if (!whole || !all) return;
    all.showPopover?.();
    window.dispatchEvent(new Event("liveChart.full"));
    // Escape first closes what is open in the chart, or puts the tool down.
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      const inside = event.target instanceof Element && event.target.closest("input, textarea, select, [role=menu], [aria-label=Watchlist]");
      if (inside || all.querySelector('[aria-expanded="true"]:not([aria-label="Drawing tools"]), [role=menu], [aria-label="Drawing"] [aria-pressed="true"], [data-picked]')) return;
      event.preventDefault();
      event.stopPropagation();
      setFull(false);
    };
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      // Once the page is itself again, the pop-ups go back to their own corner.
      queueMicrotask(() => window.dispatchEvent(new Event("liveChart.full")));
    };
  }, [whole]);
  const two = split && wide;
  const places = two ? [place, second] : [place];
  const at = two ? active : 0, on = symbols[places[at]];
  const turn = (next: boolean) => {
    setSplit(next);
    setActive(next ? 1 : 0);
    try {
      localStorage.setItem(SPLIT, JSON.stringify({ ...splitPlaces(), [place]: next }));
    } catch { /* the choice lasts until the page is closed */ }
  };
  /**
   * Whether a letter typed there is for the charts: not one meant for a box, a menu or a dialog. The chart's
   * own page has all the letters typed on it; a card beside others has them after a press in it.
   */
  const hears = (target: EventTarget | null) => {
    if (!visible || !(target instanceof HTMLElement) || target.isContentEditable || target.closest("input:not([type=range]), textarea, select, dialog, [role=menu], [role=listbox], [role=dialog]")) return false;
    if (room.current?.contains(target)) return true;
    return (whole || place === "page") && !document.querySelector("dialog[open], [aria-modal=true]");
  };
  return (
    <div ref={room} className={s.charts} data-two={two || undefined} data-full={whole || undefined} style={{ "--share": share } as CSSProperties} popover={whole ? "manual" : undefined}>
      {places.map((one, i) => (
        <Fragment key={one}>
        {i === 1 && <Divider charts={room} place={place} share={share} change={setShare} />}
        <div className={s.pane} data-active={(two && at === i) || undefined} onPointerDownCapture={() => setActive(i as 0 | 1)} onFocusCapture={() => setActive(i as 0 | 1)}>
          <Pane
            companies={companies}
            visible={visible} place={one} asked={asked?.place === one ? asked : null}
            // The second chart opens on a stock from the watchlist that is not on show already.
            first={i ? () => chosenSymbols()[second] ?? keptWatch().symbols.find((symbol) => symbol !== symbols[place]) : undefined}
            hears={(target) => at === i && hears(target)}
            showing={(symbol) => setSymbols((before) => (before[one] === symbol ? before : { ...before, [one]: symbol }))}
            full={i ? undefined : { on: whole, turn: setFull }}
            split={!wide ? undefined : { on: two, second: i === 1, turn }}
          />
        </div>
        </Fragment>
      ))}
      {whole && <div className={s.alerts} data-chart-alerts />}
      <Watchlist visible={visible} symbol={on} pick={(symbol) => setAsked((before) => ({ symbol, place: places[at], n: (before?.n ?? 0) + 1 }))} />
    </div>
  );
}
