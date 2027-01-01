import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, unlink } from "node:fs/promises";

const root = new URL("../../", import.meta.url).pathname;
let source = await readFile(new URL("chat-mobile-fixture.mjs", import.meta.url), "utf8");
source = source.slice(0, source.indexOf("function user(p)")) + `\nexport {db,people};`;
const target = new URL(`.chat-sol-alerts-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try {
  ({ db, people } = await import(target.href));
} finally {
  await unlink(target);
}
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const ingest = async (ticker, offset = 0) =>
  (
    await one("select ingest_chat_sol_alert($1,'OPEN',now()+$2*interval '1 second',$3,$4,null) result", [
      ticker,
      offset,
      randomUUID(),
      randomUUID(),
    ])
  ).result;
const scout = (await one("select user_id from longboard_chat_members where display_name='Scout Tester'")).user_id;
await db.query(
  "insert into chat_push_subscriptions(account_id,endpoint,p256dh,auth,preview_mode) values($1,'https://web.push.apple.com/test','k','a','message')",
  [scout],
);
const rooms = ["sol-alerts", "shortscout", "ic-chat"];
const unread = async () =>
  (await one("select chat_room_unread($1,$2::text[]) r", [scout, rooms])).r.roomMessageCounts;
const before = await unread();
const first = await ingest("WSHP", -300);
const after = await unread();
for (const room of rooms) assert.equal(after[room], (before[room] ?? 0) + 1, room);
assert.equal(first.posted, true);
const count = async (table) => (await one(`select count(*)::int n from ${table}`)).n;
assert.equal((await one("select chat_account_has_room($1,'sol-alerts') yes", [scout])).yes, true);
assert.equal((await one("select chat_account_has_room($1,'sol-alerts') yes", [people[1].id])).yes, false);
assert.deepEqual((await one("select chat_account_rooms($1,array['sol-alerts']) rooms", [scout])).rooms, [
  "sol-alerts",
]);
const ledger = await one("select * from chat_sol_alerts");
assert.equal(first.messageId, ledger.message_id);
const ids = [first.messageId, ledger.shortscout_message_id, ledger.ic_message_id];
assert.equal(ledger.received_at - ledger.signal_at, 300000);
assert.equal(
  (
    await one(
      "select count(*)::int n from longboard_chat_messages m join chat_sol_alerts a on m.created_at=a.received_at where m.id=any($1)",
      [ids],
    )
  ).n,
  3,
);
assert.equal(
  (
    await one(
      "select id from longboard_chat_messages where room_slug='shortscout' order by created_at desc limit 1",
    )
  ).id,
  ids[1],
);
await db.query(
  "select save_chat_sol_authentication(email_id,svix_id,jsonb_build_object('dmarc','pass')) from chat_sol_alerts",
);
assert.equal((await one("select authentication from chat_sol_alerts")).authentication.dmarc, "pass");
const posts = (
  await db.query(
    "select room_slug,body,bot_slug from longboard_chat_messages where id=any($1) order by room_slug",
    [ids],
  )
).rows;
assert.deepEqual(
  posts.map((p) => p.room_slug),
  ["ic-chat", "shortscout", "sol-alerts"],
);
assert(
  posts.every(
    (p) =>
      p.bot_slug === "options" &&
      p.body === posts[0].body &&
      /^SOL Alert: WSHP, OPEN signal at \d+:\d\d:\d\d [AP]M ET$/.test(p.body),
  ),
);
const bells = (await db.query("select message_id from chat_room_mentions where message_id=any($1)", [ids])).rows;
assert(bells.length && bells.every((b) => b.message_id === first.messageId));
assert.equal(
  await count("chat_push_jobs j join chat_room_mentions n on j.source_id=n.id where n.room_slug='sol-alerts'"),
  1,
);
await db.query(
  "insert into chat_room_notification_levels(account_id,room_slug,level) values($1,'sol-alerts','mentions')",
  [scout],
);
assert.deepEqual(
  (
    await one(
      "select ingest_chat_sol_alert(ticker,kind,signal_at,'retry','retry',null) result from chat_sol_alerts",
    )
  ).result,
  { duplicate: true },
);
assert.equal((await ingest("LATE", -601)).skipped_reason, "late");
assert.equal((await ingest("EARLY", 121)).skipped_reason, "future");
assert.equal(await count("longboard_chat_messages where bot_slug='options'"), 3);
await assert.rejects(
  db.query(
    "insert into longboard_chat_messages(room_slug,author_label,body,bot_slug) values('sol-alerts','SOL Alerts','test','options')",
  ),
  /sol_read_only/,
);
await db.query(
  "insert into longboard_chat_reactions(message_id,guest_id,active) select $1,id,true from longboard_chat_members where user_id=$2",
  [first.messageId, scout],
);
for (const [room, parent] of [
  ["shortscout", ids[1]],
  ["ic-chat", ids[2]],
]) {
  await db.query(
    "insert into longboard_chat_messages(room_slug,guest_id,member_id,author_label,body,reply_to_id) select $1,id,id,display_name,'Reply',$2 from longboard_chat_members where user_id=$3",
    [room, parent, scout],
  );
}
const name = "20270218120000_chat_sol_alerts";
const down = await readFile(`${root}supabase/rollbacks/${name}.down.sql`, "utf8");
const up = await readFile(`${root}supabase/migrations/${name}.sql`, "utf8");
await assert.rejects(db.exec(down), /sol_copies_have_replies/);
await db.exec("rollback");
assert.equal(await count("chat_sol_alerts where posted"), 1);
const replies = (
  await db.query("select id from longboard_chat_messages where reply_to_id=any($1)", [ids])
).rows.map((r) => r.id);
assert.equal(replies.length, 2);
const moderate = async (actor, id, room, action = "delete") =>
  (await one("select change_chat_message($1,$2,$3,$4,null,null,true,null) result", [actor, id, room, action]))
    .result;
await db.exec("set role service_role");
for (const [i, room] of rooms.entries()) {
  await assert.rejects(moderate(scout, ids[i], room), /message_forbidden/);
  await assert.rejects(moderate(people[0].id, ids[i], room, "edit"), /message_forbidden/);
}
assert.equal((await moderate(people[0].id, ids[1], "shortscout")).solRemoved, true);
await db.exec("reset role");
assert.equal((await one("select count(*)::int n from longboard_chat_messages where id=any($1)", [ids])).n, 0);
assert.equal(
  (
    await one(
      "select count(*)::int n from longboard_chat_messages where id=any($1) and reply_to_id is null and body='Reply'",
      [replies],
    )
  ).n,
  2,
);
assert.equal(await count("chat_sol_alerts where removed_at is not null and posted"), 1);
assert.deepEqual(
  (
    await one(
      "select ingest_chat_sol_alert(ticker,kind,signal_at,'retry','retry',null) result from chat_sol_alerts where removed_at is not null",
    )
  ).result,
  { duplicate: true },
);
assert.equal(await count("longboard_chat_messages where bot_slug='options'"), 0);

for (let i = 0; i < 29; i++) assert.equal((await ingest("TEST", -i)).posted, true);
assert.equal((await ingest("LIMIT")).skipped_reason, "flood");
assert.equal(await count("longboard_chat_messages where bot_slug='options'"), 87);
assert.equal(
  await count("chat_push_jobs j join chat_room_mentions n on j.source_id=n.id where n.room_slug='sol-alerts'"),
  0,
);
for (const room of ["sol-alerts", "ic-chat"]) {
  const id = (
    await one("select id from longboard_chat_messages where bot_slug='options' and room_slug=$1 limit 1", [room])
  ).id;
  assert.equal((await moderate(people[0].id, id, room)).solRemoved, true);
}
assert.equal(await count("longboard_chat_messages where bot_slug='options'"), 81);
await db.query("select log_chat_sol_inbox('bad','test@example.test','failed','dmarc')");
assert.equal(await count("chat_sol_inbox_log where reason='dmarc'"), 1);
await db.query(
  "select log_chat_sol_inbox(i::text,'test@example.test',repeat('x',310)) from generate_series(1,102) i",
);
assert.equal(await count("chat_sol_inbox_log where length(subject)=300"), 100);
assert.equal(await count("chat_sol_inbox_log where email_id in ('1','2')"), 0);
assert.equal(
  (
    await one(
      "select has_function_privilege('authenticated','ingest_chat_sol_alert(text,text,timestamptz,text,text,jsonb)','execute') ok",
    )
  ).ok,
  false,
);
// The BSC Inner Circle room (20270226120000) changed the same functions later; it comes off first.
// Restore the personal AI room reader before checking the earlier room migrations.
await db.exec(await readFile(`${root}supabase/rollbacks/20270304120000_chat_short_seller_postcards.down.sql`, "utf8"));
await db.exec(await readFile(`${root}supabase/rollbacks/20270303120000_chat_club_postcards.down.sql`, "utf8"));
await db.exec(await readFile(`${root}supabase/rollbacks/20270226120000_chat_inner_circle_room.down.sql`, "utf8"));
// The mobile fixture caches identical SQL strings, so mark each deliberate replay.
await db.exec("-- retry rollback\n" + down);
assert.equal(await count("longboard_chat_room_state where room_slug='sol-alerts'"), 0);
await assert.rejects(
  db.exec(up.replace(",'options-alerts'$q$", ",'drift'$q$")),
  /expected 1 matches in change_chat_message/,
);
await db.exec("rollback");
await db.exec("-- reapply\n" + up);
assert.equal((await ingest("AGAIN")).posted, true);

// Each case uses a fresh signal. Only open destinations get ledger IDs and messages.
for (const [ticker, paused] of [
  ["NOSS", ["shortscout"]],
  ["NOIC", ["ic-chat"]],
  ["SOLO", ["shortscout", "ic-chat"]],
  ["STOP", ["sol-alerts"]],
]) {
  await db.query(
    "update longboard_chat_room_state set is_open=false,paused_at=now(),paused_by=$1 where room_slug=any($2)",
    [people[0].id, paused],
  );
  const result = await ingest(ticker);
  const row = await one("select * from chat_sol_alerts where ticker=$1", [ticker]);
  const expected = paused.includes("sol-alerts") ? [] : rooms.filter((room) => !paused.includes(room));
  assert.equal(result.posted, expected.length > 0);
  assert.equal(row.posted, result.posted);
  if (!expected.length) {
    assert.equal(result.skipped_reason, "paused");
    assert.equal(row.skipped_reason, "paused");
  }
  assert.deepEqual([...(result.rooms ?? [])].sort(), [...expected].sort());
  const saved = [row.message_id, row.shortscout_message_id, row.ic_message_id];
  const actual = (await db.query(
    "select id,room_slug from longboard_chat_messages where body like $1", ["SOL Alert: "+ticker+",%"],
  )).rows;
  assert.equal(actual.length, expected.length);
  for (const [i, room] of rooms.entries()) {
    assert.equal(saved[i] !== null, expected.includes(room));
    assert.equal(saved[i], actual.find((post) => post.room_slug === room)?.id ?? null);
  }
  if (expected.length === 2) {
    const deletion = await moderate(people[0].id, saved[0], "sol-alerts");
    assert.deepEqual(deletion.rooms, expected);
    assert.equal((await one("select count(*)::int n from longboard_chat_messages where id=any($1)", [saved])).n, 0);
    assert.ok((await one("select removed_at from chat_sol_alerts where ticker=$1", [ticker])).removed_at);
  }
  await db.query(
    "update longboard_chat_room_state set is_open=true,paused_at=null,paused_by=null where room_slug=any($1)",
    [paused],
  );
}
await db.close();
console.log("PASS SOL alerts database");
