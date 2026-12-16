// Rob Booker TV views and like / dislike database check (20270110120000_tv_views_likes.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic in-memory data only.
//  1. shape: the three tables, reaction check (-1 or 1 only), slug shape check, cascade from viewers;
//  2. tv_record_view: the first view counts; a second inside 6 hours does not; one 6 hours later
//     does; another viewer or another episode counts on its own; the viewer row is created on first
//     use and keeps the signed-in member id (a signed-out request never clears it);
//  3. tv_set_reaction: like, switch to dislike, clear (0 deletes the row); likes count only likes;
//  4. tv_stats: views and likes per episode, this viewer's own reactions, no dislike totals, and
//     no reactions at all for a viewer that is null;
//  5. row level security on with NO policies; anon and authenticated can neither read the tables
//     nor run the functions; service_role can;
//  6. rollback drops everything and the migration re-applies cleanly.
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
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const view = async (viewer, slug, member = null) => (await one('select public.tv_record_view($1::uuid,$2::uuid,$3::text) as r', [viewer, member, slug])).r;
const react = async (viewer, slug, reaction, member = null) => (await one('select public.tv_set_reaction($1::uuid,$2::uuid,$3::text,$4::smallint) as r', [viewer, member, slug, reaction])).r;
const stats = async (viewer) => (await one('select public.tv_stats($1::uuid) as r', [viewer])).r;

// 1. shape
eq((await all("select table_name from information_schema.tables where table_schema='public' and table_name like 'tv\\_%' order by 1")).map(r => r.table_name), ['tv_reactions', 'tv_viewers', 'tv_views'], 'three tables');
eq((await all("select column_name from information_schema.columns where table_schema='public' and table_name='tv_viewers' order by ordinal_position")).map(r => r.column_name), ['id', 'created_at', 'member_id'], 'viewer columns');
eq((await all("select count(*)::int as n from pg_constraint where conrelid='public.tv_viewers'::regclass and contype='f'"))[0].n, 0, 'no foreign key from tv_viewers (no tie to chat accounts)');

// 2. views
eq(await view(A, 'jacob-little', MEMBER), { counted: true, views: 1 }, 'first view counts');
eq(await view(A, 'jacob-little'), { counted: false, views: 1 }, 'second view inside 6 hours does not');
eq((await one('select member_id from tv_viewers where id=$1', [A])).member_id, MEMBER, 'viewer row created with the member id');
eq((await one('select member_id from tv_viewers where id=$1', [A])).member_id, MEMBER, 'a signed-out request keeps the member id');
eq(await view(B, 'jacob-little'), { counted: true, views: 2 }, 'another viewer counts');
eq(await view(A, 'isaac-le-maire'), { counted: true, views: 1 }, 'another episode counts');
await db.query("update tv_views set created_at=now()-interval '5 hours 59 minutes' where viewer_id=$1 and episode_slug='jacob-little'", [A]);
eq((await view(A, 'jacob-little')).counted, false, 'still inside 6 hours');
await db.query("update tv_views set created_at=now()-interval '6 hours 1 minute' where viewer_id=$1 and episode_slug='jacob-little'", [A]);
eq(await view(A, 'jacob-little'), { counted: true, views: 3 }, 'counts again after 6 hours');
await rejects(view(A, 'Bad Slug'), /tv_bad_episode/, 'bad slug refused');
await rejects(view(null, 'jacob-little'), /tv_viewer_required/, 'viewer required');

// 3. reactions
eq(await react(A, 'jacob-little', 1), { reaction: 1, likes: 1 }, 'like');
eq(await react(B, 'jacob-little', 1), { reaction: 1, likes: 2 }, 'second like');
eq(await react(A, 'jacob-little', -1), { reaction: -1, likes: 1 }, 'switch to dislike');
eq((await one("select reaction from tv_reactions where viewer_id=$1 and episode_slug='jacob-little'", [A])).reaction, -1, 'dislike stored');
eq(await react(B, 'jacob-little', 0), { reaction: 0, likes: 0 }, 'clear');
eq((await one("select count(*)::int as n from tv_reactions where viewer_id=$1", [B])).n, 0, 'clearing deletes the row');
await rejects(react(A, 'jacob-little', 2), /tv_bad_reaction|check/, 'reaction 2 refused');
await rejects(db.query("insert into tv_reactions(viewer_id,episode_slug,reaction) values($1,'x',0)", [A]), /check/, 'table check refuses 0');
const C = '44444444-4444-4444-8444-444444444444';
eq(await react(C, 'isaac-le-maire', 1, MEMBER), { reaction: 1, likes: 1 }, 'a reaction creates its viewer');

// 4. stats
eq(await stats(A), { views: { 'jacob-little': 3, 'isaac-le-maire': 1 }, likes: { 'isaac-le-maire': 1 }, mine: { 'jacob-little': -1 } }, 'stats for A (no dislike totals)');
eq((await stats(null)).mine, {}, 'no viewer, no reactions of its own');
eq((await stats(C)).mine, { 'isaac-le-maire': 1 }, 'C sees its like');

// 5. who can do what
const as = async (role, sql, args = []) => { await db.exec(`set role ${role}`); try { return await db.query(sql, args); } finally { await db.exec('reset role'); } };
for (const role of ['anon', 'authenticated']) {
  for (const t of ['tv_viewers', 'tv_views', 'tv_reactions']) await rejects(as(role, `select * from public.${t}`), /permission denied/, `${role} cannot read ${t}`);
  await rejects(as(role, 'select public.tv_stats(null)'), /permission denied/, `${role} cannot run tv_stats`);
  await rejects(as(role, "select public.tv_record_view($1,null,'jacob-little')", [A]), /permission denied/, `${role} cannot run tv_record_view`);
  await rejects(as(role, "select public.tv_set_reaction($1,null,'jacob-little',1::smallint)", [A]), /permission denied/, `${role} cannot run tv_set_reaction`);
}
ok((await as('service_role', 'select public.tv_stats(null) as r')).rows[0].r, 'service_role can read stats');
eq((await all("select relname from pg_class where relname in ('tv_viewers','tv_views','tv_reactions') and relrowsecurity order by 1")).map(r => r.relname), ['tv_reactions', 'tv_viewers', 'tv_views'], 'row level security on');
eq((await one("select count(*)::int as n from pg_policies where tablename like 'tv\\_%'")).n, 0, 'no policies');

// Cascade: deleting a viewer removes its views and reactions.
await db.query('delete from tv_viewers where id=$1', [C]);
eq((await one('select count(*)::int as n from tv_reactions where viewer_id=$1', [C])).n, 0, 'cascade');

// 6. rollback and re-apply
await db.exec(down);
eq((await all("select table_name from information_schema.tables where table_schema='public' and table_name like 'tv\\_%'")).length, 0, 'rollback drops the tables');
eq((await all("select proname from pg_proc where proname like 'tv\\_%'")).length, 0, 'rollback drops the functions');
// The fixture skips SQL it has already run; a trailing comment makes this a new text.
await db.exec(`${up}\n-- re-apply`);
eq(await view(A, 'jacob-little'), { counted: true, views: 1 }, 're-applied cleanly');

console.log(`PASS tv views and likes database: ${checks} checks (6-hour view rule, like/dislike/clear, stats without dislike totals, service role only, no policies, rollback clean)`);
process.exit(0);
