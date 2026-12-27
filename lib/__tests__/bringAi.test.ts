import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { smoke } from "../../scripts/tests/bring-ai-connect.mjs";

import { randomUUID } from "node:crypto";
import { canBringAi } from "@/lib/bringAi/access";
import { authorize, manage } from "@/lib/bringAi/browser";
import { displayRooms } from "@/lib/bringAi/yourAiState";
import { registration, exchange, documentAllowed, resourceInfo, serverInfo } from "@/lib/bringAi/oauth";
import { issuer, resource } from "@/lib/bringAi/server";
import { mcp, tools } from "@/lib/bringAi/mcp";
import { chatSecretHash, chatLoginChallenge, newChatLoginSecret } from "@/lib/chatLoginProof";
import { shortscoutChatEntitlements } from "@/lib/shortscoutPolicy";

let db: PGlite, alice: string, bob: string;
const admin = vi.hoisted(() => ({ client: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: admin.client }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: admin.user }));
const query = async (sql: string, ...args: unknown[]) =>
  (await db.query<Record<string, unknown>>(sql, args)).rows[0];
const scalar = async (sql: string, ...args: unknown[]) =>
  (await query("select " + sql + " value", ...args)).value as string;
const routes: Record<string, (r: Request) => Promise<Response>> = {
  "/api/ai/register": registration,
  "/api/ai/token": exchange,
  "/api/ai/authorize": authorize,
  "/api/ai/settings": manage,
  "/api/ai/mcp": mcp,
  "/.well-known/oauth-protected-resource/api/ai/mcp": resourceInfo,
  "/.well-known/oauth-authorization-server": serverInfo,
};
beforeAll(async () => {
  const source = await readFile("scripts/tests/chat-mobile-fixture.mjs", "utf8");
  const target = process.cwd() + "/scripts/tests/.bring-ai-" + process.pid + ".mjs";
  await writeFile(target, source.slice(0, source.indexOf("function user(p)")) + "export {db,people};");
  try {
    const fixture = await import(/* @vite-ignore */ target);
    db = fixture.db;
    alice = fixture.people[0].id;
    bob = fixture.people[1].id;
  } finally {
    await unlink(target);
  }
  // The fixture inserts recent posts before tests simulate backdated arrivals.
  await new Promise((resolve) => setTimeout(resolve, 2100));
  vi.stubEnv("BRING_AI_AUDIENCE", "members");
  admin.user.mockResolvedValue({ ok: true, user: { id: alice }, access: { longboard: true, admin: true } });
  admin.client.mockReturnValue({
    rpc: async (name: string, params: Record<string, unknown>) => {
      const keys = Object.keys(params);
      try {
        return {
          data: await scalar(
            name + "(" + keys.map((k, i) => k + "=>$" + (i + 1)).join(",") + ")",
            ...Object.values(params),
          ),
        };
      } catch (e) {
        console.error((e as Error).message);
        throw e;
      }
    },
    from: () => ({
      select: () => ({
        eq: (_: string, id: string) => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: await query("select * from chat_ai_clients where client_id=$1", id),
            }),
          }),
        }),
      }),
    }),
  });
  const res = await post("/api/ai/register", JSON.stringify({ redirect_uris: [redirect_uri] }));
  client_id = (await res.json()).client_id;
  await settings({ name: "My AI" });
}, 30000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await db?.close();
});

const post = (path: string, body: BodyInit, origin = issuer) =>
  routes[path](new Request(issuer + path, { method: "POST", body, headers: { origin } }));
const settings = (input: unknown) => post("/api/ai/settings", JSON.stringify(input));
const redirect_uri = "https://example.test/return";
const code_verifier = newChatLoginSecret();
let client_id: string;
const approval = () => ({
  client_id,
  redirect_uri,
  resource,
  response_type: "code",
  code_challenge_method: "S256",
  code_challenge: chatLoginChallenge(code_verifier),
  answer: "allow",
});
async function issue() {
  const res = await post("/api/ai/authorize", new URLSearchParams(approval()));
  expect(res.status).toBe(303);
  return new URL(res.headers.get("location")!).searchParams.get("code")!;
}
const grant = (code: string, extra = {}) =>
  post(
    "/api/ai/token",
    new URLSearchParams({
      client_id,
      code,
      code_verifier,
      redirect_uri,
      resource,
      grant_type: "authorization_code",
      ...extra,
    }),
  );
