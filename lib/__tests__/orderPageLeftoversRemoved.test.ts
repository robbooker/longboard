import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// What the old /alpaca and /tradezero order pages and the Settings kill switch left behind is
// removed too: the equity history route and the nightly equity snapshot that only the old pages'
// equity card read, the "are your broker keys saved" route that only their banner asked, the three
// Polygon routes only the old TradeZero page called, and the colour helper only those pages used.
// Nothing asks for any of them, so each address now answers like any address that was never there.
// The tables (equity_snapshots, order_audit, app_settings_history) are left alone, and the admin
// audit page still shows the old records, under headings that say the thing is retired.

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.posix.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

const GONE = ["app/api/equity", "app/api/auth/me/broker-status", "app/api/polygon/l2", "app/api/polygon/trades", "app/api/polygon/quotes", "lib/equitySnapshot.ts", "lib/theme.ts"];

describe("the leftovers of the old order pages and the kill switch are removed", () => {
  it("has no route file or helper left for them", () => {
    for (const gone of GONE) expect(existsSync(gone), gone).toBe(false);
    expect(filesUnder("app/api/polygon")).toEqual(["app/api/polygon/bars/route.ts"]);
    expect(filesUnder("app/api/auth/me")).toEqual(["app/api/auth/me/route.ts"]);
  });

  it("no timed job calls a route that is not there", () => {
    const crons = (JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string }[] }).crons;
    expect(crons.some((cron) => cron.path.startsWith("/api/equity"))).toBe(false);
    for (const cron of crons) {
      const pathname = cron.path.split("?")[0];
      expect(existsSync(`app${pathname}/route.ts`) || existsSync(`app${pathname}/route.tsx`), cron.path).toBe(true);
    }
  });

  it("nothing in the app, the relay or the scripts asks for a removed route, imports a removed file or reads the old tables", () => {
    const removed = /api\/equity\/|auth\/me\/broker-status|api\/polygon\/(l2|trades|quotes)|lib\/equitySnapshot|["']@\/lib\/theme["']|getBrokerKeyStatus|equity_snapshots|DISABLE_ORDER_SUBMISSION/;
    const sources = ["app", "components", "lib", "relay", "scripts"].flatMap(filesUnder).filter((file) => /\.(ts|tsx|mjs|js)$/.test(file) && !file.includes("/__tests__/") && !file.includes("/node_modules/"));
    expect(sources.length).toBeGreaterThan(500);
    expect(sources.filter((file) => removed.test(readFileSync(file, "utf8")))).toEqual([]);
  });

  it("only the admin audit page reads the old order record, and nothing writes it", () => {
    const sources = ["app", "components", "lib", "relay", "scripts"].flatMap(filesUnder).filter((file) => /\.(ts|tsx|mjs|js)$/.test(file) && !file.includes("/__tests__/") && !file.includes("/node_modules/"));
    expect(sources.filter((file) => /order_audit/.test(readFileSync(file, "utf8")))).toEqual(["app/api/admin/audit/route.ts"]);
    const route = readFileSync("app/api/admin/audit/route.ts", "utf8");
    expect(route).not.toMatch(/\.(insert|upsert|update|delete)\(/);
    expect(route).toMatch(/export async function GET/);
    expect(route).not.toMatch(/export async function (POST|PUT|PATCH|DELETE)/);
  });

  it("the admin audit page says both records are retired, with no long dashes in the headings", () => {
    const page = readFileSync("app/admin/audit/AuditClient.tsx", "utf8");
    expect(page).toContain('title="Kill switch history (retired)"');
    expect(page).toContain('title="Old order pages audit (retired)"');
    expect(page).not.toContain("Kill Switch History");
    expect(page).not.toContain("No orders submitted yet");
    for (const title of page.match(/title="[^"]*"/g) ?? []) expect(title).not.toMatch(/[\u2013\u2014]/);
  });
});
