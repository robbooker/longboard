// Webinar follow-up emails database check (20270109120000_webinar_followups.sql): the per-person
// send log webinar_followup_sends and webinar_registrations.unsubscribed_at.
// Runs on the full migration chain from the mobile fixture. Synthetic in-memory data only.
//  1. shape: primary key (registration_id, email_key), email_key format, status and error checks,
//     defaults, cascade foreign key; unsubscribed_at is a nullable timestamp, empty for everyone;
//  2. claim-then-send in SQL exactly as the cron does it (insert ... on conflict do nothing
//     returning): two runs that both read the same list still "send" each email once; a failed
//     send is never offered again; one email per person does not block another email;
//  3. who is offered: right slug, not flagged, not unsubscribed, signed up by the send time;
//  4. unsubscribe as the app does it (set once, only when empty): the first time wins, a repeat
//     changes nothing, nothing is deleted;
//  5. deleting a registration deletes its follow-up rows (cascade);
//  6. row level security on with NO policies; anon and authenticated can do nothing;
//     service_role can select, insert and update but not delete;
//  7. rollback drops the table and the column and the migration re-applies cleanly.
// Usage: /usr/bin/node scripts/tests/webinar-followups-database.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.webinar-followups-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try { ({ db } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20270109120000_webinar_followups';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const T = 'webinar_followup_sends';
const SLUG = 'second-paycheck';
const SEND_AT = '2026-12-18T23:00:00Z';
const column = async () => one(`select data_type, is_nullable, column_default from information_schema.columns
  where table_schema='public' and table_name='webinar_registrations' and column_name='unsubscribed_at'`);

