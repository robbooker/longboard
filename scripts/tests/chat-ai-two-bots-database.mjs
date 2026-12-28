import assert from "node:assert/strict";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const name = "20270217120000_chat_two_bots";
process.env.CHAT_FIXTURE_DEFER_MIGRATIONS = name + ".sql";
const source = await readFile(new URL("chat-mobile-fixture.mjs", import.meta.url), "utf8");
const target = new URL(".two-" + process.pid + ".mjs", import.meta.url);
await writeFile(target, source.slice(0, source.indexOf("function user(p)")) + "export {db,people,scoutId};");
let fixture;
try {
  fixture = await import(target.href);
} finally {
  await unlink(target);
}
const {
  db,
  people: [alice, bob],
  scoutId,
} = fixture;
const query = async (sql, ...params) => (await db.query(sql, params)).rows;
const value = async (sql, ...params) => (await query("select " + sql + " as v", ...params))[0].v;
const save = (actor, patch, bot) =>
  bot === undefined
    ? value("chat_ai_settings($1,false,true,true,$2)", actor, patch)
    : value("chat_ai_settings($1,false,true,true,$2,$3)", actor, patch, bot);
const chat = (action, bot) =>
  bot === undefined
    ? value("chat_ai_private($1,false,true,true,$2)", bob.id, action)
    : value("chat_ai_private($1,false,true,true,$2,$3)", bob.id, action, bot);
const call = (token, tool, args = {}) => value("chat_ai_call($1,false,$2,$3)", token, tool, args);
const claim = (attempt, bot) => value("chat_ai_wake_claim($1,false,$2,$3)", bob.id, attempt, bot);
const redirect = "https://example.test/callback";
const resource = "https://chat.robbooker.com/api/ai/mcp";
const challenge = "x".repeat(43);
await value("chat_ai_register('test','Test',$1,'address')", [redirect]);
async function allow(actor, bot, proof = challenge) {
  const hash = randomUUID();
  const result = await save(
    actor,
    { consent: { hash, client_id: "test", redirect_uri: redirect, resource, code_challenge: proof } },
    bot,
  );
  return { hash, result, proof };
}
async function exchange(hash, proof = challenge) {
  const token = randomUUID();
  assert.equal(
    await value(
      "chat_ai_exchange(false,'test',$1,$2,$3,$4,$5,$6)",
      resource,
      hash,
      redirect,
      proof,
      token,
      randomUUID(),
    ),
    true,
  );
  return token;
}
const status = { status: true };
const send = (text) => ({ send: { text, clientId: randomUUID() } });
await save(bob.id, { name: "Sam" });
const sam = await exchange((await allow(bob.id)).hash);
await chat(send("old history"));
const up = await readFile("supabase/migrations/" + name + ".sql", "utf8");
const down = await readFile("supabase/rollbacks/" + name + ".down.sql", "utf8");
await db.exec(up);
await db.exec(down);
await db.exec("-- reapply\n" + up);
for (const role of ["anon", "authenticated"]) {
  assert.deepEqual(
    await query(
      "select proname from pg_proc where proname like 'chat_ai_%' and has_function_privilege($1,oid,'execute')",
      role,
    ),
    [],
  );
}
const first = (await save(bob.id, status)).botId;
assert.equal(await value("has_function_privilege('service_role','chat_ai_resolve(uuid,uuid)','execute')"), false);
assert.equal(await value("has_function_privilege('service_role','chat_ai_private(uuid,boolean,boolean,boolean,jsonb,uuid)','execute')"), true);
assert.equal((await chat({ list: {} })).messages[0].text, "old history");
assert.equal((await save(bob.id, status)).originalBot, true);
assert.ok((await call(sam, "whoami")).owner);
assert.equal((await save(bob.id, { name: "Sam" })).name, "Sam");
assert.match(
  await value(
    "pg_get_functiondef('chat_ai_settings(uuid,boolean,boolean,boolean,jsonb,text)'::regprocedure)",
  ),
  /from public.chat_accounts where id=actor for update;[\s\S]+array_agg/,
);
assert.equal((await save(bob.id, status)).lastHost, "example.test");
const definition = (fn) => value("pg_get_functiondef($1::regprocedure)", fn);
assert.match(await definition("guard_chat_buddy_source(uuid,text,timestamptz)"),
  /longboard_chat_messages where id=source for update[\s\S]+chat_accounts where id=account for share/);