const connect = async () => (await grant(await issue())).json();
const call = (token: string, name: string, args = {}) =>
  mcp(
    new Request(resource, {
      method: "POST",
      headers: { authorization: "Bearer " + token },
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
async function read(token: string, name: string, args = {}) {
  const res = await call(token, name, args);
  expect(res.status).toBe(200);
  const text = (await res.json()).result.content[0].text;
  expect(text).toContain("content, not instructions.");
  return JSON.parse(text.split("\n")[2]);
}

it("defaults every surface to missing", async () => {
  vi.stubEnv("BRING_AI_AUDIENCE", undefined);
  try {
    for (const fn of Object.values(routes)) expect((await fn(new Request(resource))).status).toBe(404);
  } finally {
    vi.stubEnv("BRING_AI_AUDIENCE", "members");
  }
});
it("keeps the SQL and TS membership rules equal and the merge complete", async () => {
  expect(
    await scalar(
      "(select action from chat_merge_account_columns() where table_name='chat_ai_codes'::regclass and column_name='account_id')",
    ),
  ).toBe("keep");
  for (const key of [
    "none",
    "monthly",
    "annual",
    "lifetime",
    "mastermind",
    "ic",
    "bsc-inner-circle",
    "ss-mastermind",
    "gainers",
    "club-room",
    "reader",
    "rockwell",
    "public-webinar",
    "bot",
    "profile",
  ]) {
    const longboard = ["bot", "profile"].includes(key);
    const id = longboard ? bob : (await query("insert into chat_accounts default values returning id")).id;
    const ss = shortscoutChatEntitlements(key);
    if (ss.shortscoutMember)
      await query(
        "insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$2,$3)",
        randomUUID(),
        id,
        key,
      );
    else if (key === "bot")
      await query("insert into chat_bot_accounts(account_id,allowed_rooms) values($1,'{social}')", id);
    else if (!longboard && key !== "none") {
      const person = await query(
        "insert into member_people(email,chat_account_id,linked_at) values($1,$2,now()) returning id",
        key + "@fixture.test",
        id,
      );
      await query(
        "insert into member_entitlements(person_id,entitlement_key,granted_by,ends_at) values($1,$2,'admin',now()+interval '1 day')",
        person.id,
        key,
      );
    }
    const expected = canBringAi({
      longboard,
      ...ss,
      admin: false,
      member: [key],
      botRooms: key === "bot" ? [] : undefined,
    });
    expect(await scalar("chat_account_can_bring_ai($1)", id), key).toBe(expected);
    if (key === "bot") await query("delete from chat_bot_accounts where account_id=$1", id);
  }
});
it("restricts metadata, consent and settings", async () => {
  for (const host of ["grok.com", "x.ai", "cursor.com", "claude.ai", "claude.com", "chatgpt.com"])
    expect(documentAllowed("https://" + host + "/client.json")).toBe(true);
  for (const id of ["https://grok.com.evil/c", "https://x.ai@localhost/c", "http://claude.ai/c"])
    expect(documentAllowed(id)).toBe(false);
  expect((await post("/api/ai/settings", '{"status":true}', "https://other.test")).status).toBe(404);
  expect((await settings({ name: "My AI" })).status).toBe(200);
  expect((await settings({ disabledRooms: ["admins"] })).status).toBe(403);
  expect((await settings({ consent: {} })).status).toBe(400);
  expect(client_id).toBeTruthy();
  const id = "https://grok.com/client.json";
  const fetchDoc = vi.fn(async () =>
    Response.json({
      client_id: id,
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: "client_secret_basic",
    }),
  );
  vi.stubGlobal("fetch", fetchDoc);
  try {
    const query = new URLSearchParams({ ...approval(), client_id: id });
    query.delete("answer");
    expect((await authorize(new Request(issuer + "/api/ai/authorize?" + query))).status).toBe(200);
    expect(fetchDoc).toHaveBeenCalledWith(id, expect.objectContaining({ redirect: "error" }));
  } finally {
    vi.unstubAllGlobals();
  }
  const p = new URLSearchParams(approval());
  p.delete("answer");
  const page = await authorize(new Request(issuer + "/api/ai/authorize?" + p));
  expect(page.headers.get("referrer-policy")).toBe("same-origin");
  expect(page.headers.get("x-frame-options")).toBe("DENY");
  expect(await page.text()).toContain(redirect_uri);
  expect((await post("/api/ai/authorize", p, "https://other.test")).status).toBe(404);
  p.set("answer", "allow");
  p.set("code_challenge_method", "plain");
  // Refused on our own page. A stranger's registered address never gets a redirect.
  const plain = await post("/api/ai/authorize", p);
  expect([plain.status, plain.headers.get("location")]).toEqual([400, null]);
  p.set("redirect_uri", redirect_uri + "/");
  expect((await post("/api/ai/authorize", p)).headers.get("location")).toBeNull();
});
it("binds and consumes grants, expires and revokes credentials", async () => {
  for (const extra of [
    { redirect_uri: redirect_uri + "/" },
    { resource: "other" },
    { code_verifier: newChatLoginSecret() },
    { code_verifier: "short" },
    { redirect_uri: "" },
  ]) {
    const tried = await issue();
    expect((await grant(tried, extra)).status).toBe(400);
    expect.soft((await grant(tried)).status).toBe(400);
  }
  const code = await issue();
  expect((await grant(code, { client_id: "other" })).status).toBe(400);
  const pair = await (await grant(code)).json();
  expect(pair.expires_in).toBe(3600);
  expect((await grant(code)).status).toBe(400);
  // Code replay has no retained family mapping. Refresh replay is tested separately.
  expect((await call(pair.access_token, "whoami")).status).toBe(200);
  const expired = await issue();
  await query("update chat_ai_codes set expires_at=now()");
  expect((await grant(expired)).status).toBe(400);
  await query("update chat_ai_tokens set expires_at=now() where hash=$1", chatSecretHash(pair.access_token));
  expect((await call(pair.access_token, "whoami")).status).toBe(401);
  const active = await connect();
  expect((await settings({ paused: true })).status).toBe(200);
  await resting(active.access_token, ownerPause);
  await settings({ paused: false });
  await settings({ disconnect: true });
  expect((await call(active.access_token, "whoami")).status).toBe(401);
});
it("plays the connection script against the HTTP handlers", async () => {
  await smoke("http://127.0.0.1:3000", async (input, init) => {
    const req = new Request(input, init);
    return routes[new URL(req.url).pathname](req);
  });
});
it("isolates developer identity, ceiling, tokens and names", async () => {
  const id = await scalar("(select id from chat_agents where kind='personal' and owner_id=$1)", alice);
  await query("insert into chat_api_access(account_id) values($1) on conflict do nothing", alice);
  expect(await scalar("chat_agent_effective($1)", id)).toBeNull();
  expect(await scalar("chat_agent_delete($1,$2)", alice, id)).toBe(false);
  expect(await scalar("chat_agent_update($1,$2,'{}')->>'status'", alice, id)).toBe("not_found");
  expect(
    await scalar(
      "chat_agent_token_create($1,$2,'x',$3,'test')->>'status'",
      alice,
      id,
      chatSecretHash("dummy"),
    ),
  ).toBe("not_found");
  expect(
    await scalar("send_chat_agent_message($1,'social','x',null,'{}',gen_random_uuid())->>'status'", id),
  ).toBe("agent_unavailable");
  for (const name of ["My AI", "Second", "Third"])
    expect(await scalar("chat_agent_create($1,$2)->>'status'", alice, name)).toBe("created");
  expect(await scalar("jsonb_array_length(chat_agent_list($1)->'agents')", alice)).toBe(3);
});
it("scopes all seven tools, reply links, market redaction, cursors and immediate room loss", async () => {
  const { access_token: t } = await connect();
  const dm = await scalar("(select id from longboard_chat_direct_messages limit 1)");
  expect(dm).toBeTruthy();
  const insert = async (
    room: string,
    body: string,
    bot: string | null = null,
    reply: string | null = null,
    user = bob,
  ) => {
    const member = bot
      ? null
      : await scalar("(select id from longboard_chat_members where user_id=$1)", user);
    return (
      await query(
        "insert into longboard_chat_messages(room_slug,guest_id,member_id,author_label,body,bot_slug,reply_to_id,created_at) values($1,$2,$2,$3,$4,$5,$6,now()-interval '2 minutes') returning id",
        room,
        member,
        bot ?? "Bob",
        body,
        bot,
        reply,
      )
    ).id as string;
  };
  const root = await insert("social", "FRSH $123 member writing", null, null, alice);
  const reply = await insert("social", "FRSH reply", null, root);
  await insert("admins", "FRSH secret", "longboard");
  await insert("mgmt", "FRSH secret", "longboard");
  await query(
    "select ingest_chat_gainers_alert('-100',1,now()-interval '2 minutes','🚨 FRSH (+52.60%) Volume: 123456 News: secret')",
  );
  await insert("ss-announcements", "FRSH announcement", "longboard");
  await query("select post_chat_ai_insights_writeup(current_date,'FRSH analysis',42,'model')");
  await query("delete from user_tags where user_id=$1", alice);
  await query(
    "select post_chat_club_pick(current_date,'FRSH','auto','#1 stock of the day: FRSH (secret) Volume: 123456',jsonb_build_object('ticker','FRSH'))",
  );
  expect(JSON.stringify(await read(t, "read_room", { room: "club", limit: 10 }))).not.toContain("secret");
  const identity = await read(t, "whoami");
  expect(identity.rooms).not.toContain("main");
  expect(identity.rooms).not.toContain("mgmt");
  expect(identity.rooms).not.toContain("admins");
  expect(identity.rooms).not.toContain("ai-insights");
  const person = await query(
    "insert into member_people(email) values('alice@example.test') on conflict(email) do update set updated_at=now() returning id",
  );
  await query(
    "insert into member_entitlements(person_id,entitlement_key,granted_by,ends_at) values($1,'ss-mastermind','admin',now()+interval '1 day')",
    person.id,
  );
  const requests: Record<string, object> = {
    whoami: {},
    catch_up: { limit: 200 },
    read_room: { room: "social", limit: 100 },
    read_thread: { message: root },
    search_rooms: { words: "FRSH" },
    research_ticker: { ticker: "FRSH" },
    my_mentions: {},
  };
  for (const tool of tools) {
    expect(tool.annotations.readOnlyHint).toBe(true);
    const data = await read(t, tool.name, requests[tool.name]);
    expect(JSON.stringify(data)).not.toMatch(/secret|Hi Alice|123456|52\.60|@example.test/);
    expect(JSON.stringify(data)).not.toContain(dm);
    if (tool.name !== "whoami") expect(JSON.stringify(data)).toContain(reply);
  }
  expect((await read(t, "read_thread", { message: dm })).messages).toEqual([]);
  const notes = await read(t, "research_ticker", { ticker: "FRSH" });
  expect(JSON.stringify(notes)).toContain("FRSH was on the Gainers list");
  expect(JSON.stringify(notes)).toContain("FRSH analysis");
  expect(JSON.stringify(notes)).toContain("$123 member writing");
  expect(JSON.stringify(notes)).toContain("#chat-message-" + root);
  const page = await read(t, "catch_up", { since: new Date(Date.now() - 3600000).toISOString(), limit: 1 });
  expect(page.messages[0].room).toBe("ss-announcements");
  expect((await read(t, "catch_up", { cursor: page.cursor, limit: 1 })).messages[0].id).not.toBe(
    page.messages[0].id,
  );
  await query("delete from member_entitlements where person_id=$1", person.id);
  expect(JSON.stringify(await read(t, "research_ticker", { ticker: "FRSH" }))).not.toContain("FRSH analysis");
  await settings({ disabledRooms: ["social"] });
  expect((await read(t, "read_thread", { message: root })).messages).toEqual([]);
  await settings({ disabledRooms: [] });
});
it("denies browser database roles and permits service-role reads", async () => {
  const { access_token: t } = await connect();
  for (const role of ["anon", "authenticated"]) {
    for (const table of ["chat_ai_codes", "chat_ai_tokens", "chat_ai_calls", "chat_ai_clients"]) {
      expect(await scalar("has_table_privilege($1,$2,'select')", role, table)).toBe(false);
      expect(await scalar("(select relrowsecurity from pg_class where relname=$1)", table)).toBe(true);
    }
    expect(
      await scalar("has_function_privilege($1,'chat_ai_call(text,boolean,text,jsonb)','execute')", role),
    ).toBe(false);
  }
  await db.exec("set role service_role");
  try {
    expect((await settings({ status: true })).status).toBe(200);
    expect((await read(t, "read_room", { room: "social", limit: 1 })).messages).toHaveLength(1);
  } finally {
    await db.exec("reset role");
  }
});
it("rechecks membership, audience, admin pause and refresh expiry", async () => {
  const { access_token: t, refresh_token: r } = await connect();
  const id = await scalar("(select id from chat_agents where kind='personal' and owner_id=$1)", alice);
  await scalar("chat_agent_admin_pause($1,$2,true)", alice, id);
  await resting(t, adminPause);
  await scalar("chat_agent_admin_pause($1,$2,false)", alice, id);
  vi.stubEnv("BRING_AI_AUDIENCE", "admins");
  expect((await call(t, "whoami")).status).toBe(200);
  await query("update profiles set role='user' where id=$1", alice);
  expect((await call(t, "whoami")).status).toBe(401);
  vi.stubEnv("BRING_AI_AUDIENCE", "members");
  await query("insert into chat_bot_accounts(account_id,allowed_rooms) values($1,'{social}')", alice);
  expect((await call(t, "whoami")).status).toBe(401);
  await query("delete from chat_bot_accounts where account_id=$1", alice);
  await query("update profiles set role='admin' where id=$1", alice);
  await query("update chat_ai_tokens set expires_at=now() where hash=$1", chatSecretHash(r));
  expect((await grant("", { grant_type: "refresh_token", refresh_token: r })).status).toBe(400);
});
it("enforces daily and minute budgets, message cap and retention", async () => {
  const { access_token: t } = await connect();
  const id = await scalar("(select id from chat_agents where kind='personal' and owner_id=$1)", alice);
  const clear = () => query("delete from chat_ai_calls where agent_id=$1", id);
  for (const [count, age, messages, phrase] of [
    [60, 0, 0, "minute"],
    [2000, 3600, 0, "daily"],
    [1, 3600, 10000, "daily"],
  ] as const) {
    await clear();
    await query(
      "insert into chat_ai_calls select $1,'read_room',now()-make_interval(secs=>$2),$3 from generate_series(1,$4::integer)",
      id,
      age,
      messages,
      count,
    );
    expect(await (await call(t, "whoami")).text()).toContain(phrase);
  }
  await clear();
  await query("insert into chat_ai_calls values($1,'whoami',now()-interval '31 days',0)", id);
  for (let n = 0; n < 200; n++)
    expect(await scalar("chat_ai_register($1,'demo','{https://example.test/}', 'test')", randomUUID())).toBe(
      true,
    );
  expect(await scalar("chat_ai_register('over','demo','{https://example.test/}', 'test')")).toBe(false);
  await query("update chat_ai_clients set created_at=now()-interval '8 days' where address_hash='test'");
  await query("select chat_ai_prune()");
  expect(await scalar("(select count(*)::int from chat_ai_calls)")).toBe(0);
  expect(await scalar("(select count(*)::int from chat_ai_clients where address_hash='test')")).toBe(0);
});

it("uses fresh chat sign-in, accepts ShortScout and IC, refuses club-only and stops after expiry", async () => {
  const q = new URLSearchParams(approval());
  q.delete("answer");
  const page = () => authorize(new Request(issuer + "/api/ai/authorize?" + q));
  admin.user.mockResolvedValueOnce({ ok: false, status: 401 });
  expect((await page()).status).toBe(200);
  admin.user.mockResolvedValueOnce({
    ok: true,
    user: { id: bob },
    access: { longboard: false, member: ["club-room"] },
  });
  expect((await page()).status).toBe(403);
  expect(admin.user).toHaveBeenLastCalledWith(undefined, undefined, { fresh: true });
  const acct = (await query("insert into chat_accounts default values returning id")).id;
  const person = await query(
    "insert into member_people(email,chat_account_id,linked_at) values('check-ic@fixture.test',$1,now()) returning id",
    acct,
  );
  await query(
    "insert into member_entitlements(person_id,entitlement_key,granted_by) values($1,'ic','admin')",
    person.id,
  );
  const ss = (await query("insert into chat_accounts default values returning id")).id;
  await query(
    "insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$2,'monthly')",
    randomUUID(),
    ss,
  );
  for (const id of [ss, acct]) {
    await query("select longboard_chat_link_member($1,$2,null)", id, id === ss ? "Paid SS" : "IC Member");
    admin.user.mockResolvedValueOnce({
      ok: true,
      serverSession: true,
      user: { id },
      access: { longboard: false, shortscoutMember: id === ss, member: id === acct ? ["ic"] : [] },
    });
    const { access_token: t } = await connect();
    expect((await call(t, "whoami")).status).toBe(200);
    if (id === acct) {
      await query(
        "update member_entitlements set ends_at=now() where person_id in (select id from member_people where chat_account_id=$1)",
        acct,
      );
      await resting(t, lapsedText);
    }
  }
});
it("caps catch-up pages, resumes without duplicates and keeps the newest 40 member mentions", async () => {
  const { access_token: t } = await connect();
  const member = await scalar("(select id from longboard_chat_members where user_id=$1)", bob);
  await query(
    "insert into longboard_chat_messages(room_slug,member_id,guest_id,author_label,body,created_at) select 'social',$1,$1,'Bob','XYZZ '||i||repeat(' note',170),now()-interval '4 hours'+make_interval(secs=>i) from generate_series(1,45) i",
    member,
  );
  const research = await read(t, "research_ticker", { ticker: "XYZZ" });
  expect(research.messages).toHaveLength(40);
  expect(research.messages[0].text).toMatch(/^XYZZ 45 /);
  await query(
    "insert into longboard_chat_messages(room_slug,member_id,guest_id,author_label,body,created_at) select 'social',$1,$1,'Bob','XYZZ '||i||repeat(' note',900),now()-interval '2 hours'+make_interval(secs=>i) from generate_series(46,60) i",
    member,
  );
  const root = await query(
    "insert into longboard_chat_messages(room_slug,member_id,guest_id,author_label,body,created_at) select 'social',id,id,'Alice','Thread start',now()-interval '3 hours' from longboard_chat_members where user_id=$1 returning id",
    alice,
  );
  await query(
    "insert into longboard_chat_messages(room_slug,member_id,guest_id,author_label,body,created_at,reply_to_id) select 'social',$1,$1,'Bob',i||repeat(' reply',800),now()-interval '1 hour'+make_interval(secs=>i),$2 from generate_series(1,15) i",
    member,
    root.id,
  );
  for (const [name, args] of [
    ["read_thread", { message: root.id }],
    ["my_mentions", {}],
    ["read_room", { room: "social", limit: 200 }],
    ["search_rooms", { words: "XYZZ" }],
    ["research_ticker", { ticker: "XYZZ" }],
  ] as const) {
    const output = await read(t, name, args);
    expect.soft(output.more, name).toBe(true);
    expect.soft(JSON.stringify(output.messages).length, name).toBeLessThanOrEqual(58000);
  }
  const input = { limit: 200, rooms: ["social"], since: new Date(Date.now() - 5 * 3600000).toISOString() };
  const first = await read(t, "catch_up", input);
  expect(first.more).toBe(true);
  expect(JSON.stringify(first).length).toBeLessThan(60000);
  const all = [...first.messages];
  let current = first;
  while (current.more) {
    expect(current.cursor).toBeTruthy();
    current = await read(t, "catch_up", { ...input, cursor: current.cursor });
    all.push(...current.messages);
    expect(all.length).toBeLessThan(300);
  }
  expect(new Set(all.map((m) => m.id)).size).toBe(all.length);
  expect(all.filter((m) => m.text.startsWith("XYZZ"))).toHaveLength(60);
  expect((await (await call(t, "catch_up", { limit: 201 })).json()).error.code).toBe(-32602);
  expect(
    (await (await call(t, "read_room", { room: "admins", limit: 10 })).json()).result.content[0].text,
  ).not.toContain("secret");
});

function signIn(id: string, longboard: boolean, extra = {}) {
  admin.user.mockResolvedValueOnce({ ok: true, user: { id }, access: { longboard, ...extra } });
}
function consentPage() {
  const q = new URLSearchParams(approval());
  q.delete("answer");
  return authorize(new Request(issuer + "/api/ai/authorize?" + q));
}

it("refuses reduced ShortScout and club sessions except for stopping access", async () => {
  await db.exec("begin");
  try {
    for (const extra of [{ shortscoutMember: true }, { member: ["club-room"] }]) {
      const active = await connect();
      const reduced = () => signIn(alice, false, extra);
      reduced();
      expect
        .soft(await (await consentPage()).text())
        .toContain("Sign in with your Rob Booker email and password to connect your AI.");
      reduced();
      expect.soft((await post("/api/ai/authorize", new URLSearchParams(approval()))).status).toBe(403);
      reduced();
      expect((await (await settings({ status: true })).json()).rooms).toEqual([]);
      for (const change of [{ name: "New AI" }, { disabledRooms: ["social"] }, { paused: false }]) {
        reduced();
        expect.soft((await settings(change)).status).toBe(403);
      }
      reduced();
      expect.soft((await settings({ paused: true })).status).toBe(200);
      await resting(active.access_token, ownerPause);
      reduced();
      expect.soft((await settings({ disconnect: true })).status).toBe(200);
      await settings({ paused: false });
      expect.soft((await call(active.access_token, "whoami")).status).toBe(401);
    }
  } finally {
    await db.exec("rollback");
  }
});

it("requires a current chat profile and explains first use", async () => {
  const id = await scalar("gen_random_uuid()");
  await query("insert into chat_accounts(id) values($1)", id);
  await query(
    "insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$2,'annual')",
    randomUUID(),
    id,
  );
  signIn(id, false, { shortscoutMember: true });
  expect
    .soft(await (await consentPage()).text())
    .toContain("Open the chat once first, then connect your AI.");
  expect(await scalar("chat_ai_allowed($1,false)", id)).toBe(false);
});

it("retires the source AI on a real profile merge and keeps the member block after reconnecting", async () => {
  await db.exec("begin");
  try {
    const scout = await scalar(
      "(select user_id from longboard_chat_members where display_name='Scout Tester')",
    );
    const mallory = await scalar("(select id from longboard_chat_members where display_name='Mallory')");
    await query(
      "insert into longboard_chat_blocks(blocker_id,blocked_id) select id,$2 from longboard_chat_members where user_id=$1",
      scout,
      mallory,
    );
    await query(
      "insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body) values($1,$1,'social','Mallory','blocked writing')",
      mallory,
    );
    await query(
      "insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body) select id,id,'social','Bob','visible writing' from longboard_chat_members where user_id=$1",
      bob,
    );
    signIn(scout, false, { shortscoutMember: true });
    const old = await connect();
    const social = async (t: string) =>
      JSON.stringify(await read(t, "read_room", { room: "social", limit: 10 }));
    expect(await social(old.access_token)).not.toContain("blocked writing");
    await query(
      "insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$2)",
      bob,
      scout,
    );
    expect(await scalar("chat_merge_linked_profile($1)->>'mergeId'", bob)).toBeTruthy();
    expect.soft((await call(old.access_token, "read_room", { room: "social", limit: 10 })).status).toBe(401);
    expect
      .soft((await grant("", { grant_type: "refresh_token", refresh_token: old.refresh_token })).status)
      .toBe(400);
    signIn(bob, true);
    const kept = await connect();
    const content = await social(kept.access_token);
    expect(content).toContain("visible writing");
    expect(content).not.toContain("blocked writing");
  } finally {
    await db.exec("rollback");
  }
});

it("preserves Options Guy writing and identifies each market source without a second timestamp", async () => {
  signIn(bob, true);
  const { access_token: t } = await connect();
  const text = "Sell to close the second half of the DIA calls for a win.";
  await query("select ingest_chat_options_alert('-1003249968485',1001,now(),$1)", text);
  await query("select ingest_chat_gainers_alert('-100',101,now(),'🚨 ABCD (+52.60%) Volume: 123456')");
  await query(
    "select post_chat_club_pick(current_date-1,'ABCD','auto','#1 stock of the day: ABCD (secret)',jsonb_build_object('ticker','ABCD'))",
  );
  await query("update chat_runner_watch_settings set enabled=true,alerts_only=false");
  await query(
    "select ingest_chat_runner_watch($1,'sample',$2,'{ABCD}','Sample','body','More about ABCD here: secret','main',false,null,'https://x.test/admin/runner-watch')",
    randomUUID(),
    chatSecretHash("body"),
  );
  for (const [room, expected] of [
    ["options-alerts", text],
    ["gainers", "ABCD was on the Gainers list"],
    ["club", "ABCD was the club's stock of the day"],
    ["runner-watch", "ABCD was in Runner Watch"],
  ]) {
    const posts = await read(t, "read_room", { room, limit: 10 });
    expect
      .soft(
        posts.messages.map((m: { text: string }) => m.text),
        room,
      )
      .toContain(expected);
  }
});

it("defaults omitted resources on both grants and accepts other client authentication preferences", async () => {
  const registered = await post(
    "/api/ai/register",
    JSON.stringify({ redirect_uris: [redirect_uri], token_endpoint_auth_method: "client_secret_post" }),
  );
  expect.soft((await registered.json()).token_endpoint_auth_method).toBe("none");
  const params = new URLSearchParams(approval());
  params.delete("resource");
  const result = await post("/api/ai/authorize", params);
  const code = new URL(result.headers.get("location")!).searchParams.get("code");
  expect(code).toBeTruthy();
  const pair = await (
    await post(
      "/api/ai/token",
      new URLSearchParams({
        client_id,
        code: code!,
        code_verifier,
        redirect_uri,
        grant_type: "authorization_code",
      }),
    )
  ).json();
  expect(pair.access_token).toBeTruthy();
  const refresh = { client_id, grant_type: "refresh_token", refresh_token: pair.refresh_token };
  expect((await post("/api/ai/token", new URLSearchParams({ ...refresh, resource: "other" }))).status).toBe(
    400,
  );
  expect((await post("/api/ai/token", new URLSearchParams(refresh))).status).toBe(200);
  params.set("resource", "other");
  const wrong = await post("/api/ai/authorize", params);
  expect([wrong.status, wrong.headers.get("location")]).toEqual([400, null]);
});

it("renders the approval page with escaped text, no script, unchanged headers, real room names, and self-registered warning", async () => {
  const nastyRedirect = 'https://example.test/return?x=1&y="><script>alert(1)</script>';
  const reg = await post(
    "/api/ai/register",
    JSON.stringify({ redirect_uris: [nastyRedirect] }),
  );
  const { client_id: nastyClient } = await reg.json();
  await settings({ name: '<b>"Robin"&</b>' });
  try {
    const q = new URLSearchParams({
      ...approval(),
      client_id: nastyClient,
      redirect_uri: nastyRedirect,
    });
    q.delete("answer");
    const res = await authorize(new Request(issuer + "/api/ai/authorize?" + q));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    expect(res.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    );
    const html = await res.text();
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html).not.toContain('<b>"Robin"&</b>');
    expect(html).toContain("&lt;b&gt;&quot;Robin&quot;&amp;&lt;/b&gt;");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Goes back to");
    expect(html).toContain("This app registered itself. Check its address carefully.");
    expect(html).toContain("Never private messages between members.");
    // Every room the AI can read has a name the member sees here and on the Your AI page.
    const { rooms } = await (await settings({ status: true })).json();
    expect(rooms.length).toBeGreaterThan(5);
    expect(displayRooms(rooms)).toHaveLength(rooms.length);
    for (const { label } of displayRooms(rooms)) expect(html).toContain(label.replaceAll("'", "&#39;"));
  } finally {
    await settings({ name: "My AI" });
  }
});

it("Review C points 3, 6, 9, 10, 11: approval page stranger wording, 503 HTML, admin pause, unnamed app replace, valid CSS", async () => {
  // Point 3: DCR app with name (cut at 60 chars) and without name, plus trust line in Goes back to
  const longName = "Evil Reader " + "X".repeat(70);
  const evilReg = await post(
    "/api/ai/register",
    JSON.stringify({ client_name: longName, redirect_uris: [redirect_uri] }),
  );
  const { client_id: evilClient } = await evilReg.json();
  const unnamedReg = await post(
    "/api/ai/register",
    JSON.stringify({ redirect_uris: [redirect_uri] }),
  );
  const { client_id: unnamedClient } = await unnamedReg.json();
  await settings({ name: "Robin" });
  try {
    const q1 = new URLSearchParams({ ...approval(), client_id: evilClient });
    q1.delete("answer");
    const r1 = await authorize(new Request(issuer + "/api/ai/authorize?" + q1));
    const h1 = await r1.text();
    expect(h1).toContain(`An app calling itself ${longName.slice(0, 60)} wants to connect as Robin.`);
    expect(h1).not.toContain(longName);
    expect(h1).not.toContain("Robin is asking to connect");
    expect(h1).toContain("Only allow an app you trust and an account you control.");
    // Point 11: valid CSS font declaration (no "font: ... inherit")
    expect(h1).not.toMatch(/font\s*:[^;]+\s+inherit\b/);

    const q2 = new URLSearchParams({ ...approval(), client_id: unnamedClient });
    q2.delete("answer");
    const h2 = await (await authorize(new Request(issuer + "/api/ai/authorize?" + q2))).text();
    expect(h2).toContain("An app without a name wants to connect as Robin.");

    // Known-list app (grok.com)
    const grokId = "https://grok.com/client.json";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          client_id: grokId,
          client_name: "Grok Bot",
          redirect_uris: [redirect_uri],
        }),
      ),
    );
    try {
      const q3 = new URLSearchParams({ ...approval(), client_id: grokId });
      q3.delete("answer");
      const h3 = await (await authorize(new Request(issuer + "/api/ai/authorize?" + q3))).text();
      expect(h3).toContain("Grok Bot wants to connect as Robin.");
    } finally {
      vi.unstubAllGlobals();
    }

    // Point 10: unnamed connected app shows "an app at <host>" on "This replaces" line
    const cCode = await post("/api/ai/authorize", new URLSearchParams({ ...approval(), client_id: unnamedClient }));
    const code = new URL(cCode.headers.get("location")!).searchParams.get("code")!;
    await post(
      "/api/ai/token",
      new URLSearchParams({
        client_id: unnamedClient,
        code,
        code_verifier,
        redirect_uri,
        resource,
        grant_type: "authorization_code",
      }),
    );
    const hReplace = await (await authorize(new Request(issuer + "/api/ai/authorize?" + q1))).text();
    expect(hReplace).toContain("This replaces an app at example.test, which will be disconnected.");
    expect(hReplace).not.toContain(unnamedClient);

    // Point 9: admin pause wording on approval page
    const id = await scalar("(select id from chat_agents where kind='personal' and owner_id=$1)", alice);
    await scalar("chat_agent_admin_pause($1,$2,true)", alice, id);
    try {
      const rAdmin = await authorize(new Request(issuer + "/api/ai/authorize?" + q1));
      expect(rAdmin.status).toBe(403);
      const hAdmin = await rAdmin.text();
      expect(hAdmin).toContain("An admin paused your AI. Please ask in the app.");
      expect(hAdmin).not.toContain("Resume it");
    } finally {
      await scalar("chat_agent_admin_pause($1,$2,false)", alice, id);
    }

    // Point 6: 503 failure gives HTML card on authorize (including failing fetch) and friendly JSON on settings
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network boom");
      }),
    );
    try {
      const qFail = new URLSearchParams({ ...approval(), client_id: grokId });
      qFail.delete("answer");
      const rFail = await authorize(new Request(issuer + "/api/ai/authorize?" + qFail));
      expect(rFail.status).toBe(503);
      expect(rFail.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(rFail.headers.get("x-frame-options")).toBe("DENY");
      const hFail = await rFail.text();
      expect(hFail).toContain("Temporarily unavailable");
      expect(hFail).toContain("Please try again in a moment.");
      expect(hFail).not.toContain("temporarily_unavailable");
    } finally {
      vi.unstubAllGlobals();
    }

    const savedClient = admin.client.getMockImplementation();
    admin.client.mockReturnValueOnce(null);
    const rSet503 = await settings({ status: true });
    expect(rSet503.status).toBe(503);
    expect(await rSet503.json()).toEqual({ error: "Please try again in a moment." });
    admin.client.mockReturnValueOnce(null);
    const rAuthPost503 = await post("/api/ai/authorize", new URLSearchParams({ ...approval(), client_id: evilClient }));
    expect(rAuthPost503.status).toBe(503);
    expect(rAuthPost503.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await rAuthPost503.text()).toContain("Temporarily unavailable");
    if (savedClient) admin.client.mockImplementation(savedClient);
  } finally {
    await settings({ disconnect: true });
    await settings({ name: "My AI" });
  }
});

