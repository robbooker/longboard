import assert from "node:assert/strict";
import { readFile, writeFile, unlink } from "node:fs/promises";
const root = new URL("../../", import.meta.url).pathname;
let source = await readFile(new URL("chat-mobile-fixture.mjs", import.meta.url), "utf8");
source = source.slice(0, source.indexOf("function user(p)")) + `\nexport {db};`;
const target = new URL(`.chat-short-seller-postcards-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try {
  ({ db } = await import(target.href));
} finally {
  await unlink(target);
}
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const file = async (path) => readFile(`${root}/supabase/${path}`, "utf8");
const day = "2026-12-14";
const post = async (kind = "score") =>
  (
    await one(
      "select post_chat_short_seller_postcard($1,$2,'Three higher',jsonb_build_object('kind',$2::text)) r",
      [day, kind],
    )
  ).r;
const privileges = await one(`select
 has_table_privilege('authenticated','chat_short_seller_postcards','select') member_read,
 has_table_privilege('anon','chat_short_seller_postcards','insert') anon_write,
 has_table_privilege('service_role','chat_short_seller_postcards','update') service_update,
 has_function_privilege('authenticated','post_chat_short_seller_postcard(date,text,text,jsonb)','execute') member_post,
 has_function_privilege('anon','short_seller_postcard_stocks(date,timestamptz)','execute') anon_read,
 has_function_privilege('service_role','post_chat_short_seller_postcard(date,text,text,jsonb)','execute') service_post,
 relrowsecurity rls from pg_class where oid='chat_short_seller_postcards'::regclass`);
assert.deepEqual(privileges, {
  member_read: false,
  anon_write: false,
  service_update: false,
  member_post: false,
  anon_read: false,
  service_post: true,
  rls: true,
});
let seq = 800000;
const alert = (time, body) =>
  db.query("select ingest_chat_gainers_alert('-100',$1,$2,$3)", [seq++, day + "T" + time + "Z", body]);
await alert("12:30", "🚨 QZZQ (+20%) Pre-Market\nExtended Price: $2.00\nPrice: $1.00\nVolume: 40,000");
await alert("15:00", "🚨 QZZQ (+30%)\nPrice: $3.00\nVolume: 150,000");
await alert("15:02", "🚨 QXZX (+30%)\nPrice: $5.00\nVolume: 149,999");
await alert("21:02", "🚨 QXZX (+40%) After-Hours\nExtended Price: $6.00\nVolume: 250,000");
await db.exec("set role service_role");
assert.deepEqual(
  (
    await db.query("select ticker,price::float8,alerts from short_seller_postcard_stocks($1,$2)", [
      day,
      day + "T21:00Z",
    ])
  ).rows,
  [{ ticker: "QZZQ", price: 2, alerts: 2 }],
);
const forge =
  "insert into longboard_chat_messages(room_slug,author_label,body,bot_slug) values('shortscout','Booker Bot','fake','ss-postcard')";
await assert.rejects(db.query(forge), /invalid_short_seller_postcard/);
const pair = await Promise.all([post(), post("top")]);
assert.equal(pair.filter((x) => x.posted).length, 1);
const id = pair.find((x) => x.posted).messageId;
assert.equal((await post("close")).reason, "gap");
assert.equal(
  (await one("select author_label from longboard_chat_messages where id=$1", [id])).author_label,
  "Booker Bot",
);
await db.exec("reset role");
for (const table of ["chat_room_mentions", "chat_agent_mentions", "chat_message_tags"]) {
  assert.equal((await one(`select count(*)::int n from ${table} where message_id=$1`, [id])).n, 0);
}
assert.equal((await one("select count(*)::int n from chat_push_jobs where source_id=$1", [id])).n, 0);
await db.exec(
  "update longboard_chat_room_state set is_open=false,paused_at=now(),paused_by='00000000-0000-4000-8000-000000000001' where room_slug='shortscout'",
);
await assert.rejects(
  db.query("select post_chat_short_seller_postcard('2026-12-15','top','Paused',$1)", [
    JSON.stringify({ kind: "top" }),
  ]),
  /longboard_chat_paused/,
);
assert.equal((await one("select count(*)::int n from chat_short_seller_postcards")).n, 1);
await db.exec(
  "update longboard_chat_room_state set is_open=true,paused_at=null,paused_by=null where room_slug='shortscout'",
);
await assert.rejects(
  db.query("update longboard_chat_messages set body='fake' where id=$1", [id]),
  /invalid_short_seller_postcard/,
);
const age = (hours) =>
  db.query("update chat_short_seller_postcards set created_at=now()-$1*interval '1 hour'", [hours]);
await age(1);
const kind = (await one("select kind from chat_short_seller_postcards")).kind;
assert.equal((await post(kind)).reason, "repeat");
await age(2);
assert.ok((await post(kind)).posted);
await age(1);
assert.ok((await post("close")).posted);
await age(3);
assert.equal((await post("close")).reason, "repeat");
await db.exec(await file("rollbacks/20270304120000_chat_short_seller_postcards.down.sql"));
assert.equal(
  (await one("select count(*)::int n from longboard_chat_messages where bot_slug='ss-postcard'")).n,
  0,
);
await assert.rejects(db.query(forge), /actor_check/);
await db.exec((await file("migrations/20270304120000_chat_short_seller_postcards.sql")) + "\n-- replay");
assert.ok((await post()).posted);
console.log("chat-short-seller-postcards-database: ok");
await db.close();
