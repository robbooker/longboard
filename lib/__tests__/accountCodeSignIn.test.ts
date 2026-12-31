import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as status } from "@/app/api/members/join/status/route";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHAT_SESSION_COOKIE } from "@/lib/chatLoginConfig";
import { chatSecretHash, newChatLoginSecret } from "@/lib/chatLoginProof";
import { POST as send } from "@/app/api/members/join/code/route";
import { POST as verify } from "@/app/api/members/join/verify/route";
import LoginForm, { loginDestination } from "@/components/login/LoginForm";

const later: Promise<unknown>[] = [];
let browser: { name: string; value: string }[] = [];
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => browser }) }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: (work: () => Promise<unknown>) => { later.push(work()); } }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: async () => ({ ok: false }) }));
vi.mock("@/lib/chatAdmin", () => ({ requestOriginAllowed: () => true, createChatAdminClient: () => db }));
vi.mock("@/lib/chatSessionCache", () => ({ forgetChatSession: vi.fn() }));
import { forgetChatSession } from "@/lib/chatSessionCache";

const email = "member@example.test";
const token = newChatLoginSecret();
const user = { id: "member", email };
const generateLink = vi.fn(async () => ({ data: { user: { ...user, id: linkId }, properties: { hashed_token: "test-hash" } } }));
const revoke = vi.fn();
const logout = vi.fn();
const messages: string[] = [];
let mode = "";
let verifiedId = "";
let linkId = "";
let supabaseStatus = 200;
type Row = { id: string; code_hash: string; attempts: number; expires_at: string; consumed_at?: string };
const rows: Row[] = [];

