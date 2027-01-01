// #567 The Options Guy Alerts database check (20261203120000_chat_options_alerts.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. migration rolls back (every replaced function, check constraint and policy restored) and
//     re-applies cleanly; MD5 guard stops before changing anything if any target drifted;
//  2. access rule (reusing public.chat_account_has_rockwell): LB Boardroom, SS mastermind,
//     Rockwell-only entitlement, and admin -> yes; LB non-boardroom, SS monthly/annual,
//     club-only, IC-only, public-only, revoked Rockwell -> no; chat_account_rooms agrees with
//     chat_account_has_room across every account and all 25 rooms;
//  3. ingest_chat_options_alert: inserts once (author 'The Options Guy', bot_slug 'options',
//     created_at = p_posted_at, up to 10,000 chars), ignores identical duplicate, raises
//     options_source_conflict on differing body/posted_at, rolls back source reservation when
//     paused, service_role only (anon/authenticated denied);
//  4. 10-minute notification rule: an old post (> 10 minutes before now(), backfill/outage) rings
//     nobody (0 chat_room_mentions rows); a fresh post (within 10 minutes) writes bell entries
//     ONLY for eligible members (LB Boardroom, SS mastermind, Rockwell-only, admin) and nobody
//     else; "Mentions only" and "Muted" quiet options-alerts in chat_activity_counts/inbox;
//     zero phone push jobs queued (matching all announcement rooms);
//  5. write & reply guards: members cannot post or reply (announcement_admin_only / options_read_only),
//     members CAN react, admins CAN post & edit/delete their own post, even admins cannot reply,
//     cross-room replies targeting options-alerts are refused, forged bot inserts/updates refused,
//     no search/embeddings/stage-broadcast copies;
//  6. rollback with live rows cleans up cleanly and re-applies cleanly.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-options-alerts-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }
// The Mgmt chat room (20270124120000) redefines the room functions and room-slug checks later; it comes off first.
// Restore the personal AI room reader before checking the earlier room migrations.
await db.exec(await readFile(`${root}supabase/rollbacks/20270304120000_chat_short_seller_postcards.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270303120000_chat_club_postcards.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270226120000_chat_inner_circle_room.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270218120000_chat_sol_alerts.down.sql`, 'utf8'));
// Restore the earlier definitions checked by this historical test.
await db.exec(await readFile(`${root}supabase/rollbacks/20270217120000_chat_two_bots.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270214120000_chat_ai_replies.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270124120000_chat_mgmt_room.down.sql`, 'utf8'));
// Booker Bot DMs (20270104120000) redefines chat_activity_counts and chat_activity_inbox later; that migration comes off
// first so this one is the newest definition again. Its own test (chat-bot-dm-database.mjs) covers it.
await db.exec(await readFile(`${root}supabase/rollbacks/20270104120000_chat_bot_dms.down.sql`, 'utf8'));

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20261203120000_chat_options_alerts';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const PUSH_NAME = '20261206120000_chat_options_push';
const pushUp = await readFile(`${root}supabase/migrations/${PUSH_NAME}.sql`, 'utf8');
const pushDown = await readFile(`${root}supabase/rollbacks/${PUSH_NAME}.down.sql`, 'utf8');
const [alice, bob, mallory] = people.map((p) => p.id);
const memberOf = async (who) => (await one('select id from longboard_chat_members where user_id=$1', [who])).id;
const scout = (await one(`select m.user_id account from longboard_chat_members m where m.display_name='Scout Tester'`)).account;
const ROOM = 'options-alerts';
const ALL_ROOMS = ['main','social','shortscout','lb-announcements','ss-announcements','gainers','lb-recordings','ss-recordings','club-recordings','whats-new','developers','lb-review','runner-watch','club','webinars','public-webinar','rockwell','rockwell-announcements','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts','ai-insights','admins'];

