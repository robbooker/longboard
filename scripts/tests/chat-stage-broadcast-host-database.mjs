// Go Live alert host: database check on the full migration chain from the mobile fixture (an
// in-memory database, synthetic data only). chat_stage_broadcasts.host_user_id: nullable, no
// default, left empty by chat_stage_broadcast_open; the app's set-once write; the table's RLS and
// grants unchanged; running the migration twice, rollback and clean re-apply (rows kept).
// Usage: node scripts/tests/chat-stage-broadcast-host-database.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.stage-host-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try {
  ({ db, people } = await import(target.href));
} finally {
  await unlink(target);
}

const NAME = '20270201120000_chat_stage_broadcast_host';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const [alice, bob] = people;
const COLUMN = "select data_type t, is_nullable n, column_default d from information_schema.columns where table_schema='public' and table_name='chat_stage_broadcasts' and column_name='host_user_id'";
const open = async (id, room) => eq((await one('select public.chat_stage_broadcast_open($1,$2,$3,now(),$4) r', [id, room, `🔴 ${room} is live now.`, `The live video in ${room} has ended.`])).r.posted, true, `a broadcast opens in ${room}`);
// The app's write (recordStageBroadcastHost): once, on an open broadcast only.
const record = async (id, account) => (await db.query('update chat_stage_broadcasts set host_user_id=$2 where notice_id=$1 and ended_at is null and host_user_id is null returning notice_id', [id, account])).rows.length;
const host = async (id) => (await one('select host_user_id v from chat_stage_broadcasts where notice_id=$1', [id])).v;

// 1. The chain applied it: one nullable uuid column, no default.
eq(await one(COLUMN), { t: 'uuid', n: 'YES', d: null }, 'host_user_id is a nullable uuid with no default');
ok(up.includes("set local lock_timeout = '5s'") && down.includes("set local lock_timeout = '5s'"), 'both scripts give up after 5 s rather than queue behind a lock');

// 2. A broadcast opens with no host; the app records one once; a second writer changes nothing.
const b1 = randomUUID();
await open(b1, 'main');
eq(await host(b1), null, 'the database function leaves the host empty');
eq(await record(b1, alice.id), 1, 'the host is recorded');
eq(await record(b1, bob.id), 0, 'a host on record is never replaced');
eq(await host(b1), alice.id, 'the first host stays');
const ended = `The live video in main has ended.`;
eq((await one('select public.chat_stage_broadcast_close($1,$2,now()) r', [b1, ended])).r, true, 'the broadcast closes');
eq(await host(b1), alice.id, 'closing keeps the host');
const b2 = randomUUID();
await open(b2, 'club');
await db.query('select public.chat_stage_broadcast_close($1,$2,now())', [b2, 'ended']);
eq(await record(b2, alice.id), 0, 'an ended broadcast gets no host');

// 3. The name the alert shows is the account's chat display name, found by account.
const name = await one('select m.display_name v from chat_stage_broadcasts b join longboard_chat_members m on m.user_id=b.host_user_id where b.notice_id=$1', [b1]);
ok(typeof name?.v === 'string' && name.v.length >= 2, 'the host resolves to one chat display name');

// 4. RLS and grants are as they were: service role only, no delete, nothing for a browser.
ok((await one("select relrowsecurity v from pg_class where oid='public.chat_stage_broadcasts'::regclass")).v, 'RLS on');
eq((await one("select count(*)::int n from pg_policies where schemaname='public' and tablename='chat_stage_broadcasts'")).n, 0, 'no policies');
for (const role of ['anon', 'authenticated']) for (const right of ['select', 'insert', 'update', 'delete']) ok(!(await one('select has_table_privilege($1,$2,$3) v', [role, 'public.chat_stage_broadcasts', right])).v, `${role} cannot ${right}`);
for (const right of ['select', 'insert', 'update']) ok((await one("select has_table_privilege('service_role','public.chat_stage_broadcasts',$1) v", [right])).v, `service_role can ${right}`);
ok(!(await one("select has_table_privilege('service_role','public.chat_stage_broadcasts','delete') v")).v, 'service_role still cannot delete');

// 5. Running it again changes nothing and loses nothing.
const rows = async () => (await one('select count(*)::int n from chat_stage_broadcasts')).n;
const kept = await rows();
await db.exec(up + '\n-- run again');
eq(await rows(), kept, 'a second run keeps every row');
eq(await host(b1), alice.id, 'and the host on record');

// 6. Rollback drops only the column; twice is fine.
await db.exec(down);
eq(await one(COLUMN), undefined, 'rollback drops the column');
eq(await rows(), kept, 'and keeps every broadcast');
await db.exec(down + '\n-- rolled back again');
const b3 = randomUUID();
await open(b3, 'shortscout');

// 7. Re-apply after the rollback: the column is back, empty, and rows written meanwhile are kept.
await db.exec(up + '\n-- re-applied after rollback');
eq(await one(COLUMN), { t: 'uuid', n: 'YES', d: null }, 'the migration re-applies cleanly');
eq(await rows(), kept + 1, 'with every row');
eq(await host(b1), null, 'no host is invented for an earlier broadcast');
eq(await record(b3, bob.id), 1, 'and a host can be recorded again');

console.log(`PASS ${checks} Go Live host database assertions: nullable column, set once on an open broadcast, name by account, RLS and grants unchanged, second run, rollback, re-apply.`);
process.exit(0);
