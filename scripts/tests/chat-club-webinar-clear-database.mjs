// Booker Stock Club webinar chat deferred auto-clear database check
// (20261228120000_chat_club_webinar_clear.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic in-memory data only.
// No sleeps: all time travel uses explicit timestamps and row updates.
//
//  1. Security attributes and privileges on clear_chat_club_webinar_chat(uuid) and
//     clear_due_chat_club_webinar_chats() (SECURITY DEFINER, search_path='', service_role only;
//     anon and authenticated denied).
//  2. Guard checks: null/unknown broadcast, non-club broadcast, non-ended club broadcast, and
//     club broadcast ended < 10 minutes ago all return 0 and leave chat_cleared_at null.
//  3. Drop then resume inside 10 minutes: nothing deleted mid-webinar; everything in the final
//     window deleted once final ended_at is > 10 minutes old.
//  4. Full rule & late-noticed end checks on an ended club broadcast (> 10 minutes ago):
//     - lower bound = greatest(started_at, created_at - 2 minutes);
//     - non-admin (member) post AFTER ended_at is deleted; message with null member_id after
//       ended_at is treated as non-admin and deleted;
//     - admin post AT/BEFORE ended_at is deleted; admin post AFTER ended_at (even +1s) is kept;
//     - replies in window to webinar comments AND to older messages are deleted;
//     - pinned reply under a deleted parent stays, and its reply_to_id becomes null;
//     - soft-deleted older ancestor becomes removed=true, revision+1 when its last reply clears;
//     - reactions, mentions, attachments cascade; event-stream head + tombstones (with reply_to_id)
//       and chat_message_actions ('webinar_clear', actor_id=null) written;
//     - bot alerts ("#1 stock of the day"), live notice (notice_id), pre-start messages, pinned
//       comments, and other rooms are untouched;
//     - idempotent second call returns 0.
//  5. Window > 8 hours: deletes nothing, stamps chat_cleared_at, returns 0.
//  6. Failed/unfinished clear (rolled-back transaction) is picked up by the next sweep.
//  7. Sweep does nothing while any club broadcast is open; stale close via
//     chat_stage_broadcast_open then sweep clears only due broadcasts without touching a newer
//     broadcast inside its 10-minute reconnect window.
//  8. Reopen after already cleared (late-look reconnect case): trigger resets chat_cleared_at to
//     null so resumed webinar comments are cleared after the next end + 10 minutes.
//  9. Pre-migration already-ended rows (all rooms) get chat_cleared_at stamped on migration apply
//     and are never cleared; rollback maps 'webinar_clear' audit rows to 'admin_delete' without
//     losing history; MD5 drift guard, idempotent re-apply, and clean re-apply.
// Usage: /usr/bin/node scripts/tests/chat-club-webinar-clear-database.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + '\nexport { db, people };';
const target = new URL(`.chat-club-webinar-clear-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };
const asRole = async (role, fn) => {
  await db.exec(`reset role; set role ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
  }
};

const NAME = '20261228120000_chat_club_webinar_clear';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

const [alice, bob] = people.map((p) => p.id);
const memberOf = async (acct) => (await one('select id from longboard_chat_members where user_id=$1', [acct])).id;
const aliceMem = await memberOf(alice); // admin
const bobMem = await memberOf(bob);     // non-admin member

const clearOne = (broadcastId) =>
  asRole('service_role', () =>
    one(`select public.clear_chat_club_webinar_chat($1) n`, [broadcastId]).then((r) => r.n),
  );
const clearDue = () =>
  asRole('service_role', () =>
    one(`select public.clear_due_chat_club_webinar_chats() n`).then((r) => r.n),
  );

// 1. Security attributes and privileges on both functions.
for (const [fnName, sig, callSql, args] of [
  ['clear_chat_club_webinar_chat', 'public.clear_chat_club_webinar_chat(uuid)', 'select public.clear_chat_club_webinar_chat($1)', [randomUUID()]],
  ['clear_due_chat_club_webinar_chats', 'public.clear_due_chat_club_webinar_chats()', 'select public.clear_due_chat_club_webinar_chats()', []],
]) {
  const meta = await one(`
    select p.prosecdef, p.proconfig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = $1
  `, [fnName]);
  eq(meta, { prosecdef: true, proconfig: ['search_path=""'] }, `${fnName} is SECURITY DEFINER with empty search_path`);
  for (const role of ['anon', 'authenticated']) {
    eq(
      (await one(`select has_function_privilege($1,$2,'execute') e`, [role, sig])).e,
      false,
      `${role} cannot execute ${fnName}`,
    );
    await rejects(
      asRole(role, () => db.query(callSql, args)),
      /permission denied/,
      `${role} execution of ${fnName} rejected`,
    );
  }
  eq(
    (await one(`select has_function_privilege('service_role',$1,'execute') e`, [sig])).e,
    true,
    `service_role can execute ${fnName}`,
  );
}

