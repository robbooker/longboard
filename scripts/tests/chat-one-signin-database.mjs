import assert from "node:assert/strict";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";

// Use the current schema and synthetic accounts without starting the fixture server.
const fixture = await readFile(new URL("./chat-mobile-fixture.mjs", import.meta.url), "utf8");
const target = new URL(`./.signin-${process.pid}.mjs`, import.meta.url);
const end = fixture.indexOf("function user(p)");
assert(end > 0);
await writeFile(
  target,
  fixture.slice(0, end).replace(/^console[.]log.*$/gm, "") + "export {db,exec,scoutId,people};",
);
const { db, exec, scoutId, people } = await import(target.href).finally(() => unlink(target));
const query = async (sql, args = []) => (await db.query(sql, args)).rows[0]?.value;
const email = "profile@example.test";
const lookup = () => query("select member_open_provider_session($1) value", [email]);
const denied = async () => assert.equal((await lookup()).status, "no_access");
const sql = (file) => readFile(new URL("../../supabase/" + file, import.meta.url), "utf8");
const migration = "20270306120000_member_one_sign_in";
try {
  for (const role of ["anon", "authenticated"]) {
    await exec("set role " + role);
    await assert.rejects(db.query("select shortscout_id from member_people"), /permission denied/);
    await assert.rejects(
      db.query("select member_closed_session('missing@example.test',array['ic'])"),
      /permission denied/,
    );
    await assert.rejects(lookup(), /permission denied/);
    await assert.rejects(db.query("select choice_hash from member_login_codes"), /permission denied/);
    await exec("reset role");
  }
  await exec("set role service_role");
  await denied();
  await db.query("insert into member_people(email,directory_created) values($1,true)", [email]);
  await exec(
    "reset role; insert into member_person_products select id,'ss-mastermind',now() from member_people; set role service_role",
  );
  await denied();
  assert.equal(
    (await query("select member_closed_session($1,array['ic']) value", [email])).status,
    "no_access",
  );
  await db.query("update member_people set shortscout_id=$1 where email=$2", [randomUUID(), email]);
  await denied();
  await db.query("update member_people set shortscout_id=$1 where email=$2", [scoutId, email]);
  await assert.rejects(
    db.query("insert into member_people(email,shortscout_id) values('other@example.test',$1)", [scoutId]),
    /unique/,
  );
  const stored = [{ kind: "shortscout", account: scoutId }];
  await db.query(
    "insert into member_login_codes(email,code_hash,expires_at,consumed_at,choice_hash,choice_offers) values($1,repeat('d',64),now()+interval '1 minute',now(),repeat('e',64),$2)",
    [email, stored],
  );
  const consume = () =>
    query(
      "update member_login_codes set choice_hash=null where email=$1 and choice_hash=repeat('e',64) and expires_at>now() returning choice_offers as value",
      [email],
    );
  assert.deepEqual(await consume(), stored);
  assert.equal(await consume(), undefined);
  const run = randomUUID();
  const started = await query("select begin_chat_shortscout_sync($1,$2) value", [scoutId, run]);
  assert.equal(started.mode, "refresh");
  assert.equal(
    await query("select finish_chat_shortscout_sync($1,$2,$3,'allow','monthly') value", [
      scoutId,
      run,
      started.generation,
    ]),
    true,
  );
  const offer = await lookup();
  assert.equal(offer.account, scoutId);
  const open = (expected) =>
    query("select member_open_provider_session($1,$2,repeat('a',64)) value", [email, expected]);
  assert.equal((await open({ ...offer, account: randomUUID() })).status, "no_access");
  assert.equal((await open(offer)).status, "ok");
  assert.equal(
    await query(
      "select account_id value from chat_sessions where token_hash=repeat('a',64) and shortscout_only",
    ),
    scoutId,
  );
  // An old or refused saved answer still gets looked up, so ShortScout can be asked. It opens nothing.
  const openSaved = async () =>
    query("select member_open_provider_session($1,$2,repeat('b',64)) value", [email, await lookup()]);
  await exec("reset role; update chat_shortscout_authorization set valid_until=now()");
  assert.equal((await lookup()).account, scoutId);
  assert.equal((await openSaved()).status, "no_access");
  await exec(
    "update chat_shortscout_authorization set valid_until=now()+interval '1 day',decision='deny',membership_level=null",
  );
  assert.equal((await lookup()).account, scoutId);
  assert.equal((await openSaved()).status, "no_access");
  await exec("update chat_shortscout_authorization set decision='allow',membership_level='monthly'");
  const id = people[1].id;
  await db.query(
    "insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$2)",
    [id, scoutId],
  );
  await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1", [id]);
  await denied();
  await db.query("update auth.users set banned_until=null,deleted_at=now() where id=$1", [id]);
  await denied();
  await exec("update auth.users set deleted_at=null");
  assert.equal((await lookup()).account, scoutId);
  await exec(
    "insert into member_people(email) values('club@example.test'); insert into member_entitlements(person_id,entitlement_key,granted_by) select id,'ic','admin' from member_people where email='club@example.test'; set role service_role",
  );
  const member = await query("select member_closed_session('club@example.test',array['ic']) value");
  assert(member.person);
  assert.equal(member.entitlement, "ic");
  assert.equal(
    (
      await query("select member_closed_session('club@example.test',array['ic'],$1,repeat('b',64)) value", [
        member,
      ])
    ).status,
    "ok",
  );
  assert.equal(
    await query(
      "select s.account_id=p.chat_account_id as value from chat_sessions s join member_people p on p.email='club@example.test' where token_hash=repeat('b',64)",
    ),
    true,
  );
  await exec("reset role; update member_entitlements set revoked_at=now(),revoked_by='admin'");
  assert.equal(
    (await query("select member_closed_session('club@example.test',array['ic']) value")).status,
    "no_access",
  );
  const separate = randomUUID(),
    subject = randomUUID(),
    linked = people[2].id;
  await db.query("insert into chat_accounts(id) values($1)", [separate]);
  await db.query(
    "insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$2,'monthly')",
    [subject, separate],
  );
  await db.query("insert into member_people(email,shortscout_id) values('separate@example.test',$1)", [
    subject,
  ]);
  const separateOffer = () => query("select member_open_provider_session('separate@example.test') value");
  const beforeLink = await separateOffer();
  assert.equal(beforeLink.account, separate);
  await db.query(
    "insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$3)",
    [linked, separate, subject],
  );
  const afterLink = await separateOffer();
  assert.equal(afterLink.account, linked);
  const openLinked = (expected) =>
    query("select member_open_provider_session('separate@example.test',$1,repeat('c',64)) value", [expected]);
  assert.equal((await openLinked(beforeLink)).status, "no_access");
  assert.equal((await openLinked(afterLink)).status, "ok");
  const context = await query("select chat_session_request_context(repeat('c',64)) value");
  assert.equal(context.account, linked);
  assert.equal(context.longboard, false);
  assert.equal(context.shortscout.decision, "allow");
  await exec(await sql("rollbacks/" + migration + ".down.sql"));
  assert.equal(
    await query(
      "select column_name as value from information_schema.columns where table_name='member_people' and column_name='shortscout_id'",
    ),
    undefined,
  );
  await exec(await sql("migrations/" + migration + ".sql"));
  await db.query("update member_people set shortscout_id=$1 where email=$2", [scoutId, email]);
  assert.equal((await lookup()).account, scoutId);
  console.log("PASS one sign-in database, rollback and re-apply");
} finally {
  await db.close();
}
