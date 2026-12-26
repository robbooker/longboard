// The realtime token is short-lived, so an open chat window has to get the next one by itself.
// This runs the real Ably device client and the real token route (real signing, a test-only key)
// against a stand-in for Ably's servers on this machine, and shows:
//  - the route asks for a token of CHAT_REALTIME_TOKEN_TTL_MS, and the token lasts exactly that;
//  - when Ably says the token is about to end, or has ended, the client asks the route again by
//    itself and carries on, with no page reload and nothing for the member to do;
//  - when the route refuses (access was taken away), the window does not stay connected.
// Only the stand-in is not real: it speaks the few protocol messages the client needs.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { WebSocketServer, type WebSocket } from "ws";
import { createClient, type PubSubClient, type TokenRequest } from "@ably/pubsub-device";
import { CHAT_REALTIME_TOKEN_TTL_MS } from "@/lib/chatRealtimeToken";

const m = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: m.auth }));
import { GET } from "@/app/api/chat/realtime-token/route";

const CONNECTED = 4, DISCONNECTED = 6, AUTH = 17;
const TOKEN_EXPIRED = { code: 40142, statusCode: 401, message: "Token expired" };

type Issued = { token: string; ttl: number; issued: number; expires: number; capability: string; clientId: string };
type Socket = { ws: WebSocket; token: string | null; frames: Record<string, unknown>[] };
const ably = { issued: [] as Issued[], sockets: [] as Socket[] };
let server: Server, sockets: WebSocketServer, port: number;

const body = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => resolve(text));
  });
const connected = (clientId: string) => ({
  action: CONNECTED,
  connectionId: "conn-1",
  connectionDetails: { connectionKey: "key-1", clientId, maxIdleInterval: 15000, connectionStateTtl: 120000, maxMessageSize: 65536, serverId: "test" },
});

