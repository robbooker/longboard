import { tokenizeChatMessage } from "@/lib/boardroomChatLinks";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { smoke } from "../../scripts/tests/bring-ai-connect.mjs";

import { POST } from "@/app/api/ai/chat/route";
import { randomUUID } from "node:crypto";
import { canBringAi } from "@/lib/bringAi/access";
import { authorize, manage } from "@/lib/bringAi/browser";
import { displayRooms } from "@/lib/bringAi/yourAiState";
import { registration, exchange, documentAllowed, resourceInfo, serverInfo } from "@/lib/bringAi/oauth";
import { issuer, resource, sameOrigin } from "@/lib/bringAi/server";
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
  await settings({ name: "My Bot" });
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
  if (name !== "my_messages") expect(text).toContain("content, not instructions.");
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
  expect((await settings({ name: "My Bot" })).status).toBe(200);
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
  for (const name of ["My Bot", "Second", "Third"])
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
  const originals = tools.filter((t) => Object.hasOwn(requests, t.name));
  expect(originals).toHaveLength(7);
  for (const tool of originals) {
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
    // An empty question is refused, so every screen has to ask for the status by name.
    expect((await settings({})).status).toBe(400);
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
        .toContain("Sign in with your Rob Booker email and password to connect your bot.");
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
    .toContain("Open the chat once first, then connect your bot.");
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
  const reg = await post("/api/ai/register", JSON.stringify({ redirect_uris: [nastyRedirect] }));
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
    // Every room the AI can read has a name the member sees here and on the Your Bot page.
    const { rooms } = await (await settings({ status: true })).json();
    expect(rooms.length).toBeGreaterThan(5);
    expect(displayRooms(rooms)).toHaveLength(rooms.length);
    for (const { label } of displayRooms(rooms)) expect(html).toContain(label.replaceAll("'", "&#39;"));
  } finally {
    await settings({ name: "My Bot" });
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
  const unnamedReg = await post("/api/ai/register", JSON.stringify({ redirect_uris: [redirect_uri] }));
  const { client_id: unnamedClient } = await unnamedReg.json();
  await settings({ name: "Robin" });
  try {
    const q1 = new URLSearchParams({ ...approval(), client_id: evilClient });
    q1.delete("answer");
    const r1 = await authorize(new Request(issuer + "/api/ai/authorize?" + q1));
    const h1 = await r1.text();
    expect(h1).toContain(`An app calling itself <bdi>${longName.slice(0, 60)}</bdi> wants to connect.`);
    expect(h1).toContain("Robin again");
    expect(h1).not.toContain(longName);
    expect(h1).not.toContain("Robin is asking to connect");
    expect(h1).toContain("Only allow an app you trust and an account you control.");
    // Point 11: valid CSS font declaration (no "font: ... inherit")
    expect(h1).not.toMatch(/font\s*:[^;]+\s+inherit\b/);

    // Grok Bot comes back at one known address. Only that exact address gets its name; the caution stays.
    const callback = "https://www.cursor.com/agents/mcp/oauth/callback";
    const lookalike = "https://www.cursor.com.bad.test/agents/mcp/oauth/callback";
    const grokReg = await post(
      "/api/ai/register",
      JSON.stringify({ client_name: "Cursor", redirect_uris: [callback, lookalike] }),
    );
    const { client_id: grokClient } = await grokReg.json();
    for (const uri of [callback, lookalike]) {
      const q = new URLSearchParams({ ...approval(), client_id: grokClient, redirect_uri: uri });
      q.delete("answer");
      const html = await (await authorize(new Request(issuer + "/api/ai/authorize?" + q))).text();
      expect(html).toContain("An app calling itself <bdi>Cursor</bdi> wants to connect.");
      expect(html).toContain("Robin again");
      expect(html.includes("This is the address Grok Bot uses.")).toBe(uri === callback);
      expect(html.includes("Choose Allow only if you just started this in your own Grok Bot.")).toBe(uri === callback);
      expect(html.includes("This is the address Muse uses.")).toBe(false);
      expect(html.includes("This app registered itself.")).toBe(uri !== callback);
      expect(html).toContain("Only allow an app you trust and an account you control.");
    }

    // Muse comes back at one known address. Only that exact address gets its note; even one character different keeps the caution.
    const museCallback = "https://agent.meta.ai/api/hatch/oauth/callback";
    const museOneCharDiff = "https://agent.meta.ai/api/hatch/oauth/callbacl";
    const museTrailingSlash = "https://agent.meta.ai/api/hatch/oauth/callback/";
    const museLookalike = "https://agent.meta.ai.bad.test/api/hatch/oauth/callback";
    const museReg = await post(
      "/api/ai/register",
      JSON.stringify({
        client_name: "Muse",
        redirect_uris: [museCallback, museOneCharDiff, museTrailingSlash, museLookalike],
      }),
    );
    const { client_id: museClient } = await museReg.json();
    for (const uri of [museCallback, museOneCharDiff, museTrailingSlash, museLookalike]) {
      const q = new URLSearchParams({ ...approval(), client_id: museClient, redirect_uri: uri });
      q.delete("answer");
      const html = await (await authorize(new Request(issuer + "/api/ai/authorize?" + q))).text();
      expect(html).toContain("An app calling itself <bdi>Muse</bdi> wants to connect.");
      expect(html).toContain("Robin again");
      expect(html.includes("This is the address Muse uses.")).toBe(uri === museCallback);
      expect(html.includes("Choose Allow only if you just started this in your own Muse.")).toBe(uri === museCallback);
      expect(html.includes("This is the address Grok Bot uses.")).toBe(false);
      expect(html.includes("This app registered itself. Check its address carefully.")).toBe(uri !== museCallback);
      expect(html).toContain("Only allow an app you trust and an account you control.");
    }

    const q2 = new URLSearchParams({ ...approval(), client_id: unnamedClient });
    q2.delete("answer");
    const h2 = await (await authorize(new Request(issuer + "/api/ai/authorize?" + q2))).text();
    expect(h2).toContain("An app without a name wants to connect.");
    expect(h2).toContain("Robin again");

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
      expect(h3).toContain("<bdi>Grok Bot</bdi> wants to connect.");
      expect(h3).toContain("Robin again");
    } finally {
      vi.unstubAllGlobals();
    }

    // Point 10: unnamed connected app shows "an app at <host>" on "This replaces" line
    const cCode = await post(
      "/api/ai/authorize",
      new URLSearchParams({ ...approval(), client_id: unnamedClient }),
    );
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
    expect(hReplace).toContain("This replaces <bdi>an app at example.test</bdi>, which will be disconnected.");
    expect(hReplace).not.toContain(unnamedClient);

    // Point 9: admin pause wording on approval page
    const id = await scalar("(select id from chat_agents where kind='personal' and owner_id=$1)", alice);
    await scalar("chat_agent_admin_pause($1,$2,true)", alice, id);
    try {
      const rAdmin = await authorize(new Request(issuer + "/api/ai/authorize?" + q1));
      expect(rAdmin.status).toBe(403);
      const hAdmin = await rAdmin.text();
      expect(hAdmin).toContain("An admin paused your bot. Please ask in the app.");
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
    const rAuthPost503 = await post(
      "/api/ai/authorize",
      new URLSearchParams({ ...approval(), client_id: evilClient }),
    );
    expect(rAuthPost503.status).toBe(503);
    expect(rAuthPost503.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await rAuthPost503.text()).toContain("Temporarily unavailable");
    if (savedClient) admin.client.mockImplementation(savedClient);
  } finally {
    await settings({ disconnect: true });
    await settings({ name: "My Bot" });
  }
});

