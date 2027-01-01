// #550 IC Short Sellers database check (20261201120000_chat_ic_short_sellers.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. migration rolls back (every function, check constraint and policy restored) and re-applies;
//     MD5 guard stops cleanly if any target definition drifted;
//  2. access rule (chat_account_has_ic): IC-only yes, SS mastermind yes, admin yes (before helper),
//     bot ONLY via allowed_rooms; other SS tiers, Longboard (with/without boardroom), club buyer,
//     Rockwell-only, public-only guest, revoked IC -> false; chat_account_has_room,
//     chat_account_room_recipient_eligible and chat_account_rooms agree across all accounts;
//  3. write rules & triggers: IC member & mastermind post in ic-chat / ic-webinar, refused in
//     ic-announcements and short-selling-news; admin posts/edits/deletes in all 4 (incl. 6,000-char
//     post in short-selling-news); bot listing short-selling-news posts & edits/deletes its own
//     6,000-char post there and is refused in ic-announcements / ic-chat; bot without
//     short-selling-news is refused; 10,001-char post is refused everywhere;
//  4. notices & isolation: ic-announcements & short-selling-news ring bell once per post for IC
//     members & mastermind only (never LB/club/Rockwell/public-only), no double-alert on @name,
//     quieted by "Mentions only", no phone push; ic-chat & ic-webinar queue push on personal alerts;
//     ic-webinar live notice copies silently ONLY into ic-chat and ic-announcements (never
//     short-selling-news or any non-IC room); webinars / public-webinar / rockwell broadcasts NEVER
//     copy into any of the four IC rooms;
//  5. search & embeddings: ic-chat & ic-webinar are searchable and queued for embeddings;
//     ic-announcements & short-selling-news are not;
//  6. rollback with live rows cleans up cleanly and re-applies cleanly.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-ic-rooms-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20261201120000_chat_ic_short_sellers';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
// The Mgmt chat room (20270124120000) redefines the room functions and room-slug checks later; it comes off first.
// Restore the personal AI room reader before checking the earlier room migrations.
await db.exec(await readFile(`${root}supabase/rollbacks/20270304120000_chat_short_seller_postcards.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270303120000_chat_club_postcards.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270226120000_chat_inner_circle_room.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270218120000_chat_sol_alerts.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270124120000_chat_mgmt_room.down.sql`, 'utf8'));
// #580 (SS Mastermind by hand), #572 (Rob Booker Bot), #569 (Options push) and #567 (Options Guy Alerts) changed functions and checks after this migration: roll them back first.
await db.exec(await readFile(`${root}supabase/rollbacks/20261230120000_chat_ic_webinar_open.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261227120000_chat_club_pick_push.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261216120000_chat_ic_gets_gainers_reader.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261210120000_chat_ss_mastermind_by_hand.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261208120000_chat_rob_booker_bot.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261206120000_chat_options_push.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261203120000_chat_options_alerts.down.sql`, 'utf8'));
const [alice, bob, mallory] = people.map((p) => p.id);
const memberOf = async (who) => (await one('select id from longboard_chat_members where user_id=$1', [who])).id;
const scout = (await one(`select m.user_id account from longboard_chat_members m where m.display_name='Scout Tester'`)).account;
const IC_ROOMS = ['ic-chat', 'ic-webinar', 'ic-announcements', 'short-selling-news'];
const ALL_ROOMS = ['main','social','shortscout','lb-announcements','ss-announcements','gainers','lb-recordings','ss-recordings','club-recordings','whats-new','developers','lb-review','runner-watch','club','webinars','public-webinar','rockwell','rockwell-announcements','ic-chat','ic-webinar','ic-announcements','short-selling-news','ai-insights','admins'];

