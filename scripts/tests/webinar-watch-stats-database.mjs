// Webinar follow-ups v2 watch statistics database check (20270111120000_webinar_watch_stats.sql):
// page opens, visits, watch time and per-email link clicks. Runs on the full migration chain from
// the mobile fixture. Synthetic in-memory data only.
//  1. shape: five new webinar_registrations columns (defaults 0 / empty, never negative, existing
//     rows untouched); webinar_email_clicks primary key (registration_id, email_key), key format,
//     cascade foreign key to webinar_registrations only;
//  2. webinar_record_page_open as the app calls it: first-opened time kept, every opening counted,
//     a new visit only after 30 minutes with no opening and no watching;
//  3. webinar_add_watch_seconds: adds 0..60 a call, ignores zero and negative, never other rows;
//  4. clicks as the app records them (insert ... on conflict do nothing): unique per person and
//     email, the first time kept; "watched after the click" from last_watched_at;
//  5. deleting a registration deletes its clicks;
//  6. row level security on with NO policies; anon and authenticated can neither read the clicks
//     nor call the functions; service_role can select and insert clicks (no update, no delete)
//     and call both functions;
//  7. rollback drops the functions, the table and the columns, and the migration re-applies cleanly.
// Usage: node scripts/tests/webinar-watch-stats-database.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.webinar-watch-stats-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try { ({ db } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20270111120000_webinar_watch_stats';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const T = 'webinar_email_clicks';
const SLUG = 'second-paycheck';
const GAP = 30 * 60;
const COLS = ['page_opened_at', 'page_open_count', 'visit_count', 'last_visit_at', 'watch_seconds_total'];
const columns = async () => Object.fromEntries((await all(
  `select column_name, data_type, is_nullable, column_default from information_schema.columns
    where table_schema='public' and table_name='webinar_registrations' and column_name = any($1)`, [COLS],
)).map((r) => [r.column_name, [r.data_type, r.is_nullable, r.column_default]]));

