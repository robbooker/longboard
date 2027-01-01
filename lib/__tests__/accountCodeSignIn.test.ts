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

const deferred: (() => Promise<unknown>)[] = [];
const work: string[] = [];
let unified = false;
let directory = true;
let hasAccount = true;
let provider = "";
let entitlement = "";
const proof = vi.hoisted(() => vi.fn());
vi.mock("@/lib/chatShortScoutAuthorization", () => ({ verifyCurrentShortScoutAuthorization: proof }));
const later: Promise<unknown>[] = [];
let browser: { name: string; value: string }[] = [];
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => browser }) }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: (work: () => Promise<unknown>) => { if(unified) deferred.push(work); else later.push(work()); } }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: async () => ({ ok: false }) }));
vi.mock("@/lib/chatAdmin", () => ({ requestOriginAllowed: () => true, createChatAdminClient: () => db }));
vi.mock("@/lib/chatSessionCache", () => ({ forgetChatSession: vi.fn(),forgetChatUser:vi.fn() }));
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
type Row = {
  id: string;
  code_hash: string;
  attempts: number;
  expires_at: string;
  consumed_at?: string;
  choice_hash?: string | null;
  choice_offers?: unknown;
};
const rows: Row[] = [];

const db = {
  auth: {
    admin: {
      generateLink,
      getUserById: async () => ({
        data: {
          user: {
            ...user,
            deleted_at: mode === "deleted" ? "2020-01-01" : null,
            banned_until: mode === "suspended" ? "2100-01-01" : null,
          },
        },
      }),
    },
  },
  rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (unified) {
      work.push(String(args.p_door ?? name));
      if (name === "member_closed_session")
        return {
          data: args.p_session_hash
            ? { status: "ok", member: false }
            : entitlement
              ? { person: "person", account: null, entitlement }
              : { status: "no_access" },
        };
      if (name === "member_open_provider_session")
        return {
          data: args.p_session_hash
            ? { status: "ok", member: true }
            : provider
              ? { account: provider, source: "source", subject: "subject" }
              : { status: "no_access" },
        };
      if (name === "begin_chat_shortscout_sync") return { data: { mode: "refresh", generation: 1 } };
      if (name === "finish_chat_shortscout_sync") return { data: mode !== "superseded" };
    }
    if (name === "member_email_entitlements") return { data: ["club-room"] };
    if (name === "claim_open_door_code_slot") return { data: mode === "limiter" ? null : "ok" };
    throw new Error("Unexpected session RPC");
  }),
  from(table: string) {
    if (unified) work.push(table);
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
      single() {
        return query.maybeSingle();
      },
      maybeSingle(): { data: unknown } {
        if (table === "member_login_codes") {
          if (patch) for (const row of matches) Object.assign(row, patch);
          return { data: matches[0] ?? null };
        }
        if (unified && table === "member_people") return { data: directory ? { id: "person" } : null };
        if (unified && table === "profiles" && !hasAccount) return { data: null };
        if (table === "profiles")
          return { data: mode === "unknown" ? null : { ...user, role: mode === "admin" ? "admin" : "user" } };
        if (table === "chat_member_managers") return { data: mode === "manager" ? {} : null };
        if (table === "chat_accounts") return { data: { id: "linked" } };
        if (table === "member_people") return { data: null };
        throw new Error(table);
      },
      eq(field: string, value: string) {
        if (table === "chat_sessions") revoke(field, value, patch);
        if (field === "choice_hash") matches = matches.filter((row) => row.choice_hash === value);
        if (field === "id") matches = matches.filter((row) => row.id === value);
        return query;
      },
      gt(field: string, value: string) {
        if (field === "expires_at") matches = matches.filter((row) => row.expires_at > value);
        return query;
      },
      is() {
        matches = matches.filter((row) => !row.consumed_at);
        return query;
      },
      order() {
        matches.reverse();
        return query;
      },
      limit() {
        matches = matches.slice(0, 1);
        return query;
      },
      update(values: Partial<Row>) {
        patch = values;
        return query;
      },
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
        resolve({ data: matches.map((row) => ({ ...row })) });
      },
    };
    return query;
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  unified = false;
  directory = true;
  hasAccount = true;
  entitlement = provider = "";
  work.length = deferred.length = 0;
  proof.mockResolvedValue({ state: "allow", level: "monthly" });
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