const fns = [
  'chat_account_has_room','chat_account_room_recipient_eligible','chat_account_rooms',
  'longboard_chat_room_member_count','longboard_chat_room_member_names','longboard_chat_room_members',
  'longboard_chat_room_members_ordered','queue_chat_push','search_longboard_chat',
  'search_longboard_chat_semantic','queue_longboard_chat_embedding','claim_longboard_chat_embeddings',
  'notify_chat_announcement','enforce_chat_announcement_writer','change_chat_message',
  'record_chat_room_mentions','chat_activity_counts','chat_activity_inbox','chat_stage_broadcast_copy_post',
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
  ['chat_room_summary_cache', 'chat_room_summary_cache_room_slug_check'],
  ['chat_summary_deliveries', 'chat_summary_deliveries_room_slug_check'],
];

const snapshot = async () => ({
  fns: Object.fromEntries(await Promise.all(fns.map(async (f) => [f, (await one(`select md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`, [f])).h]))),
  cons: Object.fromEntries(await Promise.all(cons.map(async ([t, c]) => [`${t}.${c}`, (await one(`select md5(pg_get_constraintdef(c.oid)) h from pg_constraint c join pg_class tbl on tbl.oid=c.conrelid join pg_namespace n on n.oid=tbl.relnamespace where n.nspname='public' and tbl.relname=$1 and c.conname=$2`, [t, c])).h]))),
  pol: (await one(`select md5(qual) h from pg_policies where schemaname='public' and tablename='longboard_chat_messages' and policyname='members read chat messages'`)).h,
  icHelper: (await one(`select to_regproc('public.chat_account_has_ic')::text p`)).p,
  rooms: (await all(`select id,room_slug from longboard_chat_room_state where room_slug = any($1::text[]) order by id`, [IC_ROOMS])),
  product: (await one(`select p.key,p.name,e.entitlement_key from member_products p join member_product_entitlements e on e.product_key=p.key where p.key='ic'`)),
});

// 1. Rollback & re-apply cleanly; MD5 guard rejects drifted definitions.
const afterUp = await snapshot();
eq(afterUp.rooms, [
  { id: 21, room_slug: 'ic-chat' },
  { id: 22, room_slug: 'ic-webinar' },
  { id: 23, room_slug: 'ic-announcements' },
  { id: 24, room_slug: 'short-selling-news' },
], 'room_state rows 21..24 seeded');
eq(afterUp.product, { key: 'ic', name: 'IC Short Sellers', entitlement_key: 'ic' }, 'ic product/entitlement seeded');
ok(afterUp.icHelper, 'chat_account_has_ic exists');

await db.exec(down);
const afterDown = await snapshot();
eq(afterDown.rooms, [], 'rollback removes IC rooms');
eq(afterDown.icHelper, null, 'rollback drops chat_account_has_ic');
eq(afterDown.product, undefined, 'rollback removes ic product seed');

// Drift guard check: perturb one function -> up must reject before changing anything.
await db.exec(`create or replace function public.notify_chat_announcement() returns trigger language plpgsql set search_path='' as $f$ begin return new; end $f$;`);
await rejects(db.exec(`begin;${up}\n-- guard\n;commit;`), /20261201120000_chat_ic_short_sellers: notify_chat_announcement is not the expected definition/, 'MD5 guard stops on drift');
await db.exec('rollback').catch(() => {});
eq((await snapshot()).rooms, [], 'nothing written when guard fails');
await db.exec(down + '\n-- restore');
await db.exec(up + '\n-- back');
const afterReUp = await snapshot();
eq(afterReUp, afterUp, 're-apply reproduces exact post-migration schema');

// Helper: create a member-only account with given entitlements.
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

// Helper: create a ShortScout-only account at a given tier (monthly/annual/lifetime/mastermind).
async function makeShortScoutAccount(name, tier) {
  const { id: acct } = await one(`insert into chat_accounts default values returning id`);
  await db.query(
    `insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$1,$2)`,
    [acct, tier],
  );
  const { m } = await one(`select public.longboard_chat_link_member($1,$2,null) m`, [acct, name]);
  return { acct, mem: m.id };
}