// Helper to insert a human message in club at an exact timestamp.
async function insertClubMsg({ memberId, authorLabel, body, createdAt, replyToId = null }) {
  const row = await one(
    `insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body,reply_to_id)
     values($1,$1,'club',$2,$3,$4) returning id`,
    [memberId, authorLabel, body, replyToId],
  );
  await db.query('alter table longboard_chat_messages disable trigger user');
  await db.query('update longboard_chat_messages set created_at=$1 where id=$2', [createdAt, row.id]);
  await db.query('alter table longboard_chat_messages enable trigger user');
  return row.id;
}

const nowMs = Date.now();
const minsAgo = (m) => new Date(nowMs - m * 60_000).toISOString();
const secsBefore = (isoStr, s) => new Date(Date.parse(isoStr) - s * 1000).toISOString();
const secsAfter = (isoStr, s) => new Date(Date.parse(isoStr) + s * 1000).toISOString();

// 2. Guard checks: null, unknown, non-club broadcast.
eq(await clearOne(null), 0, 'null broadcast id returns 0');
eq(await clearOne(randomUUID()), 0, 'unknown broadcast id returns 0');

const mainNotice = randomUUID();
eq(
  (await one(`select public.chat_stage_broadcast_open($1,'main','Live in LB',$2,'Ended in LB') r`, [mainNotice, minsAgo(60)])).r.posted,
  true,
  'main broadcast opened',
);
await db.query('update chat_stage_broadcasts set created_at=$1, started_at=$1 where notice_id=$2', [minsAgo(60), mainNotice]);
const mainMsg = (await one(
  `insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body)
   values($1,$1,'main','Bob','Main room comment') returning id`,
  [bobMem],
)).id;
await db.query('alter table longboard_chat_messages disable trigger user');
await db.query('update longboard_chat_messages set created_at=$1 where id=$2', [minsAgo(45), mainMsg]);
await db.query('alter table longboard_chat_messages enable trigger user');
eq(
  (await one(`select public.chat_stage_broadcast_close($1,'Ended in LB',$2) ok`, [mainNotice, minsAgo(30)])).ok,
  true,
  'main broadcast closed',
);
eq(await clearOne(mainNotice), 0, 'non-club broadcast returns 0');
eq(await clearDue(), 0, 'sweep ignores non-club broadcast');
eq((await one('select count(*)::int n from longboard_chat_messages where id=$1', [mainMsg])).n, 1, 'main room message untouched');
eq((await one('select chat_cleared_at from chat_stage_broadcasts where notice_id=$1', [mainNotice])).chat_cleared_at, null, 'non-club chat_cleared_at stays null');

// 3. Drop then resume inside 10 minutes: nothing deleted mid-webinar; everything deleted after final end + 10 min.
const dropNotice = randomUUID();
eq(
  (await one(`select public.chat_stage_broadcast_open($1,'club','Club live',$2,'Club ended') r`, [dropNotice, minsAgo(4000)])).r.posted,
  true,
  'drop-test club broadcast opened',
);
await db.query('update chat_stage_broadcasts set created_at=$1, started_at=$1, last_live_at=now() where notice_id=$2', [minsAgo(4000), dropNotice]);
const beforeDropMsg = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'Before brief drop',
  createdAt: minsAgo(3995),
});
// Stream drops -> closed 5 minutes ago (inside the 10-minute reconnect window).
eq(
  (await one(`select public.chat_stage_broadcast_close($1,'Club ended',$2) ok`, [dropNotice, minsAgo(5)])).ok,
  true,
  'drop-test broadcast closed 5 min ago',
);
// Per-broadcast function MUST refuse before 10 minutes and leave chat_cleared_at null.
eq(await clearOne(dropNotice), 0, 'per-broadcast refuses when ended_at >= now() - 10 minutes');
eq(await clearDue(), 0, 'sweep refuses when ended_at >= now() - 10 minutes');
eq((await one('select chat_cleared_at from chat_stage_broadcasts where notice_id=$1', [dropNotice])).chat_cleared_at, null, 'chat_cleared_at stays null when refused early');
eq((await one('select count(*)::int n from longboard_chat_messages where id=$1', [beforeDropMsg])).n, 1, 'nothing deleted mid-webinar during brief drop');

