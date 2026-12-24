// #669: the bell's numbers while the chat's tab is hidden, so the browser tab's count can move in
// a background tab. The app reads nothing in a hidden tab (lib/chatUpdateCoordinator.ts) and that
// stays so; this is the one exception, kept as light as it can be:
//  - one numbers-only bell read (`lists=0`, marked `why=hidden-tab`) about once a minute, each tab
//    at its own moment (55 to 75 seconds), so tabs never fall into step;
//  - after 30 minutes hidden, about once every 5 minutes;
//  - nothing while offline, nothing once the tab is shown again (the usual reads take over), and
//    never a second read while one is still out;
//  - a read that fails makes the next wait twice as long, up to 5 minutes; a read that says the
//    member is signed out (401) ends them until the tab is shown; a read that never answers is
//    given up after 20 seconds.
// The timing only; no React, no page code. components/chat/ChatTabCount.tsx runs it.

export type HiddenBellConfig = {
  /** The wait between reads, least and most, for the first `slowAfterMs` hidden. */
  early: readonly [number, number];
  /** The wait after that. */
  late: readonly [number, number];
  slowAfterMs: number;
  /** After failed reads the wait doubles, up to this. */
  backoffMaxMs: number;
  /** A read that has not answered by now counts as failed, so one hung read never ends the chain. */
  readTimeoutMs: number;
};
export const HIDDEN_BELL: HiddenBellConfig = { early: [55_000, 75_000], late: [270_000, 330_000], slowAfterMs: 30 * 60_000, backoffMaxMs: 300_000, readTimeoutMs: 20_000 };
export const HIDDEN_BELL_WHY = "hidden-tab";
/** Browser tests pin a short, fixed wait here (sessionStorage); it can only shorten the wait. */
export const HIDDEN_BELL_TEST_KEY = "longboard-chat-hidden-bell-ms";

/** The shortest pinned wait: 5 seconds, and half a second only on the browser tests' own harness. */
export const HIDDEN_BELL_PIN_FLOOR_MS = { usual: 5_000, testHarness: 500 } as const;

/** The config with a pinned wait (from the floor to the usual least), or the usual one. */
export function hiddenBellConfig(pinned: unknown, testHarness = false, usual: HiddenBellConfig = HIDDEN_BELL): HiddenBellConfig {
  const ms = Number(pinned);
  const floor = testHarness ? HIDDEN_BELL_PIN_FLOOR_MS.testHarness : HIDDEN_BELL_PIN_FLOOR_MS.usual;
  if (!(ms >= floor && ms <= usual.early[0])) return usual;
  return { ...usual, early: [ms, ms], late: [ms, ms] };
}

/**
 * The wait after `failures` reads in a row have failed: the usual wait doubled each time, to
 * `backoffMaxMs` at most (and never shorter than the usual wait).
 */
export function hiddenBellBackoff(usualMs: number, failures: number, config: HiddenBellConfig = HIDDEN_BELL): number {
  if (!(failures > 0)) return usualMs;
  return Math.max(usualMs, Math.min(config.backoffMaxMs, usualMs * 2 ** Math.min(failures, 16)));
}

/** What a hidden read came to. "stop": signed out (401); nothing more is read until the tab is shown. */
export type HiddenBellResult = "ok" | "failed" | "stop";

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
  private failures = 0;
  private signedOut = false;
  constructor(
    private env: HiddenBellEnv,
    private read: () => Promise<HiddenBellResult | void>,
    private config: HiddenBellConfig = HIDDEN_BELL,
  ) {}
  sync() {
    if (this.stopped) return;
    if (!this.env.hidden()) {
      // Shown: the usual reads take over, and the next time hidden starts afresh.
      this.hiddenSince = null;
      this.failures = 0;
      this.signedOut = false;
      this.clear();
      return;
    }
    // Offline keeps the time the tab was hidden: back online it carries on at the pace it had.
    if (this.hiddenSince === null) this.hiddenSince = this.env.now();
    if (!this.env.online() || this.signedOut) this.clear();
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
    const usual = hiddenBellDelay(hiddenFor, this.env.random(), this.config);
    this.timer = this.env.setTimer(() => {
      this.timer = null;
      void this.fire();
    }, hiddenBellBackoff(usual, this.failures, this.config));
  }
  private async fire() {
    if (this.stopped || !this.env.hidden() || !this.env.online()) return this.sync();
    this.reading = true;
    let giveUp: unknown = null;
    const result = await Promise.race([
      Promise.resolve()
        .then(() => this.read())
        .then((value) => value ?? "ok", () => "failed" as const),
      new Promise<"failed">((done) => {
        giveUp = this.env.setTimer(() => done("failed"), this.config.readTimeoutMs);
      }),
    ]);
    if (giveUp !== null) this.env.clearTimer(giveUp);
    this.reading = false;
    if (result === "stop") this.signedOut = true;
    this.failures = result === "failed" ? this.failures + 1 : 0;
    this.sync();
  }
}