// 1. Shape.
eq(await columns(), {
  page_opened_at: ['timestamp with time zone', 'YES', null],
  page_open_count: ['integer', 'NO', '0'],
  visit_count: ['integer', 'NO', '0'],
  last_visit_at: ['timestamp with time zone', 'YES', null],
  watch_seconds_total: ['integer', 'NO', '0'],
}, 'five new columns: two nullable times, three counts defaulting to 0');
eq((await one(`select to_regclass('public.${T}')::text t`)).t, T, 'click table exists');
eq((await one(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.${T}'::regclass and contype='p'`)).d,
  'PRIMARY KEY (registration_id, email_key)', 'one row per person and email');
const fks = (await all(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.${T}'::regclass and contype='f'`)).map((r) => r.d);
eq(fks.length, 1, 'one foreign key');
ok(/REFERENCES (public\.)?webinar_registrations\(id\) ON DELETE CASCADE/.test(fks[0]), `cascade to registrations: ${fks[0]}`);
ok(!/chat_accounts/.test(up), 'nothing points at chat_accounts');

const register = async (email, { createdAt = '2026-12-15T12:00:00Z', lastWatched = null } = {}) =>
  (await one(`insert into webinar_registrations (webinar_slug, first_name, email, created_at, last_watched_at) values ($1,'Sam',$2,$3,$4) returning id`,
    [SLUG, email, createdAt, lastWatched])).id;
const a = await register('a@example.test');
const b = await register('b@example.test');
const c = await register('c@example.test');
eq(await one(`select page_opened_at, page_open_count, visit_count, last_visit_at, watch_seconds_total from webinar_registrations where id=$1`, [a]),
  { page_opened_at: null, page_open_count: 0, visit_count: 0, last_visit_at: null, watch_seconds_total: 0 }, 'a new sign-up starts empty');
for (const col of ['page_open_count', 'visit_count', 'watch_seconds_total']) {
  await rejects(db.query(`update webinar_registrations set ${col} = -1 where id=$1`, [a]), /check constraint/, `${col} never negative`);
}
for (const bad of ['Replay', 'no-show', '', 'x'.repeat(61), 'drop table;']) {
  await rejects(db.query(`insert into ${T} (registration_id, email_key) values ($1,$2)`, [a, bad]), /check constraint/, `email_key ${JSON.stringify(bad)} refused`);
}
await rejects(db.query(`insert into ${T} (registration_id, email_key) values (gen_random_uuid(),'no_show_1')`), /foreign key/, 'unknown registration refused');

// 2. Page opens and visits, as the app calls it.
const open = (id, at) => db.query(`select public.webinar_record_page_open($1, $2, $3)`, [id, at, GAP]);
const stats = async (id) => {
  const r = await one(`select extract(epoch from page_opened_at)::bigint o, page_open_count n, visit_count v, extract(epoch from last_visit_at)::bigint l, watch_seconds_total w
    from webinar_registrations where id=$1`, [id]);
  return { opened: r.o === null ? null : new Date(Number(r.o) * 1000).toISOString(), opens: r.n, visits: r.v, last: r.l === null ? null : new Date(Number(r.l) * 1000).toISOString(), seconds: r.w };
};
await open(a, '2026-12-17T15:00:00Z'); // before the premiere: the page still counts
eq(await stats(a), { opened: '2026-12-17T15:00:00.000Z', opens: 1, visits: 1, last: '2026-12-17T15:00:00.000Z', seconds: 0 }, 'first opening: one open, one visit');
await open(a, '2026-12-17T15:10:00Z');
eq((await stats(a)).visits, 1, 'a reload 10 minutes later is the same visit');
eq((await stats(a)).opens, 2, 'but another opening');
await open(a, '2026-12-17T15:39:59Z');
eq((await stats(a)).visits, 1, 'just under 30 minutes after the last opening is still the same visit');
await open(a, '2026-12-17T16:09:59Z');
eq((await stats(a)).visits, 2, '30 minutes or more after the last opening: a return visit');
eq((await stats(a)).opened, '2026-12-17T15:00:00.000Z', 'the first-opened time is kept');
// Watching keeps a visit going: opening again 20 minutes after the last watch save is the same visit.
await db.query(`update webinar_registrations set last_watched_at='2026-12-17T18:00:00Z' where id=$1`, [a]);
await open(a, '2026-12-17T18:20:00Z');
eq((await stats(a)).visits, 2, 'watching within 30 minutes keeps it one visit');
eq((await stats(a)).opens, 5, 'five openings');
await open(b, '2026-12-19T15:00:00Z');
eq((await stats(b)), { opened: '2026-12-19T15:00:00.000Z', opens: 1, visits: 1, last: '2026-12-19T15:00:00.000Z', seconds: 0 }, 'another person counts on their own');
eq((await stats(c)).opens, 0, 'and nobody else is touched');

// 3. Watch seconds.
const add = (id, s) => db.query(`select public.webinar_add_watch_seconds($1, $2)`, [id, s]);
await add(b, 30);
await add(b, 12);
await add(b, 0);
await add(b, -50);
eq((await stats(b)).seconds, 42, '30 + 12; zero and negative add nothing');
await add(b, 5000);
eq((await stats(b)).seconds, 102, 'at most 60 a call');
eq((await stats(c)).seconds, 0, 'never another person');

// 4. Clicks, as the app records them.
const click = async (id, key, at) => (await all(
  `insert into ${T} (registration_id, email_key, clicked_at) values ($1,$2,$3) on conflict (registration_id, email_key) do nothing returning registration_id`, [id, key, at])).length === 1;
eq(await click(a, 'no_show_2', '2026-12-19T16:00:00Z'), true, 'first click recorded');
eq(await click(a, 'no_show_2', '2026-12-19T18:00:00Z'), false, 'a second click on the same email changes nothing');
eq(await click(a, 'no_show_3', '2026-12-22T16:00:00Z'), true, 'another email is its own click');
eq(await click(b, 'no_show_2', '2026-12-19T17:00:00Z'), true, 'another person is their own click');
eq((await one(`select extract(epoch from clicked_at)::bigint e from ${T} where registration_id=$1 and email_key='no_show_2'`, [a])).e,
  Date.parse('2026-12-19T16:00:00Z') / 1000, 'the first click time is kept');
const defaults = await one(`insert into ${T} (registration_id, email_key) values ($1,'defaults_check') returning clicked_at is not null c`, [c]);
eq(defaults, { c: true }, 'clicked_at defaults to now');
await db.query(`delete from ${T} where email_key='defaults_check'`);
await db.query(`update webinar_registrations set last_watched_at='2026-12-19T16:30:00Z' where id=$1`, [b]);
const watchedAfter = async (key) => Number((await one(
  `select count(*) n from ${T} k join webinar_registrations r on r.id=k.registration_id where k.email_key=$1 and r.last_watched_at >= k.clicked_at`, [key])).n);
eq(Number((await one(`select count(*) n from ${T} where email_key='no_show_2'`)).n), 2, 'two people clicked no_show_2');
eq(await watchedAfter('no_show_2'), 0, 'b last watched before clicking, a long before: nobody watched after the click');
await db.query(`update webinar_registrations set last_watched_at='2026-12-19T17:20:00Z' where id=$1`, [b]);
eq(await watchedAfter('no_show_2'), 1, 'b watched after clicking');

// 6. Row level security, grants, function rights.
eq((await one(`select relrowsecurity r from pg_class where oid='public.${T}'::regclass`)).r, true, 'row level security on');
eq(Number((await one(`select count(*) n from pg_policies where schemaname='public' and tablename=$1`, [T])).n), 0, 'no policies');
const priv = async (role, p) => (await one(`select has_table_privilege($1,'public.${T}',$2) p`, [role, p])).p;
const fn = async (role, sig) => (await one(`select has_function_privilege($1, $2, 'execute') p`, [role, sig])).p;
const OPEN_SIG = 'public.webinar_record_page_open(uuid, timestamptz, integer)';
const ADD_SIG = 'public.webinar_add_watch_seconds(uuid, integer)';
for (const role of ['anon', 'authenticated']) {
  for (const p of ['select', 'insert', 'update', 'delete']) eq(await priv(role, p), false, `${role} has no ${p} on clicks`);
  eq(await fn(role, OPEN_SIG), false, `${role} cannot record page opens`);
  eq(await fn(role, ADD_SIG), false, `${role} cannot add watch time`);
  await db.exec(`set role ${role}`);
  try {
    await rejects(db.query(`select * from ${T}`), /permission denied/, `${role} cannot read clicks`);
    await rejects(db.query(`select public.webinar_add_watch_seconds($1, 30)`, [b]), /permission denied/, `${role} cannot call the watch-time function`);
    await rejects(db.query(`select public.webinar_record_page_open($1, now(), 1800)`, [b]), /permission denied/, `${role} cannot call the page-open function`);
  } finally { await db.exec('reset role'); }
}
eq([await priv('service_role', 'select'), await priv('service_role', 'insert'), await priv('service_role', 'update'), await priv('service_role', 'delete')],
  [true, true, false, false], 'service_role: select and insert clicks only');
eq([await fn('service_role', OPEN_SIG), await fn('service_role', ADD_SIG)], [true, true], 'service_role calls both functions');
await db.exec('set role service_role');
try {
  await db.query(`select public.webinar_add_watch_seconds($1, 30)`, [c]);
  await db.query(`select public.webinar_record_page_open($1, '2026-12-20T15:00:00Z', 1800)`, [c]);
  eq(await click(c, 'left_early_2', '2026-12-20T15:00:00Z'), true, 'service_role records a click');
  await rejects(db.query(`delete from ${T} where registration_id=$1`, [c]), /permission denied/, 'service_role cannot delete clicks');
} finally { await db.exec('reset role'); }
eq((await stats(c)), { opened: '2026-12-20T15:00:00.000Z', opens: 1, visits: 1, last: '2026-12-20T15:00:00.000Z', seconds: 30 }, 'the functions work as service_role');

// 5. Cascade.
eq(Number((await one(`select count(*) n from ${T} where registration_id=$1`, [a])).n), 2, 'two clicks for the first person');
await db.query(`delete from webinar_registrations where id=$1`, [a]);
eq(Number((await one(`select count(*) n from ${T} where registration_id=$1`, [a])).n), 0, 'deleting the registration deletes its clicks');

// 7. Rollback and re-apply.
const regsBefore = Number((await one(`select count(*) n from webinar_registrations`)).n);
await db.exec(down);
eq((await one(`select to_regclass('public.${T}')::text t`)).t, null, 'rollback drops the click table');
eq(await columns(), {}, 'rollback drops the five columns');
eq(Number((await one(`select count(*) n from pg_proc where proname in ('webinar_record_page_open','webinar_add_watch_seconds')`)).n), 0, 'rollback drops both functions');
eq(Number((await one(`select count(*) n from webinar_registrations`)).n), regsBefore, 'registrations untouched by rollback');
await db.exec(`${down}\n-- again`);
await db.exec(`${up}\n-- re-apply`);
eq(Number((await one(`select count(*) n from ${T}`)).n), 0, 're-applied empty');
eq((await stats(b)).opens, 0, 're-applied columns start at 0 for existing rows');
eq((await one(`select relrowsecurity r from pg_class where oid='public.${T}'::regclass`)).r, true, 'row level security on after re-apply');
eq(await fn('anon', ADD_SIG), false, 'anon still cannot call after re-apply');
await rejects(db.exec(`${up}\n-- second apply`), /already exists/, 'applying twice fails loudly instead of changing anything');

console.log(`webinar-watch-stats-database: ${checks} checks passed`);
await db.close();
