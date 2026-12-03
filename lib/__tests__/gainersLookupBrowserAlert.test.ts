import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BROWSER_DOWN_THRESHOLD_MS,
  createBrowserDownAlert,
  isEasternTradingHours,
  notifySendArgs,
  sendDesktopNotification,
} from "../../scripts/gainers-lookup/browser-alert.mjs";
import { BrowserDown } from "../../scripts/gainers-lookup/dt-tab.mjs";
import { BROWSER_WAIT_MS, createLookup, createPacer } from "../../scripts/gainers-lookup/lookup.mjs";

const MIN = 60_000;
const HOUR = 60 * MIN;

// Fixed Eastern timestamps (2026-11-16 is Monday, EST = UTC-5).
const MON_10_00_EST = Date.parse("2026-11-16T15:00:00Z"); // Mon 10:00 AM EST
const TUE_03_58_EST = Date.parse("2026-11-17T08:58:00Z"); // Tue 03:58 AM EST
const TUE_04_00_EST = Date.parse("2026-11-17T09:00:00Z"); // Tue 04:00 AM EST
const FRI_10_00_EST = Date.parse("2026-11-20T15:00:00Z"); // Fri 10:00 AM EST
const SAT_10_00_EST = Date.parse("2026-11-21T15:00:00Z"); // Sat 10:00 AM EST
const SUN_10_00_EST = Date.parse("2026-11-22T15:00:00Z"); // Sun 10:00 AM EST
const MON2_04_00_EST = Date.parse("2026-11-23T09:00:00Z"); // Mon 04:00 AM EST

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("createBrowserDownAlert state machine", () => {
  it("stays silent for 9 minutes, warns once at 10+ minutes in trading hours, and does not repeat", () => {
    let now = MON_10_00_EST;
    const alert = createBrowserDownAlert({ now: () => now });
    expect(alert.tick(false)).toBeNull(); // 0 min
    now += 9 * MIN;
    expect(alert.tick(false)).toBeNull(); // 9 min
    now += MIN - 1;
    expect(alert.tick(false)).toBeNull(); // 9m59.999s
    now += 1;
    expect(alert.tick(false)).toBe("warn"); // 10 min exactly
    now += 2 * MIN;
    expect(alert.tick(false)).toBeNull(); // stays down -> no repeat
    now += 3 * HOUR;
    expect(alert.tick(false)).toBeNull(); // still same trading day -> no repeat
  });

  it("repeats once at 04:00 Eastern on a new trading day while still down, then notifies once on recovery", () => {
    let now = MON_10_00_EST;
    const alert = createBrowserDownAlert({ now: () => now });
    expect(alert.tick(false)).toBeNull();
    now += BROWSER_DOWN_THRESHOLD_MS;
    expect(alert.tick(false)).toBe("warn"); // Monday warning
    // Still down before Tuesday 04:00 Eastern: no repeat.
    now = TUE_03_58_EST;
    expect(alert.tick(false)).toBeNull();
    // Tuesday 04:00 Eastern: one more warning for the new trading day.
    now = TUE_04_00_EST;
    expect(alert.tick(false)).toBe("warn");
    now += 2 * MIN;
    expect(alert.tick(false)).toBeNull();
    // Browser recovers during Tuesday trading hours: one recovery notice.
    now += 10 * MIN;
    expect(alert.tick(true)).toBe("recovered");
    now += 2 * MIN;
    expect(alert.tick(true)).toBeNull();
    // A second outage on the same day after recovery warns again once 10 minutes elapse.
    now += 5 * MIN;
    expect(alert.tick(false)).toBeNull();
    now += 10 * MIN;
    expect(alert.tick(false)).toBe("warn");
  });

  it("does not emit recovered after a brief outage under 10 minutes and resets the timer", () => {
    let now = MON_10_00_EST;
    const alert = createBrowserDownAlert({ now: () => now });
    expect(alert.tick(false)).toBeNull();
    now += 6 * MIN;
    expect(alert.tick(true)).toBeNull(); // recovered before ever warning
    now += 2 * MIN;
    expect(alert.tick(false)).toBeNull(); // new outage starts here
    now += 9 * MIN;
    expect(alert.tick(false)).toBeNull(); // only 9 continuous minutes
    now += MIN;
    expect(alert.tick(false)).toBe("warn");
  });

  it("stays silent outside trading hours until hours begin AND 10 minutes have also elapsed", () => {
    // Goes down 5 minutes before 04:00 ET: at 04:00 ET only 5 min have elapsed, so must wait until 04:05 ET.
    let now = Date.parse("2026-11-17T08:55:00Z"); // Tue 03:55 EST
    const shortLead = createBrowserDownAlert({ now: () => now });
    expect(shortLead.tick(false)).toBeNull();
    now = TUE_04_00_EST; // 04:00 EST (5 min down)
    expect(shortLead.tick(false)).toBeNull();
    now += 4 * MIN; // 04:04 EST (9 min down)
    expect(shortLead.tick(false)).toBeNull();
    now += MIN; // 04:05 EST (10 min down)
    expect(shortLead.tick(false)).toBe("warn");

    // Goes down 30 minutes before 04:00 ET: silent before 04:00 ET, warns immediately when hours begin.
    now = Date.parse("2026-11-17T08:30:00Z"); // Tue 03:30 EST
    const longLead = createBrowserDownAlert({ now: () => now });
    expect(longLead.tick(false)).toBeNull();
    now += 20 * MIN; // 03:50 EST (20 min down, still outside hours)
    expect(longLead.tick(false)).toBeNull();
    now = TUE_04_00_EST; // 04:00 EST (30 min down, hours begin)
    expect(longLead.tick(false)).toBe("warn");

    // Recovery outside trading hours logs only (no desktop notification) and clears the outage state.
    now = Date.parse("2026-11-18T01:05:00Z"); // Tue 20:05 EST (outside hours)
    expect(longLead.tick(true)).toBeNull();
    now = Date.parse("2026-11-18T09:00:00Z"); // Wed 04:00 EST
    expect(longLead.tick(true)).toBeNull();
  });

  it("stays silent on weekends and warns once on Monday 04:00 Eastern if still down", () => {
    let now = FRI_10_00_EST;
    const alert = createBrowserDownAlert({ now: () => now });
    expect(alert.tick(false)).toBeNull();
    now += BROWSER_DOWN_THRESHOLD_MS;
    expect(alert.tick(false)).toBe("warn"); // Friday
    now = SAT_10_00_EST;
    expect(alert.tick(false)).toBeNull(); // Saturday
    now = SUN_10_00_EST;
    expect(alert.tick(false)).toBeNull(); // Sunday
    now = MON2_04_00_EST;
    expect(alert.tick(false)).toBe("warn"); // Monday 04:00 EST
    now += 2 * MIN;
    expect(alert.tick(false)).toBeNull();
  });

  it("handles US Eastern DST spring-forward and fall-back boundary days", () => {
    // 2026-03-08 is Spring Forward (EST UTC-5 -> EDT UTC-4). Monday 2026-03-09 04:00 EDT = 08:00Z, 20:00 EDT = 2026-03-10T00:00Z.
    expect(isEasternTradingHours(Date.parse("2026-03-09T07:59:00Z"))).toBe(false); // 03:59 EDT
    expect(isEasternTradingHours(Date.parse("2026-03-09T08:00:00Z"))).toBe(true); // 04:00 EDT
    expect(isEasternTradingHours(Date.parse("2026-03-09T23:59:00Z"))).toBe(true); // 19:59 EDT
    expect(isEasternTradingHours(Date.parse("2026-03-10T00:00:00Z"))).toBe(false); // 20:00 EDT

    let springNow = Date.parse("2026-03-09T07:45:00Z"); // Mon 03:45 EDT
    const spring = createBrowserDownAlert({ now: () => springNow });
    expect(spring.tick(false)).toBeNull();
    springNow = Date.parse("2026-03-09T07:59:00Z"); // 03:59 EDT (14 min down, outside hours)
    expect(spring.tick(false)).toBeNull();
    springNow = Date.parse("2026-03-09T08:00:00Z"); // 04:00 EDT (15 min down, hours begin)
    expect(spring.tick(false)).toBe("warn");

    // 2026-11-01 is Fall Back (EDT UTC-4 -> EST UTC-5). Monday 2026-11-02 04:00 EST = 09:00Z, 20:00 EST = 2026-11-03T01:00Z.
    expect(isEasternTradingHours(Date.parse("2026-11-02T08:00:00Z"))).toBe(false); // 03:00 EST (would have been 04:00 EDT)
    expect(isEasternTradingHours(Date.parse("2026-11-02T08:59:00Z"))).toBe(false); // 03:59 EST
    expect(isEasternTradingHours(Date.parse("2026-11-02T09:00:00Z"))).toBe(true); // 04:00 EST
    expect(isEasternTradingHours(Date.parse("2026-11-03T00:59:00Z"))).toBe(true); // 19:59 EST
    expect(isEasternTradingHours(Date.parse("2026-11-03T01:00:00Z"))).toBe(false); // 20:00 EST

    let fallNow = Date.parse("2026-11-02T08:40:00Z"); // Mon 03:40 EST
    const fall = createBrowserDownAlert({ now: () => fallNow });
    expect(fall.tick(false)).toBeNull();
    fallNow = Date.parse("2026-11-02T08:59:00Z"); // 03:59 EST (19 min down, still outside hours)
    expect(fall.tick(false)).toBeNull();
    fallNow = Date.parse("2026-11-02T09:00:00Z"); // 04:00 EST (20 min down, hours begin)
    expect(fall.tick(false)).toBe("warn");
  });

  it("supports custom isTradingHours and thresholdMs options", () => {
    let now = 1_000_000;
    let open = false;
    const alert = createBrowserDownAlert({ now: () => now, isTradingHours: () => open, thresholdMs: 5_000 });
    expect(alert.tick(false)).toBeNull();
    now += 5_000;
    expect(alert.tick(false)).toBeNull();
    open = true;
    expect(alert.tick(false)).toBe("warn");
    expect(alert.tick(true)).toBe("recovered");
  });
});