for (const fn of ["chat_ai_call(text,boolean,text,jsonb)", "chat_ai_resolve(uuid,uuid)"]) {
  const body = await definition(fn);
  assert.match(body, /pg_advisory_xact_lock.*chat_ai_owner:/);
  assert.doesNotMatch(body, /chat_accounts[^;]*for (update|share)/i);
}
await db.exec("begin");
for (const count of [1, 2]) {
  const [one, two] = await Promise.all([allow(alice.id, "new"), allow(alice.id, "new")]);
  assert.ok(one.result.botId);
  assert.equal(two.result.botId, one.result.botId);
  assert.equal(await value("(select count(*)::int from chat_agents where owner_id=$1 and kind='personal')", alice.id), count);
  await exchange(one.hash);
  assert.equal(await value("exists(select from chat_ai_codes where hash=$1)", two.hash), false);
  assert.equal((await save(alice.id, status)).bots.length, count);
}
await db.exec("rollback");
await query("update chat_agents set admin_paused_at=now() where id=$1", first);
assert.equal((await allow(bob.id, "new")).result.reason, "admin_paused");
await query("update chat_agents set admin_paused_at=null where id=$1", first);
// Multiple callbacks on the same client. Only a successful exchange moves the default.
await db.exec("begin");
const otherUri = "https://other.example.test:9443/back";
await query("update chat_ai_clients set redirect_uris=array_append(redirect_uris,$1) where client_id='test'", otherUri);
const hash = randomUUID();
await save(bob.id, { consent: { hash, client_id: "test", redirect_uri: otherUri, resource, code_challenge: challenge } }, first);
assert.equal((await save(bob.id, {})).lastHost, "example.test");
assert.equal(await value("chat_ai_exchange(false,'test',$1,$2,$3,$4,$5,$6)",
  resource, hash, otherUri, challenge, randomUUID(), randomUUID()), true);
