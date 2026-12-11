// #620 Studio member broadcasts database check (no migration needed — verifies existing
// chat_stage_broadcasts, chat_stage_attendees, chat_club_live, and chat_public_webinar_live
// work seamlessly with Studio watcher attendance identities `#5300000N` alongside `#0000000N`).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. join/leave with Studio seat `#53000001`/`#53000002` alongside StreamYard `#00000001`
//     (no collision, no double-count across seats);
//  2. chat_stage_attendee_sync does not prune Studio seats when given the union;
//  3. broadcast close trigger reconciles active `#5300000N` attendees with last_seen_at = ended_at;
//  4. chat_club_live() and chat_public_webinar_live() are true on an open broadcast row
//     (and false when stale > 15 min or ended).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-studio-broadcast-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };

const [alice, bob] = people.map((p) => p.id);
const memberOf = async (acct) => (await one('select id from longboard_chat_members where user_id=$1', [acct])).id;
const aliceMem = await memberOf(alice);
const bobMem = await memberOf(bob);
const stageSeat = (memId, n) => `${memId}#${n.toString(16).padStart(8, '0')}`;
const studioSeat = (memId, n) => `${memId}#53${n.toString(16).padStart(6, '0')}`;

const t0 = new Date('2026-12-11T15:00:00Z');
const at = (secs) => new Date(t0.getTime() + secs * 1000).toISOString();
const openBroadcast = async (id, room, startedIso) => {
  const res = (await one(`select public.chat_stage_broadcast_open($1,$2,$3,$4,$5) r`, [
    id, room, `🔴 ${room} is live now.`, startedIso, `The live video in ${room} has ended.`,
  ])).r;
  eq(res.posted, true, `broadcast ${id} opened in ${room}`);
};

// 1. Join/leave with Studio seats (#53000001, #53000002) alongside StreamYard seat (#00000001).
const b1 = randomUUID();
await openBroadcast(b1, 'main', at(0));

// studio-host is never accepted by the attendee RPC.
eq((await one(`select public.chat_stage_attendee_join('main','studio-host','Rob',$1) ok`, [at(5)])).ok, false, 'studio-host ignored');

// Bob joins via Studio seat 1 at +10s, opens StreamYard seat 1 at +30s, opens Studio seat 2 at +50s.
eq((await one(`select public.chat_stage_attendee_join('main',$1,'Bob',$2) ok`, [studioSeat(bobMem, 1), at(10)])).ok, true, 'Bob joins Studio seat 1');
eq((await one(`select public.chat_stage_attendee_join('main',$1,'Bob',$2) ok`, [stageSeat(bobMem, 1), at(30)])).ok, true, 'Bob also opens StreamYard seat 1');
eq((await one(`select public.chat_stage_attendee_join('main',$1,'Bob',$2) ok`, [studioSeat(bobMem, 2), at(50)])).ok, true, 'Bob opens Studio seat 2');

let bobRow = await one(`select active_seats,total_seconds,active_joined_at from chat_stage_attendees where notice_id=$1 and account_id=$2`, [b1, bob]);
eq([...bobRow.active_seats].sort(), [stageSeat(bobMem, 1), studioSeat(bobMem, 1), studioSeat(bobMem, 2)].sort(), 'all three non-colliding seats tracked simultaneously');
eq(bobRow.total_seconds, 0, 'still active: seconds not finalized yet');

// Bob leaves StreamYard seat 1 at +70s and Studio seat 2 at +90s -> still active on Studio seat 1!
eq((await one(`select public.chat_stage_attendee_leave('main',$1,$2) ok`, [stageSeat(bobMem, 1), at(70)])).ok, true, 'Bob leaves StreamYard seat 1');
eq((await one(`select public.chat_stage_attendee_leave('main',$1,$2) ok`, [studioSeat(bobMem, 2), at(90)])).ok, true, 'Bob leaves Studio seat 2');
bobRow = await one(`select active_seats,total_seconds,active_joined_at from chat_stage_attendees where notice_id=$1 and account_id=$2`, [b1, bob]);
eq(bobRow.active_seats, [studioSeat(bobMem, 1)], 'Studio seat 1 remains active');
ok(bobRow.active_joined_at !== null, 'active_joined_at kept while Studio seat 1 open');

