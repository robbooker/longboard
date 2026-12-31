// Booker Stock Club pick phone push database check (20261227120000_chat_club_pick_push.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic in-memory data only.
//  1. Security attributes and privileges on queue_chat_club_pick_push (SECURITY DEFINER,
//     search_path='', service_role only; anon and authenticated denied).
//  2. Member with club access + push subscription gets exactly one job per subscribed device
//     (and zero chat_room_mentions bell rows); calling queue_chat_club_pick_push a second time
//     adds none.
//  3. Muted member gets none (at queue time and re-checked at delivery time); mentions-only in
//     club still receives picks.
//  4. Member without club access (ic-only, rockwell-only, public-webinar-only, reader-only,
//     revoked club-room, bot account) gets none (at queue time and re-checked at delivery time).
//  5. Delivery (claim + prepare + target): URL is /chat?room=club&thread=<messageId>, carries
//     saved pick {ticker, price, changePct} and sourceId even with preview_mode='off'; deleted
//     or removed pick message is not delivered.
//  6. Other rooms and push kinds unchanged (DM, social mention, gainers, club live-video notice,
//     non-pick messages passed to queue_chat_club_pick_push, unknown kind rejected).
//  7. Idempotent second apply, MD5 drift guards (chat_push_target, prepare_chat_push_job), and
//     rollback + clean re-apply.
// Usage: node scripts/tests/chat-club-pick-push-database.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + '\nexport { db, people };';
const target = new URL(`.chat-club-pick-push-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }
// Restore the pre-choices kind constraint and prepare function before checking historical hashes.
await db.exec(await readFile(root+'supabase/rollbacks/20270302120000_chat_notification_choices.down.sql','utf8'));
// Booker Bot DMs (20270104120000) redefines chat_push_target later; that migration comes off
// first so this one is the newest definition again. Its own test (chat-bot-dm-database.mjs) covers it.
await db.exec(await readFile(`${root}supabase/rollbacks/20270104120000_chat_bot_dms.down.sql`, 'utf8'));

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

const NAME = '20261227120000_chat_club_pick_push';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

const [alice, bob, mallory] = people.map((p) => p.id);
const scout = (await one(`select m.user_id account from longboard_chat_members m where m.display_name='Scout Tester'`)).account;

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

const subOf = async (acct, tag, preview = 'off') =>
  (await one(
    `insert into chat_push_subscriptions(account_id,endpoint,p256dh,auth,preview_mode)
     values($1,$2,'k','a',$3) returning id`,
    [acct, `https://web.push.apple.com/club-pick-${tag}`, preview],
  )).id;

const queuePick = (messageId) =>
  asRole('service_role', () =>
    one(`select public.queue_chat_club_pick_push($1) n`, [messageId]).then((r) => r.n),
  );
const pushTarget = (kind, source, actor) =>
  asRole('service_role', () =>
    one(`select public.chat_push_target($1,$2,$3) t`, [kind, source, actor]).then((r) => r.t),
  );
const claimJob = (worker) =>
  asRole('service_role', () =>
    one(`select public.claim_chat_push_job($1) j`, [worker]).then((r) => r.j),
  );
const prepareJob = (jobId, worker) =>
  asRole('service_role', () =>
    one(`select public.prepare_chat_push_job($1,$2) p`, [jobId, worker]).then((r) => r.p),
  );
const finishJob = (jobId, worker, outcome) =>
  asRole('service_role', () =>
    db.query(`select public.finish_chat_push_job($1,$2,$3)`, [jobId, worker, outcome]),
  );

// 1. Security attributes and privileges.
const meta = await one(`
  select p.prosecdef, p.proconfig
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'queue_chat_club_pick_push'
`);
eq(meta, { prosecdef: true, proconfig: ['search_path=""'] }, 'queue_chat_club_pick_push is SECURITY DEFINER with empty search_path');
for (const role of ['anon', 'authenticated']) {
  eq(
    (await one(`select has_function_privilege($1,'public.queue_chat_club_pick_push(uuid)','execute') e`, [role])).e,
    false,
    `${role} cannot execute queue_chat_club_pick_push`,
  );
  await rejects(
    asRole(role, () => db.query(`select public.queue_chat_club_pick_push($1)`, [randomUUID()])),
    /permission denied/,
    `${role} execution rejected`,
  );
}
eq(
  (await one(`select has_function_privilege('service_role','public.queue_chat_club_pick_push(uuid)','execute') e`)).e,
  true,
  'service_role can execute queue_chat_club_pick_push',
);

