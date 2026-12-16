// Webinar reminder claim table database check (20270106120000_webinar_reminders.sql and
// 20270107120000_webinar_reminder_at_start.sql, which adds the fourth reminder 'at_start').
// Runs on the full migration chain from the mobile fixture. Synthetic in-memory data only.
//  1. shape: primary key (registration_id, reminder), reminder/status/error checks, defaults;
//  2. claim-then-send in SQL exactly as the cron does it (insert ... on conflict do nothing
//     returning): two runs that both read the same unsent list still "send" each reminder once;
//     a claim left by a crashed run and a failed send are never offered again;
//  3. who is offered a reminder: right slug, not flagged, registered at or before the due time;
//     the table allows one row per (webinar_slug, email), so one address is offered once;
//  4. deleting a registration deletes its reminder rows (cascade);
//  5. row level security on with NO policies; anon and authenticated can do nothing;
//     service_role can select, insert and update but not delete;
//  6. rollback drops the table and the migration re-applies cleanly;
//  7. the at_start migration: allows 'at_start', is idempotent, and its rollback narrows the check.
// Usage: /usr/bin/node scripts/tests/webinar-reminders-database.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.webinar-reminders-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try { ({ db } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20270106120000_webinar_reminders';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const AT_START = '20270107120000_webinar_reminder_at_start';
const upAtStart = await readFile(`${root}supabase/migrations/${AT_START}.sql`, 'utf8');
const downAtStart = await readFile(`${root}supabase/rollbacks/${AT_START}.down.sql`, 'utf8');
const reminderCheck = async () => (await one(
  `select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.webinar_reminder_sends'::regclass and conname='webinar_reminder_sends_reminder_check'`))?.d ?? null;
const T = 'webinar_reminder_sends';
const SLUG = 'second-paycheck';
const DUE = '2026-12-18T16:00:00Z'; // hour_before for a 17:00Z start

