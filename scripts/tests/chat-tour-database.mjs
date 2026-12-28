// Run only the in-memory part of the shared fixture. No sockets.
import assert from "node:assert/strict";
import { readFile, writeFile, unlink } from "node:fs/promises";

const name = "20270217120100_chat_tour";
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
  const read = async () => (await db.query("select * from chat_tour_preferences where account_id=$1", [id])).rows[0];
  await db.exec("set role service_role");
  assert((await read()).created_at);
  assert.equal((await read()).tour_result, null);
  await db.query("insert into chat_activity_preferences(account_id,theme,text_size) values($1,'light','xl')", [id]);
  await assert.rejects(db.query("update chat_activity_preferences set tour_result='other' where account_id=$1", [id]), /check constraint/);
  for (const result of ["skipped", "done"]) {
    await db.query("update chat_activity_preferences set tour_result=$2,tour_seen_at=now() where account_id=$1", [id, result]);
    const row = await read();
    assert.equal(row.tour_result, result);
    assert(row.tour_seen_at);
    assert.equal(row.text_size, "xl");
    assert.equal(row.theme, "light");
  }
  await db.exec("reset role; set role authenticated");
  await assert.rejects(read(), /permission denied/);
  await db.exec("reset role");
  await db.exec(await readFile(new URL("../../supabase/rollbacks/" + name + ".down.sql", import.meta.url), "utf8"));
  const row = (await db.query("select * from chat_activity_preferences where account_id=$1", [id])).rows[0];
  assert.equal(row.theme, "light");
  assert(!("tour_seen_at" in row || "tour_result" in row));
  await db.close();
  console.log("PASS tour migration, account without preferences, result check, service access and rollback");
} finally {
  await unlink(target);
}