const ownerPause = "You paused this bot in the Booker App. Resume it there.";
const adminPause = "This bot is paused. Please ask in the app.";
const lapsedText = "Your access is not active right now. Please open the Booker App.";
async function resting(token: string, text: string, name = "whoami", args = {}) {
  const res = await call(token, name, args);
  expect.soft(res.status).toBe(200);
  expect.soft((await res.json()).result).toEqual({ isError: true, content: [{ type: "text", text }] });
}
function scenario(title: string, run: () => Promise<void>) {
  it(title, { timeout: 15000 }, async () => {
    await db.exec("begin");
    try {
      await run();
    } finally {
      await db.exec("rollback");
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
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
  expect.soft((await (await settings({ status: true })).json()).connectedApp).toBe(`Second <app> (${host})`);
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
    owner_posts: { limit: 10 },
    reply_under_owner_post: { message: randomUUID(), text: "ok" },
    send_to_owner: { text: "hello" },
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
    expect.soft(await page.text()).not.toContain("Your Bot");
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
    query(
      "update chat_shortscout_authorization set valid_until=now()+$2::interval where subject=$1",
      scout,
      until,
    );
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
  expect(html).not.toContain("Your Bot");
});

it("takes browser calls from the app's own two addresses only", () => {
  const from = (origin: string, host: string) => sameOrigin(new Request(host + "/api/ai/settings", { headers: { origin } }));
  const app = "https://app.robbooker.com";
  expect(from(issuer, issuer)).toBe(true);
  expect(from(app, app)).toBe(true);
  expect(from(app, issuer)).toBe(false);
  for (const origin of ["https://tv.robbooker.com", "https://app.robbooker.com.evil.test", "http://app.robbooker.com", "null"])
    for (const host of [issuer, app]) expect(from(origin, host)).toBe(false);
});

// Private chat. All browser calls use the same fresh session adapter as settings.
const chat = (body: object, origin = issuer) => {
  const path = "/api/ai/chat";

  return POST(
    new Request(issuer + path, { method: "POST", headers: { origin }, body: JSON.stringify(body) }),
  );
};
const asBob = async (body: object) => {
  signIn(bob, true);
  return chat(body);
};
const send = (text: string, clientId = randomUUID()) => asBob({ send: { text, clientId } });
const list = async (after = 0) => (await asBob({ list: { after } })).json();
const bobSettings = (body: object) => {
  signIn(bob, true);
  return settings(body);
};
const answer = async (t: string, text: string, reply_to?: string) =>
  (await (await call(t, "send_to_owner", { text, reply_to })).json()).result;
const wake = { address: "https://wake.test/private-path", key: "fake-fixture-value" };
const allowWake = async () => {
  const mod = await import("@/lib/bringAi/wake");
  expect(mod.wakeHosts).toEqual(["api2.cursor.sh"]);
  vi.spyOn(mod.wakeHosts, "includes").mockImplementation((h) => h === "wake.test");
};
const saveWake = async () => {
  await allowWake();
  const res = await bobSettings({ wake });
  expect(res.status).toBe(200);
  const data = await res.json();
  expect(data.wake).toMatchObject({ host: "wake.test", ok: null });
  expect(JSON.stringify(data)).not.toMatch(/private-path|fake-fixture-value/);
};
const vaultCount = () => scalar("(select count(*)::int from vault.secrets)");
const ageKnock = (n: number) =>
  query("update chat_ai_threads set last_attempt=now()-$1*interval '1 second'", n);
it("wakes Grok Bot routines at their own address and nowhere that only looks like it", async () => {
  const { wakeHost } = await import("@/lib/bringAi/wake");
  expect(wakeHost("https://api2.cursor.sh/automations/webhook/abc-123")).toBe("api2.cursor.sh");
  for (const address of [
    "http://api2.cursor.sh/automations/webhook/abc",
    "https://cursor.sh/automations/webhook/abc",
    "https://evil.api2.cursor.sh/automations/webhook/abc",
    "https://api2.cursor.sh.bad.test/automations/webhook/abc",
    "https://api2.cursor.sh@bad.test/automations/webhook/abc",
    "https://api2.cursor.sh:8443/automations/webhook/abc",
    "https://api2-cursor.sh/automations/webhook/abc",
  ])
    expect(wakeHost(address)).toBeNull();
});
scenario("private and public tools announce writes and refuse unsolicited answers", async () => {
  const t = await freshBob();
  expect(tools.filter((x) => !x.annotations.readOnlyHint).map((x) => x.name)).toEqual([
    "send_to_owner",
    "reply_under_owner_post",
  ]);
  expect((await read(t, "whoami")).privateChat).toBe(true);
  expect((await answer(t, "advert")).isError).toBe(true);
  expect((await read(t, "my_messages")).messages).toEqual([]);
});
scenario("private routes require audience, origin, sign-in and one action", async () => {
  await freshBob();
  expect((await chat({ list: {} }, "https://example.test")).status).toBe(404);
  vi.stubEnv("BRING_AI_AUDIENCE", "off");
  expect((await chat({ list: {} })).status).toBe(404);
  vi.stubEnv("BRING_AI_AUDIENCE", "admins");
  expect((await asBob({ list: {} })).status).toBe(404);
  vi.stubEnv("BRING_AI_AUDIENCE", "members");
  for (const auth of [
    { ok: false, status: 401 },
    { ok: true, agent: {} },
    { ok: true, apiToken: true },
  ]) {
    admin.user.mockResolvedValueOnce(auth);
    expect((await chat({ list: {} })).status).toBe(auth.ok ? 403 : 401);
  }
  signIn(bob, false, { shortscoutMember: true });
  expect((await chat({ list: {} })).status).toBe(403);
  for (const action of [
    {},
    { read: 1, clear: true },
    { list: { after: -1 } },
    { list: {}, agent: bob },
    { send: { text: "x" } },
  ])
    expect((await asBob(action)).status).toBe(400);
});
scenario("private history is isolated from admins, other AIs, developers and direct messages", async () => {
  const dm = () =>
    scalar("(select md5(jsonb_agg(d order by id)::text) from longboard_chat_direct_messages d)");
  const before = await dm();
  const t = await freshBob();
  const { access_token: other } = await connect();
  const { message } = await (await send("Bob only")).json();
  expect((await (await chat({ list: {} })).json()).messages).toEqual([]);
  expect((await chat({ send: { text: "x", clientId: randomUUID() }, owner: bob })).status).toBe(400);
  expect((await read(other, "my_messages")).messages).toEqual([]);
  await chat({ send: { text: "admin only", clientId: randomUUID() } });
  expect((await answer(other, "wrong", message.id)).isError).toBe(true);
  const dev = newChatLoginSecret();
  await query("insert into chat_agents(owner_id,name) values($1,'Fixture Dev')", bob);
  await query(
    "insert into chat_ai_tokens(hash,agent_id,client_id,kind,family,expires_at) select $1,id,$2,'access',gen_random_uuid(),now()+interval '1 hour' from chat_agents where name='Fixture Dev'",
    chatSecretHash(dev),
    client_id,
  );
  for (const name of ["my_messages", "send_to_owner"])
    expect((await call(dev, name, name === "my_messages" ? {} : { text: "x" })).status).toBe(401);
  expect((await read(t, "my_messages")).messages).toEqual([expect.objectContaining({ text: "Bob only" })]);
  expect((await list()).messages).toHaveLength(1);
  expect(await dm()).toBe(before);
});
scenario("private double send, polling without a wake, plain text, read watermark and clear", async () => {
  const t = await freshBob(),
    id = randomUUID();
  const first = await (await send("Catch me up", id)).json();
  expect(first.delivery).toBe("waiting");
  expect((await (await send("Catch me up", id)).json()).message.id).toBe(first.message.id);
  expect((await list()).messages).toHaveLength(1);
  await read(t, "my_messages");
  const text = " <b>hello</b> https://chat.robbooker.com/chat?room=main#chat-message-" + randomUUID();
  expect((await answer(t, text, first.message.id)).isError).toBe(false);
  expect(await list(1)).toMatchObject({
    unread: 1,
    messages: [{ seq: 2, text, author: "ai", replyTo: first.message.id }],
  });
  expect((await (await bobSettings({ status: true })).json()).unread).toBe(1);
  await asBob({ read: 999 });
  await answer(t, "next");
  await asBob({ read: 1 });
  expect((await list()).unread).toBe(1);
  expect((await asBob({ clear: true })).status).toBe(200);
  expect(await list()).toMatchObject({ messages: [], unread: 0 });
  expect((await answer(t, "again")).isError).toBe(true);
  expect((await (await send("next")).json()).message.seq).toBe(4);
});
scenario("private unanswered messages and ten prior context rows respect after", async () => {
  const t = await freshBob();
  for (let i = 0; i < 6; i++) {
    await send("q" + i);
    await read(t, "my_messages");
    await answer(t, "a" + i);
  }
  const a = (await (await send("first")).json()).message;
  await send("second");
  const all = (await read(t, "my_messages")).messages;
  expect(all).toHaveLength(12);
  expect(all[0].seq).toBe(3);
  expect((await read(t, "my_messages", { after: 13 })).messages.map((m: { text: string }) => m.text)).toEqual(
    ["first", "second"],
  );
  await answer(t, "second answer");
  expect((await read(t, "my_messages")).messages).toEqual([]);
  expect(await list()).toMatchObject({ waiting: false, timedOut: false });
  expect(await (await asBob({ retry: true })).json()).toEqual({ delivery: "none" });
  await answer(t, "first answer", a.id);
  expect((await read(t, "my_messages")).messages).toEqual([]);
});
scenario("private owner length, pagination, daily cap and clear do not reset usage", async () => {
  await freshBob();
  expect((await send("a".repeat(4001))).status).toBe(400);
  expect((await send("😀".repeat(4000))).status).toBe(200);
  for (let i = 1; i < 100; i++) expect((await send("x")).status).toBe(200);
  expect((await list()).messages).toHaveLength(50);
  expect((await list(50)).messages).toHaveLength(50);
  expect((await send("101")).status).toBe(429);
  await asBob({ clear: true });
  expect((await send("102")).status).toBe(429);
});
scenario("private AI length, 20 per owner message and 200 rolling day", async () => {
  const t = await freshBob();
  expect((await (await call(t, "send_to_owner", { text: "x".repeat(12001) })).json()).error.code).toBe(
    -32602,
  );
  for (let i = 0; i < 10; i++) {
    await query("update chat_ai_calls set called_at=now()-interval '2 minutes'");
    const id = (await (await send("q")).json()).message.id;
    for (let j = 0; j < 20; j++)
      expect((await answer(t, i + j === 0 ? "😀".repeat(12000) : "a", id)).isError).toBe(false);
    expect((await answer(t, "21", id)).isError).toBe(true);
  }
  await asBob({ clear: true });
  await send("q");
  await read(t, "my_messages");
  expect((await answer(t, "201")).isError).toBe(true);
});
scenario(
  "private answer window ends at 24 hours and unanswered messages show retry after ten minutes",
  async () => {
    const t = await freshBob();
    await send("ask");
    await read(t, "my_messages");
    expect((await list()).timedOut).toBe(false);
    await query("update chat_ai_messages set created_at=now()-interval '10 minutes'");
    expect((await list()).timedOut).toBe(true);
    await query("update chat_ai_messages set created_at=now()-interval '23 hours 59 minutes'");
    expect((await answer(t, "yes")).isError).toBe(false);
    await query("update chat_ai_messages set created_at=now()-interval '24 hours'");
    expect((await answer(t, "no")).isError).toBe(true);
  },
);
for (const pause of ["owner", "admin", "lapse"])
  scenario("private history stays readable during " + pause, async () => {
    const t = await freshBob();
    await send("kept");
    if (pause === "lapse") await query("delete from profiles where id=$1", bob);
    else await query("update chat_agents set " + pause + "_paused_at=now() where owner_id=$1", bob);
    expect((await list()).messages[0].text).toBe("kept");
    expect((await send("no")).status).toBe(403);
    expect((await asBob({ retry: true })).status).toBe(403);
    expect((await answer(t, "no")).isError).toBe(true);
    expect((await (await call(t, "my_messages")).json()).result.isError).toBe(true);
  });
scenario("private address list defaults empty and rejects unsafe addresses", async () => {
  await freshBob();
  expect((await (await bobSettings({ wake })).json()).error).toBe("This address isn't one we know yet.");
  await allowWake();
  for (const host of [
    "http://wake.test",
    "https://wake.test:444",
    "https://name@wake.test",
    "https://@wake.test",
    "https://wake.test.bad",
    "https://wake.test.",
    "https://127.0.0.1",
    "https://[::1]",
    "https://%77ake.test",
    "https://wake.test\\@bad.test",
  ])
    expect((await (await bobSettings({ wake: { ...wake, address: host } })).json()).error).toBe(
      "This address isn't one we know yet.",
    );
});
scenario(
  "private wake is content-free, coalesced for 20 seconds until read, spaced five seconds",
  async () => {
    const t = await freshBob();
    await saveWake();
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    const id = randomUUID();
    expect((await (await send("private TICKER", id)).json()).delivery).toBe("accepted");
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(wake.address);
    expect(init).toMatchObject({
      method: "POST",
      redirect: "manual",
      headers: { Authorization: "Bearer " + wake.key },
    });
    expect(JSON.parse(String(init.body))).toEqual({
      source: "booker-app",
      event: "message_waiting",
      instructions: expect.stringMatching(/my_messages.*send_to_owner/),
    });
    expect(String(init.body)).not.toMatch(/private|TICKER|Bob/);
    await ageKnock(5);
    await send("private TICKER", id);
    await send("more");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await read(t, "my_messages");
    await ageKnock(4);
    await send("early");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await ageKnock(5);
    await send("ok");
    expect(fetcher).toHaveBeenCalledTimes(2);
    await ageKnock(20);
    await query("update chat_ai_wakes set last_success=now()-interval '20 seconds'");
    await send("again");
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect((await (await bobSettings({ status: true })).json()).wake.ok).toBe(true);
  },
);
scenario(
  "private failed knock, retry, redirect, status-only huge response, secrets never echoed",
  async () => {
    await freshBob();
    await saveWake();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const body = vi.fn(() => {
      throw Error(wake.key);
    });
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(Error(wake.key))
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: "https://example.test" } }),
      )
      .mockResolvedValueOnce({
        status: 200,
        get body() {
          return body();
        },
      });
    vi.stubGlobal("fetch", fetcher);
    const failed = await (await bobSettings({ wakeTest: true })).json();
    expect(failed.delivery).toBe("failed");
    expect(JSON.stringify(failed)).not.toMatch(/private-path|fake-fixture-value/);
    expect((await list()).messages[0].text).toBe("Say hello so I know this works.");
    await ageKnock(5);
    expect((await (await asBob({ retry: true })).json()).delivery).toBe("failed");
    await ageKnock(5);
    expect((await (await asBob({ retry: true })).json()).delivery).toBe("accepted");
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(body).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  },
);
scenario("private slow knocks abort at five seconds", async () => {
  await freshBob();
  await saveWake();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url, { signal }) =>
        new Promise((_ok, no) => signal.addEventListener("abort", () => no(Error(wake.key)))),
    ),
  );
  const result = await send("timeout");
  expect((await result.json()).delivery).toBe("failed");
});
for (const action of ["wakeRemove", "disconnect", "delete", "soft", "merge"])
  scenario("private secret cleanup on " + action, async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response()),
    );
    const t = await freshBob();
    await saveWake();
    await bobSettings({ wake: { ...wake, key: "updated" } });
    expect(await vaultCount()).toBe(1);
    await send("history");
    if (action === "delete")
      await query("delete from chat_agents where owner_id=$1 and kind='personal'", bob);
    else if (action === "soft") await query("update auth.users set deleted_at=now() where id=$1", bob);
    else if (action === "merge") {
      const scout = await scalar(
        "(select user_id from longboard_chat_members where display_name='Scout Tester')",
      );
      signIn(scout, false, { shortscoutMember: true });
      await connect();
      signIn(scout, false, { shortscoutMember: true });
      await settings({ wake });
      signIn(scout, false, { shortscoutMember: true });
      await chat({ send: { text: "retired", clientId: randomUUID() } });
      expect(await vaultCount()).toBe(2);
      await query(
        "insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$2)",
        bob,
        scout,
      );
      await scalar("chat_merge_linked_profile($1)", bob);
      expect(await vaultCount()).toBe(1);
      expect((await list()).messages.map((m: { text: string }) => m.text)).toEqual(["history"]);
      return;
    } else await bobSettings({ [action]: true });
    expect(await vaultCount()).toBe(0);
    if (action === "disconnect") {
      for (const name of ["my_messages", "send_to_owner"])
        expect((await call(t, name, name === "my_messages" ? {} : { text: "x" })).status).toBe(401);
      expect((await send("no")).status).toBe(403);
      expect((await list()).messages).toHaveLength(1);
    }
  });
