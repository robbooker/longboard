// Booker Bot direct messages — database check
// (supabase/migrations/20270104120000_chat_bot_dms.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. Creates Booker Bot (can_dm = true, allowed_rooms = {}) and Wren (can_dm = false).
//  2. send_chat_bot_dm creates the conversation already accepted (even when accepts_requests=false),
//     inserts trimmed plain-text message, bumps unread cursors/counters, queues DM push, and
//     chat_push_target returns /chat?dm=<id>.
//  3. Idempotency: same (bot, client_id) + same body returns duplicate with existing message;
//     same id + different body or different target raises invalid_client_id.
//  4. Validation: empty/over-limit body refused; non-bot sender refused; bot without can_dm
//     refused; missing, merged-away, and bot targets refused.
//  5. Member read-only enforcement: send, request, media send, and attachment reservation to a bot
//     are refused; read, block, unblock, pin, and favorite work; bots excluded from DM directory.
//  6. Blocking: blocking Booker Bot causes send_chat_bot_dm to return blocked without inserting;
//     unblocking allows delivery again.
//  7. Unread state (inbox, activity_inbox, activity_counts) matches a normal DM and clears on read.
//  8. anon and authenticated roles cannot execute send_chat_bot_dm.
//  9. Rollback and re-apply succeed cleanly.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people,scoutId,scoutMember};`;
const target = new URL(`.chat-bot-dm-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people, scoutId, scoutMember;
try { ({ db, people, scoutId, scoutMember } = await import(target.href)); } finally { await unlink(target); }

const q = async (sql, args = []) => (await db.query(sql, args)).rows;
const one = async (sql, args = []) => (await q(sql, args))[0];
let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg ?? 'check failed'); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };
const rejects = async (p, re, msg) => { await assert.rejects(p, re, msg); checks++; };

const [alice, bob, mallory] = people;

// Helper to create a bot account the way scripts/chat-bots/create-*.mjs does.
async function makeBot(name, email, rooms, canDm) {
  const id = randomUUID();
  await q('insert into auth.users(id) values($1)', [id]);
  await q("insert into public.profiles(id,email,role) values($1,$2,'user')", [id, email]);
  await q('insert into public.chat_accounts(id,longboard_user_id) values($1,$1)', [id]);
  const member = (await one('select public.longboard_chat_link_member($1,$2,null) as m', [id, name])).m;
  await q('insert into public.chat_bot_accounts(account_id,allowed_rooms,can_dm) values($1,$2,$3)', [id, rooms, canDm]);
  await q('update public.longboard_chat_members set accepts_requests=false where user_id=$1', [id]);
  return { id, memberId: member.id, name };
}

const bookerBot = await makeBot('Booker Bot', 'booker-bot@bot.longboard.invalid', [], true);
const wren = await makeBot('Wren', 'wren@bot.longboard.invalid', ['developers'], false);

// A non-DM bot with zero rooms is still refused by the table constraint.
{
  const badId = randomUUID();
  await q('insert into auth.users(id) values($1)', [badId]);
  await q("insert into public.profiles(id,email,role) values($1,'bad@bot.longboard.invalid','user')", [badId]);
  await q('insert into public.chat_accounts(id,longboard_user_id) values($1,$1)', [badId]);
  await rejects(
    q('insert into public.chat_bot_accounts(account_id,allowed_rooms,can_dm) values($1,$2,false)', [badId, []]),
    /chat_bot_accounts_allowed_rooms_check/,
    'non-DM bot must have at least one allowed room',
  );
}

// Bob turns off member message requests; Booker Bot can still deliver ops updates.
await one("select public.longboard_chat_dm_action($1,'settings',null,null,null,false)", [bob.id]);

// Add a push subscription for Bob so push queuing and chat_push_target are verified.
await q(
  "insert into public.chat_push_subscriptions(account_id,endpoint,p256dh,auth) values($1,'https://push.example.test/bob','k','a')",
  [bob.id],
);

// 1. Send a bot DM: creates conversation already accepted, trims body, queues push, bumps unread.
const id1 = randomUUID();
const sent1 = (await one('select public.send_chat_bot_dm($1,$2,$3,$4) as r', [
  bookerBot.memberId,
  bob.member.id,
  '  Hourly webinar sign-ups: 42  ',
  id1,
])).r;
eq(sent1.status, 'sent', 'first send returns status=sent');
eq(sent1.sent, true, 'first send returns sent=true');
check(typeof sent1.conversationId === 'string', 'returns conversationId');
eq(sent1.message.body, 'Hourly webinar sign-ups: 42', 'body is trimmed');
eq(sent1.message.sender_id, bookerBot.memberId, 'sender is Booker Bot');
eq(sent1.message.client_id, id1, 'client_id preserved');

const convo = await one('select * from public.longboard_chat_conversations where id=$1', [sent1.conversationId]);
eq(convo.status, 'accepted', 'conversation starts accepted with no request step');
eq(convo.requester_id, bookerBot.memberId, 'bot is requester');
eq(convo.recipient_id, bob.member.id, 'member is recipient');
eq(Number(convo.requester_read_seq), Number(sent1.message.seq), 'bot read cursor bumped');
eq(Number(convo.recipient_read_seq), 0, 'member read cursor remains at 0 (unread)');

// Push job queued and chat_push_target resolves the DM link for Bob.
const pushJob = await one(
  "select * from public.chat_push_jobs where kind='dm' and source_id=$1",
  [sent1.message.id],
);
check(Boolean(pushJob), 'DM push job queued for bot DM');
const pushUrl = (await one("select public.chat_push_target('dm',$1,$2) as t", [sent1.message.id, bob.id])).t;
eq(pushUrl, `/chat?dm=${sent1.conversationId}`, 'chat_push_target allows can_dm bot sender');

// 2. Compare unread state against a normal DM (inbox, activity_inbox, activity_counts).
// Send a normal accepted DM from Alice to Mallory to compare shapes side by side.
const normalReq = (await one(
  "select public.longboard_chat_dm_action($1,'request',$2,'Hello Mallory',$3,null) as r",
  [alice.id, mallory.member.id, randomUUID()],
)).r;
// #608 kept: an admin's request to a member is still accepted at once.
eq(
  (await one('select status from public.longboard_chat_conversations where id=$1', [normalReq.conversationId])).status,
  'accepted',
  "an admin's DM request still needs no acceptance",
);
const bobInbox = (await one('select public.longboard_chat_inbox($1) as rows', [bob.id])).rows;
const botRow = bobInbox.find((row) => row.id === sent1.conversationId);
const malloryInbox = (await one('select public.longboard_chat_inbox($1) as rows', [mallory.id])).rows;
const normalRow = malloryInbox.find((row) => row.id === normalReq.conversationId);
check(Boolean(botRow), 'Booker Bot conversation listed in member inbox');
eq(botRow.otherName, 'Booker Bot');
eq(botRow.otherBot, true, 'otherBot is true for Booker Bot');
eq(normalRow.otherBot, false, 'otherBot is false for human member');
eq(botRow.status, 'accepted');
eq(botRow.unread, 1, 'inbox shows 1 unread');
eq(botRow.lastBody, 'Hourly webinar sign-ups: 42');
eq(Number(botRow.latestIncomingSeq), Number(sent1.message.seq));
eq(Object.keys(botRow).sort(), Object.keys(normalRow).sort(), 'inbox row keys match normal DM');

const bobActivity = (await one("select public.chat_activity_inbox($1,array['social']) as a", [bob.id])).a;
const bobCounts = (await one("select public.chat_activity_counts($1,array['social']) as c", [bob.id])).c;
eq(Number(bobActivity.dmCount), 1, 'activity_inbox dmCount is 1');
eq(Number(bobCounts.dmCount), 1, 'activity_counts dmCount is 1');
eq(Number(bobCounts.dmThrough), Number(sent1.message.seq), 'activity_counts dmThrough matches message seq');
const activityDm = bobActivity.dms.find((d) => d.id === sent1.conversationId);
check(Boolean(activityDm), 'activity_inbox dms lists Booker Bot DM');
eq(activityDm.name, 'Booker Bot');
eq(activityDm.unread, 1);
eq(activityDm.preview, 'Hourly webinar sign-ups: 42');

// Pin & favorite work on the bot conversation.
const fav = (await one('select public.chat_favorite_target($1,null,$2) as f', [bob.id, sent1.conversationId])).f;
eq(fav.kind, 'dm', 'chat_favorite_target accepts Booker Bot DM');
const pins = (await one("select public.chat_pins($1,'pin',null,$2,null) as p", [bob.id, sent1.conversationId])).p;
check(pins.some((p) => p.conversationId === sent1.conversationId), 'member can pin Booker Bot DM');
const bobCountsPinned = (await one("select public.chat_activity_counts($1,array['social']) as c", [bob.id])).c;
eq(bobCountsPinned.pinnedDmUnread[sent1.conversationId], 1, 'pinnedDmUnread tracks unread bot DM');

// Marking read clears unread count just like a normal DM.
await one("select public.longboard_chat_dm_action($1,'read',$2,null,$3,null)", [
  bob.id,
  sent1.conversationId,
  sent1.message.id,
]);
const bobAfterRead = (await one("select public.chat_activity_counts($1,array['social']) as c", [bob.id])).c;
eq(Number(bobAfterRead.dmCount), 0, 'marking read clears dmCount');

// 3. Idempotency: same id + same body returns existing message; same id + different body raises.
const dup1 = (await one('select public.send_chat_bot_dm($1,$2,$3,$4) as r', [
  bookerBot.memberId,
  bob.member.id,
  'Hourly webinar sign-ups: 42',
  id1,
])).r;
eq(dup1.status, 'duplicate', 'retry returns duplicate');
eq(dup1.sent, false, 'retry returns sent=false');
eq(dup1.message.id, sent1.message.id, 'retry returns original message id');
eq(
  Number((await one('select count(*)::int n from public.longboard_chat_direct_messages where conversation_id=$1', [sent1.conversationId])).n),
  1,
  'no duplicate row inserted',
);
await rejects(
  one('select public.send_chat_bot_dm($1,$2,$3,$4)', [bookerBot.memberId, bob.member.id, 'Different body', id1]),
  /invalid_client_id/,
  'same client_id with different body raises',
);
await rejects(
  one('select public.send_chat_bot_dm($1,$2,$3,$4)', [bookerBot.memberId, alice.member.id, 'Hourly webinar sign-ups: 42', id1]),
  /invalid_client_id/,
  'same client_id for a different target raises',
);

// 4. Sender, target, and body validation.
await rejects(
  one('select public.send_chat_bot_dm($1,$2,$3,$4)', [alice.member.id, bob.member.id, 'Hi', randomUUID()]),
  /bot_dm_not_allowed/,
  'non-bot sender refused',
);
await rejects(
  one('select public.send_chat_bot_dm($1,$2,$3,$4)', [wren.memberId, bob.member.id, 'Hi', randomUUID()]),
  /bot_dm_not_allowed/,
  'bot without can_dm refused',
);
await rejects(
  one('select public.send_chat_bot_dm($1,$2,$3,$4)', [bookerBot.memberId, randomUUID(), 'Hi', randomUUID()]),
  /target_not_found/,
  'missing target refused',
);
await rejects(
  one('select public.send_chat_bot_dm($1,$2,$3,$4)', [bookerBot.memberId, wren.memberId, 'Hi', randomUUID()]),
  /target_is_bot/,
  'bot target refused',
);
// A member who has lost every membership cannot open direct messages: refused, nothing written.
{
  const id = randomUUID();
  await q('insert into auth.users(id) values($1)', [id]);
  await q("insert into public.profiles(id,email,role) values($1,'lapsed@example.test','user')", [id]);
  await q('insert into public.chat_accounts(id,longboard_user_id) values($1,$1)', [id]);
  const lapsed = (await one('select public.longboard_chat_link_member($1,$2,null) as m', [id, 'Lapsed Member'])).m;
  await q('delete from public.profiles where id=$1', [id]);
  await rejects(
    one('select public.send_chat_bot_dm($1,$2,$3,$4)', [bookerBot.memberId, lapsed.id, 'Hi', randomUUID()]),
    /target_no_dm_access/,
    'target without Social (no direct messages) refused',
  );
  eq(
    Number((await one('select count(*)::int n from public.longboard_chat_conversations where $1 in (requester_id,recipient_id)', [lapsed.id])).n),
    0,
    'no conversation created for a refused target',
  );
}
await rejects(
  one('select public.send_chat_bot_dm($1,$2,$3,$4)', [bookerBot.memberId, bookerBot.memberId, 'Hi', randomUUID()]),
  /invalid_recipient/,
  'self target refused',
);
await rejects(
  one('select public.send_chat_bot_dm($1,$2,$3,$4)', [bookerBot.memberId, bob.member.id, '   ', randomUUID()]),
  /invalid_message/,
  'blank body refused',
);
await rejects(
  one('select public.send_chat_bot_dm($1,$2,$3,$4)', [bookerBot.memberId, bob.member.id, 'x'.repeat(10001), randomUUID()]),
  /invalid_message/,
  'body over 10,000 chars refused',
);
const maxBody = (await one('select public.send_chat_bot_dm($1,$2,$3,$4) as r', [
  bookerBot.memberId,
  bob.member.id,
  'x'.repeat(10000),
  randomUUID(),
])).r;
eq(maxBody.status, 'sent', '10,000 char body accepted');

// Profile merge: both of Bob's profiles (Longboard + ShortScout) hold a Booker Bot conversation.
// The merge must fold them into one conversation, and undo must put both back.
const scoutSent = (await one('select public.send_chat_bot_dm($1,$2,$3,$4) as r', [
  bookerBot.memberId, scoutMember.id, 'Note to the ShortScout profile', randomUUID(),
])).r;
eq(scoutSent.status, 'sent', 'bot DM to the ShortScout profile sent');
check(scoutSent.conversationId !== sent1.conversationId, 'the two profiles start with separate bot conversations');
const bobBotMessagesBefore = Number((await one('select count(*)::int n from public.longboard_chat_direct_messages where conversation_id=$1', [sent1.conversationId])).n);
await q('insert into public.chat_accounts(id,longboard_user_id) values($1,$1) on conflict do nothing', [bob.id]);
await q('insert into public.chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$2)', [bob.id, scoutId]);
const merged = (await one('select public.chat_merge_next_linked_profile() as r')).r;
check(merged && merged.mode === 'merge', 'merged Scout Tester into Bob');
await rejects(
  one('select public.send_chat_bot_dm($1,$2,$3,$4)', [bookerBot.memberId, scoutMember.id, 'Hi merged', randomUUID()]),
  /target_merged/,
  'merged-away target refused',
);
eq(
  (await q('select id from public.longboard_chat_conversations where $1 in (requester_id,recipient_id)', [bookerBot.memberId])).map((r) => r.id),
  [sent1.conversationId],
  'after the merge Bob has one Booker Bot conversation (the Longboard one)',
);
eq(
  Number((await one('select count(*)::int n from public.longboard_chat_direct_messages where conversation_id=$1', [sent1.conversationId])).n),
  bobBotMessagesBefore + 1,
  'the ShortScout profile bot message moved into the kept conversation',
);
{
  const row = (await one('select public.longboard_chat_inbox($1) as rows', [bob.id])).rows.find((r) => r.id === sent1.conversationId);
  eq([row.otherBot, row.status, row.unread], [true, 'accepted', 2], 'merged conversation: bot, accepted, both unread notes counted');
  eq(Number((await one("select public.chat_activity_counts($1,array['social']) as c", [bob.id])).c.dmCount), 2, 'bell counter agrees after the merge');
}
// Undo re-creates the removed bot conversation (a raw insert the conversation guard must allow
// only for the merge undo), then merging again works.
const unmerged = (await one('select public.chat_unmerge_linked_profile($1) as r', [merged.mergeId])).r;
eq(Number(unmerged.skipped), 0, 'undo skipped nothing');
eq(
  (await q('select id from public.longboard_chat_conversations where $1 in (requester_id,recipient_id) order by created_at,id', [bookerBot.memberId])).map((r) => r.id).sort(),
  [sent1.conversationId, scoutSent.conversationId].sort(),
  'undo restores both Booker Bot conversations',
);
eq(
  Number((await one('select count(*)::int n from public.longboard_chat_direct_messages where conversation_id=$1', [scoutSent.conversationId])).n),
  1,
  'undo moves the ShortScout note back',
);
const remerged = (await one('select public.chat_merge_next_linked_profile() as r')).r;
check(remerged && remerged.mode === 'merge', 'merging again after the undo works');
await one("select public.longboard_chat_dm_action($1,'read',$2,null,$3,null)", [bob.id, sent1.conversationId, scoutSent.message.id]);

// 5. Member cannot send, request, or upload to Booker Bot; bots excluded from DM directory.
await rejects(
  one("select public.longboard_chat_dm_action($1,'send',$2,'Reply',$3,null)", [bob.id, sent1.conversationId, randomUUID()]),
  /bot_dm_read_only/,
  'member send to Booker Bot refused with bot_dm_read_only',
);
await rejects(
  one("select public.send_chat_dm_ack($1,'send',$2,'Reply',$3,'{}')", [bob.id, sent1.conversationId, randomUUID()]),
  /bot_dm_read_only/,
  'send_chat_dm_ack to Booker Bot refused',
);
await rejects(
  one("select public.longboard_chat_dm_action($1,'request',$2,'Hey bot',$3,null)", [alice.id, bookerBot.memberId, randomUUID()]),
  /bot_dm_read_only/,
  'member request to Booker Bot refused with bot_dm_read_only',
);
await rejects(
  one("select public.longboard_chat_dm_action($1,'request',$2,'Hey Wren',$3,null)", [alice.id, wren.memberId, randomUUID()]),
  /requests_unavailable/,
  'member request to non-DM bot still raises requests_unavailable',
);
await rejects(
  one("select public.reserve_chat_dm_attachment($1,$2,'note.png','image/png',100)", [bob.member.id, sent1.conversationId]),
  /bot_dm_read_only/,
  'attachment upload to bot conversation refused',
);
// Direct table insert bypassing send_chat_bot_dm is still refused by trigger.
await rejects(
  q("insert into public.longboard_chat_conversations(requester_id,recipient_id,status) values($1,$2,'accepted')", [bookerBot.memberId, alice.member.id]),
  /requests_unavailable/,
  'raw conversation insert from bot without send_chat_bot_dm is refused',
);
eq((await q("select * from public.longboard_chat_dm_directory($1,'Booker')", [bob.id])).length, 0, 'Booker Bot excluded from DM directory');
eq((await q("select * from public.longboard_chat_dm_directory($1,'Wren')", [bob.id])).length, 0, 'Wren excluded from DM directory');

// 6. Member blocks Booker Bot: send returns blocked without inserting; unblock resumes delivery.
await one("select public.longboard_chat_dm_action($1,'block',$2,null,null,null)", [bob.id, sent1.conversationId]);
const beforeBlockedCount = Number(
  (await one('select count(*)::int n from public.longboard_chat_direct_messages where conversation_id=$1', [sent1.conversationId])).n,
);
const blocked = (await one('select public.send_chat_bot_dm($1,$2,$3,$4) as r', [
  bookerBot.memberId,
  bob.member.id,
  'Update while blocked',
  randomUUID(),
])).r;
eq(blocked.status, 'blocked', 'blocked member returns status=blocked');
eq(blocked.sent, false);
eq(blocked.message, null);
eq(
  Number((await one('select count(*)::int n from public.longboard_chat_direct_messages where conversation_id=$1', [sent1.conversationId])).n),
  beforeBlockedCount,
  'blocked send inserts no message',
);
await one("select public.longboard_chat_dm_action($1,'unblock',$2,null,null,null)", [bob.id, sent1.conversationId]);
const afterUnblock = (await one('select public.send_chat_bot_dm($1,$2,$3,$4) as r', [
  bookerBot.memberId,
  bob.member.id,
  'Update after unblock',
  randomUUID(),
])).r;
eq(afterUnblock.status, 'sent', 'delivery resumes after unblock');

// 7. anon and authenticated cannot execute send_chat_bot_dm.
for (const role of ['anon', 'authenticated']) {
  await rejects(
    db.exec(`set role ${role}; select public.send_chat_bot_dm('${bookerBot.memberId}','${bob.member.id}','Sneaky','${randomUUID()}');`),
    /permission denied/,
    `${role} cannot execute send_chat_bot_dm`,
  );
  await db.exec('reset role');
  eq(
    (await one("select has_function_privilege($1,'public.send_chat_bot_dm(uuid,uuid,text,uuid)','execute') as ok", [role])).ok,
    false,
    `${role} holds no execute privilege`,
  );
}
eq(
  (await one("select has_function_privilege('public','public.send_chat_bot_dm(uuid,uuid,text,uuid)','execute') as ok")).ok,
  false,
  'PUBLIC holds no execute privilege',
);
// service_role, as a role (not the superuser the rest of this script runs as), can send.
{
  const id = randomUUID();
  const res = await db.exec(`set role service_role; select public.send_chat_bot_dm('${bookerBot.memberId}','${bob.member.id}','Sent as service_role','${id}') as r;`);
  await db.exec('reset role');
  eq(res.at(-1).rows[0].r.status, 'sent', 'service_role can execute send_chat_bot_dm');
}

// 8. Rollback and re-apply cleanly.
const upSql = await readFile(`${root}supabase/migrations/20270104120000_chat_bot_dms.sql`, 'utf8');
const downSql = await readFile(`${root}supabase/rollbacks/20270104120000_chat_bot_dms.down.sql`, 'utf8');
await db.exec(`${downSql}\n-- rollback check`);
eq(
  Number((await one("select count(*)::int n from pg_proc where proname='send_chat_bot_dm'")).n),
  0,
  'rollback drops send_chat_bot_dm',
);
eq(
  Number((await one("select count(*)::int n from information_schema.columns where table_name='chat_bot_accounts' and column_name='can_dm'")).n),
  0,
  'rollback drops can_dm column',
);
// After the rollback nobody can answer the ex-bot: its conversations are closed, notes are kept.
eq(
  (await one('select status from public.longboard_chat_conversations where id=$1', [sent1.conversationId])).status,
  'declined',
  'rollback closes the bot conversation',
);
await rejects(
  one("select public.longboard_chat_dm_action($1,'send',$2,'Reply after rollback',$3,null)", [bob.id, sent1.conversationId, randomUUID()]),
  /request_not_accepted/,
  'after the rollback a member still cannot write to the former bot',
);
check(
  Number((await one('select count(*)::int n from public.longboard_chat_direct_messages where conversation_id=$1', [sent1.conversationId])).n) > 0,
  'delivered notes survive the rollback',
);
eq((await q("select * from public.longboard_chat_dm_directory($1,'Booker')", [bob.id])).length, 0, 'the former bot is not offered in the people directory after the rollback');
eq((await q("select * from public.longboard_chat_dm_directory($1,'Booker')", [mallory.id])).length, 0, 'nor to a member it never wrote to');
await db.exec(`${upSql}\n-- reapply check`);
eq(
  Number((await one("select count(*)::int n from pg_proc where proname='send_chat_bot_dm'")).n),
  1,
  're-apply recreates send_chat_bot_dm',
);
// Booker Bot set up again (as create-booker-bot.mjs does): the closed conversation reopens on the next note.
await q('insert into public.chat_bot_accounts(account_id,allowed_rooms,can_dm) values($1,$2,true)', [bookerBot.id, []]);
{
  const again = (await one('select public.send_chat_bot_dm($1,$2,$3,$4) as r', [bookerBot.memberId, bob.member.id, 'Back after re-apply', randomUUID()])).r;
  eq([again.status, again.conversationId], ['sent', sent1.conversationId], 'after re-apply the same conversation carries the next note');
  eq((await one('select status from public.longboard_chat_conversations where id=$1', [sent1.conversationId])).status, 'accepted');
}

await db.close();
console.log(`PASS chat bot DM database: ${checks} checks passed`);
process.exit(0);
