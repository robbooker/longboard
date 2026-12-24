import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Speed: functions that talk mostly to the database run beside it (Oregon, pdx1). Vercel fails a
// build whose `functions` pattern matches no file, so every pattern here must name real files.
const config = JSON.parse(readFileSync("vercel.json", "utf8")) as {
  crons: Array<{ path: string }>;
  functions: Record<string, { regions?: string[] }>;
};
const pinned = (file: string) => config.functions[file]?.regions;

describe("vercel.json function regions", () => {
  it("keeps the chat API and chat pages beside the database", () => {
    expect(pinned("app/api/chat/**/route.ts")).toEqual(["pdx1"]);
    expect(pinned("app/chat/**/page.tsx")).toEqual(["pdx1"]);
  });
  it.each([
    "app/api/webinar/watch/open/route.ts",
    "app/api/webinar/watch/progress/route.ts",
    "app/api/cron/chat-push/route.ts",
  ])("pins %s to pdx1, and the file exists", (file) => {
    expect(pinned(file)).toEqual(["pdx1"]);
    expect(existsSync(file)).toBe(true);
  });
  it("every pattern without a wildcard names a file that exists, and every region is pdx1", () => {
    for (const [pattern, settings] of Object.entries(config.functions)) {
      if (!pattern.includes("*")) expect(existsSync(pattern), pattern).toBe(true);
      expect(settings.regions, pattern).toEqual(["pdx1"]);
    }
  });
  it("the chat-push cron still runs every minute at the same path", () => {
    expect(config.crons.filter((cron) => cron.path === "/api/cron/chat-push")).toEqual([{ path: "/api/cron/chat-push", schedule: "* * * * *" }]);
  });
});
