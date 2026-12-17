// Rob Booker TV subscribers database check (20270113120000_tv_subscribers.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic in-memory data only.
//  1. shape: three tables, email stored lower-cased and unique, status and hash shape checks, no
//     foreign key to chat accounts (only to tv_subscribers);
//  2. tv_subscribe_request: a new address gets a confirm email; again inside 10 minutes does not
//     (cooldown); at most 3 per address per 24 hours (daily_limit); at most the hourly cap across
//     all addresses, resends to one address included (hourly_cap); a confirmed address never;
//     log rows older than 2 days are pruned;
//  3. tv_subscribe_release: puts back the earlier token, time and status and drops the log row (the
//     earlier link keeps working and the failed try counts against no limit); a later sign-up wins;
//  4. tv_subscribe_confirm: invalid, expired after the TTL, confirmed (also a second time), and
//     invalid after unsubscribing; only the newest link works;
//  5. tv_unsubscribe: unsubscribed, already, not_found; a later sign-up starts over (pending);
//  6. episode sends: claim once per subscriber and episode, a failed one may be claimed again, a
//     sent or still-sending one never; only confirmed subscribers;
//  7. row level security on with NO policies; anon and authenticated can neither read the tables
//     nor run the functions; service_role runs the functions but cannot write the send log itself;
//  8. rollback drops everything and the migration re-applies cleanly.
// Usage: node scripts/tests/tv-subscribers-database.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.tv-subscribers-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try { ({ db } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20270113120000_tv_subscribers';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const TABLES = ['tv_confirm_sends', 'tv_subscriber_sends', 'tv_subscribers'];
const FUNCTIONS = ['tv_claim_episode_send', 'tv_finish_episode_send', 'tv_subscribe_confirm', 'tv_subscribe_release', 'tv_subscribe_request', 'tv_unsubscribe'];

const COOLDOWN = 600;
const DAILY = 3;
const TTL = 7 * 24 * 3600;
let idN = 0;
const newId = () => `00000000-0000-4000-8000-${String(++idN).padStart(12, '0')}`;
let hashN = 0;
const hash = () => (++hashN).toString(16).padStart(64, '0');
const unsubHash = {};
const request = async (email, { cap = 300, daily = DAILY, confirm = hash() } = {}) => {
  unsubHash[email] ??= hash();
  const r = (await one('select public.tv_subscribe_request($1,$2,$3::uuid,$4,$5,$6,$7,$8) as r', [email, 'home', newId(), unsubHash[email], confirm, COOLDOWN, daily, cap])).r;
  return { ...r, confirm };
};
const release = (r) => db.query('select public.tv_subscribe_release($1::uuid,$2::bigint,$3::timestamptz,$4::timestamptz,$5,$6)', [r.id, r.send_id, r.sent_at, r.previous_sent_at, r.previous_hash, r.previous_status]);
const confirm = async (h) => (await one('select public.tv_subscribe_confirm($1,$2) as r', [h, TTL])).r;
const unsubscribe = async (h) => (await one('select public.tv_unsubscribe($1) as r', [h])).r;
const claim = async (id, slug) => (await one('select public.tv_claim_episode_send($1::uuid,$2) as r', [id, slug])).r;
const finish = (id, slug, okay, error = null) => db.query('select public.tv_finish_episode_send($1::uuid,$2,$3,$4)', [id, slug, okay, error]);
const row = (email) => one('select * from tv_subscribers where email=$1', [email]);
const logCount = async (email) => (await one('select count(*)::int as n from tv_confirm_sends c join tv_subscribers s on s.id=c.subscriber_id where s.email=$1', [email])).n;
/** Move this address's log (and its confirm_sent_at) back in time, as if that long had passed. */
const age = async (email, interval) => {
  await db.query(`update tv_confirm_sends set sent_at = sent_at - interval '${interval}' where subscriber_id = (select id from tv_subscribers where email=$1)`, [email]);
  await db.query(`update tv_subscribers set confirm_sent_at = confirm_sent_at - interval '${interval}' where email=$1`, [email]);
};