// Stream resumes within 10 minutes on the same row.
eq(
  (await one(`select public.chat_stage_broadcast_reopen($1,'Club live') ok`, [dropNotice])).ok,
  true,
  'drop-test broadcast reopened inside 10 minutes',
);
const afterResumeMsg = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'After resume',
  createdAt: minsAgo(3980),
});
// Broadcast ends for real (window = 40 min <= 8 hours; ended > 10 minutes ago).
eq(
  (await one(`select public.chat_stage_broadcast_close($1,'Club ended',$2) ok`, [dropNotice, minsAgo(3960)])).ok,
  true,
  'drop-test broadcast closed for final time',
);
eq(await clearDue(), 2, 'sweep deletes both pre-drop and post-resume comments once final end > 10 min');
eq(
  (await one('select count(*)::int n from longboard_chat_messages where id = any($1::uuid[])', [[beforeDropMsg, afterResumeMsg]])).n,
  0,
  'both drop-test comments permanently deleted',
);
ok((await one('select chat_cleared_at from chat_stage_broadcasts where notice_id=$1', [dropNotice])).chat_cleared_at !== null, 'drop-test broadcast stamped chat_cleared_at');

// 4. Full rule & late-noticed end checks on an ended club broadcast.
const clubNotice = randomUUID();
const bCreatedAt = minsAgo(2090);
// Set started_at 30 minutes BEFORE created_at to verify lower bound = greatest(started_at, created_at - 2 min)!
const bStartedAt = minsAgo(2120);
const bLower = secsBefore(bCreatedAt, 120); // created_at - 2 minutes
const bEndedAt = minsAgo(2025);             // > 10 minutes ago; window = 67 minutes (<= 8 hours)

eq(
  (await one(`select public.chat_stage_broadcast_open($1,'club','Booker Stock Club is live now.',$2,'The live video in Booker Stock Club has ended.') r`, [clubNotice, bStartedAt])).r.posted,
  true,
  'club broadcast opened for full rule test',
);
await db.query(
  'update chat_stage_broadcasts set created_at=$1, started_at=$2, last_live_at=now() where notice_id=$3',
  [bCreatedAt, bStartedAt, clubNotice],
);
await db.query('alter table longboard_chat_messages disable trigger user');
await db.query('update longboard_chat_messages set created_at=$1 where id=$2', [bCreatedAt, clubNotice]);
await db.query('alter table longboard_chat_messages enable trigger user');

// Pre-window messages: one before started_at, and one between started_at and created_at - 2 min (both KEPT).
const preAdminMsg = await insertClubMsg({
  memberId: aliceMem,
  authorLabel: 'Alice',
  body: 'Pre-webinar announcement from admin',
  createdAt: secsBefore(bStartedAt, 60),
});
const beforeLowerGuardMsg = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'Between started_at and created_at - 2m (kept by lower bound guard)',
  createdAt: secsBefore(bLower, 10),
});
// Soft-deleted pre-broadcast parent with a reply during the webinar -> becomes removed=true.
const preDeletedParent = await insertClubMsg({
  memberId: aliceMem,
  authorLabel: 'Alice',
  body: 'Will be soft-deleted',
  createdAt: secsBefore(bLower, 5),
});
// Other room message during same window -> KEPT.
const otherRoomMsg = (await one(
  `insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body)
   values($1,$1,'social','Bob','Social room comment during club webinar') returning id`,
  [bobMem],
)).id;
await db.query('alter table longboard_chat_messages disable trigger user');
await db.query('update longboard_chat_messages set created_at=$1 where id=$2', [minsAgo(2050), otherRoomMsg]);
await db.query('alter table longboard_chat_messages enable trigger user');

// Bot alert ("#1 stock of the day") inside the window -> KEPT.
const pickRes = (await one(
  `select public.post_chat_club_pick('2026-12-28','ACME','auto','#1 stock of the day: ACME (Acme Corp)',jsonb_build_object('ticker','ACME','price',5.0,'changePct',30)) r`,
)).r;
eq(pickRes.posted, true, 'stock club pick posted during broadcast');
const pickMsgId = pickRes.messageId;
await db.query('alter table longboard_chat_messages disable trigger user');
await db.query('update longboard_chat_messages set created_at=$1 where id=$2', [minsAgo(2050), pickMsgId]);
await db.query('alter table longboard_chat_messages enable trigger user');

