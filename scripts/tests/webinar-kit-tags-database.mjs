// Webinar Kit tag state table database check (20270108120000_webinar_kit_tags.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic in-memory data only.
//  1. shape: primary key registration_id, cascade foreign key, segment/failures/error checks,
//     applied_at goes with segment, claim_id goes with claimed_at;
//  2. webinar_kit_tag_claim() exactly as the cron calls it: the first claim for a new person
//     inserts the row, a second run cannot take a held person, a claim only works while the tag
//     on record is still the one the run read, a claim older than 15 minutes can be taken over;
//     two overlapping runs that read the same list each get every person at most once;
//  3. finish and fail as the cron writes them (only by the run holding the claim);
//  4. Bought is final: moving a row off 'bought' is refused;
//  5. deleting a registration deletes its row (cascade);
//  6. row level security on with NO policies; anon and authenticated can do nothing (also not
//     call the claim function); service_role can select, insert, update, claim, but not delete;
//  7. no column references chat_accounts, so chat_merge_account_columns() needs no entry;
//  8. rollback drops the table and functions, and the migration re-applies cleanly.
// Usage: /usr/bin/node scripts/tests/webinar-kit-tags-database.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.webinar-kit-tags-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try { ({ db } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20270108120000_webinar_kit_tags';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const T = 'webinar_kit_tags';
const SLUG = 'second-paycheck';
const NOW = '2026-12-18T20:00:00Z';
const later = (minutes) => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();
const uuid = () => crypto.randomUUID();