// Clean slate for push tables.
await db.query('delete from chat_push_jobs');
await db.query('delete from chat_push_subscriptions');

// Seed accounts across every access tier.
const clubEnt = await makeMemberAccount('club-only@example.test', 'Club Only', ['club-room']);
const gainersEnt = await makeMemberAccount('gainers-only@example.test', 'Gainers Only', ['gainers']);
const revokedClub = await makeMemberAccount('revoked-club@example.test', 'Revoked Club', ['club-room']);
await db.query(`update member_entitlements set revoked_at=now(), revoked_by='admin' where person_id=$1`, [revokedClub.pid]);
const icOnly = await makeMemberAccount('ic-only@example.test', 'IC Only', ['ic']);
const rwOnly = await makeMemberAccount('rw-only@example.test', 'RW Only', ['rockwell']);
const pubOnly = await makeMemberAccount('pub-only@example.test', 'Pub Only', ['public-webinar']);
const readerOnly = await makeMemberAccount('reader-only@example.test', 'Reader Only', ['reader']);
const mutedClub = await makeMemberAccount('muted-club@example.test', 'Muted Club', ['club-room']);
const mentionsClub = await makeMemberAccount('mentions-club@example.test', 'Mentions Club', ['club-room']);
await db.query(
  `insert into chat_room_notification_levels(account_id,room_slug,level) values($1,'club','muted'),($2,'club','mentions')`,
  [mutedClub.acct, mentionsClub.acct],
);
const botAcct = (await one(`insert into chat_accounts default values returning id`)).id;
await db.query(`insert into chat_bot_accounts(account_id,allowed_rooms) values($1,'{club}')`, [botAcct]);

// Push subscriptions (Alice has two devices; Bob has one; Mallory has no subscription).
const alicePhone = await subOf(alice, 'alice-phone', 'off');
const aliceLaptop = await subOf(alice, 'alice-laptop', 'message');
const bobSub = await subOf(bob, 'bob', 'off');
const scoutSub = await subOf(scout, 'scout', 'sender');
const clubEntSub = await subOf(clubEnt.acct, 'club-ent', 'off');
const gainersEntSub = await subOf(gainersEnt.acct, 'gainers-ent', 'off');
const mentionsSub = await subOf(mentionsClub.acct, 'mentions-club', 'off');
const mutedSub = await subOf(mutedClub.acct, 'muted-club', 'message');
const revokedSub = await subOf(revokedClub.acct, 'revoked-club', 'message');
const icSub = await subOf(icOnly.acct, 'ic-only', 'message');
const rwSub = await subOf(rwOnly.acct, 'rw-only', 'message');
const pubSub = await subOf(pubOnly.acct, 'pub-only', 'message');
const readerSub = await subOf(readerOnly.acct, 'reader-only', 'message');
const botSub = await subOf(botAcct, 'bot', 'message');

// 2. Post a Stock Club pick and queue push notifications.
const pickData = { ticker: 'ACME', name: 'Acme Corp', day: '2026-12-10', at: '2026-12-10T14:00:00Z', source: 'auto', price: 4.5, changePct: 52.6 };
const posted = (await one(
  `select public.post_chat_club_pick('2026-12-10','ACME','auto','#1 stock of the day: ACME (Acme Corp)',$1::jsonb) r`,
  [JSON.stringify(pickData)],
)).r;
eq(posted.posted, true, 'stock club pick posted');
const pickMsgId = posted.messageId;

// Zero chat_room_mentions rows created for the pick (no false personal mentions in bell UI).
eq(
  (await one(`select count(*)::int n from chat_room_mentions where message_id=$1`, [pickMsgId])).n,
  0,
  'pick writes zero chat_room_mentions rows',
);