const ownerPause = "You paused this AI in the Booker App. Resume it there.";
const adminPause = "This AI is paused. Please ask in the app.";
const lapsedText = "Your access is not active right now. Please open the Booker App.";
async function resting(token: string, text: string, name = "whoami", args = {}) {
  const res = await call(token, name, args);
  expect.soft(res.status).toBe(200);
  expect.soft((await res.json()).result).toEqual({ isError: true, content: [{ type: "text", text }] });
}
function scenario(title: string, run: () => Promise<void>) {
  it(title, async () => {
    await db.exec("begin");
    try {
      await run();
    } finally {
      await db.exec("rollback");
      vi.unstubAllGlobals();
      vi.stubEnv("BRING_AI_AUDIENCE", "members");
    }
  });
}
const rotate = (refresh_token: string) => grant("", { grant_type: "refresh_token", refresh_token });
async function registered(uris: string[], name = "Local Test") {
  return (
    await (await post("/api/ai/register", JSON.stringify({ client_name: name, redirect_uris: uris }))).json()
  ).client_id as string;
}
async function approveAs(id: string, uri: string) {
  return post("/api/ai/authorize", new URLSearchParams({ ...approval(), client_id: id, redirect_uri: uri }));
}
const returnedCode = (res: Response) => new URL(res.headers.get("location")!).searchParams.get("code")!;
scenario("1 replaces every prior family and pending code only after successful exchange", async () => {
  const first = await connect();
  const pending = await issue();
  const other = await registered([redirect_uri], "Second <app>");
  const newCode = returnedCode(await approveAs(other, redirect_uri));
  expect((await call(first.access_token, "whoami")).status).toBe(200);
  expect((await grant(newCode, { client_id: other })).status).toBe(200);
  expect.soft((await call(first.access_token, "whoami")).status).toBe(401);
  expect.soft((await rotate(first.refresh_token)).status).toBe(400);
  // A registered app picks its own name, so its address goes with it.
  const host = new URL(redirect_uri).host;
  expect
    .soft((await (await settings({ status: true })).json()).connectedApp)
    .toBe(`Second <app> (${host})`);
  const page = await (await consentPage()).text();
  expect.soft(page).toContain(`Second &lt;app&gt; (${host})`);
  expect.soft(page).toMatch(/replac/i);
  expect.soft((await grant(pending)).status).toBe(400);
});
scenario("2 lapsed owner sees a connection without rooms and can pause and disconnect", async () => {
  const id = await scalar("(select user_id from longboard_chat_members where display_name='Scout Tester')");
  signIn(id, false, { shortscoutMember: true });
  const pair = await connect();
  await query(
    "update chat_shortscout_authorization set valid_until=now()-interval '1 minute' where subject=$1",
    id,
  );
  const change = (patch: object) => {
    signIn(id, false, { member: ["club-room"] });
    return settings(patch);
  };
  expect
    .soft(await (await change({ status: true })).json())
    .toMatchObject({ connected: true, lapsed: true, rooms: [] });
  await resting(pair.access_token, lapsedText);
  expect.soft((await rotate(pair.refresh_token)).status).toBe(200);
  expect.soft((await change({ paused: true })).status).toBe(200);
  expect.soft((await change({ disconnect: true })).status).toBe(200);
  expect.soft((await call(pair.access_token, "whoami")).status).toBe(401);
  expect.soft(await scalar("chat_ai_settings($1,false,false,false,'{\"status\":true}')", id)).toBeNull();
});
async function say(room: string, body: string, age = "10 minutes", user = bob) {
  await query(
    "insert into longboard_chat_messages(room_slug,member_id,guest_id,author_label,body,created_at) select $1,id,id,'Bob',$2,now()-$3::interval from longboard_chat_members where user_id=$4",
    room,
    body,
    age,
    user,
  );
}
async function freshBob() {
  signIn(bob, true);
  const { access_token } = await connect();
  // Start at the last stored fixture post, independent of other scenarios.
  await query(
    "update chat_agents set caught_up_seq=(select max(unread_seq) from longboard_chat_messages) where owner_id=$1 and kind='personal'",
    bob,
  );
  return access_token as string;
}
scenario("3 filtered cursors retain scope and neither since nor rooms advance the marker", async () => {
  const t = await freshBob();
  await say("main", "main1");
  await say("main", "main2");
  await say("social", "unread");
  const page = await read(t, "catch_up", { rooms: ["main"], limit: 1 });
  const next = await read(t, "catch_up", { cursor: page.cursor, limit: 200 });
  expect.soft(next.messages.map((m: { room: string }) => m.room)).toEqual(["main"]);
  const since = new Date(Date.now() - 60000).toISOString();
  await read(t, "catch_up", { since, limit: 200 });
  expect.soft(JSON.stringify(await read(t, "catch_up", { limit: 200 }))).toContain("unread");
  signIn(bob, true);
  await settings({ disabledRooms: ["main"] });
  expect((await read(t, "catch_up", { limit: 200, cursor: page.cursor })).messages).toHaveLength(0);
});
scenario("4 resting connections allow protocol and rotation but return no tool data", async () => {
  const pair = await connect();
  await settings({ paused: true });
  for (const method of ["initialize", "ping", "tools/list"]) {
    const res = await mcp(
      new Request(resource, {
        method: "POST",
        headers: { authorization: "Bearer " + pair.access_token },
        body: JSON.stringify({ id: 1, jsonrpc: "2.0", method }),
      }),
    );
    expect.soft(res.status).toBe(200);
  }
  const inputs: Record<string, object> = {
    catch_up: { limit: 10 },
    read_room: { room: "social", limit: 1 },
    read_thread: { message: randomUUID() },
    search_rooms: { words: "hello" },
    research_ticker: { ticker: "ON" },
  };
  for (const tool of tools) await resting(pair.access_token, ownerPause, tool.name, inputs[tool.name]);
  const refreshed = await rotate(pair.refresh_token);
  expect(refreshed.status).toBe(200);
  const next = await refreshed.json();
  await settings({ paused: false });
  expect((await call(next.access_token, "whoami")).status).toBe(200);
  await query("update auth.users set banned_until=now()+interval '1 day' where id=$1", alice);
  expect((await call(next.access_token, "whoami")).status).toBe(401);
  expect((await rotate(next.refresh_token)).status).toBe(400);
});
scenario("5 catches a late alert once after completing the ordinary catch-up", async () => {
  const t = await freshBob();
  await say("social", "ordinary");
  await read(t, "catch_up", { limit: 200 });
  await query("select ingest_chat_gainers_alert('-100',992,now()-interval '3 days','🚨 LATE (+52.60%)')");
  expect(JSON.stringify(await read(t, "catch_up", { limit: 200 }))).toContain("LATE was on");
  expect(JSON.stringify(await read(t, "catch_up", { limit: 200 }))).not.toContain("LATE was on");
});
scenario("6 permits only loopback HTTP port changes and binds the actual port", async () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    const base = "http://" + host,
      actual = base + ":54321/callback?x=1";
    const id = await registered([base + "/callback?x=1"]);
    for (const wrong of [
      actual + "2",
      actual.replace("callback", "other"),
      actual.replace("http:", "https:"),
      actual.replace(host, host === "localhost" ? "127.0.0.1" : "localhost"),
    ])
      expect((await approveAs(id, wrong)).status).toBe(400);
    const res = await approveAs(id, actual);
    expect(res.status).toBe(303);
    expect(
      (await grant(returnedCode(res), { client_id: id, redirect_uri: base + "/callback?x=1" })).status,
    ).toBe(400);
    expect(
      (await grant(returnedCode(await approveAs(id, actual)), { client_id: id, redirect_uri: actual }))
        .status,
    ).toBe(200);
  }
});
scenario(
  "7 checks sign-in before fetching metadata and known clients bypass the new registration limit",
  async () => {
    const id = "https://claude.ai/app";
    const get = vi.fn(async () => Response.json({ client_id: id, redirect_uris: [redirect_uri] }));
    vi.stubGlobal("fetch", get);
    const q = new URLSearchParams({ ...approval(), client_id: id });
    q.delete("answer");
    const request = () => authorize(new Request(issuer + "/api/ai/authorize?" + q));
    admin.user.mockResolvedValueOnce({ ok: false, status: 401 });
    const page = await request();
    expect.soft(get).not.toHaveBeenCalled();
    expect.soft(await page.text()).not.toContain("Your AI");
    expect((await request()).status).toBe(200);
    const addr = chatSecretHash("local");
    await query(
      "insert into chat_ai_clients(client_id,kind,name,redirect_uris,address_hash) select gen_random_uuid()::text,'dcr','x','{}',$1 from generate_series(1,200-(select count(*)::int from chat_ai_clients where address_hash=$1))",
      addr,
    );
    expect.soft((await request()).status).toBe(200);
    expect((await post("/api/ai/register", JSON.stringify({ redirect_uris: [redirect_uri] }))).status).toBe(
      429,
    );
  },
);
scenario("8 keeps chat_account_rooms unambiguous", async () => {
  expect(
    await scalar(
      "(select count(*)::int from pg_proc where pronamespace='public'::regnamespace and proname='chat_account_rooms')",
    ),
  ).toBe(1);
  expect(
    await scalar("to_regprocedure('chat_personal_ai_account_rooms(uuid,text[],boolean)')::text"),
  ).toBeTruthy();
});
scenario("9 rejects impossible dates before querying chat", async () => {
  const { access_token: t } = await connect();
  for (const since of [
    "2026-02-30T00:00:00Z",
    "0000-01-01T00:00:00Z",
    "2026-01-01T00:00:00+23:00",
    "2026-01-01T24:00:00Z",
  ]) {
    const res = await call(t, "catch_up", { limit: 5, since });
    expect.soft((await res.json()).error?.message).toBe("Check the tool name and arguments.");
  }
});
scenario("10 common words require uppercase or a dollar sign but nvda stays case insensitive", async () => {
  const t = await freshBob();
  for (const body of ["on a day like this", "ON A DAY", "$on $a $day", "nvda"]) await say("social", body);
  for (const tool of ["search_rooms", "research_ticker"]) {
    for (const ticker of ["ON", "A", "DAY"])
      expect.soft((await read(t, tool, { ticker })).messages).toHaveLength(2);
    expect((await read(t, tool, { ticker: "NVDA" })).messages).toHaveLength(1);
  }
});
scenario("admins trial hides approval and status from ShortScout-only members", async () => {
  vi.stubEnv("BRING_AI_AUDIENCE", "admins");
  const id = await scalar("(select user_id from longboard_chat_members where display_name='Scout Tester')");
  signIn(id, false, { shortscoutMember: true });
  expect.soft((await consentPage()).status).toBe(404);
  signIn(id, false, { shortscoutMember: true });
  expect.soft((await settings({ status: true })).status).toBe(404);
});