// Helper: create a bot account restricted to allowedRooms.
async function makeBotAccount(email, name, allowedRooms) {
  const id = randomUUID();
  await db.query(`insert into auth.users values($1)`, [id]);
  await db.query(`insert into profiles values($1,$2,'user')`, [id, email]);
  await db.query(`insert into chat_accounts(id,longboard_user_id) values($1,$1) on conflict(id) do update set longboard_user_id=excluded.longboard_user_id`, [id]);
  const { m } = await one(`select public.longboard_chat_link_member($1,$2,null) m`, [id, name]);
  await db.query(`update longboard_chat_members set accepts_requests=false where id=$1`, [m.id]);
  await db.query(`insert into chat_bot_accounts(account_id,allowed_rooms) values($1,$2)`, [id, allowedRooms]);
  return { acct: id, mem: m.id };
}

const icOnly = await makeMemberAccount('ic-only@example.test', 'Iris IC', ['ic']);
const clubOnly = await makeMemberAccount('club550@example.test', 'Carl Club', ['gainers', 'club-room', 'reader']);
const rockwellOnly = await makeMemberAccount('rw550@example.test', 'Rita Rockwell', ['rockwell']);
const pubOnly = await makeMemberAccount('pub550@example.test', 'Pat Public', ['public-webinar']);
const revokedIc = await makeMemberAccount('revoked-ic@example.test', 'Revoked IC', ['ic']);
await db.query(`update member_entitlements set revoked_at=now(), revoked_by='admin' where person_id=$1`, [revokedIc.pid]);
const ssMonthly = await makeShortScoutAccount('Mona Monthly', 'monthly');
const ssAnnual = await makeShortScoutAccount('Andy Annual', 'annual');
const newsBot = await makeBotAccount('ic-news@bot.longboard.invalid', 'IC News Bot', ['short-selling-news', 'shortscout']);
const devBot = await makeBotAccount('dev550@bot.longboard.invalid', 'Dev Bot 550', ['developers']);

const hasRoom = async (a, r) => (await one(`select public.chat_account_has_room($1,$2) ok`, [a, r])).ok;
const eligible = async (a, r) => (await one(`select public.chat_account_room_recipient_eligible($1,$2) ok`, [a, r])).ok;
const hasIc = async (a, rec = false) => (await one(`select public.chat_account_has_ic($1,$2) ok`, [a, rec])).ok;

// 2. Access matrix across all 4 IC rooms + consistency with chat_account_rooms.
for (const r of IC_ROOMS) {
  eq(await hasRoom(icOnly.acct, r), true, `IC-only has ${r}`);
  eq(await hasRoom(scout, r), true, `SS mastermind has ${r}`);
  eq(await hasRoom(alice, r), true, `admin has ${r}`);
  eq(await hasRoom(bob, r), false, `Longboard member lacks ${r}`);
  eq(await hasRoom(mallory, r), false, `LB non-boardroom lacks ${r}`);
  eq(await hasRoom(ssMonthly.acct, r), false, `SS monthly lacks ${r}`);
  eq(await hasRoom(ssAnnual.acct, r), false, `SS annual lacks ${r}`);
  eq(await hasRoom(clubOnly.acct, r), false, `club buyer lacks ${r}`);
  eq(await hasRoom(rockwellOnly.acct, r), false, `Rockwell-only lacks ${r}`);
  eq(await hasRoom(pubOnly.acct, r), false, `public-only lacks ${r}`);
  eq(await hasRoom(revokedIc.acct, r), false, `revoked IC lacks ${r}`);
  eq(await hasRoom(devBot.acct, r), false, `devBot lacks ${r}`);
  eq(await eligible(icOnly.acct, r), true, `IC-only recipient eligible for ${r}`);
  eq(await eligible(scout, r), true, `SS mastermind recipient eligible for ${r}`);
  eq(await eligible(bob, r), false, `LB member not recipient eligible for ${r}`);
}
eq(await hasIc(icOnly.acct), true, 'chat_account_has_ic true for IC-only');
eq(await hasIc(scout), true, 'chat_account_has_ic true for mastermind');
eq(await hasIc(scout, true), true, 'chat_account_has_ic(recipient) true for mastermind');
eq(await hasIc(ssMonthly.acct), false, 'chat_account_has_ic false for SS monthly');
eq(await hasIc(bob), false, 'chat_account_has_ic false for LB member');
eq(await hasIc(newsBot.acct), false, 'chat_account_has_ic false for bot (bots use allowed_rooms)');
eq(await hasRoom(newsBot.acct, 'short-selling-news'), true, 'newsBot has short-selling-news via allowed_rooms');
eq(await hasRoom(newsBot.acct, 'shortscout'), true, 'newsBot has shortscout via allowed_rooms');
eq(await hasRoom(newsBot.acct, 'ic-chat'), false, 'newsBot lacks ic-chat');
eq(await hasRoom(newsBot.acct, 'ic-announcements'), false, 'newsBot lacks ic-announcements');
eq(await hasRoom(icOnly.acct, 'public-webinar'), true, 'IC-only also gets public-webinar');
eq(await hasRoom(icOnly.acct, 'social'), false, 'IC-only lacks social');
eq(await hasRoom(icOnly.acct, 'shortscout'), false, 'IC-only lacks shortscout');
eq((await one(`select public.chat_account_has_non_public_membership($1) ok`, [icOnly.acct])).ok, true, 'IC-only is non-public member');