const fns = [
  'chat_account_has_room','chat_account_room_recipient_eligible','chat_account_rooms',
  'longboard_chat_room_member_count','longboard_chat_room_member_names','longboard_chat_room_members',
  'longboard_chat_room_members_ordered','notify_chat_announcement','enforce_chat_announcement_writer',
  'change_chat_message','record_chat_room_mentions','chat_activity_counts','chat_activity_inbox',
  'chat_stage_broadcast_copy_post',
];
const cons = [
  ['longboard_chat_room_state', 'longboard_chat_room_slug_check'],
  ['chat_room_reads', 'chat_room_reads_room_slug_check'],
  ['chat_favorites', 'chat_favorites_room_slug_check'],
  ['chat_conversation_pins', 'chat_conversation_pins_room_slug_check'],
  ['chat_room_notification_levels', 'chat_room_notification_levels_room_slug_check'],
  ['chat_login_requests', 'chat_login_requests_return_room_check'],
  ['chat_attachments', 'chat_attachments_room_slug_check'],
  ['chat_room_mentions', 'chat_room_mentions_room_slug_check'],
  ['longboard_chat_messages', 'longboard_chat_messages_actor_check'],
];

const snapshot = async () => ({
  fns: Object.fromEntries(await Promise.all(fns.map(async (f) => [f, (await one(`select md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`, [f])).h]))),
  cons: Object.fromEntries(await Promise.all(cons.map(async ([t, c]) => [`${t}.${c}`, (await one(`select md5(pg_get_constraintdef(c.oid)) h from pg_constraint c join pg_class tbl on tbl.oid=c.conrelid join pg_namespace n on n.oid=tbl.relnamespace where n.nspname='public' and tbl.relname=$1 and c.conname=$2`, [t, c])).h]))),
  pol: (await one(`select md5(qual) h from pg_policies where schemaname='public' and tablename='longboard_chat_messages' and policyname='members read chat messages'`)).h,
  ingestFn: (await one(`select to_regproc('public.ingest_chat_options_alert')::text p`)).p,
  guardFn: (await one(`select to_regproc('public.enforce_chat_options_source')::text p`)).p,
  sourcesTbl: (await one(`select to_regclass('public.chat_options_sources')::text t`)).t,
  room: (await all(`select id,room_slug from longboard_chat_room_state where room_slug=$1`, [ROOM])),
});

// 1. Rollback, MD5 drift guard, and re-apply for both #569 and #567.
// Roll back the later club-pick push migration so this check tests #569 in its own chain position.
await db.exec(await readFile(`${root}supabase/rollbacks/20261227120000_chat_club_pick_push.down.sql`, 'utf8'));
const pushSnapshot = async () => ({
  queue: (await one(`select md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='queue_chat_push'`)).h,
  target: (await one(`select md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='chat_push_target'`)).h,
});
const afterPushUp = await pushSnapshot();
await db.exec(pushDown + '\n-- push first down');
const beforePushUp = await pushSnapshot();
eq(beforePushUp.queue, 'ee9819ab146ff87208263116dc2fd0d2', '#569 rollback restores exact post-#567 queue_chat_push');
eq(beforePushUp.target, 'df86de5d876528329009b5d7b3d8a979', '#569 rollback restores exact post-#567 chat_push_target');

await db.exec(`create or replace function public.queue_chat_push() returns trigger language plpgsql set search_path='' as $f$ begin return new; end $f$;`);
await rejects(db.exec(`begin;${pushUp}\n-- guard queue\n;commit;`), /20261206120000_chat_options_push: queue_chat_push is not the expected definition/, '#569 MD5 guard stops on queue_chat_push drift');
await db.exec('rollback').catch(() => {});
await db.exec(pushDown + '\n-- restore before target drift');
await db.exec(`create or replace function public.chat_push_target(kind text, source uuid, actor uuid) returns text language sql set search_path='' as $f$ select null::text $f$;`);
await rejects(db.exec(`begin;${pushUp}\n-- guard target\n;commit;`), /20261206120000_chat_options_push: chat_push_target is not the expected definition/, '#569 MD5 guard stops on chat_push_target drift');
await db.exec('rollback').catch(() => {});
await db.exec(pushDown + '\n-- restore before #567 check');
// Roll back #618 (Request Updates), #580 (SS Mastermind by hand), #572 (Rob Booker Bot) and #546's later stage-copy migration so this check tests 20261203120000 in its own chain position.
await db.exec(await readFile(`${root}supabase/rollbacks/20261230120000_chat_ic_webinar_open.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261222120000_chat_request_updates.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261216120000_chat_ic_gets_gainers_reader.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261210120000_chat_ss_mastermind_by_hand.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261208120000_chat_rob_booker_bot.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261205120000_chat_ic_chat_stage_copy.down.sql`, 'utf8'));