beforeAll(async () => {
  // Ably's token exchange: a signed request in, a token of the life that request asked for out.
  server = createServer(async (req, res) => {
    if (req.method !== "POST" || !/\/keys\/[^/]+\/requestToken/.test(req.url ?? "")) return void res.writeHead(404).end();
    const request = JSON.parse(await body(req)) as TokenRequest;
    const issued = Date.now();
    const token: Issued = { token: `tok-${ably.issued.length + 1}`, ttl: request.ttl ?? -1, issued, expires: issued + (request.ttl ?? 0), capability: request.capability, clientId: request.clientId ?? "" };
    ably.issued.push(token);
    res.writeHead(201, { "Content-Type": "application/json" }).end(JSON.stringify({ token: token.token, keyName: request.keyName, issued: token.issued, expires: token.expires, capability: token.capability, clientId: token.clientId }));
  });
  sockets = new WebSocketServer({ server });
  sockets.on("connection", (ws, req) => {
    const params = new URL(req.url ?? "/", "http://localhost").searchParams;
    const socket: Socket = { ws, token: params.get("accessToken") ?? params.get("access_token"), frames: [] };
    ably.sockets.push(socket);
    const clientId = ably.issued.find((t) => t.token === socket.token)?.clientId ?? "";
    ws.send(JSON.stringify(connected(clientId)));
    ws.on("message", (data) => {
      const frame = JSON.parse(String(data)) as Record<string, unknown>;
      socket.frames.push(frame);
      // The client presented a new token on the open connection: accept it.
      if (frame.action === AUTH) {
        socket.token = (frame.auth as { accessToken?: string } | undefined)?.accessToken ?? null;
        ws.send(JSON.stringify(connected(clientId)));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  for (const socket of ably.sockets) socket.ws.terminate();
  sockets.close();
  await new Promise((resolve) => server.close(resolve));
});

const member = () => ({ ok: true, user: { id: "acct", email: "", role: "user" }, access: { longboard: true, boardroom: false, shortscout: false, admin: false }, serverSession: false });
/** The chat window's token fetch (useAblyRoomEvents chatToken): the route's answer, or null when refused. */
async function chatToken(): Promise<TokenRequest | null> {
  const response = await GET(new NextRequest("https://chat.test/api/chat/realtime-token"));
  return response.ok ? ((await response.json()) as TokenRequest) : null;
}
const asks = () => m.auth.mock.calls.length;
let client: PubSubClient | null = null;
/** A client wired as the chat window wires it: every token comes from the route through authCallback. */
function open() {
  client = createClient({
    endpoint: "127.0.0.1",
    port,
    tls: false,
    useBinaryProtocol: false,
    fallbackHosts: [],
    disconnectedRetryTimeout: 50,
    authCallback: (_params, callback) => {
      void chatToken().then(
        (token) => (token ? callback(null, token) : callback("realtime_unavailable", null)),
        () => callback("realtime_unavailable", null),
      );
    },
  });
  return client;
}
const until = async (what: string, check: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

beforeEach(() => {
  ably.issued.length = 0;
  ably.sockets.length = 0;
  m.auth.mockReset();
  m.auth.mockResolvedValue(member());
  vi.stubEnv("CHAT_ABLY_API_KEY", "app.key:test-only-secret");
  vi.stubEnv("CHAT_ABLY_ROLLOUT", "all");
  vi.stubEnv("CHAT_TYPING", "off");
  vi.stubEnv("CHAT_DM_LIVE", "off");
});
afterEach(() => {
  client?.close();
  client = null;
  vi.unstubAllEnvs();
});

describe("the realtime token's life", () => {
  it("is 15 minutes, and the token Ably gives for the route's request lasts exactly that", async () => {
    expect(CHAT_REALTIME_TOKEN_TTL_MS).toBe(15 * 60_000);
    await open().connection.once("connected");
    expect(ably.issued).toHaveLength(1);
    expect(ably.issued[0].ttl).toBe(CHAT_REALTIME_TOKEN_TTL_MS);
    expect(ably.issued[0].expires - ably.issued[0].issued).toBe(15 * 60_000);
    expect(ably.sockets[0].token).toBe("tok-1");
  });
});

describe("renewal needs nothing from the member", () => {
  it("when Ably says the token is about to end, the client asks the route again and stays connected", async () => {
    const realtime = open();
    await realtime.connection.once("connected");
    const states: string[] = [];
    realtime.connection.on((change) => states.push(change.current));
    expect(asks()).toBe(1);
    ably.sockets[0].ws.send(JSON.stringify({ action: AUTH }));
    await until("the new token reaches Ably", () => ably.sockets[0].token === "tok-2");
    await until("the connection is confirmed with it", () => states.includes("update") || states.includes("connected"));
    expect(asks()).toBe(2);
    expect(ably.issued[1].ttl).toBe(CHAT_REALTIME_TOKEN_TTL_MS);
    // The same connection throughout: it never dropped.
    expect(ably.sockets).toHaveLength(1);
    expect(states.filter((state) => state !== "update" && state !== "connected")).toEqual([]);
    expect(realtime.connection.state).toBe("connected");
  });

  it("renews every time, not just once", async () => {
    const realtime = open();
    await realtime.connection.once("connected");
    for (let round = 2; round <= 4; round++) {
      ably.sockets[0].ws.send(JSON.stringify({ action: AUTH }));
      await until(`token ${round} reaches Ably`, () => ably.sockets[0].token === `tok-${round}`);
    }
    expect(asks()).toBe(4);
    expect(realtime.connection.state).toBe("connected");
  });

  it("when the token ended while the window could not renew (a sleeping laptop), it gets a new one and reconnects", async () => {
    const realtime = open();
    await realtime.connection.once("connected");
    const first = ably.sockets[0];
    first.ws.send(JSON.stringify({ action: DISCONNECTED, error: TOKEN_EXPIRED }));
    first.ws.close();
    await until("a second connection", () => ably.sockets.length === 2);
    await until("connected again", () => realtime.connection.state === "connected");
    expect(asks()).toBe(2);
    expect(ably.sockets[1].token).toBe("tok-2");
  });
});

describe("a member whose access was taken away", () => {
  it("gets no new token, so the window is not connected once the old token ends", async () => {
    const realtime = open();
    await realtime.connection.once("connected");
    // Access removed: the route refuses from now on.
    m.auth.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    const first = ably.sockets[0];
    first.ws.send(JSON.stringify({ action: AUTH }));
    await until("the route was asked and refused", () => asks() >= 2);
    // No new token was given, and none was presented on the connection.
    expect(ably.issued).toHaveLength(1);
    expect(first.token).toBe("tok-1");
    // Ably then ends the connection when the old token does.
    first.ws.send(JSON.stringify({ action: DISCONNECTED, error: TOKEN_EXPIRED }));
    first.ws.close();
    await until("the window is no longer connected", () => realtime.connection.state !== "connected");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(realtime.connection.state).not.toBe("connected");
    expect(ably.issued).toHaveLength(1);
    expect(ably.sockets.every((socket) => socket.token === "tok-1")).toBe(true);
  });

  it("a member who lost some rooms gets a next token without them", async () => {
    m.auth.mockResolvedValue({ ...member(), access: { longboard: true, boardroom: true, shortscout: true, admin: false } });
    const realtime = open();
    await realtime.connection.once("connected");
    const before = Object.keys(JSON.parse(ably.issued[0].capability));
    m.auth.mockResolvedValue(member());
    ably.sockets[0].ws.send(JSON.stringify({ action: AUTH }));
    await until("the next token", () => ably.issued.length === 2);
    const after = Object.keys(JSON.parse(ably.issued[1].capability));
    // Nothing new, and the rooms that went with the lost access are gone.
    expect(after.every((channel) => before.includes(channel))).toBe(true);
    expect(after.length).toBeGreaterThan(0);
    expect(after.length).toBeLessThan(before.length);
  });
});