const db = {
  auth: { admin: {
    generateLink,
    getUserById: async () => ({ data: { user: { ...user, banned_until: mode === "suspended" ? "2100-01-01" : null } } }),
  } },
  rpc: vi.fn(async (name: string) => {
    if (name === "member_email_entitlements") return { data: ["club-room"] };
    if (name === "claim_open_door_code_slot") return { data: mode === "limiter" ? null : "ok" };
    throw new Error("Unexpected session RPC");
  }),
  from(table: string) {
    let matches = rows.slice();
    let patch: Partial<Row> | undefined;
    const query = {
      select: () => query,
      ilike: () => query,
      in(field: string, ids: string[]) {
        if (table !== "chat_bot_accounts" || field !== "account_id") throw new Error(table);
        const botId = mode === "linked bot" ? "linked" : mode === "bot" ? user.id : "";
        return { data: ids.includes(botId) ? [{ account_id: botId }] : [], error: mode === "failed" };
      },
      maybeSingle() {
        if (table === "profiles") return { data: mode === "unknown" ? null : { ...user, role: mode === "admin" ? "admin" : "user" } };
        if (table === "chat_member_managers") return { data: mode === "manager" ? {} : null };
        if (table === "chat_accounts") return { data: { id: "linked" } };
        if (table === "member_people") return { data: null };
        throw new Error(table);
      },
      eq(field: string, value: string) {
        if (table === "chat_sessions") revoke(field, value, patch);
        if (field === "id") matches = matches.filter(row => row.id === value);
        return query;
      },
      gt(field: string, value: string) {
        if (field === "expires_at") matches = matches.filter(row => row.expires_at > value);
        return query;
      },
      is() { matches = matches.filter(row => !row.consumed_at); return query; },
      order() { matches.reverse(); return query; },
      limit() { matches = matches.slice(0, 1); return query; },
      update(values: Partial<Row>) { patch = values; return query; },
      insert(row: Row) {
        if (table !== "member_login_codes") throw new Error(table);
        rows.push({ ...row, attempts: 0 });
        return {};
      },
      then(resolve: (result: unknown) => void) {
        if (table === "profiles") return resolve({ data: [user] });
        if (table === "chat_sessions") return resolve({ error: mode === "revoke" });
        if (table !== "member_login_codes") throw new Error(table);
        if (patch) for (const row of matches) Object.assign(row, patch);
        resolve({ data: matches.map(row => ({ ...row })) });
      },
    };
    return query;
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mode = "";
  verifiedId = linkId = user.id;
  supabaseStatus = 200;
  browser = [];
  later.length = 0;
  rows.length = messages.length = 0;
  vi.stubEnv("CHAT_CODE_SIGNIN_ACCOUNTS", "on");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fixture.example.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "fixture");
  vi.stubEnv("RESEND_API_KEY", "fixture");
  vi.stubEnv("MEMBERS_FROM_EMAIL", "sender@example.test");
  // Exercise the installed SSR client and its cookie adapter without any network.
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    if (String(url).endsWith("/emails")) {
      messages.push(JSON.parse(String(options.body)).subject.slice(0, 8));
      return Response.json({});
    }
    if (String(url).endsWith("/verify")) {
      expect(JSON.parse(String(options.body))).toMatchObject({ token_hash: "test-hash", type: "magiclink" });
      if (supabaseStatus !== 200) return Response.json({ msg: "no" }, { status: supabaseStatus });
      return Response.json({ access_token: "fixture", refresh_token: "fixture", expires_in: 3600, token_type: "bearer", user: { ...user, id: verifiedId } });
    }
    if (String(url).includes("/logout?scope=local")) {
      logout();
      return Response.json({});
    }
    throw new Error("Unexpected request");
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function post(action: typeof send, accountOnly = false, code = messages.at(-1)) {
  const response = await action(new NextRequest("https://example.test/", {
    method: "POST", headers: { cookie: `${CHAT_SESSION_COOKIE}=${token}` },
    body: JSON.stringify({ email, accountOnly, code }),
  }));
  await Promise.all(later.splice(0));
  return response;
}

it.each([undefined, "off", "yes"])("keeps password refusal with setting %s", async value => {
  vi.stubEnv("CHAT_CODE_SIGNIN_ACCOUNTS", value);
  expect((await post(send)).status).toBe(409);
  expect((await post(send, true)).status).toBe(400);
  expect(rows).toHaveLength(0);
});

it.each([true, false])("issues SSR cookies and revokes chat, accountOnly=%s", async accountOnly => {
  expect((await post(send, accountOnly)).status).toBe(200);
  expect(messages[0]).toMatch(/^\d{8}$/);
  const response = await post(verify, accountOnly);
  expect(response.status).toBe(200);
  expect(response.cookies.get("sb-fixture-auth-token")?.value).toBeTruthy();
  expect(response.cookies.get(CHAT_SESSION_COOKIE)?.maxAge).toBe(0);
  expect(generateLink).toHaveBeenCalledWith({ type: "magiclink", email });
  expect(revoke).toHaveBeenCalledWith("token_hash", chatSecretHash(token), { revoked_at: expect.any(String) });
  expect(forgetChatSession).toHaveBeenCalledWith(chatSecretHash(token));
  expect(await (await post(verify, accountOnly)).json()).toEqual({ error: "code_refused" });
  expect(generateLink).toHaveBeenCalledTimes(1);
});

it.each(["admin", "manager", "bot", "linked bot", "suspended", "failed"])("blocks %s at request and after a role change", async blocked => {
  await post(send);
  mode = blocked;
  const status = blocked === "failed" ? 503 : 409;
  expect((await post(send)).status).toBe(status);
  expect(await (await post(send, true)).json()).toEqual({ accepted: true });
  expect(messages).toHaveLength(1);
  expect((await post(verify)).status).toBe(status);
  expect(generateLink).not.toHaveBeenCalled();
});

it("does not issue a code or create an account for an unknown login", async () => {
  mode = "unknown";
  const response = await post(send, true);
  expect(response.status).toBe(200);
  expect(rows).toHaveLength(0);
  expect(messages).toHaveLength(0);
  mode = "";
  expect(await response.json()).toEqual(await (await post(send, true)).json());
  mode = "unknown";
  expect((await post(verify, true)).status).toBe(403);
  expect(generateLink).not.toHaveBeenCalled();
});

it.each(["mismatch", "revoke"])("discards staged cookies and signs out on %s", async failure => {
  await post(send, true);
  mode = failure;
  if (failure === "mismatch") verifiedId = "other";
  const response = await post(verify, true);
  expect(response.ok).toBe(false);
  expect(response.cookies.getAll()).toEqual([]);
  expect(logout).toHaveBeenCalledOnce();
});

it("enforces five guesses, expiry, email and IP limits", async () => {
  await post(send, true);
  const wrong = messages[0] === "00000000" ? "11111111" : "00000000";
  for (let i = 1; i <= 5; i++) expect(await (await post(verify, true, wrong)).json()).toEqual({ error: "code_refused" });
  expect((await post(verify, true)).status).toBe(400);
  rows[0].expires_at = new Date(0).toISOString();
  expect(await (await post(verify, true)).json()).toEqual({ error: "code_refused" });
  for (let i = 0; i < 5; i++) await post(send, true);
  expect(messages).toHaveLength(5);
  mode = "limiter";
  expect((await post(send, true)).status).toBe(503);
  expect((await post(verify, true)).status).toBe(503);
  expect(generateLink).not.toHaveBeenCalled();
});

it("offers codes only on enabled chat or member forms", () => {
  const form = (allowCode: boolean, chatEntry: boolean) => renderToStaticMarkup(createElement(LoginForm, { allowCode, chatEntry }));
  expect(form(true, true)).toContain("Email me a code instead");
  expect(form(true, true)).toContain("current-password");
  expect(form(false, true)).not.toContain("Email me a code instead");
  expect(form(true, false)).not.toContain("Email me a code instead");
});

it.each(["//example.test", "https://example.test", "/\\example.test", "/login", "/a/..//example.test", "/chat?room=club#top"])("checks next %s", next => {
  vi.stubGlobal("window", { location: { origin: "https://local.test", search: new URLSearchParams({ next }).toString() } });
  expect(loginDestination()).toBe(next.startsWith("/chat") ? next : "/command2");
});

it("an old session in the browser is never used, and its left-over pieces go", async () => {
  const old = JSON.stringify({ access_token: "old", refresh_token: "old", token_type: "bearer", expires_in: 3600, expires_at: 1, user: { id: "someone-else" } });
  browser = [{ name: "sb-fixture-auth-token.0", value: old.slice(0, 60) }, { name: "sb-fixture-auth-token.1", value: old.slice(60) }, { name: "other", value: "stays" }];
  const others = fetch;
  const asked = vi.fn(async (url: string, options: RequestInit) =>
    String(url).includes("/token") ? Response.json({ error_code: "refresh_token_not_found", msg: "no" }, { status: 400 }) : others(url, options));
  vi.stubGlobal("fetch", asked);
  // The browser's session is a real one that has run out: a client that can see it asks for a new one.
  const { createClient } = await import("@/lib/supabase/server");
  await (await createClient()).auth.getSession();
  const refreshes = () => asked.mock.calls.filter(([url]) => String(url).includes("/token")).length;
  expect(refreshes()).toBeGreaterThan(0);
  asked.mockClear();
  await post(send, true);
  const response = await post(verify, true);
  expect(response.status).toBe(200);
  expect(response.cookies.get("sb-fixture-auth-token")?.value).toBeTruthy();
  expect(response.cookies.get("sb-fixture-auth-token.0")).toMatchObject({ value: "", maxAge: 0 });
  expect(response.cookies.get("sb-fixture-auth-token.1")).toMatchObject({ value: "", maxAge: 0 });
  expect(response.cookies.get("other")).toBeUndefined();
  expect(refreshes()).toBe(0);
});

it("refuses a link made for another user before it is used", async () => {
  await post(send, true);
  linkId = "other";
  const response = await post(verify, true);
  expect(response.status).toBe(403);
  expect(response.cookies.getAll()).toEqual([]);
});

it.each([[429, 503], [500, 503], [403, 403]])("Supabase answers %i: the member gets %i", async (from, to) => {
  await post(send, true);
  supabaseStatus = from;
  const response = await post(verify, true);
  expect(response.status).toBe(to);
  expect(response.cookies.getAll()).toEqual([]);
});

it("a wrong code says the same with and without an account", async () => {
  await post(send, true);
  const wrong = messages[0] === "00000000" ? "11111111" : "00000000";
  const known = await (await post(verify, true, wrong)).json();
  mode = "unknown";
  rows.length = 0;
  expect(await (await post(verify, true, wrong)).json()).toEqual(known);
  expect(await (await post(verify, false, wrong)).json()).toEqual(known);
});

it("a code sent while it was on does nothing once it is off", async () => {
  await post(send);
  vi.stubEnv("CHAT_CODE_SIGNIN_ACCOUNTS", "off");
  expect((await post(verify)).status).toBe(409);
  expect((await post(verify, true)).status).toBe(400);
  expect(generateLink).not.toHaveBeenCalled();
});

it("the status lookup answers alike for a member's and an admin's email", async () => {
  const ask = async (door: string) => (await status(new NextRequest(`https://example.test/?email=${email}&door=${door}`))).json();
  for (const door of ["club", "public"]) {
    mode = "";
    const member = await ask(door);
    expect(member.status).toBeTruthy();
    mode = "admin";
    expect(await ask(door)).toEqual(member);
  }
});