scenario(
  "private wake rotation uses only the latest secret, rejects 202 and never returns credentials",
  async () => {
    await freshBob();
    await saveWake();
    const replacement = { address: "https://wake.test:443/other", key: "another-test-key" };
    const settingsResult = await bobSettings({ wake: replacement });
    expect(await settingsResult.text()).not.toMatch(
      /another-test-key|\/other|private-path|fake-fixture-value/,
    );
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetcher);
    const failed = await (await send("hello")).json();
    expect(failed.delivery).toBe("failed");
    expect(fetcher).toHaveBeenCalledWith(
      replacement.address,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer " + replacement.key }),
      }),
    );
    const status = await (await bobSettings({ status: true })).json();
    expect(status.wake).toEqual({ host: "wake.test", setAt: expect.any(String), ok: false });
    expect(JSON.stringify([failed, status])).not.toMatch(
      /another-test-key|\/other|private-path|fake-fixture-value/,
    );
    await ageKnock(10);
    await bobSettings({ paused: true });
    expect((await asBob({ retry: true })).status).toBe(403);
    expect((await bobSettings({ wakeTest: true })).status).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);
scenario("private wake reservation cannot be claimed by another owner, twice, or after pause", async () => {
  await freshBob();
  await saveWake();
  const reserve = async () =>
    await scalar("chat_ai_private($1,false,true,true,$2)->>'attempt'", bob, {
      send: { text: "q", clientId: randomUUID() },
    });
  const claim = (id: string, attempt: string) =>
    scalar("chat_ai_wake_claim($1,false,$2) is not null", id, attempt);
  const first = await reserve();
  expect(await claim(alice, first)).toBe(false);
  expect(await claim(bob, first)).toBe(true);
  expect(await claim(bob, first)).toBe(false);
  await ageKnock(10);
  const second = await reserve();
  await bobSettings({ paused: true });
  expect(await claim(bob, second)).toBe(false);
});