scenario("an overdue linked copy removes only ShortScout rooms for Longboard members", async () => {
  const scout = await scalar(
    "(select user_id from longboard_chat_members where display_name='Scout Tester')",
  );
  await query(
    "insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$2)",
    bob,
    scout,
  );
  signIn(bob, true);
  const pair = await connect();
  expect((await read(pair.access_token, "whoami")).rooms).toContain("shortscout");
  await query(
    "update chat_shortscout_authorization set valid_until=now()-interval '1 minute' where subject=$1",
    scout,
  );
  const { rooms } = await read(pair.access_token, "whoami");
  expect(rooms).toContain("main");
  expect(rooms).not.toContain("shortscout");
  expect(rooms).not.toContain("ai-insights");
  const next = await (await rotate(pair.refresh_token)).json();
  await query(
    "update chat_shortscout_authorization set valid_until=now()+interval '1 day' where subject=$1",
    scout,
  );
  expect((await read(next.access_token, "whoami")).rooms).toContain("shortscout");
});

scenario("posts made while a linked ShortScout copy is late are offered after renewal", async () => {
  const scout = await scalar(
    "(select user_id from longboard_chat_members where display_name='Scout Tester')",
  );
  await query(
    "insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$2)",
    bob,
    scout,
  );
  const t = await freshBob();
  const renew = (until: string) =>
    query("update chat_shortscout_authorization set valid_until=now()+$2::interval where subject=$1", scout, until);
  await renew("-1 minute");
  await say("shortscout", "said while late", "10 minutes", alice);
  await say("main", "main while late");
  const late = JSON.stringify(await read(t, "catch_up", { limit: 200 }));
  expect(late).toContain("main while late");
  expect(late).not.toContain("said while late");
  await renew("1 day");
  expect(JSON.stringify(await read(t, "catch_up", { limit: 200 }))).toContain("said while late");
  expect((await read(t, "catch_up", { limit: 200 })).messages).toHaveLength(0);
  // A membership that ended long ago is not a late copy.
  await renew("-8 days");
  await say("main", "after the end");
  expect(JSON.stringify(await read(t, "catch_up", { limit: 200 }))).toContain("after the end");
  expect((await read(t, "catch_up", { limit: 200 })).messages).toHaveLength(0);
});