const afterUp = await snapshot();
eq(afterUp.room, [{ id: 25, room_slug: 'options-alerts' }], 'room_state id 25 seeded');
ok(afterUp.ingestFn, 'ingest_chat_options_alert exists');
ok(afterUp.guardFn, 'enforce_chat_options_source exists');
ok(afterUp.sourcesTbl, 'chat_options_sources exists');

await db.exec(down + '\n-- first down');
const afterDown = await snapshot();
eq(afterDown.room, [], 'rollback removes options-alerts room_state');
eq(afterDown.ingestFn, null, 'rollback drops ingest_chat_options_alert');
eq(afterDown.guardFn, null, 'rollback drops enforce_chat_options_source');
eq(afterDown.sourcesTbl, null, 'rollback drops chat_options_sources');

await db.exec(`create or replace function public.notify_chat_announcement() returns trigger language plpgsql set search_path='' as $f$ begin return new; end $f$;`);
await rejects(db.exec(`begin;${up}\n-- guard\n;commit;`), /20261203120000_chat_options_alerts: notify_chat_announcement is not the expected definition/, 'MD5 guard stops on drift');
await db.exec('rollback').catch(() => {});
eq((await snapshot()).room, [], 'nothing written when guard fails');

await db.exec(down + '\n-- restore');
await db.exec(up + '\n-- back');
eq(await snapshot(), afterUp, 're-apply reproduces exact post-migration schema');
await db.exec(pushUp + '\n-- push back');
eq(await pushSnapshot(), afterPushUp, '#569 re-apply reproduces exact post-migration push definitions');

// Helpers to create synthetic test accounts.
async function makeMemberAccount(email, name, entitlements) {
  const { id: pid } = await one(`insert into member_people(email,name) values($1,$2) returning id`, [email, name]);
  for (const key of entitlements) {
    await db.query(`insert into member_entitlements(person_id,entitlement_key,granted_by) values($1,$2,'admin')`, [pid, key]);
  }
  const { id: acct } = await one(`insert into chat_accounts default values returning id`);
  await db.query(`update member_people set chat_account_id=$1, linked_at=now() where id=$2`, [acct, pid]);
  const { m } = await one(`select public.longboard_chat_link_member($1,$2,null) m`, [acct, name]);
  return { pid, acct, mem: m.id };
}
async function makeShortScoutAccount(name, tier) {
  const { id: acct } = await one(`insert into chat_accounts default values returning id`);
  await db.query(`insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$1,$2)`, [acct, tier]);
  const { m } = await one(`select public.longboard_chat_link_member($1,$2,null) m`, [acct, name]);
  return { acct, mem: m.id };
}

const rockwellOnly = await makeMemberAccount('rw567@example.test', 'Rita Rockwell', ['rockwell']);
const revokedRw = await makeMemberAccount('revoked-rw567@example.test', 'Revoked RW', ['rockwell']);
await db.query(`update member_entitlements set revoked_at=now(), revoked_by='admin' where person_id=$1`, [revokedRw.pid]);
const icOnly = await makeMemberAccount('ic567@example.test', 'Iris IC', ['ic']);
const clubOnly = await makeMemberAccount('club567@example.test', 'Carl Club', ['gainers', 'club-room']);
const pubOnly = await makeMemberAccount('pub567@example.test', 'Pat Public', ['public-webinar']);
const ssMonthly = await makeShortScoutAccount('Mona Monthly', 'monthly');
const ssAnnual = await makeShortScoutAccount('Andy Annual', 'annual');

const hasRoom = async (a, r = ROOM) => (await one(`select public.chat_account_has_room($1,$2) ok`, [a, r])).ok;
const eligible = async (a, r = ROOM) => (await one(`select public.chat_account_room_recipient_eligible($1,$2) ok`, [a, r])).ok;

// 2. Access matrix (exact Rockwell rule).
for (const [label, acct] of [['admin', alice], ['LB boardroom', bob], ['SS mastermind', scout], ['Rockwell-only', rockwellOnly.acct]]) {
  eq(await hasRoom(acct), true, `${label} has options-alerts`);
  eq(await eligible(acct), true, `${label} is recipient eligible for options-alerts`);
}
for (const [label, acct] of [['LB non-boardroom', mallory], ['revoked Rockwell', revokedRw.acct], ['IC-only', icOnly.acct], ['club-only', clubOnly.acct], ['public-only', pubOnly.acct], ['SS monthly', ssMonthly.acct], ['SS annual', ssAnnual.acct]]) {
  eq(await hasRoom(acct), false, `${label} lacks options-alerts`);
  eq(await eligible(acct), false, `${label} is not recipient eligible for options-alerts`);
}

