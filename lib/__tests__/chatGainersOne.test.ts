import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chartFacts, type StoredFacts } from "@/lib/chatGainersFacts";
import { GET } from "@/app/api/chat/gainers/facts/one/route";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), room: vi.fn(), db: vi.fn(), today: vi.fn(), shares: vi.fn(), refresh: vi.fn(), snapshot: vi.fn(),
}));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mocks.auth }));
vi.mock("@/lib/chatAccess", () => ({ canAccessChatRoom: mocks.room }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: mocks.db }));
vi.mock("@/lib/chatGainersTableShared", () => ({ savedGainersRow: mocks.today }));
vi.mock("@/lib/marketShares", () => ({ cachedGainersShares: mocks.shares, gainersShares: mocks.refresh }));
vi.mock("@/lib/marketQuotes", () => ({ cachedGainersSnapshot: mocks.snapshot }));

const empty: StoredFacts = {
  ticker: "TEST", country: null, country_checked_at: null, cash_usd: null, cash_months_left: null,
  cash_flow_positive: false, cash_checked_at: null, inst_own_pct: null, inst_own_checked_at: null,
  not_found: false, checked_at: null,
};
const saved = { ...empty, country: "U.S.", cash_usd: "850000", cash_months_left: "7.9",
  inst_own_pct: "12.34", float_shares: "4200000", checked_at: "2025-01-02T02:00:00Z" };
const display = { country: "United States", cash: "$850K · 7 mo", instOwn: "12.3%", float: "4.2M", asOf: "2025-01-01" };

describe("chart facts display", () => {
  it("uses table labels and the Eastern date", () => {
    expect(chartFacts(saved, 2, 5000000, "2025-01-02")).toEqual({ ...display, marketCap: "$10M" });
    expect(chartFacts({ ...saved, cash_flow_positive: true }, null, 5000000, "2025-01-01"))
      .toEqual({ ...display, cash: "$850K · CFP", marketCap: null, asOf: null });
  });
  it("drops placeholders, keeps zero and allows CFP alone", () => {
    expect(chartFacts(empty, null, null, "2025-01-01")).toBeNull();
    expect(chartFacts({ ...empty, not_found: true, float_shares: 0 }, 1, null, "2025-01-01")).toBeNull();
    expect(chartFacts({ ...empty, cash_flow_positive: true, inst_own_pct: 0 }, 1, null, "2025-01-01"))
      .toEqual({ country: null, cash: "CFP", instOwn: "0%", marketCap: null, float: null, asOf: null });
  });
});

