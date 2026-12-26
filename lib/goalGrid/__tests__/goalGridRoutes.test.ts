import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { emptyGoalGrid, setGoalGridCellText, type GoalGrid } from "@/lib/goalGrid/model";
import { GOAL_GRID_TIPS_INSTRUCTIONS } from "@/lib/goalGrid/tips";

// The Goal Grid's two routes, with the sign-in, the database and the model all stood in for. No
// request leaves the test: fetch is replaced, and the key is a made-up word.
const m = vi.hoisted(() => ({ auth: vi.fn(), row: null as { grid: unknown; updated_at: string } | null, readError: false, writeError: false, upserts: [] as Record<string, unknown>[], rpc: vi.fn(), noDb: false }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: m.auth }));
vi.mock("@/lib/chatAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chatAdmin")>()),
  createChatAdminClient: () =>
    m.noDb
      ? null
      : {
          from: (table: string) => {
            expect(table).toBe("chat_goal_grids");
            return {
              select: () => ({ eq: (column: string, value: string) => ({ maybeSingle: async () => (expect([column, value]).toEqual(["account_id", ACCOUNT]), m.readError ? { data: null, error: { message: "down" } } : { data: m.row, error: null }) }) }),
              upsert: async (row: Record<string, unknown>) => (m.upserts.push(row), { error: m.writeError ? { message: "down" } : null }),
            };
          },
          rpc: m.rpc,
        },
}));
import { GET, PUT } from "@/app/api/chat/goal-grid/route";
import { POST } from "@/app/api/chat/goal-grid/tips/route";

const ACCOUNT = "7d9b6a52-1111-4222-8333-444455556666";
const EMAIL = "pat.member@example.test";
const KEY = "made-up-gemini-key-for-tests";
const SITE = "https://www.longboardai.com";
const member = { ok: true, user: { id: ACCOUNT, email: EMAIL, role: "user" }, access: { longboard: true, shortscout: false, admin: false, member: [] }, serverSession: true };

