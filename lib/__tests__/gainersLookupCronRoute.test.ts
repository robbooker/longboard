import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// #664: the cron route's door. The job itself is tested in gainersLookupServer.test.ts.
const createChatAdminClient = vi.fn(() => null);
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => createChatAdminClient() }));
const SECRET = "c".repeat(40);
const call = async (token: string | null) => {
  const { GET } = await import("@/app/api/cron/gainers-lookup/route");
  return GET(new NextRequest("http://x/api/cron/gainers-lookup", { headers: token ? { authorization: `Bearer ${token}` } : {} }));
};

describe("/api/cron/gainers-lookup (#664)", () => {
  afterEach(() => {
    delete process.env.CRON_SECRET;
    delete process.env.GAINERS_LOOKUP_ON_SERVER;
    vi.clearAllMocks();
  });
  it("is for the cron only", async () => {
    expect((await call(SECRET)).status).toBe(401); // no secret set: closed
    process.env.CRON_SECRET = SECRET;
    expect((await call(null)).status).toBe(401);
    expect((await call("x".repeat(40))).status).toBe(401);
  });
  it("does nothing, and opens no database, while the switch is off", async () => {
    process.env.CRON_SECRET = SECRET;
    const response = await call(SECRET);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ran: false, why: "off" });
    expect(createChatAdminClient).not.toHaveBeenCalled();
  });
  it("never errors when the database isn't set up", async () => {
    process.env.CRON_SECRET = SECRET;
    process.env.GAINERS_LOOKUP_ON_SERVER = "1";
    const response = await call(SECRET);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ran: false, why: "unavailable" });
  });
  it("runs every minute in the hours that cover 4 AM to 8 PM New York time, summer and winter", () => {
    const crons = JSON.parse(readFileSync("vercel.json", "utf8")).crons as { path: string; schedule: string }[];
    // UTC: 08:00 (4 AM daylight time) through 00:59 the next day (7:59 PM standard time), so Tuesday to
    // Saturday for that last hour. The job itself checks the New York clock.
    expect(crons.find((cron) => cron.path === "/api/cron/gainers-lookup")?.schedule).toBe("* 0,8-23 * * 1-6");
  });
});