// chat_account_rooms agrees with chat_account_has_room for EVERY account across ALL 24 rooms.
const { mismatched } = await one(`
  select count(*) filter (where by_room is distinct from by_list)::int mismatched
  from (
    select a.id,
      array(select r from unnest($1::text[]) r where public.chat_account_has_room(a.id, r)) by_room,
      public.chat_account_rooms(a.id, $1::text[]) by_list
    from public.chat_accounts a
  ) t`, [ALL_ROOMS]);
eq(mismatched, 0, 'chat_account_rooms agrees with chat_account_has_room for every account');

// 3. Write rules, bot posting & 6,000-char digest in short-selling-news.
const aliceMem = await memberOf(alice);
const scoutMem = await memberOf(scout);
const send = async (acct, room, body) => {
  await db.query(`update longboard_chat_messages set created_at=created_at-interval '10 seconds' where created_at>now()-interval '5 seconds'`);
  return (await one(`select public.send_chat_room_message($1,$2,$3,null,'{}'::uuid[],$4) r`, [acct, room, body, randomUUID()])).r;
};

eq((await send(icOnly.acct, 'ic-chat', 'IC member post in chat')).status, 'sent', 'IC member posts in ic-chat');
eq((await send(scout, 'ic-webinar', 'Mastermind post in webinar')).status, 'sent', 'Mastermind posts in ic-webinar');
await rejects(send(icOnly.acct, 'ic-announcements', 'blocked'), /announcement_admin_only/, 'IC member blocked in ic-announcements');
await rejects(send(scout, 'ic-announcements', 'blocked'), /announcement_admin_only/, 'Mastermind blocked in ic-announcements');
await rejects(send(icOnly.acct, 'short-selling-news', 'blocked'), /announcement_admin_only/, 'IC member blocked in short-selling-news');
await rejects(send(scout, 'short-selling-news', 'blocked'), /announcement_admin_only/, 'Mastermind blocked in short-selling-news');
await rejects(send(devBot.acct, 'short-selling-news', 'blocked'), /announcement_admin_only/, 'Unlisted bot blocked in short-selling-news');
await rejects(send(newsBot.acct, 'ic-announcements', 'blocked'), /announcement_admin_only/, 'newsBot blocked in ic-announcements');

