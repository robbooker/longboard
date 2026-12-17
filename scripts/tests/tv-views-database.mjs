// Rob Booker TV views and like / dislike database check (20270110120000_tv_views_likes.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic in-memory data only.
//  1. shape: four tables, reaction check (-1 or 1 only), slug and address-hash shape checks, no
//     foreign key to chat accounts;
//  2. viewers: only tv_stats() creates one; views and reactions from an unknown viewer are refused
//     and write nothing; the signed-in member id is kept (a signed-out request never clears it);
//  3. tv_record_view: the first view counts; a second inside 6 hours does not, from the same
//     viewer OR from another viewer on the same address; one 6 hours later does; another address
//     or another episode counts on its own;
//  4. tv_set_reaction: like, switch to dislike, clear (0 deletes the row); at most 3 likes and 3
//     dislikes per address per episode count, more are stored but never counted;
//  5. totals: tv_episode_counts matches the rows (also after deletes and the viewer cascade);
//     tv_stats reads views and likes from it, this viewer's own reactions, no dislike totals;
//  6. row level security on with NO policies; anon and authenticated can neither read the tables
//     nor run the functions; service_role can run only the three public functions;
//  7. rollback drops everything and the migration re-applies cleanly.
// Usage: node scripts/tests/tv-views-database.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.tv-views-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try { ({ db } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20270110120000_tv_views_likes';
// Other TV features' tables and functions (20270113120000_tv_subscribers.sql), left out of the
// checks below, which are about this migration's own.
const OTHER = "'tv_subscribers','tv_confirm_sends','tv_subscriber_sends','tv_subscribe_request','tv_subscribe_release','tv_subscribe_confirm','tv_unsubscribe','tv_claim_episode_send','tv_finish_episode_send'";
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '44444444-4444-4444-8444-444444444444';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const UNKNOWN = '55555555-5555-4555-8555-555555555555';
const IP1 = 'a'.repeat(64);
const IP2 = 'b'.repeat(64);
const view = async (viewer, slug, ip = IP1, member = null) => (await one('select public.tv_record_view($1::uuid,$2::uuid,$3::text,$4::text) as r', [viewer, member, ip, slug])).r;
const react = async (viewer, slug, reaction, ip = IP1, member = null) => (await one('select public.tv_set_reaction($1::uuid,$2::uuid,$3::text,$4::text,$5::smallint) as r', [viewer, member, ip, slug, reaction])).r;
const stats = async (viewer, fresh = null, member = null) => (await one('select public.tv_stats($1::uuid,$2::uuid,$3::uuid) as r', [viewer, fresh, member])).r;
const count = async (sql, args = []) => (await one(`select count(*)::int as n from ${sql}`, args)).n;
const totals = async (slug) => (await one('select views::int, likes::int, dislikes::int from tv_episode_counts where episode_slug=$1', [slug])) ?? null;
const rowTotals = async (slug) => one(`select
  (select count(*)::int from tv_views where episode_slug=$1) as views,
  (select count(*)::int from tv_reactions where episode_slug=$1 and counted and reaction=1) as likes,
  (select count(*)::int from tv_reactions where episode_slug=$1 and counted and reaction=-1) as dislikes`, [slug]);

// 1. shape
eq((await all(`select table_name from information_schema.tables where table_schema='public' and table_name like 'tv\\_%' and table_name not in (${OTHER}) order by 1`)).map(r => r.table_name), ['tv_episode_counts', 'tv_reactions', 'tv_viewers', 'tv_views'], 'four tables');
eq((await all("select column_name from information_schema.columns where table_schema='public' and table_name='tv_viewers' order by ordinal_position")).map(r => r.column_name), ['id', 'created_at', 'member_id'], 'viewer columns');
eq((await all("select count(*)::int as n from pg_constraint where conrelid='public.tv_viewers'::regclass and contype='f'"))[0].n, 0, 'no foreign key from tv_viewers (no tie to chat accounts)');

// 2. viewers
eq(await view(UNKNOWN, 'jacob-little'), { error: 'unknown_viewer' }, 'a view from an unknown viewer is refused');
eq(await react(UNKNOWN, 'jacob-little', 1), { error: 'unknown_viewer' }, 'a reaction from an unknown viewer is refused');
eq(await count('tv_viewers'), 0, 'refused requests create no viewer');
eq(await count('tv_views') + await count('tv_reactions'), 0, 'refused requests write nothing');
eq((await stats(null)).viewer, null, 'stats without a cookie or a new id: no viewer');
eq(await count('tv_viewers'), 0, 'and no row');
eq((await stats(null, A, MEMBER)).viewer, A, 'stats creates the new viewer');
eq((await stats(UNKNOWN, B)).viewer, B, 'an unknown cookie id is replaced by the new one');
eq(await count('tv_viewers where id=$1', [UNKNOWN]), 0, 'the unknown id is never stored');
eq((await stats(A, C)).viewer, A, 'a known viewer keeps its id');
eq(await count('tv_viewers where id=$1', [C]), 0, 'no new viewer for a known one');
eq((await one('select member_id from tv_viewers where id=$1', [A])).member_id, MEMBER, 'viewer row keeps the member id');
await stats(A);
await view(A, 'jesse-livermore', IP2);
eq((await one('select member_id from tv_viewers where id=$1', [A])).member_id, MEMBER, 'a signed-out request keeps the member id');
await db.query("delete from tv_views");
eq((await totals('jesse-livermore')).views, 0, 'deleting a view takes it off the total');
await stats(null, C);

