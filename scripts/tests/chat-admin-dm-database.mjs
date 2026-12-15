// #608 An admin's DM to a member needs no acceptance — database check
// (supabase/migrations/20261217120000_chat_admin_dm_no_accept.sql).
// Runs on the full migration chain from the mobile fixture (Alice is the admin). Synthetic data only.
//  1. Rollback restores longboard_chat_dm_action as it was, except it still refuses a missing action.
//  2. Re-applying opens only the admins' own waiting requests to members who take requests and
//     have no block either way; members' requests and declined requests are left alone.
//  3. A new admin request is accepted at once; the admin can keep writing without a reply.
//  4. An admin's waiting request opens when the admin writes or opens it again (not if blocked).
//  5. Unchanged: a member with requests switched off can't be messaged by an admin; members'
//     DMs to each other still need accepting; a block still stops an admin.
//  6. The pre-flight MD5 guard refuses to run over a changed function.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-admin-dm-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
// Booker Bot DMs (20270104120000) redefines longboard_chat_dm_action later; that migration comes
// off first so this one is the newest definition again. Its own test (chat-bot-dm-database.mjs)
// covers it (the admin rule is kept there: its request is accepted at once).
await db.exec(await readFile(`${root}supabase/rollbacks/20270104120000_chat_bot_dms.down.sql`, 'utf8'));
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20261217120000_chat_admin_dm_no_accept';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const BEFORE = 'f25c6065722e226d9daff098480fbdee';
// The rollback keeps refusing a missing action, so it gives this definition rather than BEFORE.
const ROLLED = 'b77927ff7581ab9eb2ab53cad69e8121';
// The fixture skips SQL it has already run once; a distinct comment makes each run real.
let runs = 0;
const run = (sql) => db.exec(`${sql}\n-- run ${++runs}`);
const md5 = async () => (await one("select md5(pg_get_functiondef('public.longboard_chat_dm_action'::regproc)) h")).h;

const [alice, bob, mallory] = people;
eq((await one("select role from profiles where id=$1", [alice.id])).role, 'admin', 'Alice is the admin');
const afterUp = await md5();
assert.notEqual(afterUp, BEFORE, 'the fixture applied the migration'); checks++;

// More members, made the way the fixture makes its people.
async function person(name) {
  const id = randomUUID();
  await db.query('insert into auth.users values($1)', [id]);
  await db.query("insert into profiles values($1,$2,'user')", [id, `${name.toLowerCase()}@example.test`]);
  const member = (await one('select longboard_chat_link_member($1,$2,null) as m', [id, name])).m;
  eq((await one("select public.chat_account_has_room($1,'social') ok", [id])).ok, true, `${name} can use DMs`);
  return { id, name, member };
}
const act = async (p, action, target = null, body = null, value = null) =>
  (await one('select longboard_chat_dm_action($1,$2,$3,$4,$5,$6) as r', [p.id, action, target, body, body ? randomUUID() : null, value])).r;
const status = async (conversationId) => (await one('select status from longboard_chat_conversations where id=$1', [conversationId])).status;
const messages = async (conversationId) => (await one('select count(*)::int n from longboard_chat_direct_messages where conversation_id=$1', [conversationId])).n;
const [dana, eve, fay, gus, hal] = [await person('Dana'), await person('Eve'), await person('Fay'), await person('Gus'), await person('Hal')];

// 1. Rollback restores the exact old function.
await run(down);
eq(await md5(), ROLLED, 'rollback restores the pre-migration function, still refusing a missing action');
await rejects(one('select longboard_chat_dm_action($1,null,$2,$3,$4,null) as r', [bob.id, randomUUID(), 'Sneaky', randomUUID()]), /invalid_action/, 'rolled back: a missing action is refused');

