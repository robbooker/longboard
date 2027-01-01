// The private Mgmt chat room database check (supabase/migrations/20270124120000_chat_mgmt_room.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. Only an active 'mgmt-team' entitlement opens 'mgmt': an admin WITHOUT it cannot (has_room,
//     recipient-eligible and chat_account_rooms all agree), an admin WITH it can, and so can a
//     non-admin holding it. Every other kind of member cannot. A revoked grant closes it again.
//  2. A bot opens it only when its allowed_rooms lists it; a bot never gets it from an entitlement.
//  3. Nobody's other rooms changed: an admin still has every other room.
//  4. The room works as a conversation room: a mgmt-team member and the listed bot post, a mention
//     rings only people who can open the room and queues a phone push; the roster counts only them.
//  5. No search text is embedded for the room, and the RLS read policy does not name it.
//  6. Rollback restores the exact earlier definitions and removes the room's rows; the MD5 guard
//     refuses a drifted function without changing anything; re-apply reproduces the same definitions.
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-mgmt-room-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try { ({ db } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

// Restore the definition this historical migration checks before its rollback and replay.
// Restore the personal AI room reader before checking the earlier room migrations.
await db.exec(await readFile(`${root}supabase/rollbacks/20270304120000_chat_short_seller_postcards.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270303120000_chat_club_postcards.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270226120000_chat_inner_circle_room.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270218120000_chat_sol_alerts.down.sql`, 'utf8'));
// Restore the earlier definitions checked by this historical test.
await db.exec(await readFile(`${root}supabase/rollbacks/20270301120000_chat_chart_drawings_alerts.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270216120000_chat_big_news.down.sql`, "utf8"));
await db.exec(await readFile(`${root}supabase/rollbacks/20270217120000_chat_two_bots.down.sql`, "utf8"));
await db.exec(await readFile(`${root}supabase/rollbacks/20270214120000_chat_ai_replies.down.sql`, "utf8"));
await db.exec(await readFile(`${root}supabase/rollbacks/20270213120000_chat_ai_private.down.sql`, "utf8"));
await db.exec(await readFile(`${root}supabase/rollbacks/20270212120000_chat_personal_ai.down.sql`, "utf8"));
const NAME = '20270124120000_chat_mgmt_room';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

const OTHER_ROOMS = [
  'main', 'social', 'shortscout', 'lb-announcements', 'lb-recordings',
  'ss-announcements', 'ss-recordings', 'gainers', 'whats-new', 'developers',
  'lb-review', 'club', 'runner-watch', 'admins', 'ai-insights', 'webinars',
  'club-recordings', 'rockwell', 'rockwell-announcements', 'public-webinar',
  'ic-chat', 'ic-webinar', 'ic-announcements', 'short-selling-news', 'options-alerts',
];
const ALL_ROOMS = [...OTHER_ROOMS, 'mgmt'];

// The definitions this migration replaces, as its own guard lists them.
const guardRows = [...up.matchAll(/^\s+\('([a-z_]+)',\s+'([0-9a-f]{32})'\)/gm)].map((m) => [m[1], m[2]]);
const conRows = [...up.matchAll(/^\s+\('([a-z_]+)', '([a-z_]+)', '([0-9a-f]{32})'\)/gm)].map((m) => [m[1], m[2], m[3]]);
eq(guardRows.length, 8, 'the guard lists 8 functions');
eq(conRows.length, 8, 'the guard lists 8 check constraints');

const md5OfFn = async (fn) =>
  (await one(
    `select md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`,
    [fn],
  ))?.h ?? null;
const md5OfCheck = async (tbl, name) =>
  (await one(
    `select md5(pg_get_constraintdef(c.oid)) h from pg_constraint c where c.conrelid=('public.'||$1)::regclass and c.conname=$2`,
    [tbl, name],
  ))?.h ?? null;
const snapshot = async () => ({
  fns: Object.fromEntries(await Promise.all(guardRows.map(async ([fn]) => [fn, await md5OfFn(fn)]))),
  cons: Object.fromEntries(await Promise.all(conRows.map(async ([t, c]) => [`${t}.${c}`, await md5OfCheck(t, c)]))),
});
const before = {
  fns: Object.fromEntries(guardRows),
  cons: Object.fromEntries(conRows.map(([t, c, h]) => [`${t}.${c}`, h])),
};

// The fixture applied the migration (its guard passed on the chain), so every definition moved.
const afterUp = await snapshot();
for (const [fn, hash] of guardRows) ok(afterUp.fns[fn] && afterUp.fns[fn] !== hash, `${fn} replaced`);
for (const [t, c, hash] of conRows) ok(afterUp.cons[`${t}.${c}`] && afterUp.cons[`${t}.${c}`] !== hash, `${t}.${c} replaced`);
eq((await one(`select id, is_open from longboard_chat_room_state where room_slug='mgmt'`)), { id: 26, is_open: true }, 'room row');

let seq = 64000;
async function makeLongboardAccount(email, name, { role = 'user', boardroom = false } = {}) {
  const id = `00000000-0000-4000-8000-0000000${++seq}`;
  await db.query(`insert into auth.users(id) values($1)`, [id]);
  await db.query(`insert into public.profiles(id, email, role) values($1, $2, 'user')`, [id, email]);
  await db.query(`insert into public.chat_accounts(id, longboard_user_id) values($1, $1)`, [id]);
  if (boardroom) await db.query(`insert into public.user_tags(user_id, tag) values($1, 'boardroom-cohort-1')`, [id]);
  const { m } = await one(`select public.longboard_chat_link_member($1, $2, null) m`, [id, name]);
  if (role === 'admin') await db.query(`update public.profiles set role='admin' where id=$1`, [id]);
  return { acct: id, mem: m.id, email };
}
async function grant(email, key) {
  const { id: pid } = await one(
    `insert into member_people(email) values($1) on conflict (email) do update set updated_at=now() returning id`,
    [email],
  );
  return (await one(
    `insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin') returning id`,
    [pid, key],
  )).id;
}
async function makeMemberAccount(email, name, entitlements) {
  const { id: pid } = await one(`insert into member_people(email, name) values($1, $2) returning id`, [email, name]);
  for (const key of entitlements)
    await db.query(`insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin')`, [pid, key]);
  const { id: acct } = await one(`insert into chat_accounts default values returning id`);
  await db.query(`update member_people set chat_account_id=$1, linked_at=now() where id=$2`, [acct, pid]);
  const { m } = await one(`select public.longboard_chat_link_member($1, $2, null) m`, [acct, name]);
  return { pid, acct, mem: m.id };
}
async function makeBot(email, name, rooms) {
  const bot = await makeLongboardAccount(email, name);
  await db.query(`insert into chat_bot_accounts(account_id, allowed_rooms, can_dm) values($1, $2, true)`, [bot.acct, rooms]);
  return bot;
}

const rob = await makeLongboardAccount('owner-640@example.test', 'Owen Owner', { role: 'admin', boardroom: true });
const liz = await makeLongboardAccount('liz-640@example.test', 'Lena Mgmt', { role: 'admin' });
const otherAdmin = await makeLongboardAccount('admin-640@example.test', 'Ada Admin', { role: 'admin', boardroom: true });
const boardroom = await makeLongboardAccount('board-640@example.test', 'Ben Boardroom', { boardroom: true });
const plain = await makeLongboardAccount('plain-640@example.test', 'Lana Longboard');
const rockwell = await makeMemberAccount('rw-640@example.test', 'Rita Rockwell', ['rockwell']);
const ic = await makeMemberAccount('ic-640@example.test', 'Iris IC', ['ic', 'ss-mastermind']);
const club = await makeMemberAccount('club-640@example.test', 'Carl Club', ['gainers', 'club-room', 'public-webinar']);
const outsider = await makeMemberAccount('team-640@example.test', 'Tess Team', ['mgmt-team']);
const bot = await makeBot('mgmt-bot-640@bot.example.invalid', 'Mgmt Bot', ['mgmt']);
const otherBot = await makeBot('other-bot-640@bot.example.invalid', 'Other Bot', ['developers']);
await grant(rob.email, 'mgmt-team');
const lizGrant = await grant(liz.email, 'mgmt-team');
// An entitlement never opens anything for a bot.
await grant('other-bot-640@bot.example.invalid', 'mgmt-team');

const has = async (acct, room) => (await one(`select public.chat_account_has_room($1,$2) v`, [acct, room])).v;
const eligible = async (acct, room) => (await one(`select public.chat_account_room_recipient_eligible($1,$2) v`, [acct, room])).v;
const rooms = async (acct) => (await one(`select public.chat_account_rooms($1,$2) v`, [acct, ALL_ROOMS])).v;
async function expectMgmt(who, label, expected) {
  eq(await has(who.acct, 'mgmt'), expected, `${label}: chat_account_has_room`);
  eq(await eligible(who.acct, 'mgmt'), expected, `${label}: recipient eligible`);
  eq((await rooms(who.acct)).includes('mgmt'), expected, `${label}: chat_account_rooms`);
}

// 1 + 2. Who opens the room.
await expectMgmt(rob, 'admin with mgmt-team', true);
await expectMgmt(liz, 'second admin with mgmt-team', true);
await expectMgmt(outsider, 'non-admin with mgmt-team', true);
await expectMgmt(bot, 'bot listing mgmt', true);
await expectMgmt(otherAdmin, 'admin without mgmt-team', false);
await expectMgmt(boardroom, 'boardroom member', false);
await expectMgmt(plain, 'longboard member', false);
await expectMgmt(rockwell, 'rockwell member', false);
await expectMgmt(ic, 'ic + mastermind member', false);
await expectMgmt(club, 'club member', false);
await expectMgmt(otherBot, 'bot not listing mgmt (even with the entitlement)', false);
eq(await has(null, 'mgmt'), false, 'no account');

// 3. Other rooms unchanged, and the three functions agree on every room for every account.
eq((await rooms(otherAdmin.acct)), OTHER_ROOMS, 'an admin keeps every other room, in order, without mgmt');
eq((await rooms(rob.acct)), ALL_ROOMS, 'an admin with the grant has every room');
eq((await rooms(bot.acct)), ['mgmt'], 'the bot has only its listed room');
eq((await rooms(outsider.acct)).filter((room) => room !== 'public-webinar'), ['mgmt'], 'a mgmt-team-only account gets no member room from it');
for (const who of [rob, liz, otherAdmin, boardroom, plain, rockwell, ic, club, outsider, bot, otherBot]) {
  const listed = await rooms(who.acct);
  for (const room of ALL_ROOMS) eq(await has(who.acct, room), listed.includes(room), `has_room agrees with chat_account_rooms (${room})`);
}

// 4. A conversation room: posts, a mention, the roster.
const send = async (who, body) =>
  (await one(`select public.send_chat_room_message($1,'mgmt',$2,null,'{}',gen_random_uuid()) r`, [who.acct, body])).r;
const first = await send(rob, 'Is the launch page ready?');
eq(first.status, 'sent', 'a mgmt-team member posts');
eq(first.message.room_slug, 'mgmt', 'the post is in the room');
await db.query(`update longboard_chat_messages set created_at=created_at-interval '10 seconds' where id=$1`, [first.message.id]);
const answer = await send(bot, 'Yes. @Lena Mgmt can check it now.');
eq(answer.status, 'sent', 'the listed bot posts');
eq(answer.message.author_label, 'Mgmt Bot', 'the post carries the bot name');
const rung = await all(`select account_id, category from chat_room_mentions where room_slug='mgmt' order by 1`);
ok(rung.length >= 1 && rung.every((row) => [rob.acct, liz.acct, outsider.acct].includes(row.account_id)), 'bell entries only for people who can open the room');
ok(rung.some((row) => row.account_id === liz.acct && row.category === 'mention'), 'the mention rang the mentioned member');
await db.query(`update longboard_chat_messages set created_at=created_at-interval '10 seconds' where room_slug='mgmt'`);
const stray = await send(rob, 'cc @Ada Admin @Ben Boardroom');
eq(stray.status, 'sent', 'a post naming outsiders is sent');
eq((await all(`select 1 from chat_room_mentions where message_id=$1`, [stray.message.id])).length, 0, 'naming someone outside the room rings nobody');
eq(Number((await one(`select public.longboard_chat_room_member_count($1,'mgmt') n`, [rob.acct])).n), 3, 'the roster counts the three people (bots are never counted)');
const names = (await all(`select display_name from public.longboard_chat_room_members($1,'mgmt')`, [rob.acct])).map((row) => row.display_name);
ok(!names.includes('Ada Admin') && !names.includes('Ben Boardroom'), 'the roster lists nobody outside the room');
ok(names.includes('Lena Mgmt') && names.includes('Tess Team'), 'the roster lists the management team');
await rejects(db.query(`select public.longboard_chat_room_member_count($1,'mgmt')`, [otherAdmin.acct]), /room_access_required/, 'an admin without the grant cannot read the roster');
await db.query(
  `insert into chat_push_subscriptions(account_id, endpoint, p256dh, auth) values($1, 'https://push.example.test/mgmt-640', 'k', 'a')`,
  [liz.acct],
);
await db.query(`update longboard_chat_messages set created_at=created_at-interval '10 seconds' where room_slug='mgmt'`);
await send(bot, 'One more thing, @Lena Mgmt.');
ok((await one(`select count(*)::int n from chat_push_jobs j join chat_push_subscriptions s on s.id=j.subscription_id where s.account_id=$1 and j.kind='room'`, [liz.acct])).n >= 1, 'a mention in the room queues a phone push');

// A revoked grant closes the room again.
await db.query(`update member_entitlements set revoked_at=now(), revoked_by='admin' where id=$1`, [lizGrant]);
await expectMgmt(liz, 'admin whose mgmt-team grant was removed', false);
eq(await rooms(liz.acct), OTHER_ROOMS, 'and keeps every other room as an admin');
await db.query(`update member_entitlements set revoked_at=null, revoked_by=null where id=$1`, [lizGrant]);
await expectMgmt(liz, 'admin whose grant is back', true);

// 5. Private: nothing embedded for search, and the browser read policy does not name the room.
eq((await one(`select count(*)::int n from longboard_chat_message_embeddings e join longboard_chat_messages m on m.id=e.message_id where m.room_slug='mgmt'`).catch(() => ({ n: 0 }))).n, 0, 'no embeddings for the room');
ok(!(await one(`select qual from pg_policies where schemaname='public' and tablename='longboard_chat_messages' and policyname='members read chat messages'`)).qual.includes('mgmt'), 'the RLS read policy does not name the room');

// 6. Rollback, guard, re-apply.
await db.exec(down);
eq(await snapshot(), before, 'rollback restores the exact earlier functions and constraints');
eq((await one(`select count(*)::int n from longboard_chat_messages where room_slug='mgmt'`)).n, 0, 'rollback removes the room\'s messages');
eq((await one(`select count(*)::int n from longboard_chat_room_state where room_slug='mgmt'`)).n, 0, 'rollback removes the room');
eq(await has(rob.acct, 'mgmt'), false, 'after rollback nobody has the room');
eq((await one(`select public.chat_account_rooms($1,$2) v`, [otherAdmin.acct, ALL_ROOMS])).v, OTHER_ROOMS, 'after rollback an admin has the same rooms as before');
eq((await one(`select count(*)::int n from member_entitlements where entitlement_key='mgmt-team' and revoked_at is null`)).n, 4, 'rollback leaves the grants alone');

// Guard: a drifted function stops the migration before anything changes.
const drifted = (await one(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='queue_chat_push'`)).d;
await db.exec(drifted.replace('declare recipient uuid;', 'declare recipient uuid; -- drift'));
await rejects(db.exec(up + '\n-- guard run'), /queue_chat_push is not the expected definition/, 'the guard refuses a drifted function');
eq((await one(`select count(*)::int n from longboard_chat_room_state where room_slug='mgmt'`)).n, 0, 'nothing was changed by the refused run');
eq(await md5OfCheck('chat_room_reads', 'chat_room_reads_room_slug_check'), before.cons['chat_room_reads.chat_room_reads_room_slug_check'], 'constraints untouched by the refused run');
await db.exec(drifted);

// The fixture skips SQL text it has already run, so each run of the file gets its own trailing comment.
await db.exec(up + '\n-- re-apply');
eq(await snapshot(), afterUp, 're-apply reproduces the same definitions');
await expectMgmt(rob, 'after re-apply: admin with mgmt-team', true);
await expectMgmt(otherAdmin, 'after re-apply: admin without mgmt-team', false);
eq((await send(rob, 'Back again.')).status, 'sent', 'after re-apply the room takes posts');

console.log(`chat-mgmt-room-database: ${checks} checks passed`);
process.exit(0);
