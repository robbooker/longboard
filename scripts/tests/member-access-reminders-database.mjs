// Member access reminders database check (20270121120000_member_access_reminders.sql): the
// per-member send log member_access_reminders. Runs on the full migration chain from the mobile
// fixture. Synthetic in-memory data only.
//  1. shape: primary key (person_id, reminder_key), only access_1 / access_2, status, error and
//     token_hash checks, defaults, cascade from member_people, purchase set null on delete;
//  2. claim-then-send exactly as the cron does it (insert ... on conflict do nothing returning):
//     two overlapping runs remind each member once; a third key is refused (max two);
//  3. "signed in from this reminder": the stored token hash joins member_welcome_tokens;
//  3b. member_club_last_visits: club room opens since a time, on the linked or Rob Booker account;
//  4. row level security on with NO policies; anon and authenticated can do nothing;
//     service_role can select, insert and update but not delete;
//  5. rollback drops the table and the migration re-applies cleanly.
// Usage: /usr/bin/node scripts/tests/member-access-reminders-database.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.member-access-reminders-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try { ({ db } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20270121120000_member_access_reminders';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const T = 'member_access_reminders';
const HASH = (c) => c.repeat(64);

// 1. Shape.
eq((await one(`select to_regclass('public.${T}')::text t`)).t, T, 'table exists');
eq((await one(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.${T}'::regclass and contype='p'`)).d,
  'PRIMARY KEY (person_id, reminder_key)', 'primary key');
const fks = (await all(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.${T}'::regclass and contype='f' order by 1`)).map((r) => r.d);
ok(fks.some((d) => /REFERENCES (public\.)?member_people\(id\) ON DELETE CASCADE/.test(d)), `cascade from member_people: ${fks}`);
ok(fks.some((d) => /REFERENCES (public\.)?member_purchases\(id\) ON DELETE SET NULL/.test(d)), `purchase set null: ${fks}`);

const person = async (email) => (await one(`insert into member_people (email) values ($1) returning id`, [email])).id;
await db.query(`insert into member_products (key, name) values ('booker-stock-club','Booker Stock Club') on conflict do nothing`).catch(() => {});
const purchase = async (personId) => (await one(`insert into member_purchases (person_id, product_key, kind, status, livemode) values ($1,'booker-stock-club','one_time','paid',true) returning id`, [personId])).id;
const a = await person('a@example.test');
const b = await person('b@example.test');
const pa = await purchase(a);
const pb = await purchase(b);

for (const bad of ['access_3', 'Access_1', '', 'welcome']) {
  await rejects(db.query(`insert into ${T} (person_id, reminder_key) values ($1,$2)`, [a, bad]), /check constraint/, `reminder_key ${JSON.stringify(bad)} refused`);
}
await rejects(db.query(`insert into ${T} (person_id, reminder_key, status) values ($1,'access_1','queued')`, [a]), /check constraint/, 'unknown status refused');
await rejects(db.query(`insert into ${T} (person_id, reminder_key, token_hash) values ($1,'access_1','not-a-hash')`, [a]), /check constraint/, 'token_hash must be a sha256 hex');
await rejects(db.query(`insert into ${T} (person_id, reminder_key) values (gen_random_uuid(),'access_1')`), /foreign key/, 'unknown person refused');
const defaults = await one(`insert into ${T} (person_id, reminder_key) values ($1,'access_1') returning status, error, token_hash, purchase_id, sent_at is not null s`, [b]);
eq(defaults, { status: 'sent', error: null, token_hash: null, purchase_id: null, s: true }, 'defaults: sent, no error, sent_at now');
await db.query(`delete from ${T}`);

// 2. The cron's claim.
const claim = async (id, key, purchaseId, hash) => (await all(
  `insert into ${T} (person_id, reminder_key, purchase_id, token_hash, sent_at, status) values ($1,$2,$3,$4,now(),'sent')
   on conflict (person_id, reminder_key) do nothing returning person_id`, [id, key, purchaseId, hash])).length === 1;
const wins = [];
for (const id of [a, b]) {
  if (await claim(id, 'access_1', id === a ? pa : pb, HASH(id === a ? 'a' : 'b'))) wins.push(['one', id]);
  if (await claim(id, 'access_1', id === a ? pa : pb, HASH('c'))) wins.push(['two', id]);
}
eq(wins.length, 2, 'two overlapping runs remind two members twice, not four times');
eq(wins.every((w) => w[0] === 'one'), true, 'the second run won no claim');
eq(await claim(a, 'access_2', pa, HASH('d')), true, 'reminder 02 is its own claim');
eq(await claim(a, 'access_2', pa, HASH('e')), false, 'and only once');
eq(Number((await one(`select count(*) n from ${T} where person_id=$1`, [a])).n), 2, 'at most two rows per member');
await db.query(`update ${T} set status='failed', error='resend_500' where person_id=$1 and reminder_key='access_1'`, [b]);
eq(await claim(b, 'access_1', pb, HASH('f')), false, 'a failed reminder cannot be claimed again');
await rejects(db.query(`update ${T} set error=repeat('x',301) where person_id=$1`, [b]), /check constraint/, 'error text capped at 300');

// 3. Signed in from the reminder.
await db.query(`insert into member_welcome_tokens (person_id, email, token_hash, purpose, expires_at, consumed_at) values ($1,'a@example.test',$2,'email',now()+interval '7 days',now())`, [a, HASH('a')]);
const used = await one(`select count(*) filter (where t.consumed_at is not null)::int n from ${T} r join member_welcome_tokens t on t.token_hash=r.token_hash where r.reminder_key='access_1'`);
eq(used.n, 1, 'the stored hash finds the link that was used');

// 3b. member_club_last_visits: club room opens on the person's own chat account or their Rob Booker
// account's chat account, since a time; other rooms, other people and earlier opens do not count.
{
  const visit = (account, at, feature = 'room:club') => db.query(
    `insert into chat_feature_usage_daily(day,account_id,feature,opens,first_at,last_at) values(($2::timestamptz at time zone 'America/Chicago')::date,$1,$3,1,$2,$2)`, [account, at, feature]);
  const linked = (await one(`insert into chat_accounts default values returning id`)).id;
  const lbUser = (await one(`insert into auth.users(id) values(gen_random_uuid()) returning id`)).id;
  await db.query(`insert into profiles(id,email) values($1,' LB@Example.test ')`, [lbUser]);
  const lbAccount = (await one(`insert into chat_accounts(longboard_user_id) values($1) returning id`, [lbUser])).id;
  const c = await person('c@example.test'); // a chat account linked before the purchase
  const lb = await person('lb@example.test'); // a Rob Booker account, no chat_account_id
  const none = await person('none@example.test'); // no account at all
  await db.query(`update member_people set chat_account_id=$1 where id=$2`, [linked, c]);
  const BOUGHT = '2026-12-17T15:00:00Z';
  await visit(linked, '2026-12-17T14:00:00Z'); // before the purchase
  await visit(linked, '2026-12-18T16:00:00Z', 'room:main'); // after, but another room
  await visit(lbAccount, '2026-12-18T09:30:00Z'); // after, the Longboard account's chat account
  const visits = async (since) => Object.fromEntries((await all(`select person_id, last_club_at from member_club_last_visits($1::uuid[], $2)`, [[c, lb, none], since]))
    .map((r) => [r.person_id, new Date(r.last_club_at).toISOString()]));
  eq(await visits(BOUGHT), { [lb]: '2026-12-18T09:30:00.000Z' }, 'after the purchase: only the Rob Booker account opened the club');
  eq(await visits('2026-12-17T13:00:00Z'), { [c]: '2026-12-17T14:00:00.000Z', [lb]: '2026-12-18T09:30:00.000Z' }, 'an earlier since sees the earlier open');
  await visit(linked, '2026-12-18T20:00:00Z');
  eq((await visits(BOUGHT))[c], '2026-12-18T20:00:00.000Z', 'the linked chat account opening the club counts');
  eq(Number((await one(`select count(*) n from member_club_last_visits(null, now())`)).n), 0, 'no people, no rows');
  const fn = await one(`select prosecdef d, provolatile v from pg_proc where proname='member_club_last_visits'`);
  eq(fn, { d: false, v: 's' }, 'security invoker, stable');
  for (const role of ['anon', 'authenticated']) eq((await one(`select has_function_privilege($1,'public.member_club_last_visits(uuid[],timestamptz)','execute') p`, [role])).p, false, `${role} cannot call it`);
  eq((await one(`select has_function_privilege('service_role','public.member_club_last_visits(uuid[],timestamptz)','execute') p`)).p, true, 'service_role can call it');
}

// 4. Row level security and grants.
eq((await one(`select relrowsecurity r from pg_class where oid='public.${T}'::regclass`)).r, true, 'row level security on');
eq(Number((await one(`select count(*) n from pg_policies where schemaname='public' and tablename=$1`, [T])).n), 0, 'no policies');
const priv = async (role, p) => (await one(`select has_table_privilege($1,'public.${T}',$2) p`, [role, p])).p;
for (const role of ['anon', 'authenticated']) {
  for (const p of ['select', 'insert', 'update', 'delete']) eq(await priv(role, p), false, `${role} has no ${p}`);
  await db.exec(`set role ${role}`);
  try {
    await rejects(db.query(`select * from ${T}`), /permission denied/, `${role} cannot read`);
    await rejects(db.query(`insert into ${T} (person_id, reminder_key) values ($1,'access_1')`, [a]), /permission denied/, `${role} cannot write`);
  } finally { await db.exec('reset role'); }
}
eq([await priv('service_role', 'select'), await priv('service_role', 'insert'), await priv('service_role', 'update'), await priv('service_role', 'delete')],
  [true, true, true, false], 'service_role: select, insert, update, no delete');
await db.exec('set role service_role');
try {
  eq(await claim(b, 'access_2', pb, HASH('9')), true, 'service_role claims');
  await rejects(db.query(`delete from ${T} where person_id=$1`, [b]), /permission denied/, 'service_role cannot delete reminders');
} finally { await db.exec('reset role'); }

// Cascade / set null.
await db.query(`delete from member_purchases where id=$1`, [pb]);
eq((await all(`select purchase_id from ${T} where person_id=$1`, [b])).every((r) => r.purchase_id === null), true, 'deleting a purchase keeps the reminder rows, purchase cleared');
await db.query(`delete from member_people where id=$1`, [a]);
eq(Number((await one(`select count(*) n from ${T} where person_id=$1`, [a])).n), 0, 'deleting the person deletes their reminder rows');

// 5. Rollback and re-apply.
await db.exec(down);
eq((await one(`select to_regclass('public.${T}')::text t`)).t, null, 'rollback drops the table');
eq((await one(`select count(*)::int n from pg_proc where proname='member_club_last_visits'`)).n, 0, 'rollback drops the visit lookup');
await db.exec(`${down}\n-- again`);
await db.exec(`${up}\n-- re-apply`);
eq(Number((await one(`select count(*) n from ${T}`)).n), 0, 're-applied empty');
eq((await one(`select relrowsecurity r from pg_class where oid='public.${T}'::regclass`)).r, true, 'row level security on after re-apply');
await rejects(db.exec(`${up}\n-- second apply`), /already exists/, 'applying twice fails loudly instead of changing anything');

console.log(`member-access-reminders-database: ${checks} checks passed`);