// Comments to be DELETED:
const commentAtLower = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'At exact lower bound (created_at - 2m)',
  createdAt: bLower,
});
const commentMid = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: '@Alice great webinar so far!',
  createdAt: minsAgo(2060),
});
const adminDuringAtEnd = await insertClubMsg({
  memberId: aliceMem,
  authorLabel: 'Alice',
  body: 'Admin reply right at ended_at',
  createdAt: bEndedAt,
  replyToId: commentMid,
});
const replyToOlderMsg = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'Replying during webinar to pre-webinar post',
  createdAt: minsAgo(2055),
  replyToId: preAdminMsg,
});
const replyToSoftDeletedParent = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'Only surviving reply under soft-deleted parent',
  createdAt: minsAgo(2052),
  replyToId: preDeletedParent,
});
// Soft-delete preDeletedParent while its webinar reply exists.
const softDel = (await one(
  `select public.change_chat_message($1,$2,'club','delete',null,null,false,null) r`,
  [alice, preDeletedParent],
)).r;
eq(softDel.message.removed, false, 'soft-deleted pre-broadcast parent stays not-removed while reply exists');

// Late-noticed end: member (non-admin) post AFTER ended_at -> DELETED!
const lateMemberMsg = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'Member comment posted after ended_at before end was noticed',
  createdAt: secsAfter(bEndedAt, 180),
});
// Message with no member row (member_id IS NULL) after ended_at -> treated as non-admin -> DELETED!
const orphanMemberMsg = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Former Member',
  body: 'Orphaned member post after ended_at',
  createdAt: secsAfter(bEndedAt, 200),
});
await db.query('alter table longboard_chat_messages disable trigger user');
await db.query('update longboard_chat_messages set member_id=null where id=$1', [orphanMemberMsg]);
await db.query('alter table longboard_chat_messages enable trigger user');

// Admin post AFTER ended_at (even +1 second, NO 60s grace) -> MUST BE KEPT!
const adminRecapAfterEnd = await insertClubMsg({
  memberId: aliceMem,
  authorLabel: 'Alice',
  body: 'Admin recap posted 1 second after ended_at',
  createdAt: secsAfter(bEndedAt, 1),
});

// Pinned top-level comment inside window -> KEPT.
const pinnedComment = await insertClubMsg({
  memberId: aliceMem,
  authorLabel: 'Alice',
  body: 'Pinned takeaway from webinar',
  createdAt: minsAgo(2045),
});
await db.query(`insert into chat_room_message_pins(message_id,room_slug,pinned_by) values($1,'club',$2)`, [pinnedComment, alice]);

// Pinned REPLY under a deleted webinar parent -> parent deleted, pinned reply KEPT with reply_to_id = null!
const parentOfPinnedReply = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'Question from Bob whose answer gets pinned',
  createdAt: minsAgo(2044),
});
const pinnedReply = await insertClubMsg({
  memberId: aliceMem,
  authorLabel: 'Alice',
  body: 'Pinned answer under Bob question',
  createdAt: minsAgo(2043),
  replyToId: parentOfPinnedReply,
});
await db.query(`insert into chat_room_message_pins(message_id,room_slug,pinned_by) values($1,'club',$2)`, [pinnedReply, alice]);

// Add reaction and attachment on soon-to-be-deleted comments to verify cascade cleanup.
await db.query(
  `insert into chat_message_reaction_choices(room_message_id,member_id,emoji,active) values($1,$2,'heart',true)`,
  [commentMid, aliceMem],
);
await db.query(
  `insert into chat_attachments(member_id,room_slug,filename,mime_type,byte_size,status,upload_path,object_path,sha256,room_message_id)
   values($1,'club','webinar-photo.png','image/png',1234,'attached','quarantine/webinar-photo.png','clean/club/webinar-photo.png','deadbeef',$2)`,
  [aliceMem, adminDuringAtEnd],
);

// Broadcast is still OPEN -> both clearOne and clearDue return 0.
eq(await clearOne(clubNotice), 0, 'open club broadcast returns 0');
eq(await clearDue(), 0, 'sweep returns 0 while club broadcast is open');