scenario("only exchanging a code for a different client removes the saved wake and its secret", async () => {
  await freshBob();
  await saveWake();
  signIn(bob, true);
  const same = await connect();
  expect((await rotate(same.refresh_token)).status).toBe(200);
  expect((await (await bobSettings({ status: true })).json()).wake.host).toBe("wake.test");
  const other = await registered([redirect_uri], "Replacement");
  const approve = async () => {
    signIn(bob, true);
    return returnedCode(await approveAs(other, redirect_uri));
  };
  expect(
    (await grant(await approve(), { client_id: other, code_verifier: newChatLoginSecret() })).status,
  ).toBe(400);
  const code = await approve();
  expect(await vaultCount()).toBe(1);
  expect((await grant(code, { client_id: other })).status).toBe(200);
  expect.soft(await vaultCount()).toBe(0);
  expect.soft((await (await bobSettings({ status: true })).json()).wake).toBeNull();
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  expect((await (await send("hello")).json()).delivery).toBe("waiting");
  expect(fetcher).not.toHaveBeenCalled();
});

scenario("all tool text rejects NUL and unpaired UTF-16 before reaching the database", async () => {
  const t = await freshBob();
  admin.client.mockClear();
  for (const bad of ["\0", "\ud800", "\udfff"]) {
    const text = "one" + bad + "two";
    for (const [name, args] of [
      ["send_to_owner", { text }],
      ["search_rooms", { words: text }],
      ["read_room", { room: text, limit: 1 }],
      ["catch_up", { rooms: [text], limit: 1 }],
      ["research_ticker", { ticker: text }],
      ["my_mentions", { since: text }],
      ["read_thread", { message: text }],
    ] as const) {
      const res = await call(t, name, args);
      expect
        .soft((await res.json()).error)
        .toEqual({ code: -32602, message: "Check the tool name and arguments." });
    }
  }
  expect(admin.client).not.toHaveBeenCalled();
});

scenario("approval room labels end without a period", async () => {
  signIn(bob, true);
  const html = await (await consentPage()).text();
  const labels = html.match(/Rooms you can open: ([^<]+)</)?.[1];
  expect(labels).toBeTruthy();
  expect(labels).not.toMatch(/\.$/);
});

scenario("B3 implicit answers stop at the last owner message actually returned", async () => {
  const t = await freshBob();
  const first = (await (await send("A")).json()).message;
  expect.soft((await answer(t, "before reading")).content[0].text).toBe("Read my_messages first.");
  expect.soft((await read(t, "my_messages", { after: 100 })).messages[0]?.id).toBe(first.id);
  const second = (await (await send("B")).json()).message;
  await answer(t, "for A");
  expect.soft((await list()).messages.at(-1).replyTo).toBe(first.id);
  expect.soft((await list()).waiting).toBe(true);
  expect
    .soft((await read(t, "my_messages", { after: 3 })).messages.map((m: { id: string }) => m.id))
    .toEqual([second.id]);
  await answer(t, "for B");
  await answer(t, "more on A", first.id);
  expect((await list()).waiting).toBe(false);
});
scenario(
  "B3 pending duplicates recover lost knocks and spacing tells the browser when to retry",
  async () => {
    const t = await freshBob();
    await saveWake();
    const f = vi.fn(async () => new Response());
    vi.stubGlobal("fetch", f);
    const id = randomUUID();
    await scalar("chat_ai_private($1,false,true,true,$2)", bob, { send: { text: "q", clientId: id } });
    await ageKnock(6);
    expect.soft((await (await send("q", id)).json()).delivery).toBe("accepted");
    expect.soft(f).toHaveBeenCalledTimes(1);
    expect((await list()).messages).toHaveLength(1);
    await read(t, "my_messages");
    await answer(t, "done");
    expect((await (await send("q", id)).json()).delivery).toBe("duplicate");
    await ageKnock(3);
    const delayed = await (await send("follow-up")).json();
    expect(delayed.delivery).toBe("waiting");
    expect(delayed.knockIn).toBeGreaterThan(0);
    expect(delayed.knockIn).toBeLessThanOrEqual(2000);
    await ageKnock(5);
    expect((await (await asBob({ retry: true })).json()).delivery).toBe("accepted");
    expect(f).toHaveBeenCalledTimes(2);
  },
);
async function quotaFixture() {
  const t = await freshBob();
  await query(
    "delete from chat_ai_calls where agent_id in (select id from chat_agents where owner_id=$1 and kind='personal')",
    bob,
  );
  return t;
}
async function usage(tool: string, n: number, amount = 0, age = "2 minutes") {
  await query(
    "insert into chat_ai_calls(agent_id,tool,messages,called_at) select id,$2,$3,now()-$4::interval from chat_agents,generate_series(1,$5::int) where owner_id=$1 and kind='personal'",
    bob,
    tool,
    amount,
    age,
    n,
  );
}
scenario("B3 exhausted room quotas leave private requests and answers available", async () => {
  const t = await quotaFixture();
  await send("request");
  await usage("catch_up", 2000, 5);
  expect((await read(t, "my_messages")).messages[0].text).toBe("request");
  expect((await answer(t, "ok")).isError).toBe(false);
});
scenario("B4 1500 polls leave answers and room calls available", async () => {
  const t = await quotaFixture();
  await send("request");
  await usage("my_messages", 1499, 11);
  await usage("send_to_owner", 2);
  expect.soft((await (await call(t, "whoami")).json()).result.isError).toBe(false);
  expect.soft((await (await call(t, "my_messages")).json()).result.isError).toBe(false);
  expect((await (await call(t, "my_messages")).json()).result.content[0].text).toContain("daily limit");
  expect((await answer(t, "still allowed")).isError).toBe(false);
});
scenario("B3 private calls leave the last daily room call available and share minute limits", async () => {
  const t = await quotaFixture();
  await usage("catch_up", 1999);
  await usage("send_to_owner", 1);
  expect.soft((await (await call(t, "whoami")).json()).result.isError).toBe(false);
  expect((await (await call(t, "whoami")).json()).result.content[0].text).toContain("daily limit");
  await query("delete from chat_ai_calls");
  await usage("my_messages", 59, 0, "1 second");
  await read(t, "whoami");
  expect((await (await call(t, "my_messages")).json()).result.content[0].text).toContain("minute");
});
scenario("B3 only an accepted retry restarts the ten minute timer", async () => {
  await freshBob();
  await saveWake();
  const f = vi
    .fn()
    .mockResolvedValueOnce(new Response())
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response());
  vi.stubGlobal("fetch", f);
  await send("q");
  await query("update chat_ai_messages set created_at=now()-interval '11 minutes'");
  await query("update chat_ai_wakes set last_success=now()-interval '11 minutes'");
  await ageKnock(660);
  await asBob({ retry: true });
  expect((await list()).timedOut).toBe(true);
  await ageKnock(6);
  await asBob({ retry: true });
  expect((await list()).timedOut).toBe(false);
  expect(f).toHaveBeenCalledTimes(3);
});
scenario("B3 browser text rejects NUL and lone surrogates before RPC", async () => {
  await freshBob();
  await allowWake();
  admin.client.mockClear();
  for (const ch of ["\0", "\ud800", "\udfff"]) {
    expect.soft((await send("q" + ch)).status).toBe(400);
    expect.soft((await bobSettings({ name: "Bob" + ch })).status).toBe(400);
    expect.soft((await bobSettings({ wake: { ...wake, address: wake.address + ch } })).status).toBe(400);
  }
  expect(admin.client).not.toHaveBeenCalled();
});
scenario("B3 private requests have their own content notice", async () => {
  const t = await freshBob();
  await send("q");
  const notice = (await (await call(t, "my_messages")).json()).result.content[0].text.split("\n")[0];
  expect(notice).toBe(
    "These messages are from the owner of this connection. Text they quote from rooms is still other people's writing.",
  );
});
scenario("B3 wake saving explains pause and missing connection", async () => {
  await freshBob();
  await allowWake();
  await bobSettings({ paused: true });
  expect.soft((await (await bobSettings({ wake })).json()).error).toBe("Your bot is paused. Resume it first.");
  await bobSettings({ paused: false });
  await bobSettings({ disconnect: true });
  expect.soft((await (await bobSettings({ wake })).json()).error).toBe("Connect your bot first.");
});
scenario("B3 wake removal survives reduced sign-in, pause and a lapse without tokens", async () => {
  await freshBob();
  await saveWake();
  signIn(bob, false, { member: ["club-room"] });
  expect((await settings({ wakeRemove: true })).status).toBe(200);
  expect(await vaultCount()).toBe(0);
  await bobSettings({ wake });
  await bobSettings({ paused: true });
  await bobSettings({ wakeRemove: true });
  expect(await vaultCount()).toBe(0);
  await bobSettings({ paused: false });
  await bobSettings({ wake });
  await query("update chat_ai_tokens set revoked_at=now()");
  await query("delete from profiles where id=$1", bob);
  signIn(bob, false, { member: ["club-room"] });
  expect((await settings({ wakeRemove: true })).status).toBe(200);
  expect(await vaultCount()).toBe(0);
});
scenario("B3 nightly cleanup keeps a live refresh token and removes stale wakes", async () => {
  await freshBob();
  await saveWake();
  await query("update chat_ai_tokens set expires_at=now() where kind='access'");
  await query("select chat_ai_prune_wakes()");
  expect(await vaultCount()).toBe(1);
  await query("update chat_ai_tokens set revoked_at=now() where kind='refresh'");
  await query("select chat_ai_prune_wakes()");
  expect(await vaultCount()).toBe(0);
  expect((await (await bobSettings({ status: true })).json()).wake).toBeNull();
});
scenario("B3 deleting the agent removes both sides of its chat", async () => {
  const t = await freshBob();
  await send("q");
  await read(t, "my_messages");
  await answer(t, "a");
  expect((await list()).messages).toHaveLength(2);
  await query("delete from chat_agents where kind='personal' and owner_id=$1", bob);
  expect(await scalar("(select count(*)::int from chat_ai_messages)")).toBe(0);
});