function sample(): GoalGrid {
  let grid = setGoalGridCellText(emptyGoalGrid(), { kind: "goal" }, "Run a 10k");
  grid = setGoalGridCellText(grid, { kind: "area", area: 0 }, "Sleep");
  grid = setGoalGridCellText(grid, { kind: "action", area: 0, action: 0 }, "Lights out by 10pm");
  return grid;
}
const call = (path: string, method: string, body?: unknown, origin = SITE) =>
  new NextRequest(`${SITE}${path}`, { method, headers: { origin, host: "www.longboardai.com", "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
const tips = (body: unknown, origin?: string) => POST(call("/api/chat/goal-grid/tips", "POST", body, origin));
const gemini = (text: string, extra: Record<string, unknown> = {}) => new Response(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP", ...extra }] }), { status: 200, headers: { "content-type": "application/json" } });
const good = () => gemini(JSON.stringify({ suggestions: [{ text: "Food" }, { text: "Training plan" }], note: "Two to start with." }));

let fetchMock: ReturnType<typeof vi.fn>;
let info: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(m, { row: null, readError: false, writeError: false, upserts: [], noDb: false });
  m.auth.mockResolvedValue(member);
  m.rpc.mockResolvedValue({ data: "ok", error: null });
  fetchMock = vi.fn(async () => good());
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("GEMINI_API_KEY", KEY);
  info = vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  info.mockRestore();
});

describe("saving and reading the grid", () => {
  it("gives a member with no grid yet an empty one", async () => {
    const response = await GET(call("/api/chat/goal-grid", "GET"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ grid: emptyGoalGrid(), updatedAt: null });
  });

  it("saves the checked grid for the signed-in account, whatever account the request names, and reads it back", async () => {
    const grid = sample();
    const response = await PUT(call("/api/chat/goal-grid", "PUT", { grid, account_id: "someone-else", accountId: "someone-else" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ saved: true });
    expect(m.upserts).toHaveLength(1);
    expect(m.upserts[0]).toMatchObject({ account_id: ACCOUNT, grid });
    expect(Object.keys(m.upserts[0]).sort()).toEqual(["account_id", "grid", "updated_at"]);
    m.row = { grid: JSON.parse(JSON.stringify(grid)), updated_at: "2026-12-26T12:00:00.000Z" };
    expect(await (await GET(call("/api/chat/goal-grid", "GET"))).json()).toEqual({ grid, updatedAt: "2026-12-26T12:00:00.000Z" });
  });

  it("refuses a grid that is not exactly a grid, or too large, and saves nothing", async () => {
    const put = (body: unknown) => PUT(call("/api/chat/goal-grid", "PUT", body));
    expect((await put({ grid: { ...sample(), extra: 1 } })).status).toBe(400);
    expect((await put({ grid: { ...sample(), goal: "x".repeat(81) } })).status).toBe(400);
    expect((await put({})).status).toBe(400);
    expect((await put("not json")).status).toBe(400);
    expect((await put({ grid: sample(), padding: "x".repeat(30_000) })).status).toBe(413);
    expect(m.upserts).toEqual([]);
  });

  it("needs a signed-in member, on this site, who may use the page", async () => {
    expect((await PUT(call("/api/chat/goal-grid", "PUT", { grid: sample() }, "https://evil.example"))).status).toBe(403);
    m.auth.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    expect((await GET(call("/api/chat/goal-grid", "GET"))).status).toBe(401);
    expect((await PUT(call("/api/chat/goal-grid", "PUT", { grid: sample() }))).status).toBe(401);
    // A public-only guest, a bot, an agent and a personal API token are all turned away.
    for (const other of [{ ...member, access: { longboard: false, shortscout: false, admin: false, member: ["public-webinar"] } }, { ...member, access: { ...member.access, botRooms: ["gainers"] } }, { ...member, agent: { id: "a" } }, { ...member, apiToken: true }]) {
      m.auth.mockResolvedValue(other);
      expect((await GET(call("/api/chat/goal-grid", "GET"))).status).toBe(404);
      expect((await PUT(call("/api/chat/goal-grid", "PUT", { grid: sample() }))).status).toBe(404);
      expect((await tips({ kind: "areas", grid: sample() })).status).toBe(404);
    }
    expect(m.upserts).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 503 when the database is down or the saved row cannot be read, never an empty grid", async () => {
    m.readError = true;
    expect((await GET(call("/api/chat/goal-grid", "GET"))).status).toBe(503);
    m.readError = false;
    m.row = { grid: { v: 9, something: "else" }, updated_at: "2026-12-26T12:00:00.000Z" };
    expect((await GET(call("/api/chat/goal-grid", "GET"))).status).toBe(503);
    m.writeError = true;
    expect((await PUT(call("/api/chat/goal-grid", "PUT", { grid: sample() }))).status).toBe(503);
    m.noDb = true;
    expect((await GET(call("/api/chat/goal-grid", "GET"))).status).toBe(503);
  });
});

describe("tips", () => {
  it("returns the model's checked suggestions", async () => {
    const response = await tips({ kind: "areas", grid: sample() });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ kind: "areas", area: null, suggestions: [{ text: "Food" }, { text: "Training plan" }], note: "Two to start with." });
    expect(m.rpc).toHaveBeenCalledWith("chat_goal_grid_tips_consume", { p_account: ACCOUNT, p_per_hour: 20, p_per_day: 60, p_total_per_day: 3000 });
  });

  it("sends Gemini the instructions, the grid's text and the question, and nothing about the member: the exact request", async () => {
    await tips({ kind: "ask", grid: sample(), question: "Where do I start?", name: "Pat Member", email: EMAIL, accountId: ACCOUNT });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // The key rides in a header. It is not in the address.
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.cache).toBe("no-store");
    expect(init.headers).toEqual({ "x-goog-api-key": KEY, "Content-Type": "application/json" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({
      systemInstruction: { parts: [{ text: GOAL_GRID_TIPS_INSTRUCTIONS }] },
      contents: [
        {
          role: "user",
          parts: [{ text: JSON.stringify({ task: "question", maxChars: 300, grid: { goal: "Run a 10k", areas: [{ name: "Sleep", actions: [{ text: "Lights out by 10pm", done: false }] }] }, question: "Where do I start?" }) }],
        },
      ],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: { type: "OBJECT", properties: { suggestions: { type: "ARRAY", items: { type: "OBJECT", properties: { text: { type: "STRING" } }, required: ["text"] } }, note: { type: "STRING" } }, required: ["suggestions"] },
        temperature: 0.7,
        maxOutputTokens: 1200,
      },
    });
    expect(Object.keys(body.generationConfig)).toEqual(["responseMimeType", "responseSchema", "temperature", "maxOutputTokens"]);
    const sent = `${url}\n${init.body as string}`;
    for (const personal of [ACCOUNT, EMAIL, "Pat", "example.test", KEY]) expect(sent).not.toContain(personal);
  });

  it("asks for actions for the one area picked", async () => {
    const response = await tips({ kind: "actions", grid: sample(), area: 0 });
    expect(await response.json()).toMatchObject({ kind: "actions", area: 0 });
    const sent = JSON.parse(JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string).contents[0].parts[0].text);
    expect(sent).toMatchObject({ task: "suggest_actions", want: 7, maxChars: 80, area: "Sleep" });
  });

  it("needs a signed-in member on this site", async () => {
    expect((await tips({ kind: "areas", grid: sample() }, "https://evil.example")).status).toBe(403);
    m.auth.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    expect((await tips({ kind: "areas", grid: sample() })).status).toBe(401);
    expect(m.rpc).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says tips are not switched on when there is no key, without counting or calling anything", async () => {
    for (const value of ["", "   "]) {
      vi.stubEnv("GEMINI_API_KEY", value);
      const response = await tips({ kind: "areas", grid: sample() });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "tips_off", message: "Tips are not switched on yet." });
    }
    expect(m.rpc).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    // The grid itself is untouched by the missing key.
    expect((await PUT(call("/api/chat/goal-grid", "PUT", { grid: sample() }))).status).toBe(200);
  });

  it("caps what it will read, and refuses a request it cannot answer, before counting or calling", async () => {
    expect((await tips("x".repeat(32_001))).status).toBe(413);
    expect((await tips("not json")).status).toBe(400);
    expect((await tips({ kind: "areas", grid: { ...sample(), goal: "x".repeat(81) } })).status).toBe(400);
    expect((await tips({ kind: "ask", grid: sample(), question: "q".repeat(501) })).status).toBe(400);
    const empty = await tips({ kind: "areas", grid: emptyGoalGrid() });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: "goal_needed", message: "Write your main goal in the centre first." });
    expect(m.rpc).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops at the hourly and daily limits, and when the count cannot be kept, without calling the model", async () => {
    m.rpc.mockResolvedValue({ data: "hour", error: null });
    const hour = await tips({ kind: "areas", grid: sample() });
    expect(hour.status).toBe(429);
    expect((await hour.json()).error).toBe("tips_limit_hour");
    m.rpc.mockResolvedValue({ data: "day", error: null });
    const day = await tips({ kind: "areas", grid: sample() });
    expect(day.status).toBe(429);
    expect((await day.json()).error).toBe("tips_limit_day");
    // The ceiling for all members together: not this member's doing, so it reads differently.
    m.rpc.mockResolvedValue({ data: "total", error: null });
    const total = await tips({ kind: "areas", grid: sample() });
    expect(total.status).toBe(503);
    expect(await total.json()).toEqual({ error: "tips_busy", message: "Tips are busy today, try again tomorrow." });
    for (const broken of [{ data: null, error: { message: "function missing" } }, { data: "surprise", error: null }]) {
      m.rpc.mockResolvedValue(broken);
      expect((await tips({ kind: "areas", grid: sample() })).status).toBe(503);
    }
    m.rpc.mockRejectedValue(new Error("network"));
    expect((await tips({ kind: "areas", grid: sample() })).status).toBe(503);
    m.noDb = true;
    expect((await tips({ kind: "areas", grid: sample() })).status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("turns a timeout into a plain 'took too long'", async () => {
    fetchMock.mockRejectedValue(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    const response = await tips({ kind: "areas", grid: sample() });
    expect(response.status).toBe(504);
    expect(await response.json()).toEqual({ error: "tips_slow", message: "The tips took too long to arrive. Try again in a moment." });
  });

  it("gives the model 20 seconds and no more", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await tips({ kind: "areas", grid: sample() });
    expect(timeout).toHaveBeenCalledWith(20_000);
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].signal).toBe(timeout.mock.results[0].value);
    timeout.mockRestore();
  });

  it("turns every other failure into one friendly sentence, never the provider's words or a partial answer", async () => {
    const failures: Array<() => Promise<Response>> = [
      async () => new Response(JSON.stringify({ error: { message: `API key ${KEY} not valid for Run a 10k` } }), { status: 400 }),
      async () => new Response("upstream exploded", { status: 500 }),
      // A retired model, and a setting the model does not take.
      async () => new Response(JSON.stringify({ error: { code: 404, message: "This model is no longer available to new users.", status: "NOT_FOUND" } }), { status: 404 }),
      async () => new Response(JSON.stringify({ error: { code: 400, message: "Request contains an invalid argument.", status: "INVALID_ARGUMENT" } }), { status: 400 }),
      async () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } }),
      async () => {
        throw new Error(`connect failed with ${KEY}`);
      },
      async () => new Response("<html>not json</html>", { status: 200 }),
      async () => gemini("Sure! Here are some ideas: Sleep, Food"),
      async () => gemini(JSON.stringify({ suggestions: "Sleep" })),
      async () => gemini(JSON.stringify({ suggestions: [{ text: "Sleep" }], extra: "<script>" })),
      async () => gemini('{"suggestions":[{"text":"Slee', { finishReason: "MAX_TOKENS" }),
      async () => gemini(JSON.stringify({ suggestions: [{ text: "Sleep" }] }), { finishReason: "SAFETY" }),
      async () => new Response(JSON.stringify({ promptFeedback: { blockReason: "SAFETY" } }), { status: 200 }),
      async () => new Response(JSON.stringify({ candidates: [] }), { status: 200 }),
      async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: {} }] }, finishReason: "STOP" }] }), { status: 200 }),
    ];
    for (const [index, failure] of failures.entries()) {
      fetchMock.mockImplementation(failure);
      const response = await tips({ kind: "areas", grid: sample() });
      const body = await response.json();
      expect(response.status, `failure ${index}`).toBe(502);
      expect(body, `failure ${index}`).toEqual({ error: "tips_failed", message: "Tips could not be fetched just now. Your grid is fine. Try again in a moment." });
    }
  });

  it("logs one line per call with the outcome and the time taken, and never the grid, the question, the member or the key", async () => {
    await tips({ kind: "ask", grid: sample(), question: "Where do I start?" });
    fetchMock.mockResolvedValue(new Response(`model gone, key ${KEY}, grid Run a 10k`, { status: 404 }));
    await tips({ kind: "areas", grid: sample() });
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await tips({ kind: "areas", grid: sample() });
    m.rpc.mockResolvedValue({ data: "total", error: null });
    await tips({ kind: "review", grid: sample() });
    m.rpc.mockResolvedValue({ data: "hour", error: null });
    await tips({ kind: "review", grid: sample() });
    vi.stubEnv("GEMINI_API_KEY", "");
    await tips({ kind: "areas", grid: sample() });
    const lines = info.mock.calls as unknown[][];
    expect(lines.map((line) => line[0])).toEqual(Array(6).fill("[goal-grid-tips]"));
    expect(lines.map((line) => line[1])).toEqual([
      { outcome: "ok", kind: "ask", ms: expect.any(Number) },
      // A status that is not a 2xx has its own outcome and its number, so a retired model shows in the logs.
      { outcome: "upstream_status", kind: "areas", ms: expect.any(Number), status: 404 },
      { outcome: "upstream_error", kind: "areas", ms: expect.any(Number) },
      { outcome: "limit_total", kind: "review", ms: expect.any(Number) },
      { outcome: "limit_hour", kind: "review", ms: expect.any(Number) },
      { outcome: "off", kind: null, ms: expect.any(Number) },
    ]);
    const logged = JSON.stringify(lines);
    for (const secret of ["Run a 10k", "Sleep", "Lights out", "Where do I start", ACCOUNT, EMAIL, KEY]) expect(logged).not.toContain(secret);
  });
});
