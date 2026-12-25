import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Broker addresses: only the real broker hosts, over https, checked when saved and when used.
const mock = vi.hoisted(() => ({ user: vi.fn(), set: vi.fn(), get: vi.fn(), del: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireUser: mock.user }));
vi.mock("@/lib/brokerKeys", () => ({
  getUserBrokerKeys: mock.get,
  setUserBrokerKey: mock.set,
  deleteUserBrokerKey: mock.del,
  ALLOWED_LABELS: { alpaca: ["api_key", "api_secret", "base_url"], tradezero: ["proxy_url", "proxy_api_key", "account_id"] },
}));

import { POST } from "@/app/api/settings/keys/route";
import { alpacaFetch } from "@/lib/alpaca-api";
import { alpacaRequestUrl, checkBrokerUrl } from "@/lib/brokerUrl";
import { tzProxyFetch } from "@/lib/tradezero-api";

const ENV = { TZ_PROXY_URL: "https://proxy.example.test/tz" };
const PROXY = "https://abcdefghijklmnopqrst.supabase.co/functions/v1/tradezero-proxy";

const BAD_ANYWHERE = [
  "http://paper-api.alpaca.markets/v2",
  "https://paper-api.alpaca.markets.example.test/v2",
  "https://example.test/v2",
  "https://paper-api.alpaca.markets@example.test/v2",
  "https://user:pass@paper-api.alpaca.markets/v2",
  "https://paper-api.alpaca.markets:8443/v2",
  "https://127.0.0.1/v2",
  "https://169.254.169.254/latest/meta-data",
  "http://localhost:3000",
  "https://[::1]/v2",
  "https://paper-api.alpaca.markets\\@example.test/v2",
  "https://paper-api.alpaca.markets/v2#x",
  "file:///etc/hosts",
  "paper-api.alpaca.markets/v2",
  "",
];

describe("checkBrokerUrl", () => {
  it("accepts the Alpaca paper and live addresses", () => {
    for (const ok of ["https://paper-api.alpaca.markets/v2", "https://api.alpaca.markets/v2", "https://paper-api.alpaca.markets", "https://PAPER-API.alpaca.markets/v2/", " https://paper-api.alpaca.markets/v2 "]) {
      expect(checkBrokerUrl("alpaca", ok, {}).ok, ok).toBe(true);
    }
  });

  it("refuses every other Alpaca address with a plain message", () => {
    for (const bad of [...BAD_ANYWHERE, "https://data.alpaca.markets/v2", "https://paper-api.alpaca.markets/v2?next=https://example.test", PROXY]) {
      const check = checkBrokerUrl("alpaca", bad, ENV);
      expect(check.ok, bad).toBe(false);
      if (!check.ok) expect(check.message).toBe("That is not an Alpaca address. Use https://paper-api.alpaca.markets/v2 or https://api.alpaca.markets/v2.");
    }
  });

  it("accepts a tradezero-proxy function address and the address in the server setting", () => {
    for (const ok of [PROXY, `${PROXY}/`, "https://abcdefghijklmnopqrst.functions.supabase.co/tradezero-proxy", "https://proxy.example.test/tz", "https://proxy.example.test/tz/"]) {
      expect(checkBrokerUrl("tradezero", ok, ENV).ok, ok).toBe(true);
    }
  });

  it("refuses every other TradeZero proxy address", () => {
    const bad = [
      ...BAD_ANYWHERE,
      "http://abcdefghijklmnopqrst.supabase.co/functions/v1/tradezero-proxy",
      "https://abcdefghijklmnopqrst.supabase.co/functions/v1/other",
      "https://abcdefghijklmnopqrst.supabase.co/functions/v1/tradezero-proxy/../other",
      "https://abcdefghijklmnopqrst.supabase.co/rest/v1/profiles",
      "https://abcdefghijklmnopqrst.supabase.co.example.test/functions/v1/tradezero-proxy",
      "https://short.supabase.co/functions/v1/tradezero-proxy",
      "https://proxy.example.test/other",
      "https://proxy.example.test.evil.example/tz",
      "https://webapi.tradezero.com/v1/api",
    ];
    for (const value of bad) expect(checkBrokerUrl("tradezero", value, ENV).ok, value).toBe(false);
    // With no server setting, only the function shape is allowed; a non-https setting is ignored.
    expect(checkBrokerUrl("tradezero", "https://proxy.example.test/tz", {}).ok).toBe(false);
    expect(checkBrokerUrl("tradezero", "http://proxy.example.test/tz", { TZ_PROXY_URL: "http://proxy.example.test/tz" }).ok).toBe(false);
  });

  it("checks the whole request address, so a path cannot move the request to another host", () => {
    expect(alpacaRequestUrl("https://paper-api.alpaca.markets/v2", "/account", {})).toBe("https://paper-api.alpaca.markets/v2/account");
    expect(() => alpacaRequestUrl("https://paper-api.alpaca.markets", ".example.test/x", {})).toThrow(/broker_address_refused/);
    expect(() => alpacaRequestUrl("https://paper-api.alpaca.markets", "@example.test/x", {})).toThrow(/broker_address_refused/);
    expect(() => alpacaRequestUrl("https://example.test/v2", "/account", {})).toThrow(/broker_address_refused/);
  });
});