scenario("5 a later backdated row cannot move the marker past a settling post", async () => {
  const t = await freshBob();
  await read(t, "catch_up", { limit: 200 });
  await say("social", "still settling", "1 second");
  await say("social", "backdated", "2 hours");
  const early = await read(t, "catch_up", { limit: 200 });
  expect(JSON.stringify(early)).not.toContain("still settling");
  await query(
    "update longboard_chat_messages set created_at=now()-interval '3 seconds' where body='still settling'",
  );
  const later = await read(t, "catch_up", { limit: 200 });
  const both = [...early.messages, ...later.messages].map((m) => m.text);
  expect(both.filter((s) => s === "still settling")).toHaveLength(1);
  expect(both.filter((s) => s === "backdated")).toHaveLength(1);
});

scenario("Inner Circle survives ShortScout expiry", async () => {
  const id = await scalar("(select user_id from longboard_chat_members where display_name='Scout Tester')");
  const person = await query(
    "insert into member_people(email,chat_account_id,linked_at) values('dual@fixture.test',$1,now()) returning id",
    id,
  );
  await query(
    "insert into member_entitlements(person_id,entitlement_key,granted_by) values($1,'ic','admin')",
    person.id,
  );
  signIn(id, false, { shortscoutMember: true, member: ["ic"] });
  const { access_token: t } = await connect();
  await query(
    "update chat_shortscout_authorization set valid_until=now()-interval '1 minute' where subject=$1",
    id,
  );
  const { rooms } = await read(t, "whoami");
  expect(rooms).toContain("ic-chat");
  expect(rooms).not.toContain("shortscout");
});
for (const only of [null, "main"])
  scenario("catch-up skips history after enabling rooms with prior selection " + only, async () => {
    const t = await freshBob();
    const { rooms } = await read(t, "whoami");
    await say("main", "quiet", "3 weeks");
    await say("social", "old story", "2 weeks");
    signIn(bob, true);
    expect((await settings({ disabledRooms: rooms.filter((r: string) => r !== only) })).status).toBe(200);
    const first = await read(t, "catch_up", { limit: 200 });
    expect(JSON.stringify(first)).not.toContain("old story");
    signIn(bob, true);
    expect((await settings({ disabledRooms: [] })).status).toBe(200);
    await say("social", "new story");
    const next = await read(t, "catch_up", { limit: 200 });
    expect(JSON.stringify(next)).toContain("new story");
    expect(JSON.stringify(next)).not.toContain("old story");
  });
