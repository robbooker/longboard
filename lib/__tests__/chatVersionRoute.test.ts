import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { GET } from "@/app/api/chat/version/route";

// Speed: every open tab asks this every 2 minutes, so the CDN answers for the function.
const source = readFileSync("app/api/chat/version/route.ts", "utf8");
const saved = { sha: process.env.VERCEL_GIT_COMMIT_SHA, version: process.env.CHAT_APP_VERSION };
const directives = (response: Response) =>
  (response.headers.get("cache-control") ?? "").split(",").map((part) => part.trim().toLowerCase());

describe("/api/chat/version", () => {
  afterEach(() => {
    for (const [name, value] of [["VERCEL_GIT_COMMIT_SHA", saved.sha], ["CHAT_APP_VERSION", saved.version]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  it("lets the CDN keep one shared copy for 30 seconds and browsers keep none", () => {
    const got = directives(GET());
    expect(got).toContain("public");
    expect(got).toContain("max-age=0");
    expect(got).toContain("s-maxage=30");
    expect(got).toContain("stale-while-revalidate=30");
    // Nothing that would stop a shared cache, or let one keep a copy for longer than a minute.
    expect(got.some((part) => /^(private|no-store|no-cache)$/.test(part))).toBe(false);
    expect(got).toHaveLength(4);
  });
  it("sets no cookie and does not vary by anything of the request", () => {
    const response = GET();
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("vary")).toBeNull();
  });
  it("answers with this deployment's commit, the same for everyone", async () => {
    process.env.VERCEL_GIT_COMMIT_SHA = "abc123";
    process.env.CHAT_APP_VERSION = "ignored";
    expect(await GET().json()).toEqual({ version: "abc123" });
    process.env.VERCEL_GIT_COMMIT_SHA = "def456"; // a new deployment: a new commit
    expect(await GET().json()).toEqual({ version: "def456" });
    delete process.env.VERCEL_GIT_COMMIT_SHA;
    expect(await GET().json()).toEqual({ version: "ignored" });
    delete process.env.CHAT_APP_VERSION;
    expect(await GET().json()).toEqual({ version: "development" });
  });
  it("reads nothing of the request, the session or the database (safe to share)", () => {
    expect(GET).toHaveLength(0); // takes no request
    expect(source).not.toMatch(/cookies|headers\(|requireChatUser|createChatAdminClient|supabase|NextRequest/);
    expect(source.match(/^import .*$/gm)).toEqual(['import { NextResponse } from "next/server";']);
  });
  it("the page still asks without a browser copy", () => {
    expect(readFileSync("components/chat/ChatAppControls.tsx", "utf8")).toContain('fetch("/api/chat/version", { cache: "no-store" })');
  });
});