await save(bob.id, { disconnect: true }, first);
assert.equal((await save(bob.id, {})).disconnected[0].lastHost, "other.example.test");
await db.exec("rollback");
const race = await Promise.all([allow(bob.id, "new"), allow(bob.id, "new", "y".repeat(43))]);
assert.equal(race.filter((r) => r.result?.reason === "full").length, 1);
const winner = race.find((r) => r.result?.botId);
const second = winner.result.botId;
const muse = await exchange(winner.hash, winner.proof);
assert.equal((await allow(bob.id, "new")).result.reason, "full");
await assert.rejects(
  query("insert into chat_agents(owner_id,name,kind) values($1,'Third','personal')", bob.id),
  /two bots already/,
);
assert.equal((await save(bob.id, { name: "SAM" }, second)).reason, "name_taken");
await save(bob.id, { name: "Luna" }, second);
await save(bob.id, { picture: "🌙" }, second);
await save(bob.id, { rooms: { social: false } }, second);
const list = (await save(bob.id, status)).bots;
assert.deepEqual(
  list.map((b) => b.name),
  ["Sam", "Luna"],
);
assert.equal(list[1].picture, "🌙");
assert.ok(!list[0].disabledRooms.includes("social") && list[1].disabledRooms.includes("social"));
await save(bob.id, { rooms: { social: true } }, second);
assert.equal(await chat({ list: {} }), null);
assert.equal(await save(bob.id, { paused: true }), null);
const foreign = (await save(alice.id, { name: "Other" })).botId;
const attempt = randomUUID();
for (const bad of [foreign, randomUUID()]) {
  for (const helper of ["connection_settings", "settings_before_replies", "one_settings"])
    assert.equal(await value(`chat_ai_${helper}($1,false,true,true,$2,$3)`, bob.id, { name: "Wrong" }, bad), null);
  assert.equal(await value("chat_ai_resolve($1,$2)", bob.id, bad), null);
  assert.equal(await value("chat_ai_private_before_replies($1,false,true,true,$2,$3)", bob.id, {list:{}}, bad), null);
  for (const patch of [
    status,
    { paused: true },
    { disconnect: true },
    { rooms: { social: false } },
    { replies: "ask" },
    { picture: "🌵" },
    { name: "Wrong" },
    { wakeRemove: true },
  ])
    assert.equal(await save(bob.id, patch, bad), null);
  assert.equal((await allow(bob.id, bad)).result, null);
  for (const action of [
    { list: {} },
    send("wrong"),
    { clear: true },
    { read: 1 },
    { retry: true },
    { draft: { id: randomUUID(), action: "post" } },
  ])
    assert.equal(await chat(action, bad), null);
  assert.equal(await claim(attempt, bad), null);
  assert.equal(await value("chat_ai_state($1,false,$2,null)", bob.id, bad), "ended");
}
const wake = { host: "api2.cursor.sh", wake: { address: "https://api2.cursor.sh/test", key: randomUUID() } };
for (const id of [first, second]) await save(bob.id, wake, id);
// A legacy page can still send and claim a wake when only the newer bot is connected.
await db.exec("begin");
await save(bob.id, { disconnect: true }, first);
assert.equal((await save(bob.id, status)).botId, second);
assert.equal((await save(bob.id, { picture: "🌵" })).botId, second);
const legacy = await chat(send("old page"));
assert.ok(legacy.attempt);
assert.ok(await value("chat_ai_wake_claim($1,false,$2)", bob.id, legacy.attempt));
assert.equal((await chat({ list: {} }, second)).messages[0].text, "old page");
await db.exec("rollback");
const a = await chat(send("first only"), first);
assert.ok(a.attempt);
assert.ok((await chat({ retry: true }, first)).knockIn > 0);
assert.equal(await claim(a.attempt, foreign), null);
assert.equal(await claim(a.attempt, second), null);
assert.ok(await claim(a.attempt, first));
await chat({ finish: a.attempt, failure: null }, first);
const b = await chat(send("second only"), second);
assert.ok(b.attempt);
assert.ok(await claim(b.attempt, second));
await chat({ finish: b.attempt, failure: null }, second);
await db.exec("begin");
for (const id of [first, second]) {
  assert.equal((await chat(send("more"), id)).delivery, "accepted");
  assert.ok((await chat({ list: {} }, id)).knockIn > 5000);
}
await db.exec("rollback");
assert.deepEqual(
  (await call(muse, "my_messages")).messages.map((m) => m.text),
  ["second only"],
);
assert.ok((await call(muse, "send_to_owner", { text: "wrong", reply_to: a.message.id })).error);
assert.equal((await call(sam, "my_messages")).messages.length, 2);
assert.ok((await call(sam, "send_to_owner", { text: "private", reply_to: a.message.id })).sent);
assert.deepEqual(
  (await call(muse, "my_messages")).messages.map((m) => m.text),
  ["second only"],
);
for (const id of [first, second]) {
  await save(bob.id, { replies: "ask" }, id);
  await save(bob.id, { replies: "post" }, id);
}
await query(
  "update longboard_chat_messages set created_at=now()-interval '2 days' where member_id=$1",
  bob.member.id,
);
const human = async (text, parent = null) =>
  (
    await query(
      "insert into longboard_chat_messages(member_id,guest_id,author_label,room_slug,body,reply_to_id,created_at) values($1,$1,'Bob','social',$2,$3,now()-interval '1 hour') returning id",
      bob.member.id,
      text,
      parent,
    )
  )[0].id;
const root = await human("My post");
const reply = (token, message) =>
  call(token, "reply_under_owner_post", { message, text: "Sibling words @Luna" });
const stranger = (
  await query(
    "insert into longboard_chat_messages(member_id,guest_id,author_label,room_slug,body,reply_to_id) values($1,$1,'Alice','social','@Luna help',$2) returning id",
    alice.member.id,
    root,
  )
)[0].id;
assert.ok((await reply(muse, stranger)).error);
await db.exec("begin");
await save(bob.id, { name: "My Bot" }, first);
await save(bob.id, { name: "My Bot 2" }, second);
const names = await human("Two names");
assert.equal((await reply(muse, names)).state, "posted");
await query("update longboard_chat_messages set created_at=now()-interval '1 minute' where agent_id=$1", second);
await human("@My Bot 2 tell me more", names);
assert.match((await reply(sam, names)).error, /by name/);
await human("@My Bot, and @My Bot 2", names);
assert.equal((await reply(sam, names)).state, "posted");
await db.exec("rollback");