describe("sendDesktopNotification caller", () => {
  it("invokes notify-send via execFile with exact argument arrays and no shell", async () => {
    const calls: Array<{ file: string; args: readonly string[]; opts: Record<string, unknown> }> = [];
    const fakeExecFile = ((file: string, args: readonly string[], opts: Record<string, unknown>, cb: (err: Error | null) => void) => {
      calls.push({ file, args: [...args], opts });
      cb(null);
    }) as unknown as Parameters<typeof sendDesktopNotification>[1] extends { execFileImpl?: infer T } ? T : never;

    expect(await sendDesktopNotification("warn", { execFileImpl: fakeExecFile })).toBe(true);
    expect(await sendDesktopNotification("recovered", { execFileImpl: fakeExecFile })).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].file).toBe("notify-send");
    expect(calls[0].args).toEqual([
      "-u",
      "critical",
      "-a",
      "Longboard",
      "Gainers news is not being read",
      "The DilutionTracker window is closed. News on the Gainers table has stopped. Tell Claude, or reopen it from the app launcher.",
    ]);
    expect(calls[0].opts.shell).toBeUndefined();
    expect(calls[1].file).toBe("notify-send");
    expect(calls[1].args).toEqual(["-u", "normal", "-a", "Longboard", "Gainers news is being read again"]);
    expect(calls[1].opts.shell).toBeUndefined();
    expect(notifySendArgs("warn")).toEqual(calls[0].args);
    expect(notifySendArgs("recovered")).toEqual(calls[1].args);
  });

  it("logs and does not throw when notify-send is missing (ENOENT)", async () => {
    const lines: string[] = [];
    const ok = await sendDesktopNotification("warn", {
      binary: "/nonexistent/fake-notify-send-bin",
      say: (line) => lines.push(line),
    });
    expect(ok).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/desktop notification failed.*not found/);
  });

  it("logs and does not throw when notify-send exits non-zero", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lb-notify-fail-"));
    tempDirs.push(dir);
    const fakeBin = join(dir, "notify-send");
    writeFileSync(fakeBin, "#!/bin/sh\necho 'dbus unavailable' >&2\nexit 1\n", { mode: 0o755 });
    chmodSync(fakeBin, 0o755);

    const lines: string[] = [];
    const ok = await sendDesktopNotification("warn", { binary: fakeBin, say: (line) => lines.push(line) });
    expect(ok).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/desktop notification failed/);
    expect(lines[0]).toMatch(/dbus unavailable/);
  });

  it("passes arguments intact to a real executable without shell splitting", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lb-notify-ok-"));
    tempDirs.push(dir);
    const outFile = join(dir, "argv.json");
    const fakeBin = join(dir, "notify-send");
    writeFileSync(
      fakeBin,
      `#!${process.execPath}\nconst fs = require("node:fs");\nfs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify(process.argv.slice(2)));\n`,
      { mode: 0o755 },
    );
    chmodSync(fakeBin, 0o755);

    const lines: string[] = [];
    const ok = await sendDesktopNotification("warn", { binary: fakeBin, say: (line) => lines.push(line) });
    expect(ok).toBe(true);
    expect(lines).toEqual([]);
    expect(JSON.parse(readFileSync(outFile, "utf8"))).toEqual(notifySendArgs("warn"));
  });
});