// 1. shape
eq((await all(`select table_name from information_schema.tables where table_schema='public' and table_name in (${TABLES.map(t => `'${t}'`).join()}) order by 1`)).map(r => r.table_name), TABLES, 'three tables');
eq((await all("select column_name from information_schema.columns where table_schema='public' and table_name='tv_subscribers' order by ordinal_position")).map(r => r.column_name),
  ['id', 'email', 'status', 'confirm_token_hash', 'confirm_sent_at', 'confirmed_at', 'unsubscribe_token_hash', 'unsubscribed_at', 'source', 'created_at', 'updated_at'], 'subscriber columns');
eq((await all("select distinct confrelid::regclass::text as t from pg_constraint where conrelid in ('public.tv_subscribers'::regclass,'public.tv_confirm_sends'::regclass,'public.tv_subscriber_sends'::regclass) and contype='f'")).map(r => r.t), ['tv_subscribers'], 'foreign keys only to tv_subscribers (no tie to chat accounts)');
await rejects(db.query("insert into tv_subscribers(email) values ('Pat@Example.com')"), /check/, 'email must be stored lower-cased');
await rejects(db.query("insert into tv_subscribers(email, status) values ('x@example.com','gone')"), /check/, 'status is pending, confirmed or unsubscribed');
await rejects(db.query("insert into tv_subscribers(email, confirm_token_hash) values ('y@example.com','abc')"), /check/, 'a confirm hash is 64 hex characters');
await rejects(request('Pat@Example.com'), /tv_bad_email/, 'request refuses an address that is not lower-cased');
await rejects(request('pat@example.com', { daily: -1 }), /tv_bad_limits/, 'request refuses bad limits');

// 2. limits
const first = await request('pat@example.com');
eq([first.send, first.reason, first.previous_hash, first.previous_status], [true, null, null, 'pending'], 'a new address gets a confirm email');
const r1 = await row('pat@example.com');
eq([r1.status, r1.confirm_token_hash, r1.unsubscribe_token_hash, r1.source], ['pending', first.confirm, unsubHash['pat@example.com'], 'home'], 'pending, with the hashes the app made');
eq(await one('select count(*)::int as n from tv_subscribers'), { n: 1 }, 'one row');
const again = await request('pat@example.com');
eq([again.send, again.reason, again.id], [false, 'cooldown', first.id], 'again inside 10 minutes: no email');
await rejects(db.query("insert into tv_subscribers(email) values ('pat@example.com')"), /duplicate key/, 'one row per address');
await age('pat@example.com', '11 minutes');
const second = await request('pat@example.com');
eq([second.send, second.previous_hash], [true, first.confirm], 'after 10 minutes: another email (and the earlier hash comes back for release)');
eq(await confirm(first.confirm), 'invalid', 'only the newest link works');
await age('pat@example.com', '11 minutes');
eq((await request('pat@example.com')).send, true, 'a third in 24 hours');
await age('pat@example.com', '11 minutes');
eq((await request('pat@example.com')).reason, 'daily_limit', 'not a fourth in 24 hours');
eq(await logCount('pat@example.com'), 3, 'three logged');
await age('pat@example.com', '24 hours');
const nextDay = await request('pat@example.com');
eq(nextDay.send, true, 'a day later: allowed again');
await age('pat@example.com', '3 days');
await request('other-prune@example.com');
eq(await logCount('pat@example.com'), 0, 'log rows older than 2 days are pruned');
// Hourly cap: counts every send, resends to one address included.
await db.query('delete from tv_confirm_sends');
const capA = await request('cap-a@example.com', { cap: 2 });
await age('cap-a@example.com', '11 minutes');
const capA2 = await request('cap-a@example.com', { cap: 2 });
eq([capA.send, capA2.send], [true, true], 'two emails to one address');
eq((await request('cap-b@example.com', { cap: 2 })).reason, 'hourly_cap', 'the cap counts both, so a third address waits');
await db.query("update tv_confirm_sends set sent_at = sent_at - interval '61 minutes'");
eq((await request('cap-b@example.com', { cap: 2 })).send, true, 'an hour later: allowed');