// Close club broadcast at bEndedAt (25 min ago -> due immediately).
eq(
  (await one(`select public.chat_stage_broadcast_close($1,'The live video in Booker Stock Club has ended.',$2) ok`, [clubNotice, bEndedAt])).ok,
  true,
  'club broadcast closed',
);
const headBefore = (await one(`select coalesce(seq,0)::bigint seq from longboard_chat_room_event_heads where room_slug='club'`)).seq;

// 6. Simulate a failed/unfinished clear (rolled-back transaction), then verify next sweep picks it up!
await db.exec('begin');
const rolledBackDeleted = await clearOne(clubNotice);
eq(rolledBackDeleted, 8, 'rolled-back attempt found 8 messages');
await db.exec('rollback');
eq((await one('select chat_cleared_at from chat_stage_broadcasts where notice_id=$1', [clubNotice])).chat_cleared_at, null, 'chat_cleared_at still null after failed/rolled-back clear');
eq((await one('select count(*)::int n from longboard_chat_messages where id=$1', [commentMid])).n, 1, 'message still present after rolled-back clear');

// Next sweep picks it up and clears all 8 expected messages!
const expectedDeleted = [
  commentAtLower,
  commentMid,
  adminDuringAtEnd,
  replyToOlderMsg,
  replyToSoftDeletedParent,
  lateMemberMsg,
  orphanMemberMsg,
  parentOfPinnedReply,
];
eq(await clearDue(), expectedDeleted.length, 'next sweep picks up previously failed clear and deletes exact count');
eq(
  (await one('select count(*)::int n from longboard_chat_messages where id = any($1::uuid[])', [expectedDeleted])).n,
  0,
  'all 8 expected comments permanently deleted',
);

// Everything that must be kept is STILL intact.
for (const [label, id] of [
  ['live notice', clubNotice],
  ['bot stock-of-the-day pick', pickMsgId],
  ['pre-broadcast admin message', preAdminMsg],
  ['message before lower-bound guard (created_at - 2m)', beforeLowerGuardMsg],
  ['admin recap 1s after ended_at', adminRecapAfterEnd],
  ['pinned top-level comment', pinnedComment],
  ['pinned reply under deleted parent', pinnedReply],
  ['other room message in same window', otherRoomMsg],
]) {
  eq(
    (await one('select count(*)::int n from longboard_chat_messages where id=$1 and deleted_at is null', [id])).n,
    1,
    `kept: ${label}`,
  );
}

// Pinned reply stayed intact AND its reply_to_id became null via ON DELETE SET NULL!
const pinnedReplyAfter = await one('select id, reply_to_id, body from longboard_chat_messages where id=$1', [pinnedReply]);
eq(pinnedReplyAfter.reply_to_id, null, 'pinned reply under deleted parent has reply_to_id set to null');

// Soft-deleted pre-broadcast parent marked removed=true, revision+1.
const parentAfter = await one('select deleted_at, removed, revision from longboard_chat_messages where id=$1', [preDeletedParent]);
ok(parentAfter.deleted_at !== null, 'soft-deleted ancestor still exists');
eq(parentAfter.removed, true, 'soft-deleted ancestor marked removed=true');
eq(parentAfter.revision, softDel.message.revision + 1, 'soft-deleted ancestor revision bumped');

// Cascaded cleanup checks: reactions, mentions, attachments, storage deletion queue.
eq((await one('select count(*)::int n from chat_message_reaction_choices where room_message_id=$1', [commentMid])).n, 0, 'reactions cascaded');
eq((await one('select count(*)::int n from chat_room_mentions where message_id=$1', [commentMid])).n, 0, 'mentions cascaded');
eq((await one('select count(*)::int n from chat_attachments where room_message_id=$1', [adminDuringAtEnd])).n, 0, 'attachments cascaded');
eq((await one(`select count(*)::int n from chat_attachment_deletions where path='clean/club/webinar-photo.png'`)).n, 1, 'attachment queued for storage deletion');

// Event stream: head advanced and tombstones recorded with accurate reply_to_id.
const headAfter = (await one(`select seq::bigint seq from longboard_chat_room_event_heads where room_slug='club'`)).seq;
ok(BigInt(headAfter) > BigInt(headBefore), 'club event stream head advanced');
const tombstones = await all(
  `select message_id, reply_to_id from longboard_chat_room_event_tombstones
   where room_slug='club' and message_id = any($1::uuid[])`,
  [expectedDeleted],
);
eq(tombstones.length, expectedDeleted.length, 'tombstone written for every deleted message');
eq(tombstones.find((t) => t.message_id === adminDuringAtEnd)?.reply_to_id, commentMid, 'child-before-parent deletion preserved reply_to_id on tombstone');
eq(tombstones.find((t) => t.message_id === replyToOlderMsg)?.reply_to_id, preAdminMsg, 'reply to older message tombstone carries parent reply_to_id');