const { mismatched } = await one(`
  select count(*) filter (where by_room is distinct from by_list)::int mismatched
  from (
    select a.id,
      array(select r from unnest($1::text[]) r where public.chat_account_has_room(a.id, r)) by_room,
      public.chat_account_rooms(a.id, $1::text[]) by_list
    from public.chat_accounts a
  ) t`, [ALL_ROOMS]);
eq(mismatched, 0, 'chat_account_rooms agrees with chat_account_has_room for every account across all 25 rooms');

// 3. Ingest idempotency, conflict, length limits, pause rollback, and 10-minute bell rule.
const CHANNEL = '-1003249968485';
const ingest = async (sourceId, postedAt, body, channel = CHANNEL) =>
  (await one(`select public.ingest_chat_options_alert($1,$2,$3,$4) r`, [channel, sourceId, postedAt, body])).r;

const oldTime = new Date(Date.now() - 15 * 60_000).toISOString();
const oldBody = 'TRADE ALERT FOR NOVEMBER 27, 2026\n\nSell to close the second half of the DIA calls for a win.';
const oldFirst = await ingest(1001, oldTime, oldBody);
eq(oldFirst.duplicate, false, 'old post ingested once');
eq(await ingest(1001, oldTime, oldBody), { ...oldFirst, duplicate: true }, 'duplicate ignored and returns same messageId');
await rejects(ingest(1001, oldTime, 'Changed text'), /options_source_conflict/, 'conflicting body raises options_source_conflict');
await rejects(ingest(1002, oldTime, '   '), /invalid_options_alert/, 'blank body refused');
await rejects(ingest(1002, oldTime, 'x'.repeat(10001)), /invalid_options_alert/, 'over 10,000 chars refused');

const storedOld = await one(`select room_slug,author_label,bot_slug,body,created_at from longboard_chat_messages where id=$1`, [oldFirst.messageId]);
eq([storedOld.room_slug, storedOld.author_label, storedOld.bot_slug, storedOld.body], [ROOM, 'The Options Guy', 'options', oldBody], 'stored as ordinary bot message with line breaks');
eq(new Date(storedOld.created_at).toISOString(), oldTime, 'created_at preserved as Telegram posted_at');

// 4. 10-minute rule & #569 phone push: old post rings NOBODY and queues ZERO pushes.
const mutedRw = await makeMemberAccount('rw-muted@example.test', 'Muted Rockwell', ['rockwell']);
const mentionsRw = await makeMemberAccount('rw-mentions@example.test', 'Mentions Rockwell', ['rockwell']);
await db.query(`insert into chat_room_notification_levels(account_id,room_slug,level) values($1,$3,'muted'),($2,$3,'mentions')`, [mutedRw.acct, mentionsRw.acct, ROOM]);

const subOf = async (acct, tag, preview = 'message') =>
  (await one(`insert into chat_push_subscriptions(account_id,endpoint,p256dh,auth,preview_mode) values($1,$2,'k','a',$3) returning id`, [acct, `https://web.push.apple.com/${tag}`, preview])).id;
const aliceSub = await subOf(alice, 'alice');
const bobSub = await subOf(bob, 'bob');
const scoutSub = await subOf(scout, 'scout');
const rwSub = await subOf(rockwellOnly.acct, 'rw');
const mutedSub = await subOf(mutedRw.acct, 'rw-muted');
const mentionsSub = await subOf(mentionsRw.acct, 'rw-mentions');
const mallorySub = await subOf(mallory, 'mallory');
const icSub = await subOf(icOnly.acct, 'ic');
const clubSub = await subOf(clubOnly.acct, 'club');
const pubSub = await subOf(pubOnly.acct, 'pub');