const read = (symbol: string, price = "3") => GET(new NextRequest(`http://localhost/api/chat/gainers/facts/one?symbol=${encodeURIComponent(symbol)}&price=${encodeURIComponent(price)}`));
const maybeSingle = vi.fn();
const eq = vi.fn(() => ({ maybeSingle }));
const from = vi.fn(() => ({ select: () => ({ eq }) }));
describe("single chart facts route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({ ok: true, access: "sample" });
    mocks.room.mockReturnValue(true);
    mocks.db.mockReturnValue({ from });
    mocks.today.mockResolvedValue(undefined);
    mocks.shares.mockReturnValue(5000000);
    mocks.refresh.mockResolvedValue(new Map([["TEST", 6000000]]));
    maybeSingle.mockReset().mockResolvedValue({ data: null, error: null });
  });
  it.each([["admins", false, false], ["admins", true, true], ["all", false, true]] as const)("dilution audience %s, admin %s", async (audience, admin, allowed) => {
    vi.stubEnv("GAINERS_DILUTION", "1");
    vi.stubEnv("SEC_USER_AGENT", "Test reader");
    vi.stubEnv("GAINERS_DILUTION_AUDIENCE", audience);
    try {
      mocks.auth.mockResolvedValue({ ok: true, access: { admin } });
      mocks.today.mockResolvedValue(saved);
      const view = { asOf: "2026-12-30", flags: [], deals: [], warrants: [] };
      maybeSingle.mockResolvedValueOnce({ data: saved, error: null }).mockResolvedValue({ data: { status: "ok", view, checked_at: new Date().toISOString() }, error: null });
      const answer = await (await read("TEST")).json();
      if (allowed) expect(answer.dilution).toEqual(view);
      else expect(answer).not.toHaveProperty("dilution");
      expect(from).toHaveBeenCalledTimes(allowed ? 2 : 0);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each([null, 5000000])("omits dilution for table-only alerts with cached shares %s", async (shares) => {
    vi.stubEnv("GAINERS_DILUTION", "1");
    vi.stubEnv("SEC_USER_AGENT", "Test reader");
    vi.stubEnv("GAINERS_DILUTION_AUDIENCE", "all");
    try {
      mocks.today.mockResolvedValue(saved);
      mocks.shares.mockReturnValue(shares);
      const answer = await (await read("TEST")).json();
      expect(answer.country).toBe(display.country);
      expect(answer).not.toHaveProperty("dilution");
      expect(from).not.toHaveBeenCalledWith("chat_gainers_dilution");
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("checks sign-in and room access before reading", async () => {
    mocks.auth.mockResolvedValueOnce({ ok: false, status: 401, error: "signed_out" });
    expect((await read("TEST")).status).toBe(401);
    mocks.room.mockReturnValue(false);
    const denied = await read("TEST");
    expect(denied.status).toBe(403);
    expect(denied.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.room).toHaveBeenCalledWith("sample", "gainers");
    expect(mocks.db).not.toHaveBeenCalled();
  });
  it.each(["", "A1", ".TEST", "TEST.", "AA..B", "A B", "ABCDEFG", "ABCDE.F"])("rejects %s", async (symbol) => {
    expect((await read(symbol)).status).toBe(400);
    expect(mocks.db).not.toHaveBeenCalled();
  });
  it("prefers the table price, else the chart price, for today's row", async () => {
    mocks.today.mockResolvedValue(saved);
    mocks.snapshot.mockReturnValueOnce({ quote: { price: 2 } });
    expect(await (await read("TEST")).json()).toEqual({ ...display, marketCap: "$10M" });
    expect(await (await read("TEST")).json()).toEqual({ ...display, marketCap: "$15M" });
    expect(from).not.toHaveBeenCalled();
  });
  it("uses chart price for stored facts and returns only display fields", async () => {
    maybeSingle.mockResolvedValue({ data: saved, error: null });
    const response = await read("test.a");
    expect(from).toHaveBeenCalledWith("chat_gainers_facts");
    expect(eq).toHaveBeenCalledWith("ticker", "TEST.A");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ...display, marketCap: "$15M" });
  });
  it("returns nothing without stored facts even with cached shares", async () => {
    expect(await (await read("TEST")).json()).toBeNull();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it.each([true, false])("uses fresh stored shares on a cold server (on table: %s)", async (onTable) => {
    mocks.shares.mockReturnValue(null);
    if (onTable) {
      mocks.today.mockResolvedValue(saved);
      mocks.snapshot.mockReturnValueOnce({ quote: { price: 2 } });
    }
    const data = { ...saved, shares_outstanding: "4000000", shares_checked_at: new Date().toISOString() };
    maybeSingle.mockResolvedValue({ data, error: null });
    expect(await (await read("TEST")).json()).toEqual({ ...display, marketCap: onTable ? "$8M" : "$12M" });
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it.each([null, 4000000])("refreshes missing or week-old shares (%s) once", async (count) => {
    mocks.shares.mockReturnValue(null);
    const data = { ...saved, shares_outstanding: count, shares_checked_at: new Date(Date.now() - 8 * 86400000).toISOString() };
    maybeSingle.mockResolvedValue({ data, error: null });
    expect(await (await read("TEST")).json()).toEqual({ ...display, marketCap: "$18M" });
    expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith(["TEST"]);
  });
  it("keeps the last count when a refresh times out", async () => {
    mocks.shares.mockReturnValue(null);
    mocks.refresh.mockResolvedValue(new Map([["TEST", null]]));
    maybeSingle.mockResolvedValue({ data: { ...saved, shares_outstanding: 4000000, shares_checked_at: null }, error: null });
    expect(await (await read("TEST")).json()).toEqual({ ...display, marketCap: "$12M" });
  });
  it("never refreshes an unknown ticker, even with an alert today", async () => {
    mocks.shares.mockReturnValue(null);
    expect(await (await read("TEST")).json()).toBeNull();
    mocks.today.mockResolvedValue(saved);
    mocks.snapshot.mockReturnValueOnce({ quote: { price: 2 } });
    expect(await (await read("TEST")).json()).toEqual({ ...display, marketCap: null });
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it.each(["", "0", "-1", "NaN", "Infinity", "1000000", "1e9"])("ignores bad price %s", async (price) => {
    maybeSingle.mockResolvedValue({ data: saved, error: null });
    expect(await (await read("TEST", price)).json()).toEqual({ ...display, marketCap: null });
  });
});
