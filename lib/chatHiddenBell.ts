// #669: the bell's numbers while the chat's tab is hidden, so the browser tab's count can move in
// a background tab. The app reads nothing in a hidden tab (lib/chatUpdateCoordinator.ts) and that
// stays so; this is the one exception, kept as light as it can be:
//  - one numbers-only bell read (`lists=0`, marked `why=hidden-tab`) about once a minute, each tab
//    at its own moment (55 to 75 seconds), so tabs never fall into step;
//  - after 30 minutes hidden, about once every 5 minutes;
//  - nothing while offline, nothing once the tab is shown again (the usual reads take over), and
//    never a second read while one is still out.
// The timing only; no React, no page code. components/chat/ChatTabCount.tsx runs it.

export type HiddenBellConfig = {
  /** The wait between reads, least and most, for the first `slowAfterMs` hidden. */
  early: readonly [number, number];
  /** The wait after that. */
  late: readonly [number, number];
  slowAfterMs: number;
};
export const HIDDEN_BELL: HiddenBellConfig = { early: [55_000, 75_000], late: [270_000, 330_000], slowAfterMs: 30 * 60_000 };
export const HIDDEN_BELL_WHY = "hidden-tab";
/** Browser tests pin a short, fixed wait here (sessionStorage); it can only shorten the wait. */
export const HIDDEN_BELL_TEST_KEY = "longboard-chat-hidden-bell-ms";

/** The config with a test's pinned wait (500 ms to the usual least), or the usual one. */
export function hiddenBellConfig(pinned: unknown, usual: HiddenBellConfig = HIDDEN_BELL): HiddenBellConfig {
  const ms = Number(pinned);
  if (!(ms >= 500 && ms <= usual.early[0])) return usual;
  return { early: [ms, ms], late: [ms, ms], slowAfterMs: usual.slowAfterMs };
}

/** How long to wait for the next read, for a tab hidden this long. `random` is 0 to 1. */
export function hiddenBellDelay(hiddenForMs: number, random: number, config: HiddenBellConfig = HIDDEN_BELL): number {
  const [least, most] = hiddenForMs >= config.slowAfterMs ? config.late : config.early;
  const part = Math.min(1, Math.max(0, Number.isFinite(random) ? random : 0));
  return Math.round(least + part * (most - least));
}

export type HiddenBellEnv = {
  hidden: () => boolean;
  online: () => boolean;
  now: () => number;
  random: () => number;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
};

/**
 * Runs `read` on the schedule above while the tab is hidden and online. Call `sync()` whenever the
 * tab is hidden or shown or the connection comes or goes; call `stop()` when the page lets go.
 */
export class HiddenBellTimer {
  private timer: unknown = null;
  private hiddenSince: number | null = null;
  private reading = false;
  private stopped = false;
  constructor(
    private env: HiddenBellEnv,
    private read: () => Promise<unknown>,
    private config: HiddenBellConfig = HIDDEN_BELL,
  ) {}
  sync() {
    if (this.stopped) return;
    if (!this.env.hidden()) {
      this.hiddenSince = null;
      this.clear();
      return;
    }
    // Offline keeps the time the tab was hidden: back online it carries on at the pace it had.
    if (this.hiddenSince === null) this.hiddenSince = this.env.now();
    if (!this.env.online()) this.clear();
    else if (this.timer === null && !this.reading) this.schedule();
  }
  stop() {
    this.stopped = true;
    this.clear();
  }
  private clear() {
    if (this.timer !== null) this.env.clearTimer(this.timer);
    this.timer = null;
  }
  private schedule() {
    const hiddenFor = this.env.now() - (this.hiddenSince ?? this.env.now());
    this.timer = this.env.setTimer(() => {
      this.timer = null;
      void this.fire();
    }, hiddenBellDelay(hiddenFor, this.env.random(), this.config));
  }
  private async fire() {
    if (this.stopped || !this.env.hidden() || !this.env.online()) return this.sync();
    this.reading = true;
    try {
      await this.read();
    } catch {
      // A failed read is tried again at the next turn, no sooner.
    }
    this.reading = false;
    this.sync();
  }
}