describe("createLookup browser-down alert integration", () => {
  it("rides on the existing 2-minute check: warns once after 10+ min, repeats next trading day, recovers once, and survives notify errors", async () => {
    let now = MON_10_00_EST;
    let isDown = true;
    const lines: string[] = [];
    const notified: string[] = [];
    const tab = {
      downMessage: "DilutionTracker browser not running on 9333",
      targetId: () => null,
      async ready() {
        if (isDown) throw new BrowserDown("DilutionTracker browser not running on 9333");
      },
      async navigate() {},
      async evaluate() {
        return "Country:ChinaExchange:NASDAQ\nInst Own:1.0%\n";
      },
      disconnect() {},
    };
    const lookup = createLookup({
      tab,
      post: async () => ({ saved: 0 }),
      say: (line: string) => lines.push(line),
      pacer: createPacer({ gap: 0 }),
      now: () => now,
      timing: { pollMs: 1, newsPollMs: 1, pageTimeoutMs: 50, cashWaitMs: 5, newsWaitMs: 20 },
      notify: async (event: "warn" | "recovered") => {
        notified.push(event);
        if (notified.length === 1) throw new Error("fake notifier failure");
      },
    });

    await lookup.round({ tickers: [], needs: [], news: [] });
    const listed = { tickers: ["FAKE"], needs: [], news: [{ ticker: "FAKE" }] };

    // 0, 2, 4, 6, 8 minutes down: no warning yet.
    for (let i = 0; i < 5; i++) {
      const res = await lookup.round(listed);
      expect(res.browserDown).toBe(true);
      expect(notified).toEqual([]);
      now += BROWSER_WAIT_MS;
    }

    // 10 minutes down: one warning (and the lookup survives the notifier throwing).
    await lookup.round(listed);
    expect(notified).toEqual(["warn"]);
    expect(lines.some((l) => l.includes('alerting desktop ("Gainers news is not being read")'))).toBe(true);
    expect(lines.some((l) => l.includes("desktop notification failed (fake notifier failure); continuing"))).toBe(true);

    // 12, 14 minutes down: no repeat.
    now += BROWSER_WAIT_MS;
    await lookup.round(listed);
    now += BROWSER_WAIT_MS;
    await lookup.round(listed);
    expect(notified).toEqual(["warn"]);

    // Still down next trading day at 04:00 Eastern: one more warning.
    now = TUE_04_00_EST;
    await lookup.round(listed);
    expect(notified).toEqual(["warn", "warn"]);

    // Browser returns during trading hours: one recovery notice.
    isDown = false;
    now += BROWSER_WAIT_MS;
    const recovered = await lookup.round(listed);
    expect(recovered.browserDown).toBe(false);
    expect(notified).toEqual(["warn", "warn", "recovered"]);
    expect(lines.some((l) => l.includes('alerting desktop ("Gainers news is being read again")'))).toBe(true);
  });
});

describe("lb-gainers-browser.service restart settings", () => {
  it("restarts on crash only with rate limiting", () => {
    const unit = readFileSync("scripts/gainers-lookup/lb-gainers-browser.service", "utf8");
    expect(unit).toMatch(/^Restart=on-failure$/m);
    expect(unit).toMatch(/^RestartSec=30$/m);
    expect(unit).toMatch(/^StartLimitIntervalSec=600$/m);
    expect(unit).toMatch(/^StartLimitBurst=5$/m);
  });
});