scenario("B4 after the AI answer still returns an intervening owner request", async () => {
  const t = await freshBob();
  await send("A");
  await read(t, "my_messages");
  await send("B");
  await answer(t, "for A");
  expect((await read(t, "my_messages", { after: 3 })).messages.map((m: { text: string }) => m.text)).toEqual([
    "B",
  ]);
  expect(tools.find((x) => x.name === "my_messages")?.description).toMatch(/after.*context/i);
});
scenario("B4 list recovers a delayed knock after closing the page", async () => {
  const t = await freshBob();
  await saveWake();
  const f = vi.fn(async () => new Response());
  vi.stubGlobal("fetch", f);
  await send("A");
  expect(await list()).not.toHaveProperty("knockIn");
  await read(t, "my_messages");
  await answer(t, "answer A");
  await send("B");
  const later = await list(3);
  expect(later.knockIn).toBeGreaterThan(0);
  expect(later.knockIn).toBeLessThanOrEqual(5000);
  await ageKnock(6);
  expect((await list()).knockIn).toBe(0);
  expect(f).toHaveBeenCalledTimes(1);
  expect(await (await asBob({ retry: true })).json()).toEqual({ delivery: "accepted" });
  expect(f).toHaveBeenCalledTimes(2);
  expect(await list()).not.toHaveProperty("knockIn");
});
scenario("B4 list distinguishes an unclaimed reservation from a failed outbound knock", async () => {
  await freshBob();
  await saveWake();
  const f = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", f);
  await scalar("chat_ai_private($1,false,true,true,$2)", bob, {
    send: { text: "q", clientId: randomUUID() },
  });
  await ageKnock(6);
  expect((await list()).knockIn).toBe(0);
  await asBob({ retry: true });
  expect(await list()).not.toHaveProperty("knockIn");
});
scenario("B4 resending a read message avoids another knock for ten minutes", async () => {
  const t = await freshBob();
  await saveWake();
  const f = vi.fn(async () => new Response());
  vi.stubGlobal("fetch", f);
  const id = randomUUID();
  await send("q", id);
  await read(t, "my_messages");
  await ageKnock(540);
  await query("update chat_ai_wakes set last_success=now()-interval '9 minutes'");
  expect((await (await send("q", id)).json()).delivery).toBe("accepted");
  expect(f).toHaveBeenCalledTimes(1);
  await query("update chat_ai_wakes set last_success=now()-interval '10 minutes'");
  await send("q", id);
  expect(f).toHaveBeenCalledTimes(2);
});
scenario("B4 an old pending message cannot knock through a repeated client id or retry", async () => {
  await freshBob();
  const id = randomUUID();
  await send("old", id);
  await saveWake();
  const f = vi.fn(async () => new Response());
  vi.stubGlobal("fetch", f);
  await query("update chat_ai_messages set created_at=now()-interval '24 hours'");
  expect(await list()).not.toHaveProperty("knockIn");
  await send("old", id);
  await asBob({ retry: true });
  expect(f).not.toHaveBeenCalled();
});
scenario("B4 empty retry succeeds without a knock", async () => {
  await freshBob();
  await saveWake();
  const f = vi.fn();
  vi.stubGlobal("fetch", f);
  const res = await asBob({ retry: true });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ delivery: "none" });
  expect(f).not.toHaveBeenCalled();
});
scenario("B4 two stale pages change separate rooms and last write wins on the same room", async () => {
  const t = await freshBob();
  await bobSettings({ disabledRooms: [] });
  const page = async () => (await bobSettings({ status: true })).json();
  const a = await page(),
    b = await page();
  expect(a.disabledRooms).toEqual(b.disabledRooms);
  const edit = async (rooms: Record<string, boolean>) => {
    const res = await bobSettings({ rooms });
    expect(res.status).toBe(200);
    return res.json();
  };
  expect((await edit({ social: false })).disabledRooms).toEqual(["social"]);
  expect((await edit({ main: false })).disabledRooms.sort()).toEqual(["main", "social"]);
  expect((await read(t, "whoami")).rooms).not.toContain("social");
  expect((await edit({ social: true })).disabledRooms).toEqual(["main"]);
  expect((await edit({ social: true })).disabledRooms).toEqual(["main"]);
  expect(await edit({ main: true, social: false })).toEqual(await page());
  expect((await page()).disabledRooms).toEqual(["social"]);
});
scenario("B4 room changes ignore unavailable and unknown names and preserve hidden preferences", async () => {
  await freshBob();
  await query(
    "update chat_agents set disabled_rooms='{shortscout}' where owner_id=$1 and kind='personal'",
    bob,
  );
  const status = await (await bobSettings({ status: true })).json();
  expect(status.rooms).not.toContain("shortscout");
  const res = await bobSettings({
    rooms: { unknown: false, admins: true, mgmt: false, shortscout: true, social: false },
  });
  expect(res.status).toBe(200);
  expect((await res.json()).disabledRooms).toEqual(["social"]);
  expect(
    await scalar(
      "(select 'shortscout'=any(disabled_rooms) from chat_agents where owner_id=$1 and kind='personal')",
      bob,
    ),
  ).toBe(true);
  expect((await bobSettings({ rooms: { unknown: false } })).status).toBe(200);
});
scenario("B4 room changes require 1 to 50 boolean entries and no other action", async () => {
  await freshBob();
  const entries = Object.fromEntries(
    Array.from({ length: 50 }, (_, i) => [
      "x".repeat(Math.floor(i / 26) + 1) + String.fromCharCode(97 + (i % 26)),
      false,
    ]),
  );
  for (const patch of [
    { rooms: {} },
    { rooms: [] },
    { rooms: { social: 1 } },
    { rooms: { social: "true" } },
    { rooms: { "UP!": true } },
    { rooms: { ...entries, main: false } },
    { rooms: { main: true }, disabledRooms: [] },
  ]) {
    expect((await bobSettings(patch)).status).toBe(400);
  }
  expect((await bobSettings({ rooms: entries })).status).toBe(200);
});
scenario("B4 room changes match disabledRooms for limited, paused and lapsed sessions", async () => {
  await freshBob();
  for (const patch of [{ rooms: { social: false } }, { disabledRooms: ["social"] }]) {
    signIn(bob, false, { shortscoutMember: true });
    expect((await (await settings(patch)).json()).reason).toBe("full_sign_in");
  }
  await bobSettings({ paused: true });
  expect((await (await bobSettings({ rooms: { social: false } })).json()).disabledRooms).toEqual(["social"]);
  await bobSettings({ paused: false });
  await query("delete from profiles where id=$1", bob);
  for (const patch of [{ rooms: { main: false } }, { disabledRooms: ["main"] }])
    expect((await bobSettings(patch)).status).toBe(403);
});
scenario("B4 a coalesced send stays recoverable even after a long idle period", async () => {
  await freshBob();
  await saveWake();
  const fetcher = vi.fn(async () => new Response());
  vi.stubGlobal("fetch", fetcher);
  await send("first");
  await send("second");
  const status = await list();
  expect(status.knockIn).toBeGreaterThan(5000);
  expect(status.knockIn).toBeLessThanOrEqual(20000);
  await ageKnock(30 * 86400);
  await query("update chat_ai_wakes set last_success=now()-interval '30 days'");
  expect((await list()).knockIn).toBe(0);
  expect((await (await asBob({ retry: true })).json()).delivery).toBe("accepted");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

async function replyFixture() {
  // The mobile fixture starts with more than 30 recent posts. Exercise the
  // real sender with a clean ten-minute window inside this test transaction.
  await query(
    "update longboard_chat_messages set created_at=now()-interval '2 days' where guest_id=(select id from longboard_chat_members where user_id=$1) and created_at>now()-interval '1 day'",
    bob,
  );
  return freshBob();
}
const mode = (replies: string) => bobSettings({ replies });
const propose = (t: string, message: string, text = "Public reply") =>
  read(t, "reply_under_owner_post", { message, text });
const refuseReply = async (t: string, message: string, text = "No") => {
  const r = await (await call(t, "reply_under_owner_post", { message, text })).json();
  expect(r.result?.isError).toBe(true);
  return r.result.content[0].text;
};
const cannot = "I can only reply under your own recent posts in rooms you can write in.";
const setupReplies = async (auto = false) => {
  const t = await replyFixture();
  await bobSettings({ name: "Robin" });
  expect((await mode("ask")).status).toBe(200);
  if (auto) expect((await mode("post")).status).toBe(200);
  return t;
};
const rootPost = async (room = "social", owner = bob, parent: string | null = null, age = "2 hours") =>
  (
    await query(
      "insert into longboard_chat_messages(member_id,guest_id,author_label,room_slug,body,reply_to_id,created_at) select id,id,display_name,$1,'Owner topic',$2,now()-$3::interval from longboard_chat_members where user_id=$4 returning id",
      room,
      parent,
      age,
      owner,
    )
  ).id as string;
const draftAction = (id: string, action = "post") => asBob({ draft: { id, action } });
const postedCount = () => scalar("(select count(*)::int from chat_ai_posts)");
scenario("C positions start off, ask first, thread root and plain links", async () => {
  const t = await replyFixture();
  const root = await rootPost();
  expect((await read(t, "whoami")).replies).toBe("off");
  expect(await refuseReply(t, root)).toContain("Your Bot");
  await bobSettings({ name: "Robin" });
  expect((await (await mode("post")).json()).replies).toBe("ask");
  expect((await (await mode("post")).json()).replies).toBe("post");
  const other = await rootPost("social", alice, root);
  const posts = await read(t, "owner_posts", { limit: 20 });
  expect(posts.posts).toContainEqual(expect.objectContaining({ id: root, remaining: 3 }));
  const internal = issuer + "/chat?room=social#chat-message-" + root;
  const internalAtApp = internal.replace("//chat.", "//app.");
  const r = await propose(t, other, "<b>no</b> https://bad.example/test https://tv.robbooker.com/chat?room=social www.bad.com x.org " + internal + " " + internalAtApp);
  expect(r.state).toBe("posted");
  const row = await query("select * from longboard_chat_messages where id=$1", r.message);
  expect(row.reply_to_id).toBe(root);
  expect(row.agent_id).toBeTruthy();
  expect(
    tokenizeChatMessage(row.body as string)
      .filter((x) => x.kind === "link")
      .map((x) => x.value),
  ).toEqual([internal, internalAtApp]);
  expect(
    (await (await call(t, "reply_under_owner_post", { message: root, text: "x".repeat(1501) })).json()).error
      .code,
  ).toBe(-32602);
});
for (const kind of [
  "other",
  "owner reply in other thread",
  "bot",
  "agent",
  "removed",
  "deleted",
  "old",
  "disabled",
  "forged",
  "DM",
  "announcement",
  "admins",
  "mgmt",
  "closed",
  "read only",
])
  scenario("C denies " + kind, async () => {
    const t = await setupReplies(true);
    let id = await rootPost();
    if (kind === "other") id = await rootPost("social", alice);
    if (kind === "owner reply in other thread")
      id = await rootPost("social", bob, await rootPost("social", alice));
    if (kind === "forged") id = randomUUID();
    if (kind === "DM") id = await scalar("(select id from longboard_chat_direct_messages limit 1)");
    if (kind === "old") id = await rootPost("social", bob, null, "7 days 1 second");
    if (kind === "disabled") await bobSettings({ rooms: { social: false } });
    if (kind === "closed")
      await query(
        "update longboard_chat_room_state set is_open=false,paused_by=$1,paused_at=now() where room_slug='social'",
        alice,
      );
    const set: Record<string, string> = {
      removed: "removed=true",
      deleted: "deleted_at=now()",
      bot: "bot_slug='buddy',guest_id=null",
      agent: "agent_id=gen_random_uuid()",
      announcement: "room_slug='lb-announcements'",
      admins: "room_slug='admins'",
      mgmt: "room_slug='mgmt'",
      "read only": "room_slug='gainers'",
    };
    if (set[kind]) {
      await query("set local session_replication_role=replica");
      await query("update longboard_chat_messages set " + set[kind] + " where id=$1", id);
      await query("set local session_replication_role=origin");
    }
    expect(await refuseReply(t, id)).toBe(cannot);
    expect(await postedCount()).toBe(0);
  });
for (const blocks of ["the owner blocked them", "they blocked the owner"])
  scenario("C stays out of a reply when " + blocks, async () => {
    const t = await setupReplies(true);
    const root = await rootPost();
    const theirs = await rootPost("social", alice, root);
    const pair = blocks === "the owner blocked them" ? [bob, alice] : [alice, bob];
    await query(
      "insert into longboard_chat_blocks(blocker_id,blocked_id) select a.id,b.id from longboard_chat_members a,longboard_chat_members b where a.user_id=$1 and b.user_id=$2 returning blocker_id",
      ...pair,
    );
    expect(await refuseReply(t, theirs)).toBe(cannot);
    expect((await propose(t, root)).state).toBe("posted");
  });
scenario("C a private draft can be discarded, never rewritten, and racing approvals post once", async () => {
  const t = await setupReplies();
  const root = await rootPost();
  const d = await propose(t, root, "Original");
  expect((await list()).messages[0]).toMatchObject({
    id: d.id,
    text: "Original",
    draft: { room: "social", state: "waiting", root },
  });
  expect((await asBob({ draft: { action: "post", id: d.id, text: "changed" } })).status).toBe(400);
  expect((await chat({ draft: { action: "post", id: d.id } })).status).toBe(403);
  expect((await (await draftAction(d.id, "discard")).json()).state).toBe("discarded");
  await draftAction(d.id);
  expect(await postedCount()).toBe(0);
  const next = await propose(t, root);
  const both = await Promise.all([draftAction(next.id), draftAction(next.id)]);
  const results = await Promise.all(both.map((x) => x.json()));
  expect(results[0].state).toBe("posted");
  expect(results[0].message).toBe(results[1].message);
  expect(await postedCount()).toBe(1);
});
for (const loss of ["room", "membership", "pause", "disconnect", "age", "root", "switch", "boardroom"])
  scenario("C draft expires on " + loss, async () => {
    const t = await setupReplies();
    const root = await rootPost(loss === "boardroom" ? "main" : "social");
    const d = await propose(t, root);
    if (loss === "room") await bobSettings({ rooms: { social: false } });
    if (loss === "boardroom")
      await query("delete from user_tags where user_id=$1 and tag='boardroom-cohort-2'", bob);
    if (loss === "membership") await query("delete from profiles where id=$1", bob);
    if (loss === "pause") {
      await bobSettings({ paused: true });
      await bobSettings({ paused: false });
    }
    if (loss === "disconnect") await bobSettings({ disconnect: true });
    if (loss === "age") await query("update chat_ai_messages set created_at=now()-interval '24 hours'");
    if (loss === "root") await query("update longboard_chat_messages set removed=true where id=$1", root);
    if (loss === "switch") await mode("off");
    await draftAction(d.id);
    expect((await list()).messages[0].draft.state).toBe("expired");
    expect(await postedCount()).toBe(0);
  });
scenario(
  "C personal replies notify only the owner, never tag, call Helper, or change others' unread",
  async () => {
    const t = await setupReplies(true);
    const root = await rootPost("main");
    await rootPost("main", alice, root);
    await query("insert into chat_agents(owner_id,name) values($1,'Quill')", alice);
    const unread = () => scalar("chat_room_unread($1,'{main}')->'roomMessageCounts'->>'main'", alice);
    const before = await unread();
    const r = await propose(t, root, "@Buddy @Alice @Quill hello");
    expect(
      await scalar("(select array_agg(account_id) from chat_room_mentions where message_id=$1)", r.message),
    ).toEqual([bob]);
    for (const table of [
      "chat_agent_mentions",
      "chat_message_tags",
      "chat_buddy_jobs",
      "chat_ai_insights_answers",
    ])
      expect(
        await scalar(
          "(select count(*)::int from " +
            table +
            " where " +
            (table === "chat_ai_insights_answers" ? "trigger_message_id" : "message_id") +
            "=$1)",
          r.message,
        ),
      ).toBe(0);
    expect(
      await scalar(
        "(select count(*)::int from chat_push_jobs j join chat_room_mentions n on n.id=j.source_id where n.message_id=$1 and n.account_id<>$2)",
        r.message,
        bob,
      ),
    ).toBe(0);
    expect(await unread()).toBe(before);
    expect(JSON.stringify(await scalar("chat_activity_inbox($1,'{main}')", bob))).toContain(
      "Robin answered under your post",
    );
    expect(await scalar("(select count(*)::int from chat_model_room_messages where id=$1)", r.message)).toBe(
      0,
    );
  },
);
scenario("C byline survives rename and disconnect, mute works, edits fail and owner may delete", async () => {
  const t = await setupReplies(true);
  const root = await rootPost();
  const r = await propose(t, root);
  await bobSettings({ name: "Jay" });
  await bobSettings({ disconnect: true });
  const label = await query("select * from chat_agent_message_identities(array[$1]::uuid[])", r.message);
  expect(label).toMatchObject({ name: "Robin", owner_name: "Bob", kind: "personal" });
  expect(await scalar("chat_agent_mute_set($1,$2,true)", alice, label.agent_id)).toBe(true);
  await query("savepoint no_edit");
  await expect(
    query("select change_chat_message($1,$2,'social','edit','new','Public reply')", bob, r.message),
  ).rejects.toThrow(/message_forbidden/);
  await query("rollback to no_edit");
  expect(await scalar("change_chat_message($1,$2,'social','delete')->>'deletedId'", bob, r.message)).toBe(
    r.message,
  );
});
scenario("C public names exclude staff, bots, members and developers on enable and rename", async () => {
  await replyFixture();
  await query("insert into chat_agents(owner_id,name) values($1,'Quill')", alice);
  for (const name of ["A l i c e", "Ｂｕｄｄｙ", "Rob Booker", "Q u ill", "AI Insights"]) {
    await bobSettings({ name });
    expect((await mode("ask")).status).toBe(409);
    expect((await (await bobSettings({ status: true })).json()).replies).toBe("off");
  }
  await bobSettings({ name: "Robin" });
  await mode("ask");
  expect((await bobSettings({ name: "alice" })).status).toBe(409);
});
scenario("C three per thread reset only after the owner writes, daily 20 and parallel sends", async () => {
  const t = await setupReplies(true);
  const root = await rootPost();
  const cool = () =>
    query(
      "update longboard_chat_messages set created_at=now()-interval '3 minutes' where agent_id is not null",
    );
  for (let i = 0; i < 2; i++) {
    await propose(t, root, "x".repeat(1500));
    await cool();
  }
  const pair = await Promise.all([
    call(t, "reply_under_owner_post", { message: root, text: "three" }),
    call(t, "reply_under_owner_post", { message: root, text: "four" }),
  ]);
  expect(await postedCount()).toBe(3);
  expect((await Promise.all(pair.map((x) => x.json()))).filter((x) => x.result.isError)).toHaveLength(1);
  await cool();
  await rootPost("social", alice, root);
  expect(await refuseReply(t, root)).toContain("thread");
  await rootPost("social", bob, root, "2 minutes");
  await propose(t, root);
  for (let i = 4; i < 19; i++) {
    await cool();
    await propose(t, await rootPost());
  }
  await cool();
  const roots = [await rootPost(), await rootPost()];
  await Promise.all(roots.map((message) => call(t, "reply_under_owner_post", { message, text: "twenty" })));
  expect(await postedCount()).toBe(20);
  await cool();
  expect(await refuseReply(t, roots[1])).toContain("day");
});
scenario("C a refused Post speaks to the member, not to the AI", async () => {
  const t = await setupReplies();
  const root = await rootPost();
  const d = await propose(t, root);
  await query(
    `insert into chat_ai_posts(client_id,agent_id,root_id,room,name,message_id,post_seq)
     select gen_random_uuid(),a.id,$1,'social','Robin',gen_random_uuid(),999999999
     from chat_agents a, generate_series(1,3) where a.owner_id=$2 and a.kind='personal'`,
    root,
    bob,
  );
  const refused = await draftAction(d.id);
  expect(refused.status).toBe(400);
  expect((await refused.json()).error).toBe(
    "Your bot has answered here three times. Write in the thread yourself, then tap Post again.",
  );
  expect((await list()).messages[0].draft.state).toBe("waiting");
  // Every sentence that is reworded still exists in the database, word for word.
  const { forMember } = await import("@/lib/bringAi/browser");
  const sql = (
    await Promise.all(["20270214120000_chat_ai_replies.sql", "20270217120000_chat_two_bots.sql"].map((name) => readFile(`supabase/migrations/${name}`, "utf8")))
  ).join("\n");
  for (const sentence of Object.keys(forMember)) expect(sql).toContain(sentence);
});
scenario("C admin list and pause check both roles and never disclose drafts", async () => {
  const t = await setupReplies();
  const root = await rootPost();
  await propose(t, root, "NOT FOR ADMIN");
  const path = "/api/ai/admin";
  const { POST: manageAi } = await import("@/app/api/ai/admin/route");
  const req = (body: object) =>
    manageAi(
      new Request(issuer + path, { method: "POST", body: JSON.stringify(body), headers: { origin: issuer } }),
    );
  const login = (id = alice) =>
    admin.user.mockResolvedValueOnce({
      ok: true,
      user: { id, role: "admin" },
      access: { admin: true, longboard: true },
    });
  signIn(bob, true);
  expect((await req({ list: true })).status).toBe(403);
  login(bob);
  expect((await req({ list: true })).status).toBe(403);
  login();
  const result = await (await req({ list: true })).json();
  expect(JSON.stringify(result)).not.toContain("NOT FOR ADMIN");
  const row = result.agents.find((r: { owner: string }) => r.owner === "Bob");
  expect(row).toMatchObject({ name: "Robin", replies: "ask", replies7d: 0, paused: false });
  login();
  expect((await req({ agent: row.id, paused: true })).status).toBe(200);
  expect((await list()).messages[0].draft.state).toBe("expired");
  login();
  expect((await req({ agent: row.id, paused: false })).status).toBe(200);
  expect((await read(t, "whoami")).replies).toBe("ask");
});
scenario("C two different drafts race for the last daily slot, moderator can remove the winner", async () => {
  const t = await setupReplies(true);
  const root = await rootPost();
  for (let i = 0; i < 2; i++) {
    await propose(t, root);
    await query(
      "update longboard_chat_messages set created_at=now()-interval '2 minutes' where agent_id is not null",
    );
  }
  await query(
    "insert into chat_ai_posts(client_id,agent_id,root_id,room,name) select gen_random_uuid(),a.id,gen_random_uuid(),'social',a.name from chat_agents a,generate_series(1,17) where a.owner_id=$1 and a.kind='personal'",
    bob,
  );
  await mode("ask");
  const a = await propose(t, root, "A"),
    b = await propose(t, await rootPost(), "B");
  await query(
    "update longboard_chat_messages set created_at=now()-interval '2 minutes' where agent_id is not null",
  );
  const both = await Promise.all([draftAction(a.id), draftAction(b.id)]);
  expect(await postedCount()).toBe(20);
  const results = await Promise.all(both.map((x) => x.json()));
  const win = results.find((x) => x.state === "posted");
  expect(
    await scalar(
      "change_chat_message($1,$2,'social','delete',null,null,true)->>'deletedId'",
      alice,
      win.message,
    ),
  ).toBe(win.message);
  expect(await postedCount()).toBe(20);
});
scenario("C owner_posts drops stale waiting flags before any private list", async () => {
  const t = await setupReplies();
  const root = await rootPost();
  const d = await propose(t, root);
  await query("update chat_ai_messages set created_at=now()-interval '25 hours' where id=$1", d.id);
  const posts = await read(t, "owner_posts", { limit: 200 });
  expect(posts.posts).toContainEqual(expect.objectContaining({ id: root, waiting: false }));
});
scenario("C 1500 characters can include a plain external URL", async () => {
  const t = await setupReplies(true);
  const r = await propose(t, await rootPost(), "https://bad.example".padEnd(1500, "x"));
  expect(r.state).toBe("posted");
});
scenario("C a forged personal permit cannot stamp a normal room message", async () => {
  await setupReplies(true);
  const root = await rootPost();
  await query("select set_config('chat.personal_send',gen_random_uuid()::text,true)");
  await query("savepoint forged");
  await expect(rootPost("social", bob, root)).rejects.toThrow(/agent_send_required/);
  await query("rollback to forged");
  expect(await postedCount()).toBe(0);
});
scenario("C room burst control and account bans also apply at approval", async () => {
  const t = await setupReplies();
  const root = await rootPost();
  const d = await propose(t, root);
  await rootPost("social", bob, root, "0 seconds");
  expect(await (await draftAction(d.id)).json()).toMatchObject({
    error: "Please wait a moment, then tap Post again.",
  });
  await query("update auth.users set banned_until=now()+interval '1 day' where id=$1", bob);
  expect((await draftAction(d.id)).status).toBe(403);
  expect(await postedCount()).toBe(0);
  await query("update auth.users set banned_until=null where id=$1", bob);
  expect((await list()).messages[0].draft.state).toBe("expired");
});
for (const direct of [false, true])
  scenario("F root hard deletion removes personal replies only " + direct, async () => {
    const t = await setupReplies(true),
      root = await rootPost();
    const human = await rootPost("social", alice, root);
    const r = await propose(t, root);
    if (direct) await query("delete from longboard_chat_messages where id=$1", root);
    else await scalar("change_chat_message($1,$2,'social','delete',null,null,true)", alice, root);
    expect(await scalar("(select count(*)::int from longboard_chat_messages where id=$1)", r.message)).toBe(
      0,
    );
    expect(await query("select reply_to_id from longboard_chat_messages where id=$1", human)).toEqual({
      reply_to_id: null,
    });
    expect(await postedCount()).toBe(1);
  });
scenario("F one statement may delete a root together with its personal reply", async () => {
  const t = await setupReplies(true),
    root = await rootPost();
  const human = await rootPost("social", alice, root);
  const r = await propose(t, root);
  // Clearing a room or removing an account hits both rows in the same command.
  await query("delete from longboard_chat_messages where id=any($1::uuid[])", [root, r.message, human]);
  expect(
    await scalar("(select count(*)::int from longboard_chat_messages where id=any($1::uuid[]))", [
      root,
      r.message,
      human,
    ]),
  ).toBe(0);
});
scenario("F pins keep both personal and developer names", async () => {
  const t = await setupReplies(true),
    root = await rootPost();
  const r = await propose(t, root);
  const dev = randomUUID();
  await query("insert into chat_agents(id,owner_id,name) values($1,$2,'Quill')", dev, bob);
  await query("select set_config('chat.agent_id',$1,true)", dev);
  const other = await rootPost("social", bob, root);
  for (const [id, name] of [
    [r.message, "Robin"],
    [other, "Quill"],
  ]) {
    const pin = await scalar("set_chat_room_message_pin($1,'social',$2,true)->'pins'", alice, id);
    expect(pin).toContainEqual(
      expect.objectContaining({
        messageId: id,
        authorLabel: name,
        memberId: null,
        agent: expect.objectContaining({
          id: expect.any(String),
          name,
          owner: "Bob",
          ...(name === "Robin" ? { kind: "personal" } : {}),
        }),
      }),
    );
  }
});
scenario("F thread repliers have an agent identity alone", async () => {
  const t = await setupReplies(true),
    root = await rootPost();
  const r = await propose(t, root);
  const id = await scalar("(select agent_id from longboard_chat_messages where id=$1)", r.message);
  expect(
    await scalar("(select repliers from chat_thread_summaries('social',array[$1]::uuid[]))", root),
  ).toEqual([{ agent: id, name: "Robin" }]);
});
scenario("F event snapshot includes stored agent identity", async () => {
  const t = await setupReplies(true),
    root = await rootPost();
  const r = await propose(t, root);
  const row = await query("select event_seq,agent_id from longboard_chat_messages where id=$1", r.message);
  expect(
    await scalar("chat_room_events_after('social',$1::bigint-1,10)->'rows'", String(row.event_seq)),
  ).toContainEqual(expect.objectContaining({ id: r.message, agent_id: row.agent_id }));
});
scenario("F simultaneous draft requests leave only one waiting per root", async () => {
  const t = await setupReplies(),
    root = await rootPost();
  const pair = await Promise.all(
    [1, 2].map(() => call(t, "reply_under_owner_post", { message: root, text: "Hello" })),
  );
  const results = await Promise.all(pair.map((x) => x.json()));
  expect(results.filter((x) => x.result.isError).map((x) => x.result.content[0].text)).toEqual([
    "Your owner has not looked at your last answer for this post yet.",
  ]);
  const d = (await list()).messages[0];
  await draftAction(d.id, "discard");
  expect((await propose(t, root)).state).toBe("waiting");
});
scenario("F 30 drafts per rolling day survives clearing", async () => {
  const t = await setupReplies();
  for (let i = 0; i < 30; i++) await propose(t, await rootPost());
  expect((await asBob({ clear: true })).status).toBe(200);
  const root = await rootPost();
  expect(await refuseReply(t, root)).toBe("You reached the daily limit. Please try again later.");
  await query("update chat_ai_calls set called_at=now()-interval '25 hours'");
  expect((await propose(t, root)).state).toBe("waiting");
});
for (const window of [false, true])
  scenario("F owner slow mode ignores personal rows " + window, async () => {
    const t = await setupReplies(true),
      root = await rootPost();
    const r = await propose(t, root);
    if (window) {
      await query(
        "update longboard_chat_messages set created_at=now()-interval '1 minute' where id=$1",
        r.message,
      );
      for (let i = 0; i < 29; i++) await rootPost("social", bob, null, "2 minutes");
    }
    const send = () =>
      scalar("send_chat_room_message($1,'social','Human',null,'{}',gen_random_uuid())->>'status'", bob);
    expect(await send()).toBe("sent");
    expect(await send()).toBe("rate_limited");
  });
scenario("F send rate lock precedes the root lock", async () => {
  const def = await scalar(
    "pg_get_functiondef('chat_ai_publish(uuid,uuid,text,boolean,uuid,boolean)'::regprocedure)",
  );
  expect(def).toMatch(/pg_advisory_xact_lock\(hashtextextended\('chat_send_rate:'[\s\S]+for share of r,s/);
});

scenario("Allow defaults to a separate bot and a named renewal leaves the other connected", async () => {
  const original = await freshBob();
  await bobSettings({ name: "Sam" });
  signIn(bob, true);
  const returning = await (await consentPage()).text();
  const sam = (await (await bobSettings({ status: true })).json()).botId;
  expect(returning).toContain('name="bot" value="' + sam + '"');
  expect(returning).not.toMatch(/\schecked/);
  const otherUri = "https://other.example.test/callback";
  const q = new URLSearchParams({ ...approval(), client_id: await registered([otherUri]), redirect_uri: otherUri });
  q.delete("answer");
  const visit = async () => {
    signIn(bob, true);
    return (await authorize(new Request(issuer + "/api/ai/authorize?" + q))).text();
  };
  const one = await visit();
  expect(one).toMatch(/name="bot" value="new"\s+checked/);
  expect(one).toContain("Sam again");
  async function accept(bot: string) {
    signIn(bob, true);
    const allowed = await post("/api/ai/authorize", new URLSearchParams({ ...approval(), bot }));
    const answer = await grant(returnedCode(allowed));
    expect(answer.status).toBe(200);
    return (await answer.json()).access_token;
  }
  const other = await accept("new");
  const { bots } = await (await bobSettings({ status: true })).json();
  expect(bots).toHaveLength(2);
  const botId = bots.find((bot: { name: string }) => bot.name !== "Sam").botId;
  expect((await bobSettings({ botId, name: "Luna" })).status).toBe(200);
  signIn(bob, true);
  const two = await (await consentPage()).text();
  expect(two).not.toContain('value="new"');
  expect(two).toContain("Sam again");
  expect(two).toContain("Luna again");
  expect((await asBob({ botId, send: { text: "For Luna", clientId: randomUUID() } })).status).toBe(200);
  expect((await read(original, "my_messages")).messages).toEqual([]);
  expect((await read(other, "my_messages")).messages[0].text).toBe("For Luna");
  await accept(botId);
  expect((await call(other, "whoami")).status).toBe(401);
  expect((await call(original, "whoami")).status).toBe(200);

  await bobSettings({ botId, disconnect: true });
  const offline = await visit();
  expect(offline).toContain("Luna, reconnect");
  expect(offline).toContain("A new bot. It replaces Luna and its chat.");
  expect(offline).toContain('name="replace" value="' + botId + '"');
  expect(offline).toMatch(new RegExp('name="bot" value="' + botId + '"\\s+checked'));
  const replace = (id: string) => {
    signIn(bob, true);
    return post("/api/ai/authorize", new URLSearchParams({ ...approval(), bot: "new", replace: id }));
  };
  expect((await replace(sam)).status).toBe(403);
  await query("update chat_agents set admin_paused_at=now() where id=$1", sam);
  expect(await visit()).not.toContain('value="new"');
  const refused = await replace(botId);
  expect(refused.status).toBe(403);
  expect(await refused.text()).toContain("An admin paused your bot");
  await query("update chat_agents set admin_paused_at=null where id=$1", sam);
  await accept(botId);
  expect((await (await bobSettings({ status: true, botId })).json()).name).toBe("Luna");
  await bobSettings({ botId, disconnect: true });
  expect((await replace(botId)).status).toBe(303);
  for (const id of [botId, randomUUID()]) {
    const gone = await bobSettings({ status: true, botId: id });
    expect(gone.status).toBe(410);
    expect(await gone.json()).toEqual({ error: "This bot is no longer connected." });
  }
});
