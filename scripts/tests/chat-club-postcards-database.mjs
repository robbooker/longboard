import assert from "node:assert/strict";
import { readFile, writeFile, unlink } from "node:fs/promises";
const root = new URL("../../", import.meta.url).pathname;
let source = await readFile(new URL("chat-mobile-fixture.mjs", import.meta.url), "utf8");
source = source.slice(0, source.indexOf("function user(p)")) + `\nexport {db};`;
const target = new URL(`.chat-club-postcards-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try {
  ({ db } = await import(target.href));
} finally {
  await unlink(target);
}
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const file = async (path) => readFile(`${root}/supabase/${path}`, "utf8");
const day = "2027-01-04";
const post = async (kind = "update", ticker = "QZZQ") =>
  (
    await one("select post_chat_club_postcard($1,$2,$3,'QZZQ moved +5%', '{}'::jsonb,300) r", [
      day,
      kind,
      ticker,
    ])
  ).r;
assert.equal((await post()).reason, "no_pick");
await one("select post_chat_club_pick($1,'QZZQ','auto','QZZQ','{}')", [day]);
assert.equal((await post()).reason, "gap");
await db.exec("update chat_club_picks set created_at=now()-interval '4 hours' where ticker='QZZQ'");
assert.equal((await post("update", "ZZZX")).reason, "no_pick");
// A lookup with no float keeps the old number and the date it was read.
await one("select save_chat_gainers_float('QZZQ',5000000)");
await db.exec("update chat_gainers_facts set float_seen_at='2026-12-01',float_checked_at='2026-12-01' where ticker='QZZQ'");
await one("select save_chat_gainers_float('QZZQ',null)");
assert.deepEqual(
  await one("select float_shares::int f, float_seen_at='2026-12-01' old, float_checked_at>now()-interval '1 minute' checked from chat_gainers_facts where ticker='QZZQ'"),
  { f: 5000000, old: true, checked: true },
);
const privileges = await one(`select
 has_table_privilege('authenticated','public.chat_club_postcards','select') as member_read,
 has_table_privilege('service_role','public.chat_club_postcards','update') as service_write,
 has_function_privilege('anon','public.post_chat_club_postcard(date,text,text,text,jsonb,integer)','execute') as anon_post,
 has_function_privilege('service_role','public.post_chat_club_postcard(date,text,text,text,jsonb,integer)','execute') as service_post`);
assert.deepEqual(privileges, {
  member_read: false,
  service_write: false,
  anon_post: false,
  service_post: true,
});
const pair = await Promise.all([post(), post()]);
const message = pair.find((x) => x.posted).messageId;
assert.equal((await one("select queue_chat_club_pick_push($1) n", [message])).n, 0);
for (const table of ["chat_club_picks", "chat_room_mentions"]) {
  assert.equal((await one(`select count(*)::int n from ${table} where message_id=$1`, [message])).n, 0);
}
assert.equal(pair.filter((x) => x.posted).length, 1);
assert.equal((await post("today", null)).reason, "gap");
const age = (hours) =>
  db.query("update chat_club_postcards set created_at=now()-$1*interval '1 hour'", [hours]);
await age(3);
assert.equal((await post()).reason, "repeat");
assert.ok((await post("today", null)).posted);
await age(1);
assert.equal((await post("today", null)).reason, "repeat");
await age(3);
const again = await post("today", null);
assert.ok(again.posted);
await age(1);
assert.equal((await post("float", null)).reason, undefined);
await age(1);
assert.equal((await post("float", null)).reason, "repeat");
// A newer alert joins: comparison cards may go again, a stock's own card may not.
await one("select post_chat_club_pick($1,'QXZX','admin','QXZX','{}')", [day]);
await db.exec("update chat_club_picks set created_at=now()-interval '10 minutes' where ticker='QXZX'");
assert.equal((await post()).reason, "repeat");
const fresh = await post("float", null);
assert.ok(fresh.posted);
await db.exec("update chat_club_postcards set created_at=now()-interval '6 minutes' where created_at>now()-interval '5 minutes'");
assert.equal((await post("float", null)).reason, "repeat");
await db.query("delete from longboard_chat_messages where id=$1", [fresh.messageId]);
await db.query("delete from longboard_chat_messages where id=$1", [again.messageId]);
assert.equal((await one("select count(*)::int n from chat_club_postcards")).n, 3);
await assert.rejects(
  db.query(
    "insert into longboard_chat_messages(room_slug,author_label,body,bot_slug) values('club','Booker Stock Club','fake','club')",
  ),
  /club_read_only/,
);
await db.exec(await file("rollbacks/20270303120000_chat_club_postcards.down.sql"));
assert.equal((await one("select count(*)::int n from longboard_chat_messages where bot_slug='club'")).n, 2);
await db.exec((await file("migrations/20270303120000_chat_club_postcards.sql")) + "\n-- reapply");
console.log("chat-club-postcards-database: ok");
await db.close();