function one(action: typeof send, extra: Record<string, unknown> = {}) {
  unified = true;
  vi.stubEnv("CHAT_ONE_SIGNIN", "on");
  vi.stubEnv("CHAT_CODE_SIGNIN_ACCOUNTS", "off");
  return action(
    new NextRequest("https://example.test/", {
      method: "POST",
      headers: { cookie: "sb-fixture-auth-token.0=old" },
      body: JSON.stringify({ email, oneSignIn: true, ...extra }),
    }),
  );
}
async function ask() {
  const response = await one(send);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ accepted: true });
  expect(deferred).toHaveLength(1);
  expect(work).toEqual(["join-code"]);
  expect(messages).toHaveLength(0);
  await deferred.shift()!();
  return messages[0];
}

it.each(["known", "unknown", "suspended", "deleted", "admin", "bot", "manager", "linked bot"])(
  "defers all email work and rechecks %s after proof",
  async (kind) => {
    mode = kind;
    directory = kind !== "unknown";
    const code = await ask();
    expect(Boolean(code)).toBe(directory);
    const wrong = code === "00000000" ? "11111111" : "00000000";
    expect(await (await one(verify, { code: wrong })).json()).toEqual({ error: "code_refused" });
    expect(work).toContain("join-verify");
    expect(work).not.toContain("profiles");
    if (!directory) return;
    const response = await one(verify, { code });
    if (kind === "known") {
      expect(response.cookies.get("sb-fixture-auth-token")?.value).toBeTruthy();
      expect(generateLink).toHaveBeenCalledTimes(1);
    } else {
      expect(await response.json()).toEqual({ error: "password_required" });
      expect(generateLink).not.toHaveBeenCalled();
    }
  },
);

it.each(["club-room", "reader", "gainers", "ic", "rockwell", "public-webinar", ""])(
  "uses only closed grants %s",
  async (key) => {
    hasAccount = false;
    entitlement = key;
    const response = await one(verify, { code: await ask() });
    if (!key || key === "public-webinar") {
      expect(response.status).toBe(403);
      expect(response.cookies.getAll()).toEqual([]);
    } else {
      expect(response.cookies.get(CHAT_SESSION_COOKIE)?.value).toBeTruthy();
      expect(response.cookies.get("sb-fixture-auth-token.0")?.maxAge).toBe(0);
      expect(await response.json()).toMatchObject({
        ok: true,
        needsName: true,
        next:
          key === "ic"
            ? "/chat?room=ic-chat"
            : key === "rockwell"
              ? "/chat?room=rockwell"
              : "/chat?room=club",
      });
    }
  },
);

it.each(["allow", "deny", "unavailable", "superseded", "absent"])(
  "requires a current ShortScout allow: %s",
  async (state) => {
    hasAccount = false;
    provider = state === "absent" ? "" : "scout";
    mode = state;
    if (state === "deny" || state === "unavailable") proof.mockResolvedValue({ state, level: null });
    const response = await one(verify, { code: await ask() });
    // An outage is not a refusal.
    const down = state === "unavailable" || state === "superseded";
    expect(response.status).toBe(state === "allow" ? 200 : down ? 503 : 403);
    expect(proof).toHaveBeenCalledTimes(state === "absent" ? 0 : 1);
    expect(Boolean(response.cookies.get(CHAT_SESSION_COOKIE))).toBe(state === "allow");
  },
);