const oldBells = await all(`select account_id from chat_room_mentions where message_id=$1`, [oldFirst.messageId]);
eq(oldBells, [], 'old post (> 10 minutes old) writes zero bell entries');
const oldPush = await ingest(10011, oldTime, 'Old alert after subscriptions exist');
eq(await all(`select account_id from chat_room_mentions where message_id=$1`, [oldPush.messageId]), [], 'old post after subscriptions writes zero bells');
eq((await one(`select count(*)::int n from chat_push_jobs j join chat_room_mentions m on m.id=j.source_id where j.kind='room' and m.message_id=$1`, [oldPush.messageId])).n, 0, 'old post queues zero phone pushes');

// Fresh post (2 minutes old) rings ONLY eligible members, and queues 1 push per eligible subscribed member on 'all'.
const freshTime = new Date(Date.now() - 2 * 60_000).toISOString();
const freshBody = 'Be careful out there today.\nMarkets now giving up gains from yesterday in futures.\n' + 'x'.repeat(8000);
const fresh = await ingest(1002, freshTime, freshBody);
eq(fresh.duplicate, false, 'fresh long post (8k+ chars) ingested');

const freshBells = (await all(`select account_id from chat_room_mentions where message_id=$1`, [fresh.messageId])).map((r) => r.account_id);
for (const [label, acct] of [['admin', alice], ['LB boardroom', bob], ['SS mastermind', scout], ['Rockwell-only', rockwellOnly.acct], ['muted Rockwell', mutedRw.acct], ['mentions-only Rockwell', mentionsRw.acct]]) {
  ok(freshBells.includes(acct), `fresh post writes bell entry for ${label}`);
}
for (const [label, acct] of [['LB non-boardroom', mallory], ['revoked Rockwell', revokedRw.acct], ['IC-only', icOnly.acct], ['club-only', clubOnly.acct], ['public-only', pubOnly.acct], ['SS monthly', ssMonthly.acct], ['SS annual', ssAnnual.acct]]) {
  eq(freshBells.includes(acct), false, `fresh post does NOT write bell entry for ${label}`);
}

const freshPushSubs = (await all(`select j.subscription_id from chat_push_jobs j join chat_room_mentions m on m.id=j.source_id where j.kind='room' and m.message_id=$1 order by j.subscription_id`, [fresh.messageId])).map((r) => r.subscription_id);
eq(freshPushSubs, [aliceSub, bobSub, scoutSub, rwSub].sort(), '#569: fresh post queues exactly one push per eligible subscribed member on default level');
for (const [label, sid] of [['muted Rockwell', mutedSub], ['mentions-only Rockwell', mentionsSub], ['LB non-boardroom', mallorySub], ['IC-only', icSub], ['club-only', clubSub], ['public-only', pubSub]]) {
  eq(freshPushSubs.includes(sid), false, `#569: no push queued for ${label}`);
}

// Target URL and delivery-time re-check for muted & mentions-only, plus prepare_chat_push_job payload.
const rwMention = (await one(`select id from chat_room_mentions where message_id=$1 and account_id=$2`, [fresh.messageId, rockwellOnly.acct])).id;
eq((await one(`select public.chat_push_target('room',$1,$2) t`, [rwMention, rockwellOnly.acct])).t, `/chat?room=options-alerts&thread=${fresh.messageId}`, '#569: push target opens options-alerts at the alert message');

const beforeQuiet = (await one(`select public.chat_activity_inbox($1,$2::text[]) r`, [rockwellOnly.acct, [ROOM]])).r;
eq(beforeQuiet.roomCounts[ROOM], 1, 'bell shows 1 unread alert by default');
await db.query(`insert into chat_room_notification_levels(account_id,room_slug,level) values($1,$2,'mentions')`, [rockwellOnly.acct, ROOM]);
const afterMentions = (await one(`select public.chat_activity_inbox($1,$2::text[]) r`, [rockwellOnly.acct, [ROOM]])).r;
eq(afterMentions.roomCounts[ROOM] ?? 0, 0, 'Mentions only quiets options-alerts in inbox');
const afterMentionsCounts = (await one(`select public.chat_activity_counts($1,$2::text[]) r`, [rockwellOnly.acct, [ROOM]])).r;
eq(afterMentionsCounts.roomCounts[ROOM] ?? 0, 0, 'Mentions only quiets options-alerts in counts');
eq((await one(`select public.chat_push_target('room',$1,$2) t`, [rwMention, rockwellOnly.acct])).t, null, '#569: delivery re-check drops queued options-alerts push when switched to Mentions only');