// 1. Shape.
eq((await one(`select to_regclass('public.${T}')::text t`)).t, T, 'table exists');
eq((await one(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.${T}'::regclass and contype='p'`)).d,
  'PRIMARY KEY (registration_id, reminder)', 'primary key');
const fk = (await one(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.${T}'::regclass and contype='f'`)).d;
ok(/REFERENCES (public\.)?webinar_registrations\(id\) ON DELETE CASCADE/.test(fk), `cascade foreign key: ${fk}`);

const register = async (email, { slug = SLUG, flagged = false, createdAt = '2026-12-15T12:00:00Z', name = 'Sam' } = {}) =>
  (await one(`insert into webinar_registrations (webinar_slug, first_name, email, flagged, created_at) values ($1,$2,$3,$4,$5) returning id`,
    [slug, name, email, flagged, createdAt])).id;
const a = await register('a@example.test');
const b = await register('b@example.test');
const flagged = await register('flagged@example.test', { flagged: true });
const late = await register('late@example.test', { createdAt: '2026-12-18T16:00:01Z' });
const exact = await register('exact@example.test', { createdAt: DUE });
const other = await register('a@example.test', { slug: 'another-webinar' });

await rejects(db.query(`insert into ${T} (registration_id, reminder) values ($1,'two_days_before')`, [a]), /check constraint/, 'unknown reminder refused');
ok(/'at_start'/.test(await reminderCheck()), 'the fixture chain (both migrations) allows at_start');
eq(Number((await one(`select count(*) n from pg_constraint where conrelid='public.${T}'::regclass and contype='c' and pg_get_constraintdef(oid) like '%reminder%'`)).n), 1,
  'exactly one reminder check (the old one was replaced, not added to)');
await rejects(db.query(`insert into ${T} (registration_id, reminder, status) values ($1,'day_before','queued')`, [a]), /check constraint/, 'unknown status refused');
await rejects(db.query(`insert into ${T} (registration_id, reminder) values (gen_random_uuid(),'day_before')`), /foreign key/, 'unknown registration refused');
await rejects(db.query(`insert into webinar_registrations (webinar_slug, first_name, email) values ($1,'Again','a@example.test')`, [SLUG]),
  /webinar_registrations_slug_email_key/, 'one registration per (webinar, email address)');

// 2 + 3. The cron's two statements.
const unsent = async (reminder, dueIso) => (await all(
  `select r.id from webinar_registrations r
    where r.webinar_slug=$1 and r.flagged=false and r.watch_token is not null and r.created_at <= $3
      and not exists (select 1 from ${T} s where s.registration_id=r.id and s.reminder=$2)
    order by r.created_at, r.id`, [SLUG, reminder, dueIso])).map((r) => r.id);
const claim = async (id, reminder) => (await all(
  `insert into ${T} (registration_id, reminder, sent_at, status, error) values ($1,$2,now(),'sent',null)
   on conflict (registration_id, reminder) do nothing returning registration_id`, [id, reminder])).length === 1;

const firstList = await unsent('hour_before', DUE);
eq([...firstList].sort(), [a, b, exact].sort(), 'offered: right slug, not flagged, registered at or before the due time');
ok(!firstList.includes(flagged) && !firstList.includes(late) && !firstList.includes(other), 'flagged, late and other-webinar people are never offered');

// Two overlapping runs: both read the same list before either claims, then claim one by one in turn.
const runOne = await unsent('hour_before', DUE);
const runTwo = await unsent('hour_before', DUE);
const sends = [];
for (let i = 0; i < runOne.length; i++) {
  if (await claim(runOne[i], 'hour_before')) sends.push(['one', runOne[i]]);
  if (await claim(runTwo[i], 'hour_before')) sends.push(['two', runTwo[i]]);
}
eq(sends.length, 3, 'two overlapping runs send three mails for three people, not six');
eq(new Set(sends.map((s) => s[1])).size, 3, 'each person exactly once');
eq(sends.every((s) => s[0] === 'one'), true, 'the second run won no claim');
eq(Number((await one(`select count(*) n from ${T} where reminder='hour_before'`)).n), 3, 'three rows');
eq(await unsent('hour_before', DUE), [], 'a later run is offered nobody');
eq(await claim(a, 'hour_before'), false, 'a second claim for the same person and reminder inserts nothing');
// Another reminder for the same person is its own claim.
eq(await claim(a, 'morning_of'), true, 'a different reminder is claimed on its own');

// A failed send stays recorded and is not offered again; a crashed run's bare claim likewise.
await db.query(`update ${T} set status='failed', error='resend_500' where registration_id=$1 and reminder='hour_before'`, [b]);
eq(await unsent('hour_before', DUE), [], 'a failed send is never offered again');
eq(await claim(b, 'hour_before'), false, 'and cannot be claimed again');
eq((await one(`select status, error from ${T} where registration_id=$1 and reminder='hour_before'`, [b])), { status: 'failed', error: 'resend_500' }, 'failure kept');
await rejects(db.query(`update ${T} set error=repeat('x',501) where registration_id=$1`, [b]), /check constraint/, 'error text capped at 500');

// 5. Row level security and grants.
const rls = await one(`select relrowsecurity r from pg_class where oid='public.${T}'::regclass`);
eq(rls.r, true, 'row level security on');
eq(Number((await one(`select count(*) n from pg_policies where schemaname='public' and tablename=$1`, [T])).n), 0, 'no policies');
const priv = async (role, p) => (await one(`select has_table_privilege($1,'public.${T}',$2) p`, [role, p])).p;
for (const role of ['anon', 'authenticated']) {
  for (const p of ['select', 'insert', 'update', 'delete']) eq(await priv(role, p), false, `${role} has no ${p}`);
  await db.exec(`set role ${role}`);
  try {
    await rejects(db.query(`select * from ${T}`), /permission denied/, `${role} cannot read`);
    await rejects(db.query(`insert into ${T} (registration_id, reminder) values ($1,'day_before')`, [a]), /permission denied/, `${role} cannot write`);
  } finally { await db.exec('reset role'); }
}
eq([await priv('service_role', 'select'), await priv('service_role', 'insert'), await priv('service_role', 'update'), await priv('service_role', 'delete')],
  [true, true, true, false], 'service_role: select, insert, update, no delete');
await db.exec('set role service_role');
try {
  eq(Number((await one(`select count(*) n from ${T}`)).n), 4, 'service_role reads the rows');
  eq(await claim(exact, 'morning_of'), true, 'service_role claims');
  eq(await claim(exact, 'morning_of'), false, 'service_role second claim inserts nothing');
} finally { await db.exec('reset role'); }

// 4. Cascade.
eq(Number((await one(`select count(*) n from ${T} where registration_id=$1`, [a])).n), 2, 'two rows for the first person');
await db.query(`delete from webinar_registrations where id=$1`, [a]);
eq(Number((await one(`select count(*) n from ${T} where registration_id=$1`, [a])).n), 0, 'deleting the registration deletes its reminder rows');
eq(Number((await one(`select count(*) n from ${T}`)).n), 3, 'other rows untouched');

// 6. Rollback and re-apply.
await db.exec(down);
eq((await one(`select to_regclass('public.${T}')::text t`)).t, null, 'rollback drops the table');
eq(Number((await one(`select count(*) n from webinar_registrations where webinar_slug=$1`, [SLUG])).n), 4, 'registrations untouched by rollback');
await db.exec(down);
// The fixture skips SQL text it has already run, so each re-apply is a new string.
await db.exec(`${up}\n-- re-apply`);
eq(Number((await one(`select count(*) n from ${T}`)).n), 0, 're-applied empty');
eq((await one(`select relrowsecurity r from pg_class where oid='public.${T}'::regclass`)).r, true, 'row level security on after re-apply');
await rejects(db.exec(`${up}\n-- second apply`), /already exists/, 'applying twice fails loudly instead of changing anything');

// 7. The at_start migration on the re-applied table.
ok(!/'at_start'/.test(await reminderCheck()), 'the first migration alone does not allow at_start');
const c = await register('c@example.test');
await rejects(db.query(`insert into ${T} (registration_id, reminder) values ($1,'at_start')`, [c]), /check constraint/, 'at_start refused before the widen');
await db.exec(`${upAtStart}\n-- widen`);
for (const reminder of ['day_before', 'morning_of', 'hour_before', 'at_start']) eq(await claim(c, reminder), true, `${reminder} claimable after the widen`);
eq(await claim(c, 'at_start'), false, 'at_start claimed once only');
await rejects(db.query(`insert into ${T} (registration_id, reminder) values ($1,'two_days_before')`, [c]), /check constraint/, 'unknown reminder still refused');
await db.exec(`${upAtStart}\n-- widen again`);
eq(Number((await one(`select count(*) n from ${T} where registration_id=$1`, [c])).n), 4, 'running the widen again keeps every row');
ok(/'at_start'/.test(await reminderCheck()), 'and still allows at_start');
await db.exec(downAtStart);
eq((await all(`select reminder from ${T} where registration_id=$1 order by reminder`, [c])).map((r) => r.reminder),
  ['day_before', 'hour_before', 'morning_of'], 'rollback deletes only the at_start rows');
ok(!/'at_start'/.test(await reminderCheck()), 'rollback narrows the check');
await db.exec(`${upAtStart}\n-- widen after rollback`);
ok(/'at_start'/.test(await reminderCheck()), 'the widen re-applies after rollback');

console.log(`webinar-reminders-database: ${checks} checks passed`);
await db.close();
