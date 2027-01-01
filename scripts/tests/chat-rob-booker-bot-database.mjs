// #572 Rob Booker Bot rename database check (20261208120000_chat_rob_booker_bot.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. seeded What's New welcome row updated to "When a change to Rob Booker Chat goes live,";
//  2. post_chat_longboard_announcement posts as 'Rob Booker Bot' (bot_slug 'longboard') in
//     main, club, whats-new, and options-alerts;
//  3. rolling-deploy compatibility: 'Longboard Bot' inserts still pass club/whats-new/options
//     guards while forged labels are refused; direct updates on club/options bot rows remain
//     refused (and even with chat.bot_label_migration='1', body changes are refused);
//  4. rollback renames existing bot rows back to 'Longboard Bot', restores the What's New
//     welcome row, and restores all four replaced functions to their exact pre-migration MD5s;
//  5. MD5 pre-flight guard rejects drift on each of the four functions without partial writes;
//  6. re-apply renames all existing 'Longboard Bot' rows (including club and options-alerts)
//     to 'Rob Booker Bot' and reproduces exact post-migration function definitions.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-rob-booker-bot-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20261208120000_chat_rob_booker_bot';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const WELCOME_ID = '30200000-0000-4000-8000-000000000302';

const FNS = [
  ['post_chat_longboard_announcement', 'fe62fdd0c0fc1f3c60846648f4359101'],
  ['enforce_chat_whats_new_note', 'e7875178710a14c9b7a4f400ef7c53e4'],
  ['enforce_chat_club_post', 'f7293c6a517f3cdcb7166f91fa9e2006'],
  ['enforce_chat_options_source', 'aba1dcc6c834c41f8231c483399ecf78'],
];
const md5Of = async (fn) => (await one(`select md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`, [fn])).h;
const snapshot = async () => Object.fromEntries(await Promise.all(FNS.map(async ([fn]) => [fn, await md5Of(fn)])));

// Postcards extend this guard later. Compare the rename with its own original version.
await db.exec(await readFile(`${root}supabase/rollbacks/20270303120000_chat_club_postcards.down.sql`, 'utf8'));
const afterUp = await snapshot();

// 1. Seeded What's New welcome row is updated.
const welcomeRow = await one(`select body from longboard_chat_messages where id=$1`, [WELCOME_ID]);
ok(welcomeRow.body.includes('When a change to Rob Booker Chat goes live,'), 'What\'s New welcome mentions Rob Booker Chat');
ok(!welcomeRow.body.includes('When a change to Longboard goes live,'), 'What\'s New welcome no longer mentions Longboard');

// 2. Posting via post_chat_longboard_announcement writes 'Rob Booker Bot' with bot_slug='longboard'.
const rooms = ['main', 'club', 'whats-new', 'options-alerts'];
const ids = Object.fromEntries(rooms.map((r) => [r, randomUUID()]));
for (const room of rooms) {
  const res = (await one(`select public.post_chat_longboard_announcement($1,$2,$3) r`, [ids[room], room, `Hello ${room}`])).r;
  eq(res, { posted: true, messageId: ids[room] }, `posts in ${room}`);
  const row = await one(`select author_label,bot_slug,member_id,guest_id from longboard_chat_messages where id=$1`, [ids[room]]);
  eq(row, { author_label: 'Rob Booker Bot', bot_slug: 'longboard', member_id: null, guest_id: null }, `${room}: posted as Rob Booker Bot`);
}