// 2. chat_stage_attendee_sync with the union of StreamYard + Studio seats does NOT prune Studio seats,
//    and adds Alice who joined on Studio seat 1 with a missed join webhook.
const union = [studioSeat(bobMem, 1), studioSeat(aliceMem, 1)];
const activeCount = (await one(`select public.chat_stage_attendee_sync($1,$2::text[],$3) n`, [b1, union, at(110)])).n;
eq(activeCount, 2, 'sync keeps Bob on Studio seat 1 and adds Alice on Studio seat 1');
bobRow = await one(`select active_seats,total_seconds,active_joined_at from chat_stage_attendees where notice_id=$1 and account_id=$2`, [b1, bob]);
eq(bobRow.active_seats, [studioSeat(bobMem, 1)], 'Bob Studio seat 1 not pruned by union sync');
eq(bobRow.total_seconds, 0, 'Bob stretch continues unbroken');

// Bob leaves Studio seat 1 at +130s -> 120s watched total (no double-count across seats).
eq((await one(`select public.chat_stage_attendee_leave('main',$1,$2) ok`, [studioSeat(bobMem, 1), at(130)])).ok, true, 'Bob leaves Studio seat 1');
bobRow = await one(`select active_seats,total_seconds,active_joined_at from chat_stage_attendees where notice_id=$1 and account_id=$2`, [b1, bob]);
eq(bobRow.total_seconds, 120, 'Bob watched 120s without double counting');
eq(bobRow.active_seats, [], 'Bob has no active seats');
eq(bobRow.active_joined_at, null, 'Bob active_joined_at cleared');

// 3. Broadcast close trigger reconciles active Studio attendee (Alice: +110s to +310s = 200s).
const closed = (await one(`select public.chat_stage_broadcast_close($1,$2,$3) ok`, [b1, 'The live video in LB has ended.', at(310)])).ok;
eq(closed, true, 'broadcast closed');
const aliceRow = await one(`select display_name,total_seconds,active_seats,active_joined_at,last_seen_at from chat_stage_attendees where notice_id=$1 and account_id=$2`, [b1, alice]);
eq(aliceRow.total_seconds, 200, 'close trigger reconciled Alice Studio watch duration (200s)');
eq(aliceRow.active_seats, [], 'close trigger cleared Alice active_seats');
eq(aliceRow.active_joined_at, null, 'close trigger cleared Alice active_joined_at');
eq(new Date(aliceRow.last_seen_at).toISOString(), at(310), 'close trigger set Alice last_seen_at = ended_at');

// 4. chat_club_live() and chat_public_webinar_live() are true on an open broadcast row
//    (same table, no source marker) and false once stale (> 15 min) or closed.
const clubLive = async () => (await one('select public.chat_club_live() v')).v;
const pubLive = async () => (await one('select public.chat_public_webinar_live() v')).v;

eq(await clubLive(), false, 'chat_club_live() false before club broadcast opens');
eq(await pubLive(), false, 'chat_public_webinar_live() false before public-webinar opens');

const bClub = randomUUID();
const bPub = randomUUID();
const nowIso = new Date().toISOString();
await openBroadcast(bClub, 'club', nowIso);
await openBroadcast(bPub, 'public-webinar', nowIso);
eq(await clubLive(), true, 'chat_club_live() true on open club broadcast row');
eq(await pubLive(), true, 'chat_public_webinar_live() true on open public-webinar broadcast row');

// Stale > 15 min -> false; refreshed within 15 min -> true.
await db.query(`update chat_stage_broadcasts set last_live_at = now() - interval '16 minutes' where notice_id = any($1::uuid[])`, [[bClub, bPub]]);
eq(await clubLive(), false, 'chat_club_live() false when stale > 15 min');
eq(await pubLive(), false, 'chat_public_webinar_live() false when stale > 15 min');

await db.query(`update chat_stage_broadcasts set last_live_at = now() where notice_id = any($1::uuid[])`, [[bClub, bPub]]);
eq(await clubLive(), true, 'chat_club_live() true after 60s heartbeat refreshes last_live_at');
eq(await pubLive(), true, 'chat_public_webinar_live() true after 60s heartbeat refreshes last_live_at');

// Closing ends live chat in both rooms.
eq((await one(`select public.chat_stage_broadcast_close($1,$2,now()) ok`, [bClub, 'The live video in Booker Stock Club has ended.'])).ok, true, 'club broadcast closed');
eq((await one(`select public.chat_stage_broadcast_close($1,$2,now()) ok`, [bPub, 'The live video in Public Webinar has ended.'])).ok, true, 'public-webinar broadcast closed');
eq(await clubLive(), false, 'chat_club_live() false after broadcast closes');
eq(await pubLive(), false, 'chat_public_webinar_live() false after broadcast closes');

// Sanity check: both attendees exist cleanly for b1.
eq((await all(`select account_id from chat_stage_attendees where notice_id=$1`, [b1])).length, 2, 'b1 retains both attendees');

console.log(`chat-studio-broadcast-database: ${checks} checks passed`);
process.exit(0);
