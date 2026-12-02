// #584 Calendar of Events built-in page migration check (20261212120000_chat_page_webinar_calendar.sql).
// Runs on the full migration chain from chat-mobile-fixture.mjs. Synthetic data only.
//  1. Fresh chain: kind check widened to include 'webinar-calendar', partial unique index present,
//     exactly one built-in 'Calendar of Events' page (slug 'calendar-of-events', position 50 after
//     Booker Tube at 40); rejects duplicate webinar-calendar, embed_url on it, and links on it;
//  2. Empty links page named 'Calendar of Events' (case-insensitive) is converted in place
//     (same id and position; kind='webinar-calendar', built_in=true, slug='calendar-of-events');
//  3. Links page named 'Calendar of Events' WITH a link in chat_page_links is left completely alone
//     (links intact) and a new built-in webinar-calendar page is inserted after Booker Tube;
//  4. Running the migration twice in a row changes nothing (idempotent);
//  5. Rollback turns the webinar-calendar page back into an empty links page without deleting it,
//     restores the prior kind check and drops the unique index; re-applying converts it back in place;
//  6. Rollback followed by a member adding a link to the rolled-back page, then re-apply, leaves the
//     member's links page untouched and inserts a new built-in webinar-calendar page without conflict.
//
// Usage: node scripts/tests/chat-page-webinar-calendar-database.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-page-webinar-calendar-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20261212120000_chat_page_webinar_calendar';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const kindCheck = async () =>
  (await one(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.chat_pages'::regclass and conname='chat_pages_kind_check'`))?.d;

const [alice] = people.map((p) => p.member.id);

// 1. Fresh chain assertions.
eq(
  await kindCheck(),
  "CHECK ((kind = ANY (ARRAY['embed'::text, 'links'::text, 'my-links'::text, 'video-picks'::text, 'webinar-calendar'::text])))",
  'kind check widened to include webinar-calendar',
);
eq(
  (await one(`select count(*)::int n from pg_constraint where conrelid='public.chat_pages'::regclass and contype='c' and pg_get_constraintdef(oid) like '%my-links%'`)).n,
  1,
  'exactly one kind check constraint',
);
eq(
  (await one(`select count(*)::int n from pg_indexes where indexname='chat_pages_one_webinar_calendar'`)).n,
  1,
  'partial unique index exists',
);

const initialRows = await all(`select id, slug, name, kind, position, built_in, status, embed_url from chat_pages where kind='webinar-calendar'`);
eq(initialRows.length, 1, 'exactly one webinar-calendar page inserted on fresh DB');
eq(
  {
    slug: initialRows[0].slug,
    name: initialRows[0].name,
    kind: initialRows[0].kind,
    position: initialRows[0].position,
    built_in: initialRows[0].built_in,
    status: initialRows[0].status,
    embed_url: initialRows[0].embed_url,
  },
  {
    slug: 'calendar-of-events',
    name: 'Calendar of Events',
    kind: 'webinar-calendar',
    position: 50,
    built_in: true,
    status: 'approved',
    embed_url: null,
  },
  'fresh insert has expected slug, name, kind, position (50, after Booker Tube at 40), built_in=true',
);

// Constraint checks as service_role.
await db.exec('set role service_role');
await rejects(
  db.query(`insert into chat_pages(slug,name,kind) values('second-cal','Second Calendar','webinar-calendar')`),
  /chat_pages_one_webinar_calendar/,
  'at most one webinar-calendar page',
);
await rejects(
  db.query(`insert into chat_pages(slug,name,kind,embed_url) values('bad-cal','Bad','webinar-calendar','https://example.test/')`),
  /chat_pages_embed_url/,
  'no embed_url allowed on webinar-calendar',
);
await rejects(
  db.query(`insert into chat_page_links(page_id,title,url) select id,'A link','https://example.test/' from chat_pages where kind='webinar-calendar'`),
  /chat_page_not_a_list/,
  'links cannot be added to webinar-calendar page',
);
await db.exec('reset role');

// 2. Running the migration a second time changes nothing (idempotent).
const snapshotBefore = await all(`select id, slug, name, kind, position, built_in, status from chat_pages order by position, id`);
await db.exec(up + '\n-- idempotent rerun 1');
const snapshotAfter = await all(`select id, slug, name, kind, position, built_in, status from chat_pages order by position, id`);
eq(snapshotAfter, snapshotBefore, 'running migration twice changes nothing');

// 3. Rollback turns it back into an empty links page without deleting it; re-apply converts it back in place.
await db.exec(down + '\n-- rollback 1');
eq((await one(`select count(*)::int n from chat_pages where kind='webinar-calendar'`)).n, 0, 'no webinar-calendar rows after rollback');
const rolledBack = await one(`select id, slug, name, kind, position, built_in from chat_pages where id=$1`, [initialRows[0].id]);
eq(
  rolledBack,
  { id: initialRows[0].id, slug: 'calendar-of-events', name: 'Calendar of Events', kind: 'links', position: 50, built_in: false },
  'rollback converts webinar-calendar row into an empty links page without deleting it',
);
eq(
  await kindCheck(),
  "CHECK ((kind = ANY (ARRAY['embed'::text, 'links'::text, 'my-links'::text, 'video-picks'::text])))",
  'rollback restores 4-kind check constraint',
);
eq((await one(`select count(*)::int n from pg_indexes where indexname='chat_pages_one_webinar_calendar'`)).n, 0, 'rollback drops unique index');
// Running rollback twice is harmless.
await db.exec(down + '\n-- rollback 2');
checks++;

// Re-apply converts the rolled-back row back in place.
await db.exec(up + '\n-- reapply after rollback 1');
const reapplied = await one(`select id, slug, name, kind, position, built_in from chat_pages where kind='webinar-calendar'`);
eq(reapplied, { id: initialRows[0].id, slug: 'calendar-of-events', name: 'Calendar of Events', kind: 'webinar-calendar', position: 50, built_in: true }, 're-apply converts the empty links page back in place');

// 4. Production case: an admin-created empty links page named 'calendar of events' (case-insensitive, random suffix, custom position) is converted in place.
await db.exec(down + '\n-- rollback for prod empty-links case');
await db.query(`delete from chat_pages where id=$1`, [initialRows[0].id]);
const prodEmpty = await one(
  `insert into chat_pages(slug, name, kind, position, built_in, created_by)
   values('calendar-of-events-a1b2c3', 'calendar of events', 'links', 77, false, $1)
   returning id`,
  [alice],
);
await db.exec(up + '\n-- apply on prod empty-links case');
const converted = await all(`select id, slug, name, kind, position, built_in from chat_pages where kind='webinar-calendar'`);
eq(converted.length, 1, 'exactly one webinar-calendar page after converting empty links page');
eq(converted[0].id, prodEmpty.id, 'existing empty Calendar of Events links page was converted in place (same id)');
eq(converted[0].slug, 'calendar-of-events', 'converted row gets canonical slug calendar-of-events');
eq(converted[0].built_in, true, 'converted row becomes built_in=true');
eq(converted[0].position, 77, 'converted row keeps its original position');
eq((await one(`select count(*)::int n from chat_pages where lower(btrim(name))='calendar of events'`)).n, 1, 'no duplicate row created');

// 5. Non-empty links page named 'Calendar of Events' (WITH a link) is left alone and a new built-in page is inserted.
await db.exec(down + '\n-- rollback for non-empty links case');
await db.query(`delete from chat_pages where id=$1`, [prodEmpty.id]);
const prodWithLink = await one(
  `insert into chat_pages(slug, name, kind, position, built_in, created_by)
   values('calendar-of-events-def456', 'Calendar of Events', 'links', 88, false, $1)
   returning id`,
  [alice],
);
const memberLink = await one(
  `insert into chat_page_links(page_id, title, url, added_by)
   values($1, 'Member saved link', 'https://example.test/events', $2)
   returning id`,
  [prodWithLink.id, alice],
);
await db.exec(up + '\n-- apply on non-empty links case');
const untouchedLinksPage = await one(`select id, slug, name, kind, position, built_in from chat_pages where id=$1`, [prodWithLink.id]);
eq(
  untouchedLinksPage,
  { id: prodWithLink.id, slug: 'calendar-of-events-def456', name: 'Calendar of Events', kind: 'links', position: 88, built_in: false },
  'links page with a link is left completely untouched',
);
eq((await one(`select count(*)::int n from chat_page_links where id=$1`, [memberLink.id])).n, 1, 'member link is preserved');
const insertedBuiltIn = await all(`select id, slug, name, kind, position, built_in from chat_pages where kind='webinar-calendar'`);
eq(insertedBuiltIn.length, 1, 'a new built-in webinar-calendar page was inserted');
ok(insertedBuiltIn[0].id !== prodWithLink.id, 'new built-in page is a separate row');
eq(insertedBuiltIn[0].slug, 'calendar-of-events', 'new built-in page has slug calendar-of-events');
eq(insertedBuiltIn[0].position, 50, 'new built-in page sits at position 50 (after Booker Tube at 40)');
eq(insertedBuiltIn[0].built_in, true, 'new built-in page has built_in=true');

// Running migration again on this state is still a no-op.
const beforeNoop = await all(`select id, slug, kind, position, built_in from chat_pages order by position, id`);
await db.exec(up + '\n-- idempotent rerun 2');
eq(await all(`select id, slug, kind, position, built_in from chat_pages order by position, id`), beforeNoop, 'second run with non-empty links page changes nothing');

// 6. Rollback -> member adds a link to the rolled-back calendar-of-events page -> re-apply preserves link and inserts built-in without slug crash.
await db.exec(down + '\n-- rollback for slug collision case');
await db.query(
  `insert into chat_page_links(page_id, title, url, added_by) values($1, 'Added after rollback', 'https://example.test/after', $2)`,
  [insertedBuiltIn[0].id, alice],
);
await db.exec(up + '\n-- reapply after link added to rolled-back row');
const rolledBackStillLinks = await one(`select kind, built_in from chat_pages where id=$1`, [insertedBuiltIn[0].id]);
eq(rolledBackStillLinks, { kind: 'links', built_in: false }, 'rolled-back page with new link is left as a links page');
const newCal = await all(`select id, slug, kind, built_in from chat_pages where kind='webinar-calendar'`);
eq(newCal.length, 1, 'new built-in webinar-calendar page inserted cleanly without slug collision');
ok(newCal[0].id !== insertedBuiltIn[0].id, 'separate row created when prior slug is occupied by a non-empty links page');

console.log(`PASS: chat-page-webinar-calendar database (${checks} checks)`);
process.exit(0);
