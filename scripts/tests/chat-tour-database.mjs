// Run only the in-memory part of the shared fixture. No sockets.
import assert from "node:assert/strict";
import { readFile, writeFile, unlink } from "node:fs/promises";

const name = "20270219120000_chat_tour";
process.env.CHAT_FIXTURE_DEFER_MIGRATIONS = name + ".sql";
const source = await readFile(new URL("chat-mobile-fixture.mjs", import.meta.url), "utf8");
const target = new URL(".tour-" + process.pid + ".mjs", import.meta.url);
const end = source.indexOf("function user(p)");
assert(end > 0);
await writeFile(target, source.slice(0, end).replace(/^console\.log\('Isolated chat fixture.*$/m, "") + "export {db};");
try {
  const { db } = await import(target.href);
  const { rows: [{ id }] } = await db.query("insert into chat_accounts default values returning id");
  await db.exec(await readFile(new URL("../../supabase/migrations/" + name + ".sql", import.meta.url), "utf8"));
  const read = async () => (await db.query("select read_chat_tour($1) as status", [id])).rows[0].status;
  const save = async result => (await db.query("select save_chat_tour($1,$2) as status", [id, result])).rows[0].status;
  await db.exec("set role service_role");
  assert((await read()).created_at);
  assert.equal((await read()).tour_result, null);
  assert.deepEqual(await save("shown"), { first: true });
  assert.deepEqual(await save("shown"), { first: false });
  assert.equal((await read()).tour_result, null);
  const first = (await read()).tour_seen_at;
  assert(first);
  await db.query("update chat_activity_preferences set theme='light',text_size='xl' where account_id=$1", [id]);
  await assert.rejects(db.query("update chat_activity_preferences set tour_result='other' where account_id=$1", [id]), /check constraint/);
  for (const result of ["skipped", "done", "skipped"]) {
    const before = await read();
    const expected = before.tour_result === "done" ? "done" : result;
    assert.deepEqual(await save(result), { result: expected });
    const row = await read();
    assert.equal(row.tour_result, expected);
    assert.equal(row.tour_seen_at, first);
    const prefs = (await db.query("select theme,text_size from chat_activity_preferences where account_id=$1", [id])).rows[0];
    assert.deepEqual(prefs, { theme: "light", text_size: "xl" });
  }
  await db.query("update chat_activity_preferences set tour_seen_at=null,tour_result=null where account_id=$1", [id]);
  assert.deepEqual(await save("shown"), { first: true });
  assert.deepEqual(await save("shown"), { first: false });
  await db.exec("reset role; set role authenticated");
  await assert.rejects(read(), /permission denied/);
  await assert.rejects(save("shown"), /permission denied/);
  await db.exec("reset role");
  await db.exec("begin; alter table chat_activity_preferences drop column palette, drop column theme, drop column text_size; rollback;");
  await db.exec(await readFile(new URL("../../supabase/rollbacks/" + name + ".down.sql", import.meta.url), "utf8"));
  const row = (await db.query("select * from chat_activity_preferences where account_id=$1", [id])).rows[0];
  assert.equal(row.theme, "light");
  assert(!("tour_seen_at" in row || "tour_result" in row));
  await db.close();
  console.log("PASS tour migration, account without preferences, result check, service access and rollback");
} finally {
  await unlink(target);
}