// 3. release
const rel1 = await request('rel@example.com');
await age('rel@example.com', '11 minutes');
const rel2 = await request('rel@example.com');
await release(rel2);
const relRow = await row('rel@example.com');
eq([relRow.status, relRow.confirm_token_hash], ['pending', rel1.confirm], 'release puts the earlier token back');
eq(new Date(relRow.confirm_sent_at).toISOString(), new Date(rel2.previous_sent_at).toISOString(), 'and its time');
eq(await logCount('rel@example.com'), 1, 'and drops the failed send from the log');
eq(await confirm(rel1.confirm), 'confirmed', 'the earlier link still works');
// A later sign-up wins over an old release.
const late1 = await request('late@example.com');
await age('late@example.com', '11 minutes');
const late2 = await request('late@example.com');
await release(late1);
eq((await row('late@example.com')).confirm_token_hash, late2.confirm, 'an old release changes nothing after a newer sign-up');

// 4 and 5. confirm and unsubscribe
eq(await confirm('f'.repeat(64)), 'invalid', 'unknown token');
eq(await confirm('nope'), 'invalid', 'malformed token');
const exp = await request('exp@example.com');
await age('exp@example.com', '8 days');
eq(await confirm(exp.confirm), 'expired', 'older than 7 days');
eq((await row('exp@example.com')).status, 'pending', 'expired: still pending');
const okSub = await request('ok@example.com');
eq(await confirm(okSub.confirm), 'confirmed', 'confirmed');
eq(await confirm(okSub.confirm), 'confirmed', 'again: still confirmed');
ok((await row('ok@example.com')).confirmed_at, 'confirmed_at set');
await age('ok@example.com', '11 minutes');
eq((await request('ok@example.com')).reason, 'confirmed', 'a confirmed address is never emailed by a sign-up');
eq(await unsubscribe(unsubHash['ok@example.com']), 'unsubscribed', 'unsubscribed');
eq(await unsubscribe(unsubHash['ok@example.com']), 'already', 'already');
eq(await unsubscribe('e'.repeat(64)), 'not_found', 'unknown');
eq(await unsubscribe('bad'), 'not_found', 'malformed');
const unsubRow = await row('ok@example.com');
eq([unsubRow.status, unsubRow.confirm_token_hash], ['unsubscribed', null], 'kept, confirm token cleared');
eq(await confirm(okSub.confirm), 'invalid', 'the old confirm link cannot resubscribe');
await age('ok@example.com', '11 minutes');
const back = await request('ok@example.com');
eq([back.send, back.previous_status, (await row('ok@example.com')).status], [true, 'unsubscribed', 'pending'], 'signing up again starts over');
await release(back);
eq((await row('ok@example.com')).status, 'unsubscribed', 'a failed email to them leaves them unsubscribed');

// 6. episode sends
const conf = await request('reader@example.com');
await confirm(conf.confirm);
const pend = await request('waiting@example.com');
eq(await claim(conf.id, 'jacob-little'), true, 'claim');
eq(await claim(conf.id, 'jacob-little'), false, 'not twice while sending');
await finish(conf.id, 'jacob-little', false, 'resend_500');
eq((await one("select status, error from tv_subscriber_sends where subscriber_id=$1", [conf.id])), { status: 'failed', error: 'resend_500' }, 'failed is recorded');
eq(await claim(conf.id, 'jacob-little'), true, 'a failed send may be claimed again');
await finish(conf.id, 'jacob-little', true);
eq((await one("select status from tv_subscriber_sends where subscriber_id=$1", [conf.id])).status, 'sent', 'sent');
eq(await claim(conf.id, 'jacob-little'), false, 'never after sent');
eq(await claim(conf.id, 'isaac-le-maire'), true, 'another episode is its own send');
eq(await claim(pend.id, 'jacob-little'), false, 'pending subscribers get nothing');
await rejects(claim(conf.id, 'Bad Slug'), /tv_bad_episode/, 'slug shape checked');

