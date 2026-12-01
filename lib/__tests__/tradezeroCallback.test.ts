import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/trading-desk/tradezero/callback/route";

// #582 The TradeZero return page: it must exist at a fixed address, and until the real connection
// is built it must not touch whatever TradeZero puts in that address.
describe("#582 TradeZero return page", () => {
  it("answers 200 with a plain page that says connecting is not switched on", async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const html = await res.text();
    expect(html).toContain("You're back from TradeZero");
    expect(html).toContain("isn't switched on yet");
    expect(html).toContain('href="/chat"');
  });

  it("is never cached, sends no referrer and loads nothing from elsewhere", () => {
    const res = GET();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("does not read, log or echo the address it was opened with", async () => {
    const source = readFileSync(resolve(process.cwd(), "app/api/trading-desk/tradezero/callback/route.ts"), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const banned of ["searchParams", "nextUrl", "request", "req.", "console.", "cookies", "fetch("]) {
      expect(code, banned).not.toContain(banned);
    }
    const html = await GET().text();
    expect(html).not.toMatch(/<script|src=|https?:\/\//i);
  });
});
