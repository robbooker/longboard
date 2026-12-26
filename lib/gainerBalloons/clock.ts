// #532 Gainer Balloons: the clock follows the place whose weather is showing. The trading day never
// moves (4:00 AM to 8:00 PM in New York); only the times a member reads are written in the chosen
// place's own time, with short plain letters after them: "8:00 AM CT". Without a place, or with a
// time zone this file doesn't know, everything stays in New York time ("ET").
// Pure: no network, no DOM. Daylight saving is the browser's own (Intl), so Arizona and Hawaii,
// which don't shift, come out right in summer and in winter.
import { clockZone, zoneLetters } from "@/lib/zoneLetters";
import { MARKET_HOURS } from "./config";

// The zone letters live in lib/zoneLetters.ts (shared with the member's location); the balloons' own
// callers still find them here.
export { clockZone, zoneLetters } from "@/lib/zoneLetters";

export type PlaceClock = {
  /** The IANA name. Never shown. */
  zone: string;
  /** "ET", "CT", "MT", "PT", "AKT", "HT" */
  letters: string;
  /** "8:00 AM" */
  time: (ms: number) => string;
  /** "8:00 AM CT" */
  clock: (ms: number) => string;
};

const clocks = new Map<string, PlaceClock>();
/** How times read in a place. An unknown or missing zone reads in New York time, "ET". */
export function placeClock(zone?: string | null): PlaceClock {
  const known = clockZone(zone) ?? MARKET_HOURS.timeZone;
  const held = clocks.get(known);
  if (held) return held;
  const format = new Intl.DateTimeFormat("en-US", { timeZone: known, hour: "numeric", minute: "2-digit", hour12: true });
  const short = zoneLetters(known) ?? "ET";
  // Some browsers put a narrow space before AM/PM: a plain one reads the same everywhere.
  const time = (ms: number) => format.format(new Date(ms)).replace(/[  ]/g, " ");
  const made: PlaceClock = { zone: known, letters: short, time, clock: (ms) => `${time(ms)} ${short}` };
  if (clocks.size > 200) clocks.clear();
  clocks.set(known, made);
  return made;
}