await db.query(`update chat_room_notification_levels set level='muted' where account_id=$1 and room_slug=$2`, [rockwellOnly.acct, ROOM]);
eq((await one(`select public.chat_push_target('room',$1,$2) t`, [rwMention, rockwellOnly.acct])).t, null, '#569: delivery re-check drops queued options-alerts push when muted');

await db.query(`delete from chat_room_notification_levels where account_id=$1 and room_slug=$2`, [rockwellOnly.acct, ROOM]);
const rwJob = (await one(`select id from chat_push_jobs where subscription_id=$1 and kind='room' and source_id=$2`, [rwSub, rwMention])).id;
const workerId = randomUUID();
await db.query(`update chat_push_jobs set lease_token=$1,lease_until=now()+interval '90 seconds' where id=$2`, [workerId, rwJob]);
const prepared = (await one(`select public.prepare_chat_push_job($1,$2) p`, [rwJob, workerId])).p;
eq(prepared.url, `/chat?room=options-alerts&thread=${fresh.messageId}`, '#569: prepared push carries message URL');
eq([prepared.kind, prepared.room, prepared.category, prepared.preview, prepared.sender], ['room', ROOM, 'mention', 'message', 'The Options Guy'], '#569: prepared push carries room, preview mode, and author');
ok(prepared.body.startsWith('Be careful out there today.\nMarkets now giving up gains'), '#569: prepared push carries start of alert text');

// Other announcement rooms still queue ZERO phone pushes.
const pushJobsBeforeOtherAnn = (await one(`select count(*)::int n from chat_push_jobs j join chat_room_mentions m on m.id=j.source_id where j.kind='room' and m.room_slug in ('lb-announcements','rockwell-announcements','ic-announcements','short-selling-news')`)).n;
eq(pushJobsBeforeOtherAnn, 0, 'no prior push jobs in other announcement rooms');
for (const otherAnn of ['lb-announcements', 'rockwell-announcements', 'ic-announcements', 'short-selling-news']) {
  await db.query(`update longboard_chat_messages set created_at=created_at-interval '10 minutes' where member_id is not null and created_at>now()-interval '2 minutes'`);
  await db.query(`select public.send_chat_room_message($1,$2,$3,null,'{}'::uuid[],$4)`, [alice, otherAnn, `Announcement in ${otherAnn}`, randomUUID()]);
}
const pushJobsAfterOtherAnn = (await one(`select count(*)::int n from chat_push_jobs j join chat_room_mentions m on m.id=j.source_id where j.kind='room' and m.room_slug in ('lb-announcements','rockwell-announcements','ic-announcements','short-selling-news')`)).n;
eq(pushJobsAfterOtherAnn, 0, '#569: other announcement rooms still queue zero phone pushes');

// Paused room rolls back source reservation so retry later succeeds.
await db.query(`update longboard_chat_room_state set is_open=false,paused_at=now(),paused_by=$1 where room_slug=$2`, [alice, ROOM]);
await rejects(ingest(1003, freshTime, 'While paused'), /paused/, 'ingest refused while room is paused');
eq((await one(`select count(*)::int n from chat_options_sources where source_message_id=1003`)).n, 0, 'paused ingest rolled back source ledger');
await db.query(`update longboard_chat_room_state set is_open=true,paused_at=null,paused_by=null where room_slug=$1`, [ROOM]);
eq((await ingest(1003, freshTime, 'While paused')).duplicate, false, 'retry after unpause succeeds');

// 5. Write, reply, reaction, forged-bot, search, embedding, and stage-copy guards.
const send = async (acct, room, body, replyTo = null) => {
  await db.query(`update longboard_chat_messages set created_at=created_at-interval '10 minutes' where member_id is not null and created_at>now()-interval '2 minutes'`);
  return (await one(`select public.send_chat_room_message($1,$2,$3,$4,'{}'::uuid[],$5) r`, [acct, room, body, replyTo, randomUUID()])).r;
};

await rejects(send(bob, ROOM, 'member post'), /announcement_admin_only/, 'LB member cannot post in options-alerts');
await rejects(send(rockwellOnly.acct, ROOM, 'rw member post'), /announcement_admin_only/, 'Rockwell member cannot post in options-alerts');
await rejects(send(bob, ROOM, 'member reply', fresh.messageId), /announcement_admin_only|options_read_only/, 'member cannot reply in options-alerts');