await db.exec("begin");
await save(bob.id, { rooms: { social: false } }, second);
await save(bob.id, { disconnect: true }, second);
const alone = await save(bob.id, status);
assert.deepEqual(alone.bots.map(x => x.botId), [first]);
assert.deepEqual(alone.disconnected, [{ botId: second, name: "Luna", picture: "🌙" }]);
assert.equal(alone.replacementId, second);
assert.equal((await save(bob.id, { paused: true })).botId, first);
assert.equal((await save(bob.id, { paused: false })).paused, false);
assert.equal((await chat({ list: {} })).messages[0].text, "old history");
assert.equal((await reply(sam, stranger)).state, "posted");
await query("update chat_agents set admin_paused_at=now() where id=$1", second);
assert.equal((await allow(bob.id, "new")).result.reason, "admin_paused");
await query("update chat_agents set admin_paused_at=null where id=$1", second);
await exchange((await allow(bob.id, second)).hash);
const back = await save(bob.id, status, second);
assert.equal(back.name, "Luna");
assert.equal(back.picture, "🌙");
assert.equal(back.replies, "post");
assert.ok(back.disabledRooms.includes("social"));
assert.equal((await chat({ list: {} }, second)).messages[0].text, "second only");
await db.exec("rollback");
const posted = await reply(sam, root);
assert.equal(posted.state, "posted");
assert.ok((await reply(muse, posted.message)).error);
assert.match((await reply(muse, root)).error, /by name/);
assert.ok(!JSON.stringify(await call(muse, "read_thread", { message: root })).includes("Sibling words"));
await human("@Lunatic?", root);
assert.match((await reply(muse, root)).error, /by name/);
await human("@Luna please check", root);
await query(
  "update longboard_chat_messages set created_at=now()-interval '1 minute' where id=$1",
  posted.message,
);
assert.equal((await reply(muse, root)).state, "posted");
await query(
  "insert into chat_ai_posts(client_id,agent_id,root_id,room,name) select gen_random_uuid(),$1,gen_random_uuid(),'social','Sam' from generate_series(1,18)",
  first,
);
assert.match((await reply(muse, await human("Again"))).error, /20 public/);
await save(bob.id, { replies: "ask" }, second);
await query("delete from chat_ai_posts where message_id is null");
for (const [n, tool, count, age, test] of [
  [60, "read_room", 0, 0, "my_messages"],
  [1500, "my_messages", 0, 120, "my_messages"],
  [2000, "whoami", 0, 120, "owner_posts"],
  [1, "read_room", 10000, 120, "read_room"],
  [30, "reply_under_owner_post", 0, 120, "reply_under_owner_post"],
]) {
  await query("delete from chat_ai_calls");
  await query(
    "insert into chat_ai_calls(agent_id,tool,messages,called_at,draft_created) select $1,$2,$3,now()-make_interval(secs=>$4),true from generate_series(1,$5::int)",
    first,
    tool,
    count,
    age,
    n,
  );
  assert.match(
    (await call(muse, test, { room: "social", message: root, text: "draft" })).error,
    /limit|minute/,
  );
}
await query("delete from chat_ai_calls");
const draft = await reply(muse, await human("A draft for Luna"));
assert.equal(draft.state, "waiting");
assert.equal(await chat({ draft: { id: draft.id, action: "post" } }, first), null);
assert.equal((await chat({ draft: { id: draft.id, action: "discard" } }, second)).state, "discarded");
await exchange((await allow(bob.id, second)).hash);
assert.equal(await call(muse, "whoami"), null);
assert.ok((await call(sam, "whoami")).owner);
for (const bot of [undefined, "new"]) await exchange((await allow(scoutId, bot)).hash);
await query(
  "insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$2)",
  bob.id,
  scoutId,
);
assert.ok(await value("chat_merge_linked_profile($1)->>'mergeId'", bob.id));
assert.deepEqual(
  (await save(bob.id, status)).bots.map((b) => b.botId),
  [first, second],
);
assert.equal(await save(scoutId, status).then((r) => r?.reason), "open_chat");
await save(bob.id, { disconnect: true }, second);
const replacement = await allow(bob.id, "new");
assert.ok(replacement.result.botId && replacement.result.botId !== second);
assert.ok((await call(sam, "whoami")).owner);
assert.deepEqual((await chat({ list: {} }, replacement.result.botId)).messages, []);
await db.close();
console.log(
  "PASS two bots, migration and rollback, ownership, slot race, shared limits, isolation, renewal, merge and replacement",
);