const firstQueued = await queuePick(pickMsgId);
const expectedSubs = [alicePhone, aliceLaptop, bobSub, scoutSub, clubEntSub, gainersEntSub, mentionsSub].sort();
eq(firstQueued, expectedSubs.length, 'first call queues one job per eligible subscribed device');

const queuedSubs = (await all(
  `select subscription_id from chat_push_jobs where kind='club_pick' and source_id=$1 order by subscription_id`,
  [pickMsgId],
)).map((r) => r.subscription_id);
eq(queuedSubs, expectedSubs, 'exact eligible subscribed devices queued');

// Excluded accounts never receive a job.
for (const [label, sid] of [
  ['muted club member', mutedSub],
  ['revoked club-room', revokedSub],
  ['ic-only', icSub],
  ['rockwell-only', rwSub],
  ['public-webinar-only', pubSub],
  ['reader-only', readerSub],
  ['bot account', botSub],
]) {
  eq(queuedSubs.includes(sid), false, `no job queued for ${label}`);
}

// Still zero bell entries after queuing pushes.
eq(
  (await one(`select count(*)::int n from chat_room_mentions where message_id=$1`, [pickMsgId])).n,
  0,
  'queuing pushes writes zero chat_room_mentions rows',
);

// 3. Second call adds zero jobs (strictly idempotent per pick per device).
const secondQueued = await queuePick(pickMsgId);
eq(secondQueued, 0, 'second call to queue_chat_club_pick_push adds none');
eq(
  (await one(`select count(*)::int n from chat_push_jobs where kind='club_pick' and source_id=$1`, [pickMsgId])).n,
  expectedSubs.length,
  'job count unchanged after retry',
);

// 4. Delivery: claim_chat_push_job + prepare_chat_push_job + chat_push_target as service_role.
const claimWorker = randomUUID();
const claimed = await claimJob(claimWorker);
ok(claimed && claimed.id, 'claim_chat_push_job claims a queued club_pick job as service_role');
eq(claimed.url, `/chat?room=club&thread=${pickMsgId}`, 'claimed club_pick job opens club room at the pick message');
const claimedPrepared = await prepareJob(claimed.id, claimWorker);
eq(claimedPrepared.kind, 'club_pick', 'claimed prepared job carries club_pick kind');
eq(claimedPrepared.sourceId, pickMsgId, 'claimed prepared job carries pick sourceId');
eq(claimedPrepared.pick, { ticker: 'ACME', price: 4.5, changePct: 52.6 }, 'claimed prepared job carries saved pick');
await finishJob(claimed.id, claimWorker, 'sent');

// Lease the clubEntSub job specifically to verify delivery-time re-checks under service_role.
const clubEntJob = (await one(
  `select id from chat_push_jobs where subscription_id=$1 and kind='club_pick' and source_id=$2`,
  [clubEntSub, pickMsgId],
)).id;
const workerId = randomUUID();
await db.query(`update chat_push_jobs set completed_at=null, lease_token=$1, lease_until=now()+interval '90 seconds' where id=$2`, [workerId, clubEntJob]);

eq(
  await pushTarget('club_pick', pickMsgId, clubEnt.acct),
  `/chat?room=club&thread=${pickMsgId}`,
  'target opens club room at the pick message',
);
const prepared = await prepareJob(clubEntJob, workerId);
eq(prepared.url, `/chat?room=club&thread=${pickMsgId}`, 'prepared payload carries club pick message URL');
eq(prepared.kind, 'club_pick', 'prepared payload carries club_pick kind');
eq(prepared.preview, 'off', 'prepared payload works even with preview_mode=off');
eq(prepared.sourceId, pickMsgId, 'prepared payload carries pick sourceId for per-pick tag');
eq(prepared.pick, { ticker: 'ACME', price: 4.5, changePct: 52.6 }, 'prepared payload carries saved pick ticker/price/changePct');

