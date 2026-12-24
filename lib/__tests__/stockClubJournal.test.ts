import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JOURNAL_DIR, JOURNAL_ENTRIES, findJournalEntry, journalChartFile, journalFor } from "@/lib/club/stockClubJournal";

const mock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireAdmin: mock.requireAdmin }));

import { GET } from "@/app/api/admin/stock-club-alerts/chart/[day]/[ticker]/route";

const ADMIN = { ok: true, user: { id: "a", email: "admin@example.test", role: "admin" } };
const get = (day: string, ticker: string) => GET(new NextRequest(`http://localhost/api/admin/stock-club-alerts/chart/${encodeURIComponent(day)}/${encodeURIComponent(ticker)}`), { params: Promise.resolve({ day, ticker }) });

describe("Stock Club journal list", () => {
  it("names a real picture for every chart, and every picture in the folder is named", () => {
    const files = JOURNAL_ENTRIES.flatMap((e) => (e.file ? [e.file] : []));
    expect(files.length).toBeGreaterThanOrEqual(10);
    for (const entry of JOURNAL_ENTRIES) {
      if (!entry.file) continue;
      expect(journalChartFile(entry)).toBe(entry.file);
      expect(entry.file).toBe(`${entry.day}/${entry.ticker}.webp`);
      expect(existsSync(join(process.cwd(), JOURNAL_DIR, entry.file))).toBe(true);
      expect(entry.width && entry.height).toBeTruthy();
    }
    const onDisk = readdirSync(join(process.cwd(), JOURNAL_DIR), { recursive: true }).map(String).filter((f) => /\.(webp|png)$/.test(f)).map((f) => f.replace(/\\/g, "/"));
    expect(onDisk.sort()).toEqual([...files].sort());
    expect(new Set(JOURNAL_ENTRIES.map((e) => `${e.day} ${e.ticker}`)).size).toBe(JOURNAL_ENTRIES.length);
  });

  it("matches on the exact day and symbol", () => {
    expect(findJournalEntry("2026-12-14", "GNLN")?.file).toBe("2026-12-14/GNLN.webp");
    expect(findJournalEntry("2026-12-11", "GNLN")?.file).toBe("2026-12-11/GNLN.webp");
    expect(findJournalEntry("2026-12-12", "GNLN")).toBeNull();
    expect(findJournalEntry("2026-12-21", "csbr")).toBeNull();
    expect(findJournalEntry("2026-12-21", "-")).toBeNull();
    expect(findJournalEntry("", "CSBR")).toBeNull();
    expect(journalFor("2026-12-21", "CSBR")).toEqual({ chart: { src: "/api/admin/stock-club-alerts/chart/2026-12-21/CSBR", width: 1600, height: 1255 }, note: null });
    expect(journalFor("2026-12-18", "CNEY")).toEqual({ chart: null, note: "Halted, not reopened. No chart." });
    expect(journalFor("2026-11-09", "CSBR")).toEqual({ chart: null, note: null });
  });

  it("never treats a list entry as a file unless it is a plain day/SYMBOL picture name", () => {
    for (const file of ["../../.env", "2026-12-21/../../../package.json", "/etc/passwd", "2026-12-21/CSBR.webp/../x", "2026-12-21/csbr.webp", "manifest.json"]) {
      expect(journalChartFile({ day: "2026-12-21", ticker: "CSBR", file })).toBeNull();
    }
    expect(journalChartFile({ day: "2026-12-18", ticker: "CNEY", note: "x" })).toBeNull();
    expect(journalChartFile(null)).toBeNull();
  });
});

describe("Stock Club journal chart route", () => {
  beforeEach(() => mock.requireAdmin.mockReset());

  it("sends an admin the chart with private cache headers", async () => {
    mock.requireAdmin.mockResolvedValue(ADMIN);
    const res = await get("2026-12-21", "CSBR");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.subarray(0, 4).toString("latin1")).toBe("RIFF");
    expect(body.subarray(8, 12).toString("latin1")).toBe("WEBP");
  });

  it("gives a signed-out visitor or a non-admin nothing, for a real chart too", async () => {
    for (const refusal of [{ ok: false, status: 401, error: "unauthenticated" }, { ok: false, status: 403, error: "admin_only" }]) {
      mock.requireAdmin.mockResolvedValue(refusal);
      const res = await get("2026-12-21", "CSBR");
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect((await res.arrayBuffer()).byteLength).toBe(0);
    }
  });

  it("gives an admin nothing for a chart that is not in the list", async () => {
    mock.requireAdmin.mockResolvedValue(ADMIN);
    for (const [day, ticker] of [["2026-12-21", "ZZZZ"], ["2026-12-20", "CSBR"], ["2026-12-18", "CNEY"], ["..", "manifest.json"], ["2026-12-21", "../../../package.json"], ["2026-12-21", "CSBR.webp"], ["2026-12-21/CSBR", "CSBR"]]) {
      const res = await get(day, ticker);
      expect(res.status, `${day} ${ticker}`).toBe(404);
      expect((await res.arrayBuffer()).byteLength).toBe(0);
    }
  });
});