// Audit log: chat_message_actions has 'webinar_clear' with null actor_id for every deleted row.
const actions = await all(
  `select message_id, room_slug, actor_id, action from chat_message_actions
   where action='webinar_clear' and message_id = any($1::uuid[])`,
  [expectedDeleted],
);
eq(actions.length, expectedDeleted.length, 'one webinar_clear audit row per deleted message');
for (const a of actions) {
  eq(a.room_slug, 'club', 'audit row room_slug is club');
  eq(a.actor_id, null, 'audit row actor_id is null');
  eq(a.action, 'webinar_clear', 'audit row action is webinar_clear');
}

// Idempotency: second call returns 0 even if pinnedComment is unpinned afterward.
await db.query('delete from chat_room_message_pins where message_id=$1', [pinnedComment]);
eq(await clearOne(clubNotice), 0, 'second per-broadcast call returns 0 (idempotent)');
eq(await clearDue(), 0, 'second sweep returns 0 (idempotent)');
eq((await one('select count(*)::int n from longboard_chat_messages where id=$1', [pinnedComment])).n, 1, 'second call deletes nothing');

// 8. Reopen after already cleared (late-look reconnect case): trigger resets chat_cleared_at.
eq(
  (await one(`select public.chat_stage_broadcast_reopen($1,'Booker Stock Club is live now.') ok`, [clubNotice])).ok,
  true,
  'already-cleared broadcast reopened',
);
eq((await one('select chat_cleared_at from chat_stage_broadcasts where notice_id=$1', [clubNotice])).chat_cleared_at, null, 'reopen trigger reset chat_cleared_at to null');
const resumedComment = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'Comment after late-look reopen',
  createdAt: minsAgo(2015),
});
// Pin pinnedComment back so it is unaffected; close broadcast at 2012 min ago (> 10 min, window = 80m <= 8h).
await db.query(`insert into chat_room_message_pins(message_id,room_slug,pinned_by) values($1,'club',$2)`, [pinnedComment, alice]);
eq(
  (await one(`select public.chat_stage_broadcast_close($1,'The live video in Booker Stock Club has ended.',$2) ok`, [clubNotice, minsAgo(2012)])).ok,
  true,
  'reopened broadcast closed again',
);
// Note: adminRecapAfterEnd (at bEndedAt + 1s = 2025m ago) is now inside [bLower, 2012m ago] (known and accepted behavior).
eq(await clearDue(), 2, 'resumed webinar comments (including admin post during gap) cleared on next due sweep');
eq((await one('select count(*)::int n from longboard_chat_messages where id=$1', [resumedComment])).n, 0, 'resumed comment deleted');

// 5. Window longer than 8 hours deletes nothing, stamps chat_cleared_at, and returns 0.
const longNotice = randomUUID();
eq(
  (await one(`select public.chat_stage_broadcast_open($1,'club','Long live',$2,'Long ended') r`, [longNotice, minsAgo(1000)])).r.posted,
  true,
  'long-window broadcast opened',
);
await db.query(
  'update chat_stage_broadcasts set created_at=$1, started_at=$1, last_live_at=now() where notice_id=$2',
  [minsAgo(1000), longNotice],
);
const longWindowMsg = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'Message inside >8h window (must be kept by safety guard)',
  createdAt: minsAgo(700),
});
// End at 400 min ago -> window is 600 minutes (10 hours > 8 hours) and ended > 10 min ago.
eq(
  (await one(`select public.chat_stage_broadcast_close($1,'Long ended',$2) ok`, [longNotice, minsAgo(400)])).ok,
  true,
  'long-window broadcast closed',
);
eq(await clearDue(), 0, 'window > 8 hours deletes nothing and returns 0');
eq((await one('select count(*)::int n from longboard_chat_messages where id=$1', [longWindowMsg])).n, 1, 'message inside >8h window preserved');
ok((await one('select chat_cleared_at from chat_stage_broadcasts where notice_id=$1', [longNotice])).chat_cleared_at !== null, 'long-window broadcast stamped chat_cleared_at so it does not retry');