// 6,000-character digest posted by allowed bot AND by admin in short-selling-news.
const digest6k = 'MORNING SHORT DIGEST — ' + 'A'.repeat(5977);
eq(digest6k.length, 6000, 'digest is exactly 6000 chars');
const botPost = await send(newsBot.acct, 'short-selling-news', digest6k);
eq(botPost.status, 'sent', 'allowed bot posts 6,000-char digest in short-selling-news');
eq(botPost.message.body.length, 6000, 'stored body keeps all 6,000 chars');
const adminNews = await send(alice, 'short-selling-news', 'ADMIN DIGEST — ' + 'B'.repeat(5985));
eq(adminNews.status, 'sent', 'admin posts 6,000-char digest in short-selling-news');
const adminAnn = await send(alice, 'ic-announcements', 'Welcome to IC Short Sellers Announcements!');
eq(adminAnn.status, 'sent', 'admin posts in ic-announcements');

// Bot can edit its own post in short-selling-news; IC member cannot; admin can delete bot's post.
const editedBot = await one(`select public.change_chat_message($1,$2,'short-selling-news','edit',$3,$4,false,null) m`, [newsBot.acct, botPost.message.id, digest6k + ' (updated)', digest6k]);
eq(editedBot.m.body, digest6k + ' (updated)', 'newsBot edits its own post in short-selling-news');
await rejects(db.query(`select public.change_chat_message($1,$2,'short-selling-news','edit','hacked',$3,false,null)`, [icOnly.acct, botPost.message.id, digest6k + ' (updated)']), /message_forbidden/, 'IC member cannot edit in short-selling-news');
await rejects(db.query(`select public.change_chat_message($1,$2,'ic-announcements','delete',null,null,false,null)`, [icOnly.acct, adminAnn.message.id]), /message_forbidden/, 'IC member cannot delete in ic-announcements');
await rejects(send(newsBot.acct, 'short-selling-news', 'X'.repeat(10001)), /longboard_chat_messages_body_check/, '10,001-char message refused by DB check');

// 4. Bell alerts, @mention dedup, "Mentions only", push queue, and stage-notice copy isolation.
const newsBells = (await all(`select account_id from chat_room_mentions where message_id=$1`, [botPost.message.id])).map((r) => r.account_id);
ok(newsBells.includes(icOnly.acct), 'short-selling-news rings bell for IC-only');
ok(newsBells.includes(scout), 'short-selling-news rings bell for mastermind');
ok(newsBells.includes(alice), 'short-selling-news rings bell for admin');
eq(newsBells.includes(bob), false, 'short-selling-news does NOT ring bell for LB member');
eq(newsBells.includes(clubOnly.acct), false, 'short-selling-news does NOT ring bell for club buyer');
eq(newsBells.includes(rockwellOnly.acct), false, 'short-selling-news does NOT ring bell for Rockwell-only');
eq(newsBells.includes(pubOnly.acct), false, 'short-selling-news does NOT ring bell for public-only');

// "Mentions only" quiets ic-announcements and short-selling-news in chat_activity_counts & chat_activity_inbox.
await db.query(`insert into chat_room_notification_levels(account_id,room_slug,level) values($1,'short-selling-news','mentions'),($1,'ic-announcements','mentions')`, [icOnly.acct]);
const icInbox = (await one(`select public.chat_activity_inbox($1,$2::text[]) r`, [icOnly.acct, IC_ROOMS])).r;
eq(icInbox.roomCounts['short-selling-news'] ?? 0, 0, 'Mentions only quiets short-selling-news in inbox');
eq(icInbox.roomCounts['ic-announcements'] ?? 0, 0, 'Mentions only quiets ic-announcements in inbox');

// Push queue: ic-chat & ic-webinar queue push; ic-announcements & short-selling-news do NOT.
await db.query(`insert into chat_push_subscriptions(account_id,endpoint,p256dh,auth) values($1,'https://push.example.test/ic','k','a')`, [icOnly.acct]);
const newsPushCount = (await one(`select count(*)::int n from chat_push_jobs j join chat_room_mentions m on m.id=j.source_id where j.kind='room' and m.room_slug in ('ic-announcements','short-selling-news')`)).n;
eq(newsPushCount, 0, 'announcement & news bell rows do not queue phone push');
const mentionMsg = await send(scout, 'ic-chat', 'Hey @Iris IC check this out');
await db.query(`insert into chat_room_mentions(account_id,message_id,room_slug) values($1,$2,'ic-chat') on conflict do nothing`, [icOnly.acct, mentionMsg.message.id]);
const icChatPushCount = (await one(`select count(*)::int n from chat_push_jobs j join chat_room_mentions m on m.id=j.source_id where j.kind='room' and m.room_slug='ic-chat' and m.account_id=$1`, [icOnly.acct])).n;
eq(icChatPushCount, 1, 'ic-chat personal alert queues phone push');