// 3. views
eq(await view(A, 'jacob-little'), { counted: true, views: 1 }, 'first view counts');
eq(await view(A, 'jacob-little'), { counted: false, views: 1 }, 'second view inside 6 hours does not');
eq(await view(B, 'jacob-little'), { counted: false, views: 1 }, 'another viewer on the same address inside 6 hours does not');
eq(await view(B, 'jacob-little', IP2), { counted: true, views: 2 }, 'another viewer on another address counts');
eq(await view(A, 'jacob-little', IP2), { counted: false, views: 2 }, 'the same viewer on another address does not');
eq(await view(A, 'isaac-le-maire'), { counted: true, views: 1 }, 'another episode counts');
await db.query("update tv_views set created_at=now()-interval '5 hours 59 minutes' where episode_slug='jacob-little'");
eq((await view(C, 'jacob-little')).counted, false, 'still inside 6 hours for the address');
await db.query("update tv_views set created_at=now()-interval '6 hours 1 minute' where episode_slug='jacob-little'");
eq(await view(C, 'jacob-little'), { counted: true, views: 3 }, 'counts again after 6 hours');
await rejects(view(A, 'Bad Slug'), /tv_bad_episode/, 'bad slug refused');
await rejects(view(A, 'jacob-little', 'not-a-hash'), /tv_bad_ip_hash/, 'bad address hash refused');
await rejects(view(A, 'jacob-little', null), /tv_bad_ip_hash/, 'address hash required');
await rejects(view(null, 'jacob-little'), /tv_viewer_required/, 'viewer required');

// 4. reactions
eq(await react(A, 'jacob-little', 1), { reaction: 1, counted: true, likes: 1 }, 'like');
eq(await react(B, 'jacob-little', 1, IP2), { reaction: 1, counted: true, likes: 2 }, 'second like');
eq(await react(A, 'jacob-little', -1), { reaction: -1, counted: true, likes: 1 }, 'switch to dislike');
eq((await one("select reaction from tv_reactions where viewer_id=$1 and episode_slug='jacob-little'", [A])).reaction, -1, 'dislike stored');
eq(await react(B, 'jacob-little', 0, IP2), { reaction: 0, counted: false, likes: 0 }, 'clear');
eq(await count('tv_reactions where viewer_id=$1', [B]), 0, 'clearing deletes the row');
await rejects(react(A, 'jacob-little', 2), /tv_bad_reaction|check/, 'reaction 2 refused');
await rejects(db.query("insert into tv_reactions(viewer_id,episode_slug,reaction,ip_hash) values($1,'x',0,$2)", [A, IP1]), /check/, 'table check refuses 0');
eq(await react(C, 'isaac-le-maire', 1, IP1, MEMBER), { reaction: 1, counted: true, likes: 1 }, 'a like from a known viewer');
eq((await one('select member_id from tv_viewers where id=$1', [C])).member_id, MEMBER, 'a reaction notes the member');
// The address cap: 3 likes and 3 dislikes per address per episode count; more never do.
const many = [];
for (let i = 0; i < 6; i++) {
  const id = `66666666-6666-4666-8666-${String(i).padStart(12, '0')}`;
  many.push(id);
  await stats(null, id);
}
const capped = [];
for (const id of many) capped.push(await react(id, 'jesse-livermore', 1, IP2));
eq(capped.map(r => r.counted), [true, true, true, false, false, false], 'only 3 likes from one address count');
eq(capped.at(-1).likes, 3, 'likes stop at 3 for one address');
eq((await react(many[5], 'jesse-livermore', 1, IP2)).counted, false, 'repeating an uncounted like still does not count');
eq((await react(many[0], 'jesse-livermore', 1, IP2)).counted, true, 'repeating a counted like keeps it counted');
eq((await stats(many[5])).mine, { 'jesse-livermore': 1 }, 'an uncounted like still shows as the viewer\'s own');
eq((await react(many[1], 'jesse-livermore', -1, IP2)), { reaction: -1, counted: true, likes: 2 }, 'a like turned dislike frees a like place but does not promote others');
eq((await react(many[3], 'jesse-livermore', 1, IP2)).counted, false, 'an uncounted like stays uncounted when repeated');
eq((await react(many[4], 'jesse-livermore', -1, IP2)).counted, true, 'dislikes have their own 3: the second');
eq((await react(many[5], 'jesse-livermore', -1, IP2)).counted, true, 'the third dislike counts');
eq((await react(many[2], 'jesse-livermore', -1, IP2)), { reaction: -1, counted: false, likes: 1 }, 'a fourth dislike from one address does not count (and its old like is gone)');
eq((await react(many[3], 'jesse-livermore', -1, IP1)).counted, true, 'from another address a dislike counts');
eq((await totals('jesse-livermore')), { views: 0, likes: 1, dislikes: 4 }, 'totals after the cap: likes and dislikes');
eq(await totals('jesse-livermore'), { ...(await rowTotals('jesse-livermore')) }, 'totals match the counted rows');