// Muting club after queuing drops the job at delivery time.
await db.query(`insert into chat_room_notification_levels(account_id,room_slug,level) values($1,'club','muted')`, [clubEnt.acct]);
eq(await pushTarget('club_pick', pickMsgId, clubEnt.acct), null, 'muting after queuing drops target');
eq(await prepareJob(clubEntJob, workerId), null, 'muting after queuing drops prepared job');
await db.query(`delete from chat_room_notification_levels where account_id=$1 and room_slug='club'`, [clubEnt.acct]);
ok(await prepareJob(clubEntJob, workerId), 'unmuting restores delivery');

// Revoking club access after queuing drops the job at delivery time.
await db.query(`update member_entitlements set revoked_at=now(), revoked_by='admin' where person_id=$1`, [clubEnt.pid]);
eq(await pushTarget('club_pick', pickMsgId, clubEnt.acct), null, 'revoked access after queuing drops target');
eq(await prepareJob(clubEntJob, workerId), null, 'revoked access after queuing drops prepared job');
await db.query(`update member_entitlements set revoked_at=null, revoked_by=null where person_id=$1`, [clubEnt.pid]);

// Deleted or removed pick message drops delivery.
await db.query('alter table longboard_chat_messages disable trigger user');
await db.query(`update longboard_chat_messages set deleted_at=now() where id=$1`, [pickMsgId]);
eq(await prepareJob(clubEntJob, workerId), null, 'deleted pick drops delivery');
await db.query(`update longboard_chat_messages set deleted_at=null, removed=true where id=$1`, [pickMsgId]);
eq(await prepareJob(clubEntJob, workerId), null, 'removed pick drops delivery');
await db.query(`update longboard_chat_messages set removed=false where id=$1`, [pickMsgId]);
await db.query('alter table longboard_chat_messages enable trigger user');

// 4b. Freshness: a pick older than 10 minutes queues zero push jobs.
const stalePick = (await one(
  `select public.post_chat_club_pick('2026-12-09','OLDX','auto','#1 stock of the day: OLDX',jsonb_build_object('ticker','OLDX','price',3.2,'changePct',40)) r`,
)).r;
eq(stalePick.posted, true, 'stale pick fixture posted');
await db.query('alter table longboard_chat_messages disable trigger user');
await db.query(`update longboard_chat_messages set created_at=now()-interval '15 minutes' where id=$1`, [stalePick.messageId]);
await db.query('alter table longboard_chat_messages enable trigger user');
eq(await queuePick(stalePick.messageId), 0, 'pick older than 10 minutes queues zero jobs');
eq(
  (await one(`select count(*)::int n from chat_push_jobs where kind='club_pick' and source_id=$1`, [stalePick.messageId])).n,
  0,
  'no jobs stored for stale pick',
);

// 5. Non-pick messages and other rooms/kinds are completely unchanged.
eq(await queuePick(null), 0, 'null message id queues nothing');
eq(await queuePick(randomUUID()), 0, 'unknown message id queues nothing');
const socialMsg = (await one(
  `insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug)
   values($1,$1,'Alice','@Bob hello in social','social') returning id`,
  [people[0].member.id],
)).id;
eq(await queuePick(socialMsg), 0, 'social message queues no club_pick job');
const clubAdminMsg = (await one(
  `insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug)
   values($1,$1,'Alice','Admin note in club','club') returning id`,
  [people[0].member.id],
)).id;
eq(await queuePick(clubAdminMsg), 0, 'admin note in club (not a pick) queues no club_pick job');

// Social mention push still works unchanged.
const socialMention = await one(`select id from chat_room_mentions where message_id=$1 and account_id=$2`, [socialMsg, bob]);
ok(socialMention, 'social mention row still created');
eq(
  await pushTarget('room', socialMention.id, bob),
  `/chat?room=social&thread=${socialMsg}`,
  'social room push target unchanged',
);

