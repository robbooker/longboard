// Desktop warning when the dedicated DilutionTracker Chromium on port 9333 stays unreachable.
// Pure state machine (createBrowserDownAlert) + thin `notify-send` caller via execFile (no shell).
// Never throws or crashes the lookup if `notify-send` is missing or fails.
import { execFile } from "node:child_process";

const EASTERN = "America/New_York";

export const BROWSER_DOWN_THRESHOLD_MS = 10 * 60_000;

export const BROWSER_DOWN_WARNING = {
  urgency: "critical",
  title: "Gainers news is not being read",
  body: "The DilutionTracker window is closed. News on the Gainers table has stopped. Tell Claude, or reopen it from the app launcher.",
};

export const BROWSER_RECOVERED_NOTICE = {
  urgency: "normal",
  title: "Gainers news is being read again",
};

/** "2026-11-08": the calendar day in America/New_York. */
function easternDay(at) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: EASTERN, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

/** 04:00 to 20:00 US Eastern on weekdays. */
export function isEasternTradingHours(at = Date.now()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: EASTERN, weekday: "short", hour: "numeric", hourCycle: "h23" })
      .formatToParts(new Date(at))
      .map((part) => [part.type, part.value]),
  );
  const hour = Number(parts.hour);
  return !["Sat", "Sun"].includes(parts.weekday) && hour >= 4 && hour < 20;
}

/**
 * Pure alert state machine for the lookup browser.
 * `tick(reachable)` returns:
 * - 'warn': once per outage after being continuously unreachable for at least `thresholdMs` during
 *   trading hours, repeating at most once at the start of each new Eastern trading day if still down.
 * - 'recovered': once when reachable again during trading hours after a warning was sent.
 * - null: otherwise (including outside trading hours, where the caller only logs).
 *
 * @param {{ now?: () => number, isTradingHours?: (at: number) => boolean, thresholdMs?: number }} [options]
 */
export function createBrowserDownAlert({
  now = Date.now,
  isTradingHours = isEasternTradingHours,
  thresholdMs = BROWSER_DOWN_THRESHOLD_MS,
} = {}) {
  let downSince = null;
  let warnedDay = null;
  return {
    /**
     * @param {boolean} reachable
     * @returns {'warn' | 'recovered' | null}
     */
    tick(reachable) {
      const at = now();
      if (reachable) {
        const wasWarned = warnedDay !== null;
        downSince = null;
        warnedDay = null;
        return wasWarned && isTradingHours(at) ? "recovered" : null;
      }
      if (downSince === null) downSince = at;
      if (!isTradingHours(at)) return null;
      if (at - downSince < thresholdMs) return null;
      const day = easternDay(at);
      if (warnedDay === day) return null;
      warnedDay = day;
      return "warn";
    },
  };
}

/**
 * Argument array for `notify-send` (passed to `execFile`, no shell).
 * @param {'warn' | 'recovered'} event
 */
export function notifySendArgs(event) {
  if (event === "warn") {
    return ["-u", BROWSER_DOWN_WARNING.urgency, "-a", "Longboard", BROWSER_DOWN_WARNING.title, BROWSER_DOWN_WARNING.body];
  }
  if (event === "recovered") {
    return ["-u", BROWSER_RECOVERED_NOTICE.urgency, "-a", "Longboard", BROWSER_RECOVERED_NOTICE.title];
  }
  throw new Error(`unknown browser alert event: ${event}`);
}

/**
 * Shows a desktop notification via `notify-send` using `execFile` with an argument array (no shell).
 * If `notify-send` is missing or exits non-zero, logs the problem through `say` and resolves `false`
 * (never throws or rejects).
 *
 * @param {'warn' | 'recovered'} event
 * @param {{ binary?: string, execFileImpl?: typeof execFile, say?: (line: string) => void, timeoutMs?: number }} [options]
 * @returns {Promise<boolean>}
 */
export function sendDesktopNotification(event, { binary = "notify-send", execFileImpl = execFile, say = () => {}, timeoutMs = 5_000 } = {}) {
  const args = notifySendArgs(event);
  return new Promise((resolve) => {
    try {
      execFileImpl(binary, args, { timeout: timeoutMs }, (error, _stdout, stderr) => {
        if (!error) return resolve(true);
        const detail =
          error.code === "ENOENT"
            ? `${binary} not found`
            : [error.message, typeof stderr === "string" ? stderr.trim() : ""].filter(Boolean).join(": ");
        say(`desktop notification failed (${detail}); continuing`);
        resolve(false);
      });
    } catch (error) {
      say(`desktop notification failed (${error?.message || String(error)}); continuing`);
      resolve(false);
    }
  });
}
