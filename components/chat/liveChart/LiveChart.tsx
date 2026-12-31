"use client";
import { useContext, useEffect, useRef, useState } from "react";
import { useChatIdentity } from "../ChatUpdates";
import { account, needsRead, readAlerts } from "./alertStore";
import { CardPlace } from "../cards/cardPlace";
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
export default function LiveChart({ visible = true }: { visible?: boolean }) {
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
  const [active, setActive] = useState<0 | 1>(0);
  const [symbols, setSymbols] = useState<Record<string, string>>({});
  const [asked, setAsked] = useState<(Asked & { place: string }) | null>(null);
  useEffect(() => {
    setSplit(splitPlaces()[place] === true);
    const size = new ResizeObserver(([{ contentRect }]) => setWide(contentRect.width >= WIDE_PX));
    size.observe(room.current!);
    return () => size.disconnect();
  }, [place]);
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
  return (
    <div ref={room} className={s.charts} data-two={two || undefined}>
      {places.map((one, i) => (
        <div key={one} className={s.pane} data-active={(two && at === i) || undefined} onPointerDownCapture={() => setActive(i as 0 | 1)} onFocusCapture={() => setActive(i as 0 | 1)}>
          <Pane
            visible={visible} place={one} asked={asked?.place === one ? asked : null}
            // The second chart opens on a stock from the watchlist that is not on show already.
            first={i ? () => chosenSymbols()[second] ?? keptWatch().symbols.find((symbol) => symbol !== symbols[place]) : undefined}
            showing={(symbol) => setSymbols((before) => (before[one] === symbol ? before : { ...before, [one]: symbol }))}
            split={!wide ? undefined : { on: two, second: i === 1, turn }}
          />
        </div>
      ))}
      <Watchlist visible={visible} symbol={on} pick={(symbol) => setAsked((before) => ({ symbol, place: places[at], n: (before?.n ?? 0) + 1 }))} />
    </div>
  );
}