// 7. who can do what
const as = async (role, sql, args = []) => { await db.exec(`set role ${role}`); try { return await db.query(sql, args); } finally { await db.exec('reset role'); } };
for (const role of ['anon', 'authenticated']) {
  for (const t of TABLES) await rejects(as(role, `select * from public.${t}`), /permission denied/, `${role} cannot read ${t}`);
  await rejects(as(role, "select public.tv_subscribe_request('a@example.com','home',$1::uuid,$2,$3,600,3,300)", [newId(), hash(), hash()]), /permission denied/, `${role} cannot sign up directly`);
  await rejects(as(role, 'select public.tv_subscribe_confirm($1,604800)', [hash()]), /permission denied/, `${role} cannot run tv_subscribe_confirm`);
  await rejects(as(role, 'select public.tv_unsubscribe($1)', [hash()]), /permission denied/, `${role} cannot run tv_unsubscribe`);
  await rejects(as(role, "select public.tv_claim_episode_send($1::uuid,'jacob-little')", [conf.id]), /permission denied/, `${role} cannot claim sends`);
  await rejects(as(role, "select public.tv_subscribe_release($1::uuid,1,now(),null,null,null)", [conf.id]), /permission denied/, `${role} cannot release`);
}
eq((await as('service_role', "select public.tv_subscribe_request('svc@example.com','home',$1::uuid,$2,$3,600,3,300) as r", [newId(), hash(), hash()])).rows[0].r.send, true, 'service_role can sign up');
eq((await as('service_role', 'select public.tv_unsubscribe($1) as r', [hash()])).rows[0].r, 'not_found', 'service_role can unsubscribe');
ok((await as('service_role', 'select count(*) from public.tv_confirm_sends')).rows.length === 1, 'service_role can read the send log');
await rejects(as('service_role', "insert into public.tv_confirm_sends(subscriber_id) values ($1)", [conf.id]), /permission denied/, 'service_role cannot write the send log directly');
eq((await all(`select relname from pg_class where relname in (${TABLES.map(t => `'${t}'`).join()}) and relrowsecurity order by 1`)).map(r => r.relname), TABLES, 'row level security on');
eq((await one(`select count(*)::int as n from pg_policies where tablename in (${TABLES.map(t => `'${t}'`).join()})`)).n, 0, 'no policies');

// Cascade: deleting a subscriber removes its log and sends.
await db.query('delete from tv_subscribers where id=$1', [conf.id]);
eq((await one('select count(*)::int as n from tv_subscriber_sends where subscriber_id=$1', [conf.id])).n, 0, 'cascade');

// 8. rollback and re-apply
await db.exec(down);
eq((await all(`select table_name from information_schema.tables where table_schema='public' and table_name in (${TABLES.map(t => `'${t}'`).join()})`)).length, 0, 'rollback drops the tables');
eq((await all(`select proname from pg_proc where proname in (${FUNCTIONS.map(f => `'${f}'`).join()})`)).length, 0, 'rollback drops the functions');
ok((await one("select count(*)::int as n from information_schema.tables where table_schema='public' and table_name='tv_views'")).n === 1, 'the views tables are left alone');
// The fixture skips SQL it has already run; a trailing comment makes this a new text.
await db.exec(`${up}\n-- re-apply`);
eq((await request('reapplied@example.com')).send, true, 're-applied cleanly');

console.log(`PASS tv subscribers database: ${checks} checks (cooldown, 3 per address per day, hourly cap counting every send, release keeps the earlier link, confirm TTL and newest link only, unsubscribe and sign up again, episode sends once, service role only, no policies, rollback clean)`);
process.exit(0);