// Under the old rules, every request waits.
const toDana = (await act(alice, 'request', dana.member.id, 'Hi Dana')).conversationId;
const toEve = (await act(alice, 'request', eve.member.id, 'Hi Eve')).conversationId;
await act(eve, 'settings', null, null, false);
const toMallory = (await act(alice, 'request', mallory.member.id, 'Hi Mallory')).conversationId;
await act(mallory, 'block', toMallory);
const bobToDana = (await act(bob, 'request', dana.member.id, 'Hi from Bob')).conversationId;
const toFay = (await act(alice, 'request', fay.member.id, 'Hi Fay')).conversationId;
await act(fay, 'decline', toFay);
for (const c of [toDana, toEve, toMallory, bobToDana]) eq(await status(c), 'pending', 'waiting before the migration');
await rejects(act(alice, 'send', toDana, 'Second message'), /request_not_accepted/, 'old rule: admin waits');

// 2. Re-apply: only the admin's own waiting requests that may open, open.
await run(up);
eq(await md5(), afterUp, 're-apply gives the same function');
eq(await status(toDana), 'accepted', "the admin's waiting request opened");
eq(await status(toEve), 'pending', 'a member with requests off stays closed');
eq(await status(toMallory), 'pending', 'a block keeps it closed');
eq(await status(bobToDana), 'pending', "a member's request still waits");
eq(await status(toFay), 'declined', 'a declined request stays declined');
eq((await one('select status from longboard_chat_conversations where requester_id=$1 and recipient_id=$2', [bob.member.id, alice.member.id])).status,
  'pending', "Bob's request to the admin is untouched");

// 3. Behaviour after the migration.
await act(alice, 'send', toDana, 'Second message');
await act(alice, 'send', toDana, 'Third message');
eq(await messages(toDana), 3, 'the admin keeps writing without a reply');
const toGus = (await act(alice, 'request', gus.member.id, 'Hi Gus')).conversationId;
eq(await status(toGus), 'accepted', 'a new admin request is accepted at once');
await act(alice, 'send', toGus, 'Follow-up');
eq(await messages(toGus), 2, 'the admin follows up straight away');
await act(hal, 'settings', null, null, false);
await rejects(act(alice, 'request', hal.member.id, 'Hi Hal'), /requests_unavailable/, 'requests off still stops an admin');
await rejects(act(alice, 'send', toEve, 'Hello?'), /request_not_accepted/, "requests off keeps the admin's old request closed");
await rejects(act(alice, 'send', toMallory, 'Hello?'), /conversation_unavailable/, 'a block still stops an admin');
await rejects(act(alice, 'send', toFay, 'Hello?'), /request_not_accepted/, 'a declined request stays closed');
await rejects(act(bob, 'send', bobToDana, 'Hello?'), /request_not_accepted/, "members' DMs still need accepting");

// 4. An admin's waiting request opens when the admin writes or opens it again.
await db.query("update longboard_chat_conversations set status='pending' where id=$1", [toGus]);
await act(alice, 'send', toGus, 'Writing again');
eq(await status(toGus), 'accepted', 'writing again opens it');
await db.query("update longboard_chat_conversations set status='pending' where id=$1", [toGus]);
eq((await act(alice, 'request', gus.member.id, 'Opening again')).conversationId, toGus, 'same conversation');
eq(await status(toGus), 'accepted', 'opening it again opens it');
await act(gus, 'block', toGus);
await db.query("update longboard_chat_conversations set status='pending' where id=$1", [toGus]);
await act(alice, 'request', gus.member.id, 'Opening again');
eq(await status(toGus), 'pending', 'not when the member blocked the admin');
await rejects(act(alice, 'send', toGus, 'Hello?'), /conversation_unavailable/, 'and the block still holds');

// A missing action is refused (it used to slip past the action checks).
await db.query("update longboard_chat_conversations set status='pending' where id=$1", [bobToDana]);
await rejects(one('select longboard_chat_dm_action($1,null,$2,$3,$4,null) as r', [bob.id, bobToDana, 'Sneaky', randomUUID()]), /invalid_action/, 'a missing action is refused');
eq(await messages(bobToDana), 1, 'and nothing was sent');

// 5. The guard refuses a changed function.
await rejects(run(up), /not the expected definition/, 'the guard refuses to run twice');
eq(await md5(), afterUp, 'nothing changed by the refused run');

console.log(`chat admin DM database: ${checks} checks passed`);
process.exit(0);