// 1. Shape.
eq((await one(`select to_regclass('public.${T}')::text t`)).t, T, 'table exists');
eq((await one(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.${T}'::regclass and contype='p'`)).d,
  'PRIMARY KEY (registration_id, email_key)', 'primary key');
const fk = (await one(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.${T}'::regclass and contype='f'`)).d;
ok(/REFERENCES (public\.)?webinar_registrations\(id\) ON DELETE CASCADE/.test(fk), `cascade foreign key: ${fk}`);
eq(await column(), { data_type: 'timestamp with time zone', is_nullable: 'YES', column_default: null }, 'unsubscribed_at: nullable timestamptz, no default');

const register = async (email, { slug = SLUG, flagged = false, createdAt = '2026-12-15T12:00:00Z', name = 'Sam' } = {}) =>
  (await one(`insert into webinar_registrations (webinar_slug, first_name, email, flagged, created_at) values ($1,$2,$3,$4,$5) returning id`,
    [slug, name, email, flagged, createdAt])).id;
const a = await register('a@example.test');
const b = await register('b@example.test');
const c = await register('c@example.test');
const flagged = await register('flagged@example.test', { flagged: true });
const late = await register('late@example.test', { createdAt: '2026-12-18T23:00:01Z' });
const other = await register('a@example.test', { slug: 'another-webinar' });
eq(Number((await one(`select count(*) n from webinar_registrations where unsubscribed_at is not null`)).n), 0, 'nobody starts unsubscribed');

for (const bad of ['Replay', 'replay-no-show', '', 'x'.repeat(61), 'drop table;']) {
  await rejects(db.query(`insert into ${T} (registration_id, email_key) values ($1,$2)`, [a, bad]), /check constraint/, `email_key ${JSON.stringify(bad)} refused`);
}
await rejects(db.query(`insert into ${T} (registration_id, email_key, status) values ($1,'replay_no_show','queued')`, [a]), /check constraint/, 'unknown status refused');
await rejects(db.query(`insert into ${T} (registration_id, email_key) values (gen_random_uuid(),'replay_no_show')`), /foreign key/, 'unknown registration refused');
const defaults = await one(`insert into ${T} (registration_id, email_key) values ($1,'defaults_check') returning status, error, sent_at is not null s`, [c]);
eq(defaults, { status: 'sent', error: null, s: true }, 'defaults: sent, no error, sent_at now');
await db.query(`delete from ${T} where email_key='defaults_check'`);

// 2 + 3. The cron's statements.
const offered = async (key, sendAt) => (await all(
  `select r.id from webinar_registrations r
    where r.webinar_slug=$1 and r.flagged=false and r.unsubscribed_at is null and r.created_at <= $3
      and not exists (select 1 from ${T} s where s.registration_id=r.id and s.email_key=$2)
    order by r.created_at, r.id`, [SLUG, key, sendAt])).map((r) => r.id);
const claim = async (id, key) => (await all(
  `insert into ${T} (registration_id, email_key, sent_at, status, error) values ($1,$2,now(),'sent',null)
   on conflict (registration_id, email_key) do nothing returning registration_id`, [id, key])).length === 1;

const firstList = await offered('replay_no_show', SEND_AT);
eq([...firstList].sort(), [a, b, c].sort(), 'offered: right slug, not flagged, signed up by the send time');
ok(!firstList.includes(flagged) && !firstList.includes(late) && !firstList.includes(other), 'flagged, late and other-webinar people are never offered');

const runOne = await offered('replay_no_show', SEND_AT);
const runTwo = await offered('replay_no_show', SEND_AT);
const sends = [];
for (let i = 0; i < runOne.length; i++) {
  if (await claim(runOne[i], 'replay_no_show')) sends.push(['one', runOne[i]]);
  if (await claim(runTwo[i], 'replay_no_show')) sends.push(['two', runTwo[i]]);
}
eq(sends.length, 3, 'two overlapping runs send three mails for three people, not six');
eq(new Set(sends.map((s) => s[1])).size, 3, 'each person exactly once');
eq(sends.every((s) => s[0] === 'one'), true, 'the second run won no claim');
eq(await offered('replay_no_show', SEND_AT), [], 'a later run is offered nobody');
eq(await claim(a, 'replay_no_show'), false, 'a second claim for the same person and email inserts nothing');
eq(await claim(a, 'day2_replay'), true, 'a different email is its own claim');

await db.query(`update ${T} set status='failed', error='resend_500' where registration_id=$1 and email_key='replay_no_show'`, [b]);
eq((await offered('replay_no_show', SEND_AT)).includes(b), false, 'a failed send is never offered again');
eq(await claim(b, 'replay_no_show'), false, 'and cannot be claimed again');
await rejects(db.query(`update ${T} set error=repeat('x',501) where registration_id=$1`, [b]), /check constraint/, 'error text capped at 500');

// 4. Unsubscribe, the way lib/webinar/unsubscribe.ts does it.
const unsubscribe = async (id, at) => (await all(
  `update webinar_registrations set unsubscribed_at=$2 where id=$1 and unsubscribed_at is null returning id`, [id, at])).length === 1;
const before = Number((await one(`select count(*) n from webinar_registrations`)).n);
eq(await unsubscribe(c, '2026-12-19T01:00:00Z'), true, 'first unsubscribe recorded');
eq(await unsubscribe(c, '2026-12-20T01:00:00Z'), false, 'a repeat changes nothing');
eq((await one(`select extract(epoch from unsubscribed_at)::bigint e from webinar_registrations where id=$1`, [c])).e, Date.parse('2026-12-19T01:00:00Z') / 1000, 'the first time is kept');
eq(Number((await one(`select count(*) n from webinar_registrations`)).n), before, 'unsubscribing deletes nobody');
eq(Number((await one(`select count(*) n from ${T} where registration_id=$1`, [c])).n), 1, 'and keeps their send history');
eq((await offered('day2_replay', '2026-12-19T15:00:00Z')).includes(c), false, 'an unsubscribed person is offered no follow-up');

// 6. Row level security and grants.
eq((await one(`select relrowsecurity r from pg_class where oid='public.${T}'::regclass`)).r, true, 'row level security on');
eq(Number((await one(`select count(*) n from pg_policies where schemaname='public' and tablename=$1`, [T])).n), 0, 'no policies');
const priv = async (role, p) => (await one(`select has_table_privilege($1,'public.${T}',$2) p`, [role, p])).p;
for (const role of ['anon', 'authenticated']) {
  for (const p of ['select', 'insert', 'update', 'delete']) eq(await priv(role, p), false, `${role} has no ${p}`);
  await db.exec(`set role ${role}`);
  try {
    await rejects(db.query(`select * from ${T}`), /permission denied/, `${role} cannot read`);
    await rejects(db.query(`insert into ${T} (registration_id, email_key) values ($1,'x')`, [a]), /permission denied/, `${role} cannot write`);
    await rejects(db.query(`update webinar_registrations set unsubscribed_at=now() where id=$1`, [a]), /permission denied/, `${role} cannot unsubscribe anyone`);
  } finally { await db.exec('reset role'); }
}
eq([await priv('service_role', 'select'), await priv('service_role', 'insert'), await priv('service_role', 'update'), await priv('service_role', 'delete')],
  [true, true, true, false], 'service_role: select, insert, update, no delete');
await db.exec('set role service_role');
try {
  eq(await claim(c, 'last_call'), true, 'service_role claims');
  eq(await claim(c, 'last_call'), false, 'service_role second claim inserts nothing');
  eq(await unsubscribe(a, '2026-12-19T02:00:00Z'), true, 'service_role records an unsubscribe');
  await rejects(db.query(`delete from ${T} where registration_id=$1`, [c]), /permission denied/, 'service_role cannot delete sends');
} finally { await db.exec('reset role'); }

// 5. Cascade.
eq(Number((await one(`select count(*) n from ${T} where registration_id=$1`, [a])).n), 2, 'two rows for the first person');
await db.query(`delete from webinar_registrations where id=$1`, [a]);
eq(Number((await one(`select count(*) n from ${T} where registration_id=$1`, [a])).n), 0, 'deleting the registration deletes its follow-up rows');

// 7. Rollback and re-apply.
const regsBefore = Number((await one(`select count(*) n from webinar_registrations`)).n);
await db.exec(down);
eq((await one(`select to_regclass('public.${T}')::text t`)).t, null, 'rollback drops the table');
eq(await column(), undefined, 'rollback drops unsubscribed_at');
eq(Number((await one(`select count(*) n from webinar_registrations`)).n), regsBefore, 'registrations untouched by rollback');
await db.exec(`${down}\n-- again`);
await db.exec(`${up}\n-- re-apply`);
eq(Number((await one(`select count(*) n from ${T}`)).n), 0, 're-applied empty');
eq((await column())?.is_nullable, 'YES', 'unsubscribed_at back after re-apply');
eq((await one(`select relrowsecurity r from pg_class where oid='public.${T}'::regclass`)).r, true, 'row level security on after re-apply');
await rejects(db.exec(`${up}\n-- second apply`), /already exists/, 'applying twice fails loudly instead of changing anything');

console.log(`webinar-followups-database: ${checks} checks passed`);
await db.close();
