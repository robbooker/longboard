import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chartFacts, type StoredFacts } from "@/lib/chatGainersFacts";
import { GET } from "@/app/api/chat/gainers/facts/one/route";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), room: vi.fn(), db: vi.fn(), today: vi.fn(), shares: vi.fn(), snapshot: vi.fn(),
}));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mocks.auth }));
vi.mock("@/lib/chatAccess", () => ({ canAccessChatRoom: mocks.room }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: mocks.db }));
vi.mock("@/lib/chatGainersTableShared", () => ({ savedGainersRow: mocks.today }));
vi.mock("@/lib/marketShares", () => ({ cachedGainersShares: mocks.shares }));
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

const read = (symbol: string) => GET(new NextRequest(`http://localhost/api/chat/gainers/facts/one?symbol=${encodeURIComponent(symbol)}&price=3`));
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
    maybeSingle.mockResolvedValue({ data: null, error: null });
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
  it("uses only the table price for today's row", async () => {
    mocks.today.mockResolvedValue(saved);
    mocks.snapshot.mockReturnValueOnce({ quote: { price: 2 } });
    expect(await (await read("TEST")).json()).toEqual({ ...display, marketCap: "$10M" });
    expect(await (await read("TEST")).json()).toEqual({ ...display, marketCap: null });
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
    expect(mocks.shares).not.toHaveBeenCalled();
  });
});