// 1. Shape.
eq((await one(`select to_regclass('public.${T}')::text t`)).t, T, 'table exists');
eq((await one(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.${T}'::regclass and contype='p'`)).d,
  'PRIMARY KEY (registration_id)', 'primary key');
const fk = (await one(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.${T}'::regclass and contype='f'`)).d;
ok(/REFERENCES (public\.)?webinar_registrations\(id\) ON DELETE CASCADE/.test(fk), `cascade foreign key: ${fk}`);

const register = async (email, { flagged = false } = {}) =>
  (await one(`insert into webinar_registrations (webinar_slug, first_name, email, flagged, created_at) values ($1,'Sam',$2,$3,'2026-12-15T12:00:00Z') returning id`,
    [SLUG, email, flagged])).id;
const a = await register('a@example.test');
const b = await register('b@example.test');
const c = await register('c@example.test');

const claim = async (id, expected, claimId, now = NOW) =>
  (await one(`select public.webinar_kit_tag_claim($1, $2, $3, $4) as ok`, [id, expected, claimId, now])).ok;
const finish = async (id, claimId, segment, now = NOW) => (await db.query(
  `update ${T} set segment=$3, applied_at=$4, claim_id=null, claimed_at=null, failures=0, last_error=null, last_error_at=null
    where registration_id=$1 and claim_id=$2`, [id, claimId, segment, now])).affectedRows;
const fail = async (id, claimId, error, failures) => (await db.query(
  `update ${T} set claim_id=null, claimed_at=null, failures=$4, last_error=$3, last_error_at=now()
    where registration_id=$1 and claim_id=$2`, [id, claimId, error, failures])).affectedRows;
const row = async (id) => one(`select segment, claim_id, failures, last_error, applied_at is not null applied from ${T} where registration_id=$1`, [id]);

await rejects(db.query(`insert into ${T} (registration_id, segment, applied_at) values ($1,'watched',now())`, [a]), /check constraint/, 'unknown segment refused');
await rejects(db.query(`insert into ${T} (registration_id, segment) values ($1,'no_show')`, [a]), /webinar_kit_tags_applied_check/, 'a segment needs applied_at');
await rejects(db.query(`insert into ${T} (registration_id, claim_id) values ($1, gen_random_uuid())`, [a]), /webinar_kit_tags_claim_check/, 'a claim needs claimed_at');
await rejects(db.query(`insert into ${T} (registration_id, last_error) values ($1,'failed for a@example.test')`, [a]), /check constraint/, 'an error with an email address is refused');
await rejects(db.query(`insert into ${T} (registration_id, last_error) values ($1, repeat('x', 81))`, [a]), /check constraint/, 'error text capped at 80');
await rejects(db.query(`insert into ${T} (registration_id, failures) values ($1, -1)`, [a]), /check constraint/, 'failures not negative');
await rejects(db.query(`insert into ${T} (registration_id) values (gen_random_uuid())`), /foreign key/, 'unknown registration refused');
await rejects(db.query(`select public.webinar_kit_tag_claim($1, null, null, now())`, [a]), /claim id required/, 'a claim id is required');

// 2. Claims.
const c1 = uuid();
eq(await claim(a, null, c1), true, 'first claim for a new person inserts the row');
eq(await claim(a, null, uuid(), later(5)), false, 'a second run cannot take a held person');
eq(await claim(a, 'no_show', uuid(), later(5)), false, 'nor with another expected tag');
eq(await finish(a, uuid(), 'no_show'), 0, 'finish by a run that does not hold the claim changes nothing');
eq(await finish(a, c1, 'no_show'), 1, 'finish by the holder');
eq(await row(a), { segment: 'no_show', claim_id: null, failures: 0, last_error: null, applied: true }, 'tag on record, claim released');
eq(await claim(a, null, uuid(), later(1)), false, 'a run that read "no tag yet" cannot claim after the tag went on');
const c2 = uuid();
eq(await claim(a, 'no_show', c2, later(30)), true, 'a run that read "no_show" can claim');
eq(await claim(a, 'no_show', uuid(), later(44)), false, 'still held 14 minutes later');
const c3 = uuid();
eq(await claim(a, 'no_show', c3, later(46)), true, 'a claim older than 15 minutes is taken over');
eq(await finish(a, c2, 'left_early'), 0, 'the crashed run can no longer finish');
eq(await fail(a, c3, 'kit_500_untag', 1), 1, 'fail releases the claim with a short error');
eq(await row(a), { segment: 'no_show', claim_id: null, failures: 1, last_error: 'kit_500_untag', applied: true }, 'tag on record kept after a failure');

// Two overlapping runs read the same list (b and c have no row yet) and claim in turn.
const wins = [];
for (const id of [b, c]) {
  for (const run of ['one', 'two']) if (await claim(id, null, uuid())) wins.push([run, id]);
}
eq(wins, [['one', b], ['one', c]], 'each person claimed by one run only');

// 4. Bought is final.
const c4 = uuid();
eq(await claim(a, 'no_show', c4, later(60)), true, 'claim to move to bought');
eq(await finish(a, c4, 'bought', later(61)), 1, 'moved to bought');
await rejects(db.query(`update ${T} set segment='left_early' where registration_id=$1`, [a]), /bought is final/, 'bought cannot move back');
await rejects(db.query(`update ${T} set segment=null, applied_at=null where registration_id=$1`, [a]), /bought is final/, 'nor be cleared');
const c5 = uuid();
eq(await claim(a, 'bought', c5, later(62)), true, 'a bought row can still be claimed (the app never plans it)');
eq(await fail(a, c5, 'kit_500_tag', 1), 1, 'and released');
eq((await row(a)).segment, 'bought', 'still bought');

// 6. Row level security, grants and the function's grants.
eq((await one(`select relrowsecurity r from pg_class where oid='public.${T}'::regclass`)).r, true, 'row level security on');
eq(Number((await one(`select count(*) n from pg_policies where schemaname='public' and tablename=$1`, [T])).n), 0, 'no policies');
const priv = async (role, p) => (await one(`select has_table_privilege($1,'public.${T}',$2) p`, [role, p])).p;
const exec = async (role) => (await one(`select has_function_privilege($1,'public.webinar_kit_tag_claim(uuid,text,uuid,timestamptz)','execute') p`, [role])).p;
for (const role of ['anon', 'authenticated']) {
  for (const p of ['select', 'insert', 'update', 'delete']) eq(await priv(role, p), false, `${role} has no ${p}`);
  eq(await exec(role), false, `${role} cannot call the claim function`);
  await db.exec(`set role ${role}`);
  try {
    await rejects(db.query(`select * from ${T}`), /permission denied/, `${role} cannot read`);
    await rejects(db.query(`select public.webinar_kit_tag_claim($1, null, gen_random_uuid(), now())`, [b]), /permission denied/, `${role} cannot claim`);
  } finally { await db.exec('reset role'); }
}
eq([await priv('service_role', 'select'), await priv('service_role', 'insert'), await priv('service_role', 'update'), await priv('service_role', 'delete')],
  [true, true, true, false], 'service_role: select, insert, update, no delete');
eq(await exec('service_role'), true, 'service_role can call the claim function');
const d = await register('d@example.test');
await db.exec('set role service_role');
try {
  const sc = uuid();
  eq(await claim(d, null, sc), true, 'service_role claims a new person');
  eq(await claim(d, null, uuid()), false, 'service_role second claim gets nothing');
  eq(await finish(d, sc, 'clicked_offer'), 1, 'service_role finishes');
} finally { await db.exec('reset role'); }

// 7. Not tied to chat accounts.
eq(Number((await one(`select count(*) n from pg_constraint where conrelid='public.${T}'::regclass and contype='f' and confrelid='public.chat_accounts'::regclass`)).n), 0,
  'no foreign key to chat_accounts');

// 5. Cascade.
await db.query(`delete from webinar_registrations where id=$1`, [b]);
eq(Number((await one(`select count(*) n from ${T} where registration_id=$1`, [b])).n), 0, 'deleting the registration deletes its row');
eq(Number((await one(`select count(*) n from ${T}`)).n), 3, 'other rows untouched');

// 8. Rollback and re-apply.
await db.exec(down);
eq((await one(`select to_regclass('public.${T}')::text t`)).t, null, 'rollback drops the table');
eq(Number((await one(`select count(*) n from pg_proc where proname in ('webinar_kit_tag_claim','webinar_kit_tags_guard')`)).n), 0, 'rollback drops the functions');
eq(Number((await one(`select count(*) n from webinar_registrations where webinar_slug=$1`, [SLUG])).n), 3, 'registrations untouched by rollback');
await db.exec(down);
// The fixture skips SQL text it has already run, so each re-apply is a new string.
await db.exec(`${up}\n-- re-apply`);
eq(Number((await one(`select count(*) n from ${T}`)).n), 0, 're-applied empty');
eq((await one(`select relrowsecurity r from pg_class where oid='public.${T}'::regclass`)).r, true, 'row level security on after re-apply');
eq(await claim(c, null, uuid()), true, 'claim works after re-apply');
await rejects(db.exec(`${up}\n-- second apply`), /already exists/, 'applying twice fails loudly instead of changing anything');

console.log(`webinar-kit-tags-database: ${checks} checks passed`);
await db.close();