// 3. Rolling-deploy compatibility and strict guards.
const rollingIds = [];
for (const room of ['club', 'whats-new', 'options-alerts']) {
  const r = await one(`insert into longboard_chat_messages(room_slug,author_label,body,bot_slug) values($1,'Longboard Bot','rolling','longboard') returning id`, [room]);
  rollingIds.push(r.id);
  checks++;
}
await rejects(db.query(`insert into longboard_chat_messages(room_slug,author_label,body,bot_slug) values('club','Someone','x','longboard')`), /club_read_only/, 'club refuses non-bot author label');
await rejects(db.query(`insert into longboard_chat_messages(room_slug,author_label,body,bot_slug) values('whats-new','Someone','x','longboard')`), /whats_new_note_forbidden/, 'whats-new refuses non-bot author label');
await rejects(db.query(`insert into longboard_chat_messages(room_slug,author_label,body,bot_slug) values('options-alerts','Someone','x','longboard')`), /options_read_only/, 'options-alerts refuses non-bot author label');
await rejects(db.query(`update longboard_chat_messages set author_label='Longboard Bot' where id=$1`, [ids.club]), /club_read_only/, 'club refuses direct label change without migration flag');
await rejects(db.query(`update longboard_chat_messages set author_label='Longboard Bot' where id=$1`, [ids['options-alerts']]), /options_read_only/, 'options-alerts refuses direct label change without migration flag');
await rejects(db.exec(`begin;select set_config('chat.bot_label_migration','1',true);update longboard_chat_messages set body='tampered' where id='${ids.club}';commit;`), /club_read_only/, 'club refuses body tamper even with migration flag');
await db.exec('rollback').catch(() => {});
await rejects(db.exec(`begin;select set_config('chat.bot_label_migration','1',true);update longboard_chat_messages set body='tampered' where id='${ids['options-alerts']}';commit;`), /options_read_only/, 'options-alerts refuses body tamper even with migration flag');
await db.exec('rollback').catch(() => {});

// 4. Rollback renames all bot rows back to 'Longboard Bot', restores welcome text and exact pre-migration MD5s.
await db.exec(down + '\n-- first down');
for (const id of [...Object.values(ids), ...rollingIds]) {
  const row = await one(`select author_label from longboard_chat_messages where id=$1`, [id]);
  eq(row.author_label, 'Longboard Bot', `rollback restored ${id} to Longboard Bot`);
}
const rolledBackWelcome = await one(`select body from longboard_chat_messages where id=$1`, [WELCOME_ID]);
ok(rolledBackWelcome.body.includes('When a change to Longboard goes live,'), 'rollback restored What\'s New welcome');
for (const [fn, expectedMd5] of FNS) {
  eq(await md5Of(fn), expectedMd5, `rollback restored exact MD5 for ${fn}`);
}

// 5. MD5 pre-flight guard rejects drift on each function before changing anything.
const stubs = {
  post_chat_longboard_announcement: `create or replace function public.post_chat_longboard_announcement(p_id uuid, p_room text, p_body text) returns jsonb language plpgsql set search_path='' as $f$ begin return '{}'::jsonb; end $f$;`,
  enforce_chat_whats_new_note: `create or replace function public.enforce_chat_whats_new_note() returns trigger language plpgsql set search_path='' as $f$ begin return new; end $f$;`,
  enforce_chat_club_post: `create or replace function public.enforce_chat_club_post() returns trigger language plpgsql set search_path='' as $f$ begin return new; end $f$;`,
  enforce_chat_options_source: `create or replace function public.enforce_chat_options_source() returns trigger language plpgsql set search_path='' as $f$ begin return new; end $f$;`,
};
for (const [fn] of FNS) {
  await db.exec(stubs[fn]);
  await rejects(db.exec(`begin;${up}\n-- guard ${fn}\n;commit;`), new RegExp(`${NAME}: ${fn} is not the expected definition`), `MD5 guard stops on ${fn} drift`);
  await db.exec('rollback').catch(() => {});
  await db.exec(down + `\n-- restore after ${fn}`);
}

// 6. Re-applying migration renames all existing 'Longboard Bot' rows across every room and reproduces exact post-migration schema.
await db.exec(up + '\n-- reapply');
eq(await snapshot(), afterUp, 're-apply reproduces exact post-migration functions');
for (const id of [...Object.values(ids), ...rollingIds]) {
  const row = await one(`select author_label from longboard_chat_messages where id=$1`, [id]);
  eq(row.author_label, 'Rob Booker Bot', `re-apply renamed ${id} to Rob Booker Bot`);
}
const reappliedWelcome = await one(`select body from longboard_chat_messages where id=$1`, [WELCOME_ID]);
ok(reappliedWelcome.body.includes('When a change to Rob Booker Chat goes live,'), 're-apply updated What\'s New welcome');

console.log(`PASS chat-rob-booker-bot-database (${checks} checks)`);
process.exit(0);
