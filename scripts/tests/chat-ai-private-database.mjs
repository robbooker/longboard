import assert from "node:assert/strict";
import { readFile, writeFile, unlink } from "node:fs/promises";
const name = "20270213120000_chat_ai_private";
process.env.CHAT_FIXTURE_DEFER_MIGRATIONS = name + ".sql,20270214120000_chat_ai_replies.sql,20270215120000_chat_your_bot_words.sql,20270217120000_chat_two_bots.sql";
const source = await readFile(new URL("chat-mobile-fixture.mjs", import.meta.url), "utf8");
const target = new URL(".private-" + process.pid + ".mjs", import.meta.url);
await writeFile(target, source.slice(0, source.indexOf("function user(p)")) + "export {db};");
let db;
try {
  ({ db } = await import(target.href));
} finally {
  await unlink(target);
}
const rows = async (sql) => (await db.query(sql)).rows;
const snapshot = async () => ({
  functions: await rows(
    "select oid::regprocedure::text n,pg_get_functiondef(oid) d,proacl::text a from pg_proc where pronamespace='public'::regnamespace and prokind='f' order by 1",
  ),
  tables: await rows(
    "select relname,relacl::text,relrowsecurity,relkind from pg_class where relnamespace='public'::regnamespace order by 1",
  ),
  columns: await rows(
    "select table_name,column_name,data_type,column_default,is_nullable from information_schema.columns where table_schema='public' order by 1,2",
  ),
  constraints: await rows(
    "select conrelid::regclass::text,conname,pg_get_constraintdef(oid) from pg_constraint where connamespace='public'::regnamespace order by 1,2",
  ),
  triggers: await rows("select pg_get_triggerdef(oid) from pg_trigger where not tgisinternal order by 1"),
  indexes: await rows("select indexdef from pg_indexes where schemaname='public' order by 1"),
  merge: await rows("select * from chat_merge_account_columns() order by 1,2"),
});
const before = await snapshot();
const up = await readFile("supabase/migrations/" + name + ".sql", "utf8");
const down = await readFile("supabase/rollbacks/" + name + ".down.sql", "utf8");
await db.exec(up);
const after = await snapshot();
assert.deepEqual(after.merge, before.merge);
for (const role of ["anon", "authenticated"]) {
  for (const table of ["chat_ai_messages", "chat_ai_wakes", "chat_ai_threads"]) {
    assert.deepEqual(
      await rows(
        "select relrowsecurity and not has_table_privilege('" +
          role +
          "',oid,'select,insert,delete,update') as ok from pg_class where oid='" +
          table +
          "'::regclass",
      ),
      [{ ok: true }],
    );
  }
  assert.deepEqual(
    await rows(
      "select proname from pg_proc where proname like 'chat_ai_%' and has_function_privilege('" +
        role +
        "',oid,'execute')",
    ),
    [],
  );
}
await db.exec(down);
assert.deepEqual(await snapshot(), before);
await db.exec("-- reapply\n" + up);

assert.deepEqual(await snapshot(), after);
await db.close();
console.log("PASS private AI browser grants, RLS, merge classification, exact rollback and reapply");