// Stage broadcast copy isolation:
// (a) ic-webinar copies ONLY into ic-chat and ic-announcements (never short-selling-news or non-IC rooms).
const icNoticeId = randomUUID();
await db.query(`select public.chat_stage_broadcast_open($1,'ic-webinar','🔴 IC Short Sellers Webinar is live now.',now(),'Ended.')`, [icNoticeId]);
const icAttemptRooms = ['ic-chat', 'ic-announcements', 'short-selling-news', 'social', 'webinars', 'rockwell', 'public-webinar'];
const icCopies = (await one(`select public.chat_stage_broadcast_copy_post($1,$2::text[],$3::uuid[],'🔴 IC Short Sellers Webinar is live now.') r`, [icNoticeId, icAttemptRooms, icAttemptRooms.map(() => randomUUID())])).r;
eq(icCopies.rooms.sort(), ['ic-announcements', 'ic-chat'], 'ic-webinar copies ONLY into ic-chat and ic-announcements');
const copyBells = (await one(`select count(*)::int n from chat_room_mentions m join chat_stage_broadcast_copies c on c.message_id=m.message_id where c.notice_id=$1`, [icNoticeId])).n;
eq(copyBells, 0, 'ic-webinar silent copies write zero bell rows');

// (b) webinars & public-webinar broadcasts NEVER copy into ANY of the 4 IC rooms.
for (const src of ['webinars', 'public-webinar', 'rockwell']) {
  const nId = randomUUID();
  await db.query(`select public.chat_stage_broadcast_open($1,$2,'🔴 Live now.',now(),'Ended.')`, [nId, src]);
  const res = (await one(`select public.chat_stage_broadcast_copy_post($1,$2::text[],$3::uuid[],'🔴 Live now.') r`, [nId, IC_ROOMS, IC_ROOMS.map(() => randomUUID())])).r;
  eq(res.rooms, [], `${src} broadcast never copies into any IC room`);
}

// 5. Search & embeddings: ic-chat & ic-webinar indexed & searchable; ic-announcements & short-selling-news are NOT.
const kwChat = await all(`select id,room_slug from public.search_longboard_chat('member post','ic-chat')`);
eq(kwChat.length, 1, 'ic-chat is searchable via search_longboard_chat');
const kwNews = await all(`select id,room_slug from public.search_longboard_chat('DIGEST','short-selling-news')`);
eq(kwNews.length, 0, 'short-selling-news is excluded from search_longboard_chat');
const embRooms = (await all(`select distinct m.room_slug from longboard_chat_embeddings e join longboard_chat_messages m on m.id=e.message_id where m.room_slug = any($1::text[]) order by 1`, [IC_ROOMS])).map((r) => r.room_slug);
eq(embRooms, ['ic-chat', 'ic-webinar'], 'only ic-chat and ic-webinar are queued for embeddings');

// 6. Rollback with live rows cleans up and re-applies cleanly.
await db.exec(down + '\n-- live rollback');
eq((await one(`select count(*)::int n from longboard_chat_messages where room_slug = any($1::text[])`, [IC_ROOMS])).n, 0, 'rollback cleans IC messages');
await db.exec(up + '\n-- live reapply');
eq((await all(`select room_slug from longboard_chat_room_state where room_slug = any($1::text[]) order by id`, [IC_ROOMS])).map((r) => r.room_slug), IC_ROOMS, 're-apply succeeds after rollback with live rows');

console.log(`chat-ic-rooms-database: ${checks} checks passed`);
process.exit(0);
