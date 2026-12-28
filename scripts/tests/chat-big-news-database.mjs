import assert from "node:assert/strict";
import { readFile, writeFile, unlink } from "node:fs/promises";

const root = new URL("../../", import.meta.url).pathname;
let source = await readFile(new URL("chat-mobile-fixture.mjs", import.meta.url), "utf8");
source = source.slice(0, source.indexOf("function user(p)")) + `\nexport {db,people,scoutId,exec};`;
const target = new URL(`.big-news-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, exec, people, scoutId;
try {
  ({ db, exec, people, scoutId } = await import(target.href));
} finally {
  await unlink(target);
}
const name = "20270216120000_chat_big_news";
const up = await readFile(root + "supabase/migrations/" + name + ".sql", "utf8");
const down = await readFile(root + "supabase/rollbacks/" + name + ".down.sql", "utf8");
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const count = async () => Number((await one("select count(*) n from chat_merge_account_columns()")).n);
assert.equal(await count(), 46);
assert.equal(
  (
    await one(
      "select action from chat_merge_account_columns() where table_name='chat_big_news_seen'::regclass and column_name='account_id'",
    )
  ).action,
  "move",
);
for (const table of ["chat_big_news", "chat_big_news_seen"]) {
  assert.ok(
    (
      await one(
        `select relrowsecurity and not exists(select from pg_policy where polrelid=oid_of_table)
 and not has_table_privilege('anon',oid_of_table,'select,insert,update,delete')
 and not has_table_privilege('authenticated',oid_of_table,'select,insert,update,delete')
 and has_table_privilege('service_role',oid_of_table,'select') ok
 from (select oid oid_of_table,relrowsecurity from pg_class where relname=$1) t`,
        [table],
      )
    ).ok,
  );
}
await exec(up);
const bob = people[1].id;
await db.query("insert into chat_accounts(id,longboard_user_id) values($1,$1) on conflict do nothing", [bob]);
await db.query(
  "insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$2)",
  [bob, scoutId],
);
const fields = {
  title: "Guide",
  line: "Read it",
  button: "Open",
  href: "/chat?page=grok-bot",
  audience: "everyone",
  last_day: "2030-01-01",
};
const write = async (action, id = null) =>
  (await one("select chat_big_news_write($1,$2,$3) id", [id, action, JSON.stringify(fields)])).id;
const a = await write("save");
assert.equal((await one("select shown_at from chat_big_news")).shown_at, null);
await write("show", a);
const b = await write("show");
assert.equal((await one("select id from chat_big_news where shown_at is not null")).id, b);
await db.query(
  "insert into chat_big_news_seen values ($1,$3,now(),null),($2,$3,null,now()),($2,$4,now(),null)",
  [a, b, scoutId, bob],
);
const merge = (await one("select chat_merge_next_linked_profile() r")).r;
assert.ok(merge.mergeId);
assert.equal((await one("select account_id from chat_big_news_seen where news_id=$1", [a])).account_id, bob);
assert.equal(Number((await one("select opened+closed n from chat_big_news_totals where id=$1", [b])).n), 1);
assert.equal((await one("select chat_unmerge_linked_profile($1) r", [merge.mergeId])).r.skipped, 0);
await write("stop", b);
assert.equal(await one("select id from chat_big_news where shown_at is not null"), undefined);
await exec(down);
assert.equal(await count(), 45);
assert.equal((await one("select to_regclass('chat_big_news') t")).t, null);
await exec(up);
assert.equal(await count(), 46);
await db.close();
console.log("Big News database checks passed");