// 7. Stale close through chat_stage_broadcast_open then sweep (plus: sweep does nothing while open!).
const staleNotice = randomUUID();
eq(
  (await one(`select public.chat_stage_broadcast_open($1,'club','Stale live',$2,'Stale ended') r`, [staleNotice, minsAgo(180)])).r.posted,
  true,
  'stale broadcast opened',
);
await db.query(
  'update chat_stage_broadcasts set created_at=$1, started_at=$1, last_live_at=$2 where notice_id=$3',
  [minsAgo(180), minsAgo(120), staleNotice],
);
// Need last_live_at fresh only while inserting bob's comment, then move last_live_at back to 120m ago.
await db.query('update chat_stage_broadcasts set last_live_at=now() where notice_id=$1', [staleNotice]);
const staleComment = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'Comment from stale broadcast',
  createdAt: minsAgo(150),
});
await db.query('update chat_stage_broadcasts set last_live_at=$1 where notice_id=$2', [minsAgo(120), staleNotice]);

// A new broadcast opens via chat_stage_broadcast_open -> stale-closes staleNotice (ended_at = 120 min ago) and opens nextNotice!
const nextNotice = randomUUID();
const openRes = (await one(
  `select public.chat_stage_broadcast_open($1,'club','Next live',$2,'Stale ended') r`,
  [nextNotice, minsAgo(30)],
)).r;
eq(openRes, { posted: true, closed: 1 }, 'chat_stage_broadcast_open stale-closed previous broadcast');
await db.query(
  'update chat_stage_broadcasts set created_at=$1, started_at=$1, last_live_at=now() where notice_id=$2',
  [minsAgo(30), nextNotice],
);
const nextComment = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'Comment during newer live broadcast',
  createdAt: minsAgo(20),
});

// While nextNotice is OPEN, sweep MUST do nothing!
eq(await clearDue(), 0, 'sweep does nothing while a club broadcast is open');
eq((await one('select count(*)::int n from longboard_chat_messages where id=$1', [staleComment])).n, 1, 'stale comment untouched while newer broadcast is open');
eq((await one('select count(*)::int n from longboard_chat_messages where id=$1', [nextComment])).n, 1, 'newer live comment untouched');

// Close nextNotice 2 minutes ago (inside 10-min reconnect window).
// Sweep clears staleNotice ONLY (capped before nextNotice's window!), leaving nextComment untouched!
eq(
  (await one(`select public.chat_stage_broadcast_close($1,'Next ended',$2) ok`, [nextNotice, minsAgo(2)])).ok,
  true,
  'nextNotice closed 2 min ago',
);
eq(await clearDue(), 1, 'sweep clears stale-closed broadcast without touching newer broadcast inside 10-min window');
eq((await one('select count(*)::int n from longboard_chat_messages where id=$1', [staleComment])).n, 0, 'stale broadcast comment deleted');
eq((await one('select count(*)::int n from longboard_chat_messages where id=$1', [nextComment])).n, 1, 'newer broadcast comment kept inside its 10-min reconnect window');

// Age nextNotice past 10 minutes -> sweep clears nextComment too!
await db.query('update chat_stage_broadcasts set ended_at=$1 where notice_id=$2', [minsAgo(11), nextNotice]);
eq(await clearDue(), 1, 'sweep clears newer broadcast once > 10 minutes past its ended_at');
eq((await one('select count(*)::int n from longboard_chat_messages where id=$1', [nextComment])).n, 0, 'newer broadcast comment deleted after 10 min');

// 9. Idempotent second apply, rollback preserving audit rows, pre-migration ended rows never cleared, MD5 drift guard.
const snapshot = async () => ({
  actionCheck: (await one(
    `select md5(pg_get_constraintdef(oid)) h from pg_constraint
     where conrelid='public.chat_message_actions'::regclass and conname='chat_message_actions_action_check'`,
  )).h,
  actionValidated: (await one(
    `select convalidated v from pg_constraint
     where conrelid='public.chat_message_actions'::regclass and conname='chat_message_actions_action_check'`,
  )).v,
  fnOne: (await one(`select to_regprocedure('public.clear_chat_club_webinar_chat(uuid)')::text f`)).f,
  fnDue: (await one(`select to_regprocedure('public.clear_due_chat_club_webinar_chats()')::text f`)).f,
  col: (await one(
    `select column_name from information_schema.columns
     where table_schema='public' and table_name='chat_stage_broadcasts' and column_name='chat_cleared_at'`,
  ))?.column_name ?? null,
});