const adminPost = await send(alice, ROOM, 'Admin note: market closes early tomorrow.');
eq(adminPost.status, 'sent', 'admin can post in options-alerts');
const editedAdmin = await one(`select public.change_chat_message($1,$2,$3,'edit','Admin note updated','Admin note: market closes early tomorrow.',false,null) m`, [alice, adminPost.message.id, ROOM]);
eq(editedAdmin.m.body, 'Admin note updated', 'admin can edit own post in options-alerts');
await rejects(db.query(`select public.change_chat_message($1,$2,$3,'edit','hacked','Admin note updated',false,null)`, [bob, adminPost.message.id, ROOM]), /message_forbidden/, 'member cannot edit in options-alerts');
await rejects(send(alice, ROOM, 'admin reply', fresh.messageId), /options_read_only/, 'replies are off even for admins');
await rejects(db.query(`insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body,reply_to_id) values($1,$1,'social','Bob','cross reply',$2)`, [await memberOf(bob), fresh.messageId]), /options_read_only|reply_not_found/, 'cross-room reply targeting options-alerts refused');
await rejects(db.query(`insert into longboard_chat_messages(room_slug,author_label,body,bot_slug) values($1,'The Options Guy','forged','options')`, [ROOM]), /options_read_only/, 'forged bot post without source ledger refused');
await rejects(db.query(`update longboard_chat_messages set body='tampered' where id=$1`, [fresh.messageId]), /options_read_only/, 'updating ingested bot post refused');

// Member CAN react to ingested alert.
const bobMem = await memberOf(bob);
await db.query(`insert into longboard_chat_reactions(message_id,guest_id,active) values($1,$2,true)`, [fresh.messageId, bobMem]);
eq((await one(`select count(*)::int n from longboard_chat_reactions where message_id=$1 and guest_id=$2 and active`, [fresh.messageId, bobMem])).n, 1, 'member can react to options-alerts post');

// Search, embeddings, and stage-broadcast copies exclude options-alerts.
eq((await all(`select id from public.search_longboard_chat('TRADE ALERT',$1)`, [ROOM])).length, 0, 'options-alerts excluded from search');
eq((await one(`select count(*)::int n from longboard_chat_embeddings e join longboard_chat_messages m on m.id=e.message_id where m.room_slug=$1`, [ROOM])).n, 0, 'options-alerts excluded from embeddings');
const stageNoticeId = randomUUID();
await db.query(`select public.chat_stage_broadcast_open($1,'webinars','🔴 Webinars is live now.',now(),'Ended.')`, [stageNoticeId]);
const stageCopy = (await one(`select public.chat_stage_broadcast_copy_post($1,array['options-alerts']::text[],array[$2]::uuid[],'🔴 Webinars is live now.') r`, [stageNoticeId, randomUUID()])).r;
eq(stageCopy.rooms, [], 'stage broadcasts never copy into options-alerts');

// Service-role only permissions on ingest function & source ledger.
for (const role of ['anon', 'authenticated']) {
  await db.exec(`reset role; set role ${role}`);
  await rejects(db.query(`select public.ingest_chat_options_alert($1,9999,now(),'nope')`, [CHANNEL]), /permission denied/, `${role} denied ingest_chat_options_alert`);
  await rejects(db.query(`select * from public.chat_options_sources`), /permission denied/, `${role} denied chat_options_sources`);
}
await db.exec('reset role');

// 6. Rollback with live rows cleans up and re-applies cleanly.
await db.exec(pushDown + '\n-- live push rollback');
await db.exec(down + '\n-- live rollback');
eq((await one(`select count(*)::int n from longboard_chat_messages where room_slug=$1`, [ROOM])).n, 0, 'rollback cleans options-alerts messages');
await db.exec(up + '\n-- live reapply');
await db.exec(pushUp + '\n-- live push reapply');
eq((await all(`select id,room_slug from longboard_chat_room_state where room_slug=$1`, [ROOM])), [{ id: 25, room_slug: 'options-alerts' }], 're-apply succeeds after rollback with live rows');
eq(await pushSnapshot(), afterPushUp, '#569 live re-apply matches post-migration push definitions');

console.log(`chat-options-alerts-database: ${checks} checks passed`);
process.exit(0);