// 5. totals and stats
eq(await stats(A), { viewer: A, views: { 'jacob-little': 3, 'isaac-le-maire': 1 }, likes: { 'isaac-le-maire': 1, 'jesse-livermore': 1 }, mine: { 'jacob-little': -1 } }, 'stats for A (no dislike totals)');
eq((await stats(null)).mine, {}, 'no viewer, no reactions of its own');
eq((await stats(C)).mine, { 'isaac-le-maire': 1 }, 'C sees its like');
for (const slug of ['jacob-little', 'isaac-le-maire', 'jesse-livermore']) eq(await totals(slug), await rowTotals(slug), `${slug}: totals match the rows`);
// Totals come from tv_episode_counts, not from counting rows.
await db.query("update tv_episode_counts set views=1000 where episode_slug='isaac-le-maire'");
eq((await stats(null)).views['isaac-le-maire'], 1000, 'stats reads the totals table');
await db.query("update tv_episode_counts set views=1 where episode_slug='isaac-le-maire'");

// 6. who can do what
const as = async (role, sql, args = []) => { await db.exec(`set role ${role}`); try { return await db.query(sql, args); } finally { await db.exec('reset role'); } };
for (const role of ['anon', 'authenticated']) {
  for (const t of ['tv_viewers', 'tv_views', 'tv_reactions', 'tv_episode_counts']) await rejects(as(role, `select * from public.${t}`), /permission denied/, `${role} cannot read ${t}`);
  await rejects(as(role, 'select public.tv_stats(null,null,null)'), /permission denied/, `${role} cannot run tv_stats`);
  await rejects(as(role, "select public.tv_record_view($1,null,$2,'jacob-little')", [A, IP1]), /permission denied/, `${role} cannot run tv_record_view`);
  await rejects(as(role, "select public.tv_set_reaction($1,null,$2,'jacob-little',1::smallint)", [A, IP1]), /permission denied/, `${role} cannot run tv_set_reaction`);
}
for (const role of ['anon', 'authenticated', 'service_role']) {
  await rejects(as(role, "select public.tv_bump_counts('jacob-little',100,0,0)"), /permission denied/, `${role} cannot change totals directly`);
  await rejects(as(role, 'select public.tv_known_viewer($1,null)', [A]), /permission denied/, `${role} cannot run tv_known_viewer`);
}
ok((await as('service_role', 'select public.tv_stats(null,null,null) as r')).rows[0].r, 'service_role can read stats');
eq((await as('service_role', "select public.tv_record_view($1,null,$2,'isaac-le-maire') as r", [B, IP2])).rows[0].r, { counted: true, views: 2 }, 'service_role can record a view (the triggers run for it)');
eq((await all("select relname from pg_class where relname in ('tv_viewers','tv_views','tv_reactions','tv_episode_counts') and relrowsecurity order by 1")).map(r => r.relname), ['tv_episode_counts', 'tv_reactions', 'tv_viewers', 'tv_views'], 'row level security on');
eq((await one("select count(*)::int as n from pg_policies where tablename like 'tv\\_%'")).n, 0, 'no policies');

// Cascade: deleting a viewer removes its views and reactions, and the totals follow.
await db.query('delete from tv_viewers where id=$1', [C]);
eq(await count('tv_reactions where viewer_id=$1', [C]), 0, 'cascade');
for (const slug of ['jacob-little', 'isaac-le-maire', 'jesse-livermore']) eq(await totals(slug), await rowTotals(slug), `${slug}: totals follow the cascade`);

// 7. rollback and re-apply
await db.exec(down);
eq((await all(`select table_name from information_schema.tables where table_schema='public' and table_name like 'tv\\_%' and table_name not in (${OTHER})`)).length, 0, 'rollback drops the tables');
eq((await all(`select proname from pg_proc where proname like 'tv\\_%' and proname not in (${OTHER})`)).length, 0, 'rollback drops the functions');
// The fixture skips SQL it has already run; a trailing comment makes this a new text.
await db.exec(`${up}\n-- re-apply`);
await stats(null, A);
eq(await view(A, 'jacob-little'), { counted: true, views: 1 }, 're-applied cleanly');

console.log(`PASS tv views and likes database: ${checks} checks (known viewers only, 6-hour view rule per viewer and per address, 3-per-address reaction cap, totals table, stats without dislike totals, service role only, no policies, rollback clean)`);
process.exit(0);