const afterUp = await snapshot();
eq(afterUp.actionValidated, true, 'chat_message_actions_action_check is validated');
await db.exec(`${up}\n-- second idempotent run`);
eq(await snapshot(), afterUp, 'running migration a second time is a clean no-op');

const webinarClearRowsBeforeDown = (await one(`select count(*)::int n from chat_message_actions where action='webinar_clear'`)).n;
ok(webinarClearRowsBeforeDown > 0, 'we have webinar_clear audit rows before rollback');
const totalActionsBeforeDown = (await one(`select count(*)::int n from chat_message_actions`)).n;

await db.exec(`${down}\n-- rollback`);
const afterDown = await snapshot();
eq(afterDown.fnOne, null, 'rollback drops clear_chat_club_webinar_chat');
eq(afterDown.fnDue, null, 'rollback drops clear_due_chat_club_webinar_chats');
eq(afterDown.col, null, 'rollback drops chat_cleared_at column');
eq(afterDown.actionValidated, true, 'rollback validates restored constraint');
eq((await one(`select count(*)::int n from chat_message_actions`)).n, totalActionsBeforeDown, 'rollback preserves all chat_message_actions audit rows (zero deleted)');
eq((await one(`select count(*)::int n from chat_message_actions where action='webinar_clear'`)).n, 0, 'no webinar_clear rows remain after rollback');
await rejects(
  db.query(`insert into chat_message_actions(message_id,room_slug,actor_id,action) values($1,'club',null,'webinar_clear')`, [randomUUID()]),
  /chat_message_actions_action_check/,
  'rollback restores original action check constraint',
);

// Seed a pre-migration already-ended club broadcast + human message while rolled back, then re-apply migration!
const legacyNotice = randomUUID();
eq(
  (await one(`select public.chat_stage_broadcast_open($1,'club','Legacy live',$2,'Legacy ended') r`, [legacyNotice, minsAgo(95)])).r.posted,
  true,
  'legacy pre-migration club broadcast opened',
);
await db.query('update chat_stage_broadcasts set created_at=$1, started_at=$1, last_live_at=now() where notice_id=$2', [minsAgo(95), legacyNotice]);
const legacyComment = await insertClubMsg({
  memberId: bobMem,
  authorLabel: 'Bob',
  body: 'Historical pre-migration webinar comment (must NEVER be cleared)',
  createdAt: minsAgo(80),
});
eq(
  (await one(`select public.chat_stage_broadcast_close($1,'Legacy ended',$2) ok`, [legacyNotice, minsAgo(60)])).ok,
  true,
  'legacy pre-migration club broadcast closed',
);

// Drift guard stops on drifted chat_message_actions_action_check.
await db.exec(`alter table public.chat_message_actions drop constraint chat_message_actions_action_check, add constraint chat_message_actions_action_check check (action in ('edit','delete','admin_delete','other'));`);
await rejects(
  db.exec(`begin;${up}\n-- drift action check\n;commit;`),
  /20261228120000_chat_club_webinar_clear: chat_message_actions_action_check is not the expected definition/,
  'MD5 drift guard stops on chat_message_actions_action_check drift',
);
await db.exec('rollback').catch(() => {});
await db.exec(`${down}\n-- restore before reapply`);

// Re-apply migration: stamps chat_cleared_at on ALL pre-existing ended broadcasts (club AND main)!
await db.exec(`${up}\n-- reapply`);
eq(await snapshot(), afterUp, 're-apply restores exact post-migration schema');
ok((await one('select chat_cleared_at from chat_stage_broadcasts where notice_id=$1', [legacyNotice])).chat_cleared_at !== null, 'migration stamps chat_cleared_at on pre-existing ended club broadcast');
ok((await one('select chat_cleared_at from chat_stage_broadcasts where notice_id=$1', [mainNotice])).chat_cleared_at !== null, 'migration stamps chat_cleared_at on pre-existing ended non-club broadcast too');
eq(await clearDue(), 0, 'sweep never clears rows that ended before the migration');
eq(await clearOne(legacyNotice), 0, 'per-broadcast function never clears rows that ended before the migration');
eq((await one('select count(*)::int n from longboard_chat_messages where id=$1', [legacyComment])).n, 1, 'pre-migration webinar comment untouched');

await db.close();
console.log(`PASS chat-club-webinar-clear-database (${checks} checks)`);
process.exit(0);
