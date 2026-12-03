// NEON-595: Chat feature usage database check (20261215120000_chat_feature_usage.sql).
// Runs on the full migration chain from chat-mobile-fixture.mjs. Synthetic in-memory data only.
//  1. record_chat_feature_usage inserts a row (opens=1, first_at=last_at), enforces server-side
//     30-minute per-account de-duplication from the last COUNTED open (5 min apart -> opens 1;
//     31 min after first counted open -> opens 2), isolates accounts on the same key, starts a
//     new row on a new US Central day, deduplicates within one call, and caps opens at 10,000.
//  2. Check constraints accept valid fixed keys, room:<slug>, device:phone/desktop, and refuse
//     bad formats or out-of-range opens.
//  3. Scale & accuracy test (NEON-595 part 2): inserts 12,000 usage rows across accounts and
//     12,000 messages in one room via generate_series (> any old cap), plus bot/deleted/removed
//     rows and webinar broadcasts/attendees, and asserts all 5 SQL aggregation functions return
//     exact totals for both the 7-day and 30-day windows and the Desk Strip top-features query.
//  4. RLS is enabled with no policies; anon and authenticated cannot select, insert, or execute
//     any of the 6 functions.
//  5. Rollback drops only the new table and all 6 functions; re-applying restores them cleanly.
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + '\nexport { db, people };';
const target = new URL(`.chat-feature-usage-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try {
  ({ db, people } = await import(target.href));
} finally {
  await unlink(target);
}

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => {
  assert.deepEqual(a, b, m);
  checks++;
};
const ok = (v, m) => {
  assert.ok(v, m);
  checks++;
};
const rejects = async (p, re, m) => {
  await assert.rejects(p, re, m);
  checks++;
};

const NAME = '20261215120000_chat_feature_usage';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

const [alice, bob] = people;
const day = '2026-12-02';

// 1. Upsert inserts, enforces 30-minute server-side per-account dedup, preserves first_at,
//    isolates accounts, deduplicates within one batch, and caps at 10,000.
const r1 = await one(`select record_chat_feature_usage($1, $2::text[], $3::date) n`, [
  alice.id,
  ['room:main', 'gainer-balloons', 'device:desktop', 'room:main'],
  day,
]);
eq(r1.n, 3, 'inserts 3 distinct features (deduplicating duplicate room:main in batch)');

const firstRow = await one(
  `select opens, first_at, last_at from public.chat_feature_usage_daily where day=$1::date and account_id=$2 and feature='room:main'`,
  [day, alice.id],
);
eq(firstRow.opens, 1, 'initial opens = 1');
ok(firstRow.first_at && firstRow.last_at, 'first_at and last_at populated');

// Two opens 5 minutes apart -> opens stays 1 and last_at is unchanged.
await db.query(
  `update public.chat_feature_usage_daily
   set first_at = now() - interval '5 minutes', last_at = now() - interval '5 minutes'
   where day=$1::date and account_id=$2 and feature='room:main'`,
  [day, alice.id],
);
const fiveMinBefore = await one(
  `select opens, first_at, last_at from public.chat_feature_usage_daily where day=$1::date and account_id=$2 and feature='room:main'`,
  [day, alice.id],
);
const r5min = await one(`select record_chat_feature_usage($1, array['room:main']::text[], $2::date) n`, [alice.id, day]);
eq(r5min.n, 0, 'open 5 minutes after first counted open is skipped (returns 0)');
const fiveMinAfter = await one(
  `select opens, first_at, last_at from public.chat_feature_usage_daily where day=$1::date and account_id=$2 and feature='room:main'`,
  [day, alice.id],
);
eq(fiveMinAfter.opens, 1, 'two opens 5 minutes apart -> opens remains 1');
eq(fiveMinAfter.last_at.getTime(), fiveMinBefore.last_at.getTime(), 'last_at unchanged on skipped open within 30 min');

// A third open 31 minutes after the first counted one -> opens becomes 2, first_at preserved, last_at advances.
await db.query(
  `update public.chat_feature_usage_daily
   set first_at = now() - interval '31 minutes', last_at = now() - interval '31 minutes'
   where day=$1::date and account_id=$2 and feature='room:main'`,
  [day, alice.id],
);
const thirtyOneBefore = await one(
  `select opens, first_at, last_at from public.chat_feature_usage_daily where day=$1::date and account_id=$2 and feature='room:main'`,
  [day, alice.id],
);
const r31min = await one(`select record_chat_feature_usage($1, array['room:main']::text[], $2::date) n`, [alice.id, day]);
eq(r31min.n, 1, 'open 31 minutes after first counted open is counted (returns 1)');
const secondRow = await one(
  `select opens, first_at, last_at from public.chat_feature_usage_daily where day=$1::date and account_id=$2 and feature='room:main'`,
  [day, alice.id],
);
eq(secondRow.opens, 2, 'open 31 minutes after first counted open increments opens to 2');
eq(secondRow.first_at.getTime(), thirtyOneBefore.first_at.getTime(), 'first_at preserved on update');
ok(secondRow.last_at.getTime() > thirtyOneBefore.last_at.getTime(), 'last_at advances on counted open');

// Immediate open after the 2nd counted open stays 2 (half hour measured from last COUNTED open).
const rImmediate = await one(`select record_chat_feature_usage($1, array['room:main']::text[], $2::date) n`, [alice.id, day]);
eq(rImmediate.n, 0, 'immediate open after 2nd counted open is skipped');
eq(
  (await one(`select opens from public.chat_feature_usage_daily where day=$1::date and account_id=$2 and feature='room:main'`, [day, alice.id])).opens,
  2,
  'opens remains 2 right after 2nd counted open',
);

// Two different accounts on the same key on the same day -> each counted independently.
const rBob = await one(`select record_chat_feature_usage($1, array['room:main']::text[], $2::date) n`, [bob.id, day]);
eq(rBob.n, 1, 'second account on same key counts independently');
const bobMainRow = await one(
  `select opens from public.chat_feature_usage_daily where day=$1::date and account_id=$2 and feature='room:main'`,
  [day, bob.id],
);
eq(bobMainRow.opens, 1, 'bob room:main opens = 1 while alice room:main opens = 2');

// A new US Central day starts a new row immediately even within 30 minutes.
const nextDayRes = await one(`select record_chat_feature_usage($1, array['room:main']::text[], date '2026-12-03') n`, [alice.id]);
eq(nextDayRes.n, 1, 'new US Central day starts a fresh row');

// Cap at 10,000 (advancing past 30-min window for each increment attempt).
await db.query(
  `update public.chat_feature_usage_daily
   set opens = 9999, last_at = now() - interval '31 minutes'
   where day=$1::date and account_id=$2 and feature='room:main'`,
  [day, alice.id],
);
await one(`select record_chat_feature_usage($1, array['room:main']::text[], $2::date)`, [alice.id, day]);
eq(
  (await one(`select opens from public.chat_feature_usage_daily where day=$1::date and account_id=$2 and feature='room:main'`, [day, alice.id])).opens,
  10000,
  'opens increments to 10,000',
);
await db.query(
  `update public.chat_feature_usage_daily
   set last_at = now() - interval '31 minutes'
   where day=$1::date and account_id=$2 and feature='room:main'`,
  [day, alice.id],
);
await one(`select record_chat_feature_usage($1, array['room:main']::text[], $2::date)`, [alice.id, day]);
eq(
  (await one(`select opens from public.chat_feature_usage_daily where day=$1::date and account_id=$2 and feature='room:main'`, [day, alice.id])).opens,
  10000,
  'opens caps at 10,000',
);

// Default day uses US Central date when p_day is omitted.
const defaultDayRes = await one(`select record_chat_feature_usage($1, array['search']::text[]) n`, [bob.id]);
eq(defaultDayRes.n, 1, 'default US Central day insert succeeds');

// 2. Format and opens check constraints.
for (const bad of ['A', 'UPPER', 'has space', 'room:A', 'device:tablet', 'a', 'x'.repeat(41), 'foo:bar']) {
  await rejects(
    db.query(`insert into public.chat_feature_usage_daily(day, account_id, feature) values($1::date, $2, $3)`, [
      day,
      bob.id,
      bad,
    ]),
    /chat_feature_usage_daily_feature_check/,
    `rejects invalid feature key "${bad}"`,
  );
}
await rejects(
  db.query(
    `insert into public.chat_feature_usage_daily(day, account_id, feature, opens) values($1::date, $2, 'faq', 0)`,
    [day, bob.id],
  ),
  /chat_feature_usage_daily_opens_check/,
  'rejects opens = 0',
);
await rejects(
  db.query(
    `insert into public.chat_feature_usage_daily(day, account_id, feature, opens) values($1::date, $2, 'faq', 10001)`,
    [day, bob.id],
  ),
  /chat_feature_usage_daily_opens_check/,
  'rejects opens = 10001',
);

// Verify index exists on (day, feature) and no FK blocks account deletes.
const idx = await one(
  `select indexdef from pg_indexes where schemaname='public' and tablename='chat_feature_usage_daily' and indexname='chat_feature_usage_daily_day_feature_idx'`,
);
ok(idx?.indexdef?.includes('(day, feature)'), 'index on (day, feature) exists');
const fks = await all(
  `select conname from pg_constraint where conrelid='public.chat_feature_usage_daily'::regclass and contype='f'`,
);
eq(fks.length, 0, 'no foreign keys on chat_feature_usage_daily');

// 3. Scale & exactness test (>10,000 rows in one room & feature): count in Postgres with zero caps.
await db.query(`delete from public.chat_feature_usage_daily`);
await db.query(`delete from public.longboard_chat_messages`);
await db.query(`delete from public.chat_stage_attendees`);
await db.query(`delete from public.chat_stage_broadcasts`);

// Bot account excluded from all counts.
const botUid = '00000595-0000-4000-8000-999999999999';
await db.query(`insert into auth.users(id) values($1) on conflict do nothing`, [botUid]);
await db.query(`insert into chat_accounts(id, longboard_user_id) values($1, $1) on conflict do nothing`, [botUid]);
await db.query(`insert into chat_bot_accounts(account_id, allowed_rooms) values($1, array['developers']) on conflict do nothing`, [botUid]);

// Insert 12,000 usage rows across 12,000 distinct accounts via generate_series:
// - 7,000 on 2026-12-02 (inside 7d & 30d windows), opens = 2 each -> 7,000 members, 14,000 opens
// - 5,000 on 2026-11-20 (outside 7d, inside 30d), opens = 3 each -> +5,000 members, +15,000 opens
await db.query(`
  insert into public.chat_feature_usage_daily (day, account_id, feature, opens)
  select
    case when g <= 7000 then date '2026-12-02' else date '2026-11-20' end,
    ('00000595-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
    'gainer-balloons',
    case when g <= 7000 then 2 else 3 end
  from generate_series(1, 12000) as g
`);
// Add a second feature on 2026-12-02 (1,500 members), a device tag (should be excluded from desk strip top 5), and a bot row (excluded everywhere).
await db.query(`
  insert into public.chat_feature_usage_daily (day, account_id, feature, opens)
  select date '2026-12-02', ('00000595-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'room:main', 1
  from generate_series(1, 1500) as g
`);
await db.query(`
  insert into public.chat_feature_usage_daily (day, account_id, feature, opens)
  values
    (date '2026-12-02', '00000595-0000-4000-8000-000000000001'::uuid, 'device:desktop', 1),
    (date '2026-12-02', $1::uuid, 'gainer-balloons', 999)
`, [botUid]);

// Insert 12,000 human messages in 'main' via generate_series:
// - 7,000 inside 7d window (2026-12-02T15:00Z) by Alice & Bob
// - 5,000 inside 30d-only window (2026-11-20T15:00Z) by Bob
// Plus 20 bot messages (bot_slug='buddy'), 5 removed messages, and 5 deleted messages inside 7d.
await db.query(`
  insert into public.longboard_chat_messages (guest_id, member_id, room_slug, author_label, body, created_at)
  select
    case when g % 2 = 0 then $1::uuid else $2::uuid end,
    case when g % 2 = 0 then $1::uuid else $2::uuid end,
    'main',
    case when g % 2 = 0 then 'Alice' else 'Bob' end,
    'msg ' || g,
    timestamptz '2026-12-02T15:00:00Z' - (g || ' milliseconds')::interval
  from generate_series(1, 7000) as g
`, [alice.member.id, bob.member.id]);
await db.query(`
  insert into public.longboard_chat_messages (guest_id, member_id, room_slug, author_label, body, created_at)
  select
    $1::uuid, $1::uuid, 'main', 'Bob', 'older ' || g,
    timestamptz '2026-11-20T15:00:00Z' - (g || ' milliseconds')::interval
  from generate_series(1, 5000) as g
`, [bob.member.id]);
await db.query(`
  insert into public.longboard_chat_messages (guest_id, member_id, room_slug, author_label, body, bot_slug, created_at)
  select null, null, 'main', 'Buddy', 'bot ' || g, 'buddy', timestamptz '2026-12-02T14:00:00Z'
  from generate_series(1, 20) as g
`);
await db.query(`
  insert into public.longboard_chat_messages (guest_id, member_id, room_slug, author_label, body, removed, created_at)
  select $1::uuid, $1::uuid, 'main', 'Bob', 'removed ' || g, true, timestamptz '2026-12-02T14:00:00Z'
  from generate_series(1, 5) as g
`, [bob.member.id]);
await db.query(`
  insert into public.longboard_chat_messages (guest_id, member_id, room_slug, author_label, body, deleted_at, created_at)
  select $1::uuid, $1::uuid, 'main', 'Bob', 'deleted ' || g, timestamptz '2026-12-02T14:05:00Z', timestamptz '2026-12-02T14:00:00Z'
  from generate_series(1, 5) as g
`, [bob.member.id]);

// Seed one webinar in 7d and one in 30d-only, with non-admin viewers and an admin viewer (excluded).
const w7Id = '99000595-0000-4000-8000-000000000007';
const w30Id = '99000595-0000-4000-8000-000000000030';
await db.query(`
  insert into public.chat_stage_broadcasts (notice_id, room_slug, started_at, last_live_at, ended_at) values
    ($1, 'webinars', timestamptz '2026-12-02T14:00:00Z', timestamptz '2026-12-02T14:40:00Z', timestamptz '2026-12-02T14:40:00Z'),
    ($2, 'webinars', timestamptz '2026-11-20T14:00:00Z', timestamptz '2026-11-20T14:40:00Z', timestamptz '2026-11-20T14:40:00Z')
`, [w7Id, w30Id]);
await db.query(`
  insert into public.chat_stage_attendees (notice_id, account_id, display_name, is_admin, first_joined_at, last_seen_at, total_seconds) values
    ($1, $3, 'Bob', false, timestamptz '2026-12-02T14:00:00Z', timestamptz '2026-12-02T14:30:00Z', 1800),
    ($1, $4, 'Alice', true, timestamptz '2026-12-02T14:00:00Z', timestamptz '2026-12-02T14:40:00Z', 2400),
    ($2, $3, 'Bob', false, timestamptz '2026-11-20T14:00:00Z', timestamptz '2026-11-20T14:10:00Z', 600)
`, [w7Id, w30Id, bob.id, alice.id]);

// Check 7-day window (2026-11-26 .. 2026-12-02)
const feat7 = await all(`select * from public.chat_usage_feature_totals(date '2026-11-26', date '2026-12-02')`);
eq(
  feat7.find((r) => r.feature === 'gainer-balloons'),
  { feature: 'gainer-balloons', members: 7000, opens: 14000 },
  '7d chat_usage_feature_totals counts exact 7,000 members / 14,000 opens (bot excluded)',
);
eq(
  feat7.find((r) => r.feature === 'room:main'),
  { feature: 'room:main', members: 1500, opens: 1500 },
  '7d chat_usage_feature_totals counts exact 1,500 room:main members',
);

// Check 30-day window (2026-11-03 .. 2026-12-02) — all 12,000 usage rows counted!
const feat30 = await all(`select * from public.chat_usage_feature_totals(date '2026-11-03', date '2026-12-02')`);
eq(
  feat30.find((r) => r.feature === 'gainer-balloons'),
  { feature: 'gainer-balloons', members: 12000, opens: 29000 },
  '30d chat_usage_feature_totals counts all 12,000 members / 29,000 opens with no row cap',
);

// Check room totals: 7,000 in 7d and 12,000 in 30d, plus 20 bot messages, excluding removed/deleted.
const rooms7 = await all(
  `select * from public.chat_usage_room_totals(timestamptz '2026-11-26T06:00:00Z', timestamptz '2026-12-02T23:59:59Z')`,
);
eq(rooms7, [{ room_slug: 'main', posters: 2, messages: 7000, bot_messages: 20 }], '7d room totals exact');

const rooms30 = await all(
  `select * from public.chat_usage_room_totals(timestamptz '2026-11-03T06:00:00Z', timestamptz '2026-12-02T23:59:59Z')`,
);
eq(rooms30, [{ room_slug: 'main', posters: 2, messages: 12000, bot_messages: 20 }], '30d room totals exact (all 12,000 messages)');

// Check summary counts for 7d and 30d.
const sum7 = await one(
  `select * from public.chat_usage_summary(date '2026-11-26', date '2026-12-02', timestamptz '2026-11-26T06:00:00Z', timestamptz '2026-12-02T23:59:59Z')`,
);
eq(sum7.members_who_opened, 7000, '7d summary members_who_opened exact');
eq(sum7.members_who_posted, 2, '7d summary members_who_posted exact');

const sum30 = await one(
  `select * from public.chat_usage_summary(date '2026-11-03', date '2026-12-02', timestamptz '2026-11-03T06:00:00Z', timestamptz '2026-12-02T23:59:59Z')`,
);
eq(sum30.members_who_opened, 12000, '30d summary members_who_opened exact across all 12,000 accounts');
eq(sum30.members_who_posted, 2, '30d summary members_who_posted exact');

// Check webinar totals (admin excluded): 7d has 1 session / 30 min avg; 30d has 2 sessions / 20 min avg.
const web7 = await all(
  `select * from public.chat_usage_webinar_totals(timestamptz '2026-11-26T06:00:00Z', timestamptz '2026-12-02T23:59:59Z')`,
);
eq(web7.map((r) => ({ ...r, avg_minutes: r.avg_minutes === null ? null : Number(r.avg_minutes) })), [{ room_slug: 'webinars', sessions: 1, viewers: 1, avg_minutes: 30 }], '7d webinar totals exact');

const web30 = await all(
  `select * from public.chat_usage_webinar_totals(timestamptz '2026-11-03T06:00:00Z', timestamptz '2026-12-02T23:59:59Z')`,
);
eq(web30.map((r) => ({ ...r, avg_minutes: r.avg_minutes === null ? null : Number(r.avg_minutes) })), [{ room_slug: 'webinars', sessions: 2, viewers: 1, avg_minutes: 20 }], '30d webinar totals exact');

// Regression #2: empty webinars must NOT dilute watch-time averages; 0 eligible viewers -> NULL.
const emptyW1 = '99000595-0000-4000-8000-000000000101';
const emptyW2 = '99000595-0000-4000-8000-000000000102';
const emptyW3 = '99000595-0000-4000-8000-000000000103';
await db.query(`
  insert into public.chat_stage_broadcasts (notice_id, room_slug, started_at, last_live_at, ended_at) values
    ($1, 'rockwell', timestamptz '2026-12-02T10:00:00Z', timestamptz '2026-12-02T10:40:00Z', timestamptz '2026-12-02T10:40:00Z'),
    ($2, 'rockwell', timestamptz '2026-12-02T12:00:00Z', timestamptz '2026-12-02T12:40:00Z', timestamptz '2026-12-02T12:40:00Z'),
    ($3, 'club',     timestamptz '2026-12-02T13:00:00Z', timestamptz '2026-12-02T13:30:00Z', timestamptz '2026-12-02T13:30:00Z')
`, [emptyW1, emptyW2, emptyW3]);
await db.query(`
  insert into public.chat_stage_attendees (notice_id, account_id, display_name, is_admin, first_joined_at, last_seen_at, total_seconds) values
    ($1, $3, 'Bob', false, timestamptz '2026-12-02T10:00:00Z', timestamptz '2026-12-02T10:30:00Z', 1800),
    ($2, $4, 'Alice', true, timestamptz '2026-12-02T12:00:00Z', timestamptz '2026-12-02T12:40:00Z', 2400)
`, [emptyW1, emptyW2, bob.id, alice.id]);
const webAfterEmpty = await all(
  `select * from public.chat_usage_webinar_totals(timestamptz '2026-11-26T06:00:00Z', timestamptz '2026-12-02T23:59:59Z')`,
);
const rockwellRow = webAfterEmpty.find((r) => r.room_slug === 'rockwell');
eq(
  { sessions: rockwellRow.sessions, viewers: rockwellRow.viewers, avg_minutes: Number(rockwellRow.avg_minutes) },
  { sessions: 2, viewers: 1, avg_minutes: 30 },
  'empty/admin-only webinar does not dilute 30-min viewer average to 15',
);
const clubRow = webAfterEmpty.find((r) => r.room_slug === 'club');
eq(
  { sessions: clubRow.sessions, viewers: clubRow.viewers, avg_minutes: clubRow.avg_minutes },
  { sessions: 1, viewers: 0, avg_minutes: null },
  'webinar room with zero non-admin viewers returns NULL avg_minutes',
);

// Regression #3: ongoing live viewing (active_joined_at IS NOT NULL) is counted & capped at broadcast length.
const liveW = '99000595-0000-4000-8000-000000000104';
const capW = '99000595-0000-4000-8000-000000000105';
await db.query(`
  insert into public.chat_stage_broadcasts (notice_id, room_slug, started_at, last_live_at, ended_at) values
    ($1, 'ic-webinar', now() - interval '30 minutes', now(), null),
    ($2, 'public-webinar', now() - interval '2 hours', now() - interval '100 minutes', now() - interval '100 minutes')
`, [liveW, capW]);
await db.query(`
  insert into public.chat_stage_attendees (notice_id, account_id, display_name, is_admin, first_joined_at, last_seen_at, total_seconds, active_seats, active_joined_at) values
    ($1, $3, 'Bob', false, now() - interval '30 minutes', now(), 0, array[$4], now() - interval '30 minutes'),
    ($2, $3, 'Bob', false, now() - interval '2 hours', now() - interval '100 minutes', 9999, '{}'::text[], null)
`, [liveW, capW, bob.id, `${bob.member.id}#12345678`]);
const liveWebRes = await all(
  `select * from public.chat_usage_webinar_totals(now() - interval '1 day', now() + interval '1 minute')`,
);
const icLiveRow = liveWebRes.find((r) => r.room_slug === 'ic-webinar');
ok(
  icLiveRow && icLiveRow.viewers === 1 && Number(icLiveRow.avg_minutes) >= 29.8 && Number(icLiveRow.avg_minutes) <= 30.2,
  `ongoing 30-minute viewer counts ~30 minutes (got ${icLiveRow?.avg_minutes})`,
);
const capRow = liveWebRes.find((r) => r.room_slug === 'public-webinar');
eq(
  Number(capRow.avg_minutes),
  20,
  'attendee watch time is capped at the broadcast duration (20 min)',
);

// Check Desk Strip top features + independent day members query (excludes device:desktop & bot).
const topToday = await all(`select * from public.chat_usage_top_features(date '2026-12-02', 5)`);
eq(topToday, [
  { feature: 'gainer-balloons', members: 7000, opens: 14000 },
  { feature: 'room:main', members: 1500, opens: 1500 },
], 'chat_usage_top_features counts all 7,000 accounts and excludes device tags and bots');
const dayMembersToday = await one(`select * from public.chat_usage_day_members(date '2026-12-02')`);
eq(dayMembersToday.members, 7000, 'chat_usage_day_members returns exact 7,000 non-bot members');

// Regression #4: device-only member still yields members = 1 on BOTH Desk Strip and admin summary.
await db.query(
  `insert into public.chat_feature_usage_daily (day, account_id, feature, opens) values (date '2026-12-01', $1, 'device:phone', 1)`,
  [bob.id],
);
const topDeviceOnly = await all(`select * from public.chat_usage_top_features(date '2026-12-01', 5)`);
eq(topDeviceOnly, [], 'device-only day has empty top features list');
const membersDeviceOnly = await one(`select * from public.chat_usage_day_members(date '2026-12-01')`);
const sumDeviceOnly = await one(
  `select * from public.chat_usage_summary(date '2026-12-01', date '2026-12-01', timestamptz '2026-12-01T06:00:00Z', timestamptz '2026-12-02T05:59:59Z')`,
);
eq(membersDeviceOnly.members, 1, 'desk strip day members is 1 when only device:phone exists');
eq(sumDeviceOnly.members_who_opened, 1, 'admin summary members_who_opened matches desk strip (1)');

// Regression #1: EXPLAIN confirms date-range queries use the new supporting indexes (not Seq Scan).
const dmConvId = (await one(`select id from public.longboard_chat_conversations limit 1`)).id;
await db.query(`
  insert into public.longboard_chat_direct_messages (conversation_id, sender_id, client_id, body, created_at)
  select $1, $2, ('00000595-1111-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'dm ' || g,
         timestamptz '2024-01-01T00:00:00Z' + (g || ' days')::interval
  from generate_series(1, 600) as g
`, [dmConvId, alice.member.id]);
await db.query(`
  insert into public.chat_stage_broadcasts (notice_id, room_slug, started_at, last_live_at, ended_at)
  select ('00000595-2222-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'main',
         timestamptz '2024-01-01T00:00:00Z' + (g || ' days')::interval,
         timestamptz '2024-01-01T00:30:00Z' + (g || ' days')::interval,
         timestamptz '2024-01-01T00:30:00Z' + (g || ' days')::interval
  from generate_series(1, 600) as g
`);
const sampleMsgIds = (
  await all(`select id from public.longboard_chat_messages where not removed and deleted_at is null limit 600`)
).map((r) => r.id);
await db.query(`
  insert into public.chat_message_reaction_choices (room_message_id, member_id, emoji, active, updated_at)
  select mid, $1, 'heart', true, timestamptz '2024-01-01T00:00:00Z' + (ord || ' days')::interval
  from unnest($2::uuid[]) with ordinality as t(mid, ord)
  on conflict do nothing
`, [bob.member.id, sampleMsgIds]);
await db.query(`
  insert into public.longboard_chat_reactions (message_id, guest_id, active, updated_at)
  select mid, $1, true, timestamptz '2024-01-01T00:00:00Z' + (ord || ' days')::interval
  from unnest($2::uuid[]) with ordinality as t(mid, ord)
  on conflict do nothing
`, [bob.member.id, sampleMsgIds]);
await db.exec(`
  analyze public.longboard_chat_direct_messages;
  analyze public.chat_stage_broadcasts;
  analyze public.chat_message_reaction_choices;
  analyze public.longboard_chat_reactions;
`);

const explainPlanText = async (query) =>
  (await all(`explain ${query}`)).map((r) => r['QUERY PLAN']).join('\n');

for (const [label, indexName, query] of [
  [
    'chat_message_reaction_choices',
    'chat_message_reaction_choices_updated_at_idx',
    `select count(*) from public.chat_message_reaction_choices where active and updated_at >= timestamptz '2026-12-01T00:00:00Z' and updated_at <= timestamptz '2026-12-02T23:59:59Z'`,
  ],
  [
    'longboard_chat_reactions',
    'longboard_chat_reactions_updated_at_idx',
    `select count(*) from public.longboard_chat_reactions where active and updated_at >= timestamptz '2026-12-01T00:00:00Z' and updated_at <= timestamptz '2026-12-02T23:59:59Z'`,
  ],
  [
    'chat_stage_broadcasts',
    'chat_stage_broadcasts_started_at_idx',
    `select notice_id from public.chat_stage_broadcasts where started_at >= timestamptz '2026-12-01T00:00:00Z' and started_at <= timestamptz '2026-12-02T23:59:59Z'`,
  ],
  [
    'longboard_chat_direct_messages',
    'longboard_chat_direct_messages_created_at_idx',
    `select count(*) from public.longboard_chat_direct_messages where created_at >= timestamptz '2026-12-01T00:00:00Z' and created_at <= timestamptz '2026-12-02T23:59:59Z' and deleted_at is null`,
  ],
]) {
  const plan = await explainPlanText(query);
  ok(plan.includes(indexName) && !plan.includes(`Seq Scan on ${label}`), `${label} uses ${indexName}:\n${plan}`);
}

// 4. RLS enabled with zero policies; anon and authenticated are blocked from table and all 6 functions.
const rls = await one(
  `select relrowsecurity from pg_class where oid='public.chat_feature_usage_daily'::regclass`,
);
eq(rls.relrowsecurity, true, 'RLS enabled on chat_feature_usage_daily');
const policies = await all(
  `select policyname from pg_policies where schemaname='public' and tablename='chat_feature_usage_daily'`,
);
eq(policies.length, 0, 'zero RLS policies (service_role only)');

for (const role of ['anon', 'authenticated']) {
  await db.exec(`set role ${role}`);
  try {
    await rejects(db.query(`select * from public.chat_feature_usage_daily`), /permission denied/, `${role} cannot select`);
    await rejects(
      db.query(`insert into public.chat_feature_usage_daily(day, account_id, feature) values($1::date, $2, 'faq')`, [
        day,
        bob.id,
      ]),
      /permission denied/,
      `${role} cannot insert`,
    );
    await rejects(
      db.query(`select public.record_chat_feature_usage($1, array['faq']::text[], $2::date)`, [bob.id, day]),
      /permission denied/,
      `${role} cannot execute record_chat_feature_usage`,
    );
    await rejects(
      db.query(`select * from public.chat_usage_feature_totals(date '2026-12-01', date '2026-12-02')`),
      /permission denied/,
      `${role} cannot execute chat_usage_feature_totals`,
    );
    await rejects(
      db.query(`select * from public.chat_usage_summary(date '2026-12-01', date '2026-12-02', now() - interval '7 days', now())`),
      /permission denied/,
      `${role} cannot execute chat_usage_summary`,
    );
    await rejects(
      db.query(`select * from public.chat_usage_room_totals(now() - interval '7 days', now())`),
      /permission denied/,
      `${role} cannot execute chat_usage_room_totals`,
    );
    await rejects(
      db.query(`select * from public.chat_usage_webinar_totals(now() - interval '7 days', now())`),
      /permission denied/,
      `${role} cannot execute chat_usage_webinar_totals`,
    );
    await rejects(
      db.query(`select * from public.chat_usage_top_features(date '2026-12-02', 5)`),
      /permission denied/,
      `${role} cannot execute chat_usage_top_features`,
    );
    await rejects(
      db.query(`select * from public.chat_usage_day_members(date '2026-12-02')`),
      /permission denied/,
      `${role} cannot execute chat_usage_day_members`,
    );
  } finally {
    await db.exec('reset role');
  }
}

// 5. Rollback drops the table, all 7 functions, and ONLY the 4 new indexes; re-apply restores them cleanly.
const ALL_FNS = [
  'record_chat_feature_usage',
  'chat_usage_feature_totals',
  'chat_usage_summary',
  'chat_usage_room_totals',
  'chat_usage_webinar_totals',
  'chat_usage_top_features',
  'chat_usage_day_members',
];
const NEW_INDEXES = [
  'chat_message_reaction_choices_updated_at_idx',
  'longboard_chat_reactions_updated_at_idx',
  'chat_stage_broadcasts_started_at_idx',
  'longboard_chat_direct_messages_created_at_idx',
];
await db.exec(down);
const afterDown = await one(`select to_regclass('public.chat_feature_usage_daily') t`);
eq(afterDown.t, null, 'rollback drops chat_feature_usage_daily');
const fnsAfterDown = await all(
  `select proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname = any($1::text[])`,
  [ALL_FNS],
);
eq(fnsAfterDown.length, 0, 'rollback drops all 7 functions');
const idxAfterDown = await all(
  `select indexname from pg_indexes where schemaname='public' and indexname = any($1::text[])`,
  [NEW_INDEXES],
);
eq(idxAfterDown.length, 0, 'rollback drops all 4 new date-range indexes');

// Bypass chat-mobile-fixture's duplicate-exec cache when re-applying after rollback.
await db.exec('-- re-apply\n' + up);
const fnsAfterUp = await all(
  `select proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname = any($1::text[]) order by proname`,
  [ALL_FNS],
);
eq(fnsAfterUp.length, 7, 're-apply restores all 7 functions');
const idxAfterUp = await all(
  `select indexname from pg_indexes where schemaname='public' and indexname = any($1::text[]) order by indexname`,
  [NEW_INDEXES],
);
eq(idxAfterUp.length, 4, 're-apply restores all 4 date-range indexes');
const afterUp = await one(`select public.record_chat_feature_usage($1::uuid, array['six-layout']::text[], $2::date) n`, [
  alice.id,
  day,
]);
eq(afterUp.n, 1, 're-apply works cleanly');

await db.close();
console.log(`PASS chat-feature-usage-database (${checks} checks)`);
process.exit(0);