describe("using a saved address", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("refuses an address saved before the rule, without calling it", async () => {
    await expect(alpacaFetch("/account", { apiKey: "k", apiSecret: "s", baseUrl: "https://example.test/v2" })).rejects.toThrow(/broker_address_refused/);
    await expect(alpacaFetch("/account", { apiKey: "k", apiSecret: "s", baseUrl: "http://169.254.169.254/latest" })).rejects.toThrow(/broker_address_refused/);
    await expect(tzProxyFetch("/accounts", { proxyUrl: "https://example.test/proxy", proxyApiKey: "k", accountId: "A1" })).rejects.toThrow(/broker_address_refused/);
    await expect(tzProxyFetch("/accounts", { proxyUrl: "http://127.0.0.1:8080/", proxyApiKey: "k", accountId: "A1" })).rejects.toThrow(/broker_address_refused/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still calls the real addresses, as before, and never follows a redirect", async () => {
    expect(await alpacaFetch("/account", { apiKey: "k", apiSecret: "s", baseUrl: "https://paper-api.alpaca.markets/v2" })).toEqual({ ok: 1 });
    let [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://paper-api.alpaca.markets/v2/account");
    expect(init.redirect).toBe("error");
    expect(init.headers["APCA-API-KEY-ID"]).toBe("k");

    expect(await tzProxyFetch("/account/A1", { proxyUrl: PROXY, proxyApiKey: "pk", accountId: "A1" })).toEqual({ ok: 1 });
    [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe(`${PROXY}?path=%2Faccount%2FA1`);
    expect(init.redirect).toBe("error");
    expect(init.headers["x-api-key"]).toBe("pk");
  });
});

describe("saving an address (POST /api/settings/keys)", () => {
  const req = (body: unknown) => new NextRequest("https://longboard.example.test/api/settings/keys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  beforeEach(() => {
    vi.clearAllMocks();
    mock.user.mockResolvedValue({ ok: true, user: { id: "00000000-0000-4000-8000-000000000001", email: "member@example.test", role: "user" } });
    mock.get.mockResolvedValue({ alpaca: {}, tradezero: {} });
  });

  it("refuses an address that is not the broker's, and saves nothing", async () => {
    for (const body of [
      { broker: "alpaca", values: { api_key: "k", base_url: "https://example.test/v2" } },
      { broker: "alpaca", values: { base_url: "http://169.254.169.254/latest" } },
      { broker: "tradezero", values: { proxy_url: "https://example.test/proxy", proxy_api_key: "k" } },
      { broker: "tradezero", values: { proxy_url: "http://localhost:9000" } },
    ]) {
      const res = await POST(req(body));
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("invalid_broker_url");
      expect(json.message).toMatch(/^That is not an? /);
    }
    expect(mock.set).not.toHaveBeenCalled();
  });

  it("still saves the real addresses and every other value", async () => {
    let res = await POST(req({ broker: "alpaca", values: { api_key: "k", api_secret: "s", base_url: "https://paper-api.alpaca.markets/v2" } }));
    expect(res.status).toBe(200);
    res = await POST(req({ broker: "tradezero", values: { proxy_url: PROXY, proxy_api_key: "pk", account_id: "A1" } }));
    expect(res.status).toBe(200);
    expect(mock.set.mock.calls.map((c) => c.slice(1))).toEqual([
      ["alpaca", "api_key", "k"],
      ["alpaca", "api_secret", "s"],
      ["alpaca", "base_url", "https://paper-api.alpaca.markets/v2"],
      ["tradezero", "proxy_url", PROXY],
      ["tradezero", "proxy_api_key", "pk"],
      ["tradezero", "account_id", "A1"],
    ]);
  });
});