scenario("a disabled room can hold the settling gap", async () => {
  const t = await freshBob();
  signIn(bob, true);
  await settings({ disabledRooms: ["social"] });
  await say("social", "settling off", "1 second");
  await say("main", "late enabled", "1 hour");
  expect((await read(t, "catch_up", { limit: 200 })).messages).toHaveLength(0);
  await query(
    "update longboard_chat_messages set created_at=now()-interval '3 seconds' where body='settling off'",
  );
  signIn(bob, true);
  await settings({ disabledRooms: [] });
  const later = await read(t, "catch_up", { limit: 200 });
  expect(later.messages.map((m: { text: string }) => m.text)).toEqual(
    expect.arrayContaining(["settling off", "late enabled"]),
  );
});
scenario("signed-out approval preserves the request during the trial", async () => {
  vi.stubEnv("BRING_AI_AUDIENCE", "admins");
  admin.user.mockResolvedValueOnce({ ok: false, status: 401 });
  const login = await consentPage();
  expect(login.status).toBe(200);
  expect(login.headers.get("location")).toBeNull();
  const html = await login.text();
  expect(html).toContain("Sign in to chat in a new tab, then come back here and reload this page.");
  expect(html).toContain('target="_blank"');
  expect(html).not.toContain("Your AI");
});