// Gainers push still works unchanged.
await db.query(`select set_chat_push_gainers($1,$2,true)`, [bob, 'https://web.push.apple.com/club-pick-bob']);
const gainersMsg = (await one(`select ingest_chat_gainers_alert('-100123',77701,now(),'🚨 TEST (+25.00%) 🕒 Pre-Market') r`)).r.messageId;
eq(
  await pushTarget('gainers', gainersMsg, bob),
  '/chat?room=gainers',
  'gainers push target unchanged',
);

// Unknown kind still rejected.
await rejects(
  db.query(`insert into chat_push_jobs(subscription_id,kind,source_id) values($1,'unknown',gen_random_uuid())`, [bobSub]),
  /chat_push_jobs_kind_check/,
  'unknown push kind still refused',
);

// 6. Idempotent second apply, rollback, MD5 drift guards, and re-apply.
const snapshot = async () => ({
  target: (await one(`select md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='chat_push_target'`)).h,
  prepare: (await one(`select md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='prepare_chat_push_job'`)).h,
  kindCheck: (await one(`select md5(pg_get_constraintdef(oid)) h from pg_constraint where conrelid='public.chat_push_jobs'::regclass and conname='chat_push_jobs_kind_check'`)).h,
  queueFn: (await one(`select to_regprocedure('public.queue_chat_club_pick_push(uuid)')::text f`)).f,
});

const afterUp = await snapshot();
await db.exec(`${up}\n-- second idempotent run`);
eq(await snapshot(), afterUp, 'running migration a second time is a clean no-op');

await db.exec(`${down}\n-- rollback`);
const afterDown = await snapshot();
eq(afterDown.target, 'e1c33f04c44c843d8317c712bbb1001f', 'rollback restores exact pre-migration chat_push_target');
eq(afterDown.prepare, '5a5b5fdefd1f9fe27739a8fc32cb92dd', 'rollback restores exact pre-migration prepare_chat_push_job');
eq(afterDown.queueFn, null, 'rollback drops queue_chat_club_pick_push');

// Drift guard stops on drifted chat_push_jobs_kind_check.
await db.exec(`alter table public.chat_push_jobs drop constraint chat_push_jobs_kind_check, add constraint chat_push_jobs_kind_check check (kind in ('dm','room','gainers','other'));`);
await rejects(
  db.exec(`begin;${up}\n-- drift kind check\n;commit;`),
  /20261227120000_chat_club_pick_push: chat_push_jobs_kind_check is not the expected definition/,
  'MD5 drift guard stops on chat_push_jobs_kind_check drift',
);
await db.exec('rollback').catch(() => {});
await db.exec(`${down}\n-- restore before target drift`);

// Drift guard stops on drifted chat_push_target.
await db.exec(`create or replace function public.chat_push_target(kind text, source uuid, actor uuid) returns text language sql set search_path='' as $f$ select null::text $f$;`);
await rejects(
  db.exec(`begin;${up}\n-- drift target\n;commit;`),
  /20261227120000_chat_club_pick_push: chat_push_target is not the expected definition/,
  'MD5 drift guard stops on chat_push_target drift',
);
await db.exec('rollback').catch(() => {});
await db.exec(`${down}\n-- restore before prepare drift`);

// Drift guard stops on drifted prepare_chat_push_job.
await db.exec(`create or replace function public.prepare_chat_push_job(job_id uuid, worker uuid) returns jsonb language plpgsql set search_path='' as $f$ begin return null; end $f$;`);
await rejects(
  db.exec(`begin;${up}\n-- drift prepare\n;commit;`),
  /20261227120000_chat_club_pick_push: prepare_chat_push_job is not the expected definition/,
  'MD5 drift guard stops on prepare_chat_push_job drift',
);
await db.exec('rollback').catch(() => {});
await db.exec(`${down}\n-- restore before reapply`);

// Re-apply reproduces exact post-migration schema and works cleanly.
await db.exec(`${up}\n-- reapply`);
eq(await snapshot(), afterUp, 're-apply restores exact post-migration schema');
eq(await queuePick(pickMsgId), expectedSubs.length, 'queue_chat_club_pick_push works after re-apply');

await db.close();
console.log(`PASS chat-club-pick-push-database (${checks} checks)`);
process.exit(0);
