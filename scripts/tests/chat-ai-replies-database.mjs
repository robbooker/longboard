import assert from "node:assert/strict";
import { readFile, writeFile, unlink } from "node:fs/promises";
const name = "20270214120000_chat_ai_replies";
process.env.CHAT_FIXTURE_DEFER_MIGRATIONS = name + ".sql,20270217120000_chat_two_bots.sql";
const source = await readFile(new URL("chat-mobile-fixture.mjs", import.meta.url), "utf8");
const target = new URL(".replies-" + process.pid + ".mjs", import.meta.url);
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
assert.equal(after.merge.length, 46);
const developer = (s) =>
  s.functions.filter((x) =>
    /^(send_chat_agent_message|chat_agent_create|chat_agent_update|chat_agent_request_context|chat_agent_admin_list|chat_agent_effective)\(/.test(
      x.n,
    ),
  );
assert.ok(developer(before).length >= 4);
assert.deepEqual(developer(after), developer(before));
const triggers = await rows(
  "select tgname from pg_trigger where not tgisinternal and tgrelid='longboard_chat_messages'::regclass",
);
assert.deepEqual(
  triggers.map((x) => x.tgname).sort(),
  [
    "A_chat_ai_remove_replies",
    "aa_flatten_chat_reply",
    "announcement_message_writer",
    "bind_room_attachments",
    "chat_activity_counters",
    "chat_agent_keep_message_agent",
    "chat_agent_mention_events",
    "chat_agent_stamp_message",
    "chat_ai_insights_post_guard",
    "chat_announcement_events",
    "chat_club_post_guard",
    "chat_gainers_source_guard",
    "chat_message_tag_events",
    "chat_options_source_guard",
    "chat_poll_question_guard",
    "chat_public_webinar_post_guard",
    "chat_push_gainers",
    "chat_room_mention_events",
    "chat_room_reply_events",
    "chat_whats_new_note_guard",
    "enqueue_chat_buddy_job",
    "guard_chat_reply_parent",
    "invalidate_chat_buddy_job",
    "longboard_chat_embedding_insert",
    "longboard_chat_embedding_update",
    "longboard_chat_messages_require_member",
    "longboard_chat_messages_require_open",
    "prepare_chat_buddy_status",
    "remove_deleted_chat_message_pin",
    "shortscout_message_admin",
    "zz_chat_room_event_seq",
    "zz_chat_room_event_tombstone",
  ],
  "Review every new room trigger for personal AI delivery",
);

for (const role of ["anon", "authenticated"]) {
  for (const table of ["chat_ai_posts", "chat_ai_messages", "chat_ai_wakes", "chat_ai_threads"]) {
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
console.log(
  "PASS personal replies trigger inventory, developer definitions, browser grants, RLS, merge classification, exact rollback and reapply",
);