it("takes as long to refuse a code for an unlisted email as for a listed one", async () => {
  await ask();
  for (const listed of [true, false]) {
    directory = listed;
    const started = performance.now();
    expect((await one(verify, { code: "00000000" })).status).toBe(400);
    expect(performance.now() - started).toBeGreaterThan(590);
  }
});

it("rechecks removal after sending", async () => {
  const code = await ask();
  directory = false;
  expect((await one(verify, { code })).status).toBe(403);
  expect(generateLink).not.toHaveBeenCalled();
});

it("keeps the full session when both routes resolve to one profile", async () => {
  provider = "linked";
  const response = await one(verify, { code: await ask() });
  expect(response.cookies.get("sb-fixture-auth-token")?.value).toBeTruthy();
  expect(proof).not.toHaveBeenCalled();
});

it.each(["longboard", "shortscout", "member", "changed", "removed", "expired", "suspended"])(
  "binds a single profile choice: %s",
  async (choice) => {
    provider = "scout";
    const code = await ask();
    const offer = await one(verify, { code });
    expect(offer.cookies.getAll()).toEqual([]);
    const { token, choices } = await offer.json();
    expect(choices).toEqual(["longboard", "shortscout"]);
    expect((await one(verify, { code })).status).toBe(400);
    expect(generateLink).not.toHaveBeenCalled();
    expect((await one(verify, { token: newChatLoginSecret(), choice: "longboard" })).status).toBe(400);
    if (choice === "changed") provider = "replacement";
    if (choice === "removed") directory = false;
    if (choice === "expired") rows[0].expires_at = new Date(0).toISOString();
    if (choice === "suspended") mode = choice;
    const selection = {
      token,
      choice: ["changed", "removed", "expired", "suspended"].includes(choice) ? "shortscout" : choice,
    };
    const response = await one(verify, selection);
    expect(response.ok).toBe(choices.includes(choice));
    expect((await one(verify, { token, choice: "longboard" })).ok).toBe(false);
    expect(generateLink).toHaveBeenCalledTimes(choice === "longboard" ? 1 : 0);
  },
);

it("offers member and ShortScout separately", async () => {
  provider = "scout";
  hasAccount = false;
  entitlement = "ic";
  const { choices, token } = await (await one(verify, { code: await ask() })).json();
  expect(choices).toEqual(["member", "shortscout"]);
  entitlement = "";
  expect((await one(verify, { token, choice: "member" })).status).toBe(403);
});

it("requires an explicit enabled mode and shared limits", async () => {
  for (const action of [send, verify]) {
    const request = () =>
      action(
        new NextRequest("https://example.test/", {
          method: "POST",
          body: JSON.stringify({ oneSignIn: true, email }),
        }),
      );
    vi.stubEnv("CHAT_ONE_SIGNIN", "off");
    expect((await request()).status).toBe(400);
    expect((await one(action, { door: "public" })).status).toBe(400);
    expect((await one(action, { accountOnly: true })).status).toBe(400);
    mode = "limiter";
    expect((await one(action)).status).toBe(503);
  }
  expect(work).toEqual(["join-code", "join-verify"]);
});

it("rechecks live access when the ShortScout profile is selected", async () => {
  provider = "scout";
  const { token } = await (await one(verify, { code: await ask() })).json();
  proof.mockResolvedValue({ state: "deny", level: null });
  const response = await one(verify, { token, choice: "shortscout" });
  expect(response.status).toBe(403);
  expect(response.cookies.getAll()).toEqual([]);
  expect(proof).toHaveBeenCalledTimes(2);
});

it("refuses a second selection even if two arrive together", async () => {
  provider = "scout";
  const { token } = await (await one(verify, { code: await ask() })).json();
  const results = await Promise.all([
    one(verify, { token, choice: "longboard" }),
    one(verify, { token, choice: "shortscout" }),
  ]);
  expect(results.filter((r) => r.ok)).toHaveLength(1);
});
