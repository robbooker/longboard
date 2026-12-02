// #590 Two more reactions ('clap' 👏, 'congrats' 🎉) database check (20261214120000_chat_clap_congrats_reactions.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic in-memory data only.
//  1. Both 'clap' and 'congrats' are accepted by all four objects:
//     - public.set_chat_message_reaction(...) + public.chat_message_reaction_choices (rooms & DMs)
//     - public.chat_reaction_notifications (via trigger + chat_activity_inbox)
//     - public.chat_page_link_reactions (direct insert + chat_page_link_reaction_summary)
//  2. Unknown keys are still refused by all four objects.
//  3. Rollback deletes/updates NOTHING:
//     - restores set_chat_message_reaction to its exact pre-migration 4-key MD5,
//     - leaves all existing 'clap'/'congrats' rows intact across choices, notifications, and link reactions,
//     - refuses NEW 'clap'/'congrats' writes via set_chat_message_reaction,
//     - keeps all 4 original keys ('like','heart','laugh','rob') working.
//  4. MD5 guards on both the up migration and the rollback refuse drifted functions without partial writes.
//  5. Re-applying the up migration after rollback works cleanly (accepts 6-key constraints as no-ops,
//     re-enables 6-key function), makes preserved rows visible/writable again, and a second idempotent
//     re-apply is a clean no-op.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + '\nexport { db, people };';
const target = new URL(`.chat-clap-congrats-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20261214120000_chat_clap_congrats_reactions';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

const PRE_MD5 = '2c7119a9994b009a46efea35d928e074';
const POST_MD5 = '387aa5c1cfb20daec3341f94585ac606';

const fnMd5 = async () =>
  (await one(
    `select md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='set_chat_message_reaction'`,
  ))?.h ?? null;

const [alice, bob] = people;
const roomMsg = '20000000-0000-4000-8000-000000000001'; // seeded by Alice in main

// Accept the seeded pending DM conversation between Bob and Alice, then have Alice send a DM message.
const dmConv = (await one(`select id from longboard_chat_conversations limit 1`)).id;
await one(`select longboard_chat_dm_action($1,'accept',$2,null,$3,null)`, [alice.id, dmConv, randomUUID()]);
await one(`select longboard_chat_dm_action($1,'send',$2,'DM for clap and congrats',$3,null)`, [alice.id, dmConv, randomUUID()]);
const dmMsg = (await one(`select id from longboard_chat_direct_messages where conversation_id=$1 and sender_id=$2 order by seq desc limit 1`, [dmConv, alice.member.id])).id;

// Seed a shared Pages link.
const pageId = (await one(`select id from chat_pages where slug='trader-links'`)).id;
const linkId = (await one(
  `insert into chat_page_links(page_id,title,url,note,added_by) values($1,'Clap test link','https://clap.example.test/','Note',$2) returning id`,
  [pageId, alice.member.id],
)).id;

const reactRoom = (actor, emoji, active = true) =>
  one(`select set_chat_message_reaction($1,'main',null,$2,$3,$4) r`, [actor.id, roomMsg, emoji, active]).then((x) => x.r[roomMsg]);
const reactDm = (actor, emoji, active = true) =>
  one(`select set_chat_message_reaction($1,null,$2,$3,$4,$5) r`, [actor.id, dmConv, dmMsg, emoji, active]).then((x) => x.r[dmMsg]);
const readRoom = (actor) =>
  one(`select read_chat_message_reactions($1,'main',null,array[$2]::uuid[]) r`, [actor.id, roomMsg]).then((x) => x.r[roomMsg]);
const readDm = (actor) =>
  one(`select read_chat_message_reactions($1,null,$2,array[$3]::uuid[]) r`, [actor.id, dmConv, dmMsg]).then((x) => x.r[dmMsg]);
const inbox = (actor) =>
  one(`select chat_activity_inbox($1,array['main','social']) r`, [actor.id]).then((x) => x.r);

// 1. Verify post-migration function MD5 and acceptance of 'clap' and 'congrats' by all 4 objects.
eq(await fnMd5(), POST_MD5, 'post-migration set_chat_message_reaction matches expected MD5');

// Room reactions + notifications (Bob reacts to Alice's room message).
for (const emoji of ['clap', 'congrats']) {
  const afterBob = await reactRoom(bob, emoji, true);
  eq(afterBob.find((r) => r.emoji === emoji), { emoji, count: 1, mine: true, names: ['Bob'] }, `room ${emoji} added by Bob`);
  const afterAlice = await reactRoom(alice, emoji, true);
  eq(afterAlice.find((r) => r.emoji === emoji), { emoji, count: 2, mine: true, names: ['Alice', 'Bob'] }, `room ${emoji} count increments to 2`);
}
const aliceRoomNotifs = (await inbox(alice)).reactions.filter((n) => n.messageId === roomMsg).map((n) => n.emoji);
ok(aliceRoomNotifs.includes('clap') && aliceRoomNotifs.includes('congrats'), 'chat_reaction_notifications records room clap and congrats');

// Toggle room 'clap' off for Alice (leaves active=false row + Bob's active=true row).
const afterAliceOff = await reactRoom(alice, 'clap', false);
eq(afterAliceOff.find((r) => r.emoji === 'clap'), { emoji: 'clap', count: 1, mine: false, names: ['Bob'] }, 'room clap toggles off cleanly');

// DM reactions + notifications (Bob reacts to Alice's DM message).
for (const emoji of ['clap', 'congrats']) {
  const afterDm = await reactDm(bob, emoji, true);
  eq(afterDm.find((r) => r.emoji === emoji), { emoji, count: 1, mine: true, names: ['Bob'] }, `DM ${emoji} added by Bob`);
}
const aliceDmNotifs = (await inbox(alice)).reactions.filter((n) => n.messageId === dmMsg).map((n) => n.emoji);
ok(aliceDmNotifs.includes('clap') && aliceDmNotifs.includes('congrats'), 'chat_reaction_notifications records DM clap and congrats');

// Pages link reactions.
for (const emoji of ['clap', 'congrats']) {
  await db.query(`insert into chat_page_link_reactions(link_id,member_id,emoji) values($1,$2,$3)`, [linkId, bob.member.id, emoji]);
}
const linkRows = await all(`select * from chat_page_link_reaction_summary($1,array[$2]::uuid[]) order by emoji`, [bob.member.id, linkId]);
ok(linkRows.some((r) => r.emoji === 'clap' && r.reaction_count === 1 && r.mine), 'chat_page_link_reactions accepts clap');
ok(linkRows.some((r) => r.emoji === 'congrats' && r.reaction_count === 1 && r.mine), 'chat_page_link_reactions accepts congrats');

// 2. Unknown keys are still refused by all 4 objects.
await rejects(reactRoom(bob, 'fire', true), /invalid_reaction/, 'set_chat_message_reaction refuses unknown key');
await rejects(reactRoom(bob, '', true), /invalid_reaction/, 'set_chat_message_reaction refuses empty key');
await rejects(
  db.query(`insert into chat_message_reaction_choices(room_message_id,member_id,emoji,active) values($1,$2,'fire',true)`, [roomMsg, bob.member.id]),
  /chat_message_reaction_choices_emoji_check/,
  'chat_message_reaction_choices refuses unknown key',
);
await rejects(
  db.query(`insert into chat_reaction_notifications(account_id,reactor_member_id,room_message_id,emoji) values($1,$2,$3,'fire')`, [alice.id, bob.member.id, roomMsg]),
  /chat_reaction_notifications_emoji_check/,
  'chat_reaction_notifications refuses unknown key',
);
await rejects(
  db.query(`insert into chat_page_link_reactions(link_id,member_id,emoji) values($1,$2,'fire')`, [linkId, bob.member.id]),
  /chat_page_link_reactions_emoji_check/,
  'chat_page_link_reactions refuses unknown key',
);

// Snapshot row counts before rollback so we prove rollback deletes/updates NOTHING.
const rowCounts = async () => ({
  choicesTotal: (await one(`select count(*)::int n from chat_message_reaction_choices where emoji in ('clap','congrats')`)).n,
  choicesActive: (await one(`select count(*)::int n from chat_message_reaction_choices where emoji in ('clap','congrats') and active`)).n,
  notifs: (await one(`select count(*)::int n from chat_reaction_notifications where emoji in ('clap','congrats')`)).n,
  links: (await one(`select count(*)::int n from chat_page_link_reactions where emoji in ('clap','congrats')`)).n,
});
const beforeRollback = await rowCounts();
eq(beforeRollback, { choicesTotal: 6, choicesActive: 5, notifs: 4, links: 2 }, 'expected clap/congrats rows exist before rollback');

// 3. Rollback MD5 guard refuses a drifted set_chat_message_reaction.
await db.exec(`
CREATE OR REPLACE FUNCTION public.set_chat_message_reaction(p_actor uuid, p_room text, p_conversation uuid, p_message uuid, p_emoji text, p_active boolean)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO '' AS $function$
begin -- drifted
 return '{}'::jsonb;
end $function$;
`);
await rejects(db.exec(down + '\n-- drifted rollback'), /set_chat_message_reaction is not the expected definition/, 'rollback MD5 guard refuses drifted function');
// Restore exact post-migration definition before testing real rollback.
await db.exec(up.slice(up.indexOf('CREATE OR REPLACE FUNCTION'), up.lastIndexOf('\n end if;')) + '\n-- restore post');
eq(await fnMd5(), POST_MD5, 'restored post-migration function MD5');

// 4. Rollback WITH rows present: deletes/updates NOTHING, blocks new clap/congrats writes, old 4 keys still work.
await db.exec(down + '\n-- rollback with rows');
eq(await fnMd5(), PRE_MD5, 'rollback restores exact pre-migration 4-key function MD5');
eq(await rowCounts(), beforeRollback, 'rollback deletes and deactivates NOTHING (all clap/congrats rows preserved)');
// New clap/congrats writes via set_chat_message_reaction are refused.
await rejects(reactRoom(alice, 'clap', true), /invalid_reaction/, 'post-rollback function refuses new room clap');
await rejects(reactDm(alice, 'congrats', true), /invalid_reaction/, 'post-rollback function refuses new DM congrats');
// All four original keys still work cleanly after rollback.
for (const emoji of ['like', 'heart', 'laugh', 'rob']) {
  const afterRoom = await reactRoom(bob, emoji, true);
  ok(afterRoom.some((r) => r.emoji === emoji && r.mine), `post-rollback room ${emoji} still works`);
  const afterDm = await reactDm(bob, emoji, true);
  ok(afterDm.some((r) => r.emoji === emoji && r.mine), `post-rollback DM ${emoji} still works`);
}

// 5. Up-migration MD5 guard refuses a drifted function without changing anything.
await db.exec(`
CREATE OR REPLACE FUNCTION public.set_chat_message_reaction(p_actor uuid, p_room text, p_conversation uuid, p_message uuid, p_emoji text, p_active boolean)
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO '' AS $function$
begin -- drifted pre-migration
 return '{}'::jsonb;
end $function$;
`);
await rejects(db.exec(up + '\n-- drifted up'), /set_chat_message_reaction is not the expected definition/, 'up migration MD5 guard refuses drifted function');
// Restore exact pre-migration 4-key function.
await db.exec(down.slice(down.indexOf('CREATE OR REPLACE FUNCTION')) + '\n-- restore pre');
eq(await fnMd5(), PRE_MD5, 'restored pre-migration function MD5');

// 6. Re-apply after rollback: succeeds cleanly, preserved rows are still visible and writable again.
await db.exec(up + '\n-- reapply after rollback');
eq(await fnMd5(), POST_MD5, 're-apply after rollback restores exact post-migration MD5');
eq(await rowCounts(), beforeRollback, 're-apply preserves every existing clap/congrats row');
const roomAfterReapply = await readRoom(bob);
eq(roomAfterReapply.find((r) => r.emoji === 'clap'), { emoji: 'clap', count: 1, mine: true, names: ['Bob'] }, 'preserved room clap row is visible after re-apply');
eq(roomAfterReapply.find((r) => r.emoji === 'congrats'), { emoji: 'congrats', count: 2, mine: true, names: ['Alice', 'Bob'] }, 'preserved room congrats row is visible after re-apply');
const dmAfterReapply = await readDm(bob);
eq(dmAfterReapply.find((r) => r.emoji === 'clap'), { emoji: 'clap', count: 1, mine: true, names: ['Bob'] }, 'preserved DM clap row is visible after re-apply');
eq(dmAfterReapply.find((r) => r.emoji === 'congrats'), { emoji: 'congrats', count: 1, mine: true, names: ['Bob'] }, 'preserved DM congrats row is visible after re-apply');

// New writes work again after re-apply.
const aliceClapAgain = await reactRoom(alice, 'clap', true);
eq(aliceClapAgain.find((r) => r.emoji === 'clap').count, 2, 'new clap writes work again after re-apply');

// 7. Re-running up when already at 6-key is a clean no-op.
await db.exec(up + '\n-- idempotent second apply');
eq(await fnMd5(), POST_MD5, 'second idempotent apply is a no-op');

await db.close();
console.log(`PASS #590 clap/congrats database: ${checks} checks.`);
process.exit(0);
