// #619 Member city and time zone: in-memory database check on the full migration chain from the
// mobile fixture (synthetic data only, never touches a real database).
// Checks:
//  - a member can set, update and clear their own place_id, place_name, time_zone and show_city
//  - constraints enforce paired place_id/place_name, show_city requires place_id, and shape/length
//  - another authenticated member cannot read time_zone, place_id, show_city or hidden place_name
//  - public city lookup exposes place_name ONLY when show_city is true (never time_zone/place_id)
//  - existing member-list / tag RPCs do not leak the new columns
//  - anon cannot read any of it or call the functions
//  - rollback removes the columns/functions cleanly and re-applying works
// Usage: node scripts/tests/chat-member-location-database.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-member-location-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try {
  ({ db, people } = await import(target.href));
} finally {
  await unlink(target);
}

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => {
  assert.deepEqual(a, b, m);
  checks++;
};
const rejects = async (p, re, m) => {
  await assert.rejects(p, re, m);
  checks++;
};

const [alice, bob] = people;
const aliceId = alice.member.id;
const bobId = bob.member.id;

const asRole = async (role, person, fn) => {
  await db.exec(`reset role; set role ${role}`);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [person?.id || '']);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
  }
};

// 1. Default values for existing members: null / false / profile_revision = 0.
eq(
  await one('select place_id, place_name, time_zone, show_city, profile_revision::int from longboard_chat_members where id=$1', [aliceId]),
  { place_id: null, place_name: null, time_zone: null, show_city: false, profile_revision: 0 },
  'defaults for existing members',
);

// 2. Function privileges: service_role only (anon and authenticated have no execute).
for (const role of ['anon', 'authenticated']) {
  eq(
    (await one(`select has_function_privilege($1, 'public.chat_member_set_location(uuid,text,text,text,boolean)', 'execute') e`, [role])).e,
    false,
    `${role} cannot call chat_member_set_location`,
  );
  eq(
    (await one(`select has_function_privilege($1, 'public.chat_member_public_cities(uuid[])', 'execute') e`, [role])).e,
    false,
    `${role} cannot call chat_member_public_cities`,
  );
}
eq(
  (await one(`select has_table_privilege('anon', 'public.longboard_chat_members', 'select') s`)).s,
  false,
  'anon cannot read longboard_chat_members',
);

// 3. Service role sets Alice's city + time zone with show_city = false first.
const setLoc = (account, placeId, placeName, tz, show) =>
  asRole('service_role', null, () =>
    one('select public.chat_member_set_location($1,$2,$3,$4,$5) r', [account, placeId, placeName, tz, show]),
  );

const savedHidden = (await setLoc(alice.id, 'tx:austin', 'Austin, TX', 'America/Chicago', false)).r;
eq(savedHidden.place_id, 'tx:austin', 'place_id saved');
eq(savedHidden.place_name, 'Austin, TX', 'place_name saved');
eq(savedHidden.time_zone, 'America/Chicago', 'time_zone saved');
eq(savedHidden.show_city, false, 'show_city false');
eq(savedHidden.profile_revision, 1, 'profile_revision incremented to 1');

// Alice (as authenticated) can read her own values, but cannot update the table directly.
const aliceOwn = await asRole('authenticated', alice, () =>
  rows('select id, place_id, place_name, time_zone, show_city from longboard_chat_members'),
);
eq(aliceOwn, [
  { id: aliceId, place_id: 'tx:austin', place_name: 'Austin, TX', time_zone: 'America/Chicago', show_city: false },
], 'alice reads only her own row');

await rejects(
  asRole('authenticated', alice, () =>
    db.query(`update longboard_chat_members set time_zone='UTC' where id=$1`, [aliceId]),
  ),
  /permission denied/,
  'authenticated cannot update longboard_chat_members directly',
);

// Bob (as authenticated) cannot read Alice's row at all (no time_zone, place_id, place_name, show_city).
const bobSeesAlice = await asRole('authenticated', bob, () =>
  rows('select id, place_id, place_name, time_zone, show_city from longboard_chat_members where id=$1', [aliceId]),
);
eq(bobSeesAlice, [], 'bob cannot read alice row via RLS');

// Anon cannot read longboard_chat_members or call public cities.
await rejects(
  asRole('anon', null, () => db.query('select place_name from longboard_chat_members')),
  /permission denied/,
  'anon denied on longboard_chat_members',
);
await rejects(
  asRole('anon', null, () => db.query('select * from public.chat_member_public_cities($1)', [[aliceId]])),
  /permission denied/,
  'anon denied on chat_member_public_cities',
);

// 4. Public cities: hidden while show_city = false, visible ONLY as (member_id, place_name) when true.
const pubHidden = await asRole('service_role', null, () =>
  rows('select * from public.chat_member_public_cities($1)', [[aliceId, bobId]]),
);
eq(pubHidden, [], 'hidden when show_city is false');

await setLoc(alice.id, 'tx:austin', 'Austin, TX', 'America/Chicago', true);
const pubShown = await asRole('service_role', null, () =>
  rows('select * from public.chat_member_public_cities($1)', [[aliceId, bobId]]),
);
eq(pubShown, [{ member_id: aliceId, place_name: 'Austin, TX' }], 'place_name visible only when show_city is true');
eq(Object.keys(pubShown[0]).sort(), ['member_id', 'place_name'], 'never exposes time_zone or place_id');

// 5. Non-US member: Bob sets time_zone without a city (show_city forced false).
const bobSaved = (await setLoc(bob.id, null, null, 'Europe/London', true)).r;
eq(bobSaved.place_id, null, 'bob has no place_id');
eq(bobSaved.place_name, null, 'bob has no place_name');
eq(bobSaved.time_zone, 'Europe/London', 'bob saved Europe/London');
eq(bobSaved.show_city, false, 'show_city forced false with no city');

// 6. Existing member-returning RPCs do not leak the new columns.
const dmDir = await rows("select * from public.longboard_chat_dm_directory($1, 'Al')", [bob.id]);
eq(dmDir.length > 0, true, 'dm directory returns alice');
for (const col of ['place_id', 'place_name', 'time_zone', 'show_city', 'profile_revision']) {
  eq(col in dmDir[0], false, `dm directory does not expose ${col}`);
}
const roomMembers = await rows("select * from public.longboard_chat_room_members($1, 'social', null, '')", [bob.id]);
eq(roomMembers.length > 0, true, 'room members returns rows');
for (const col of ['place_id', 'place_name', 'time_zone', 'show_city', 'profile_revision']) {
  eq(col in roomMembers[0], false, `room members does not expose ${col}`);
}

// 7. Constraints reject malformed values directly in SQL.
await rejects(
  db.query(`update longboard_chat_members set place_id='BAD' where id=$1`, [bobId]),
  /check/i,
  'rejects malformed place_id',
);
await rejects(
  db.query(`update longboard_chat_members set time_zone='bad zone!' where id=$1`, [bobId]),
  /check/i,
  'rejects malformed time_zone',
);
await rejects(
  db.query(`update longboard_chat_members set show_city=true where id=$1`, [bobId]),
  /check/i,
  'rejects show_city=true without place_id',
);
await rejects(
  db.query(`update longboard_chat_members set place_id='tx:austin', place_name=null where id=$1`, [bobId]),
  /check/i,
  'rejects unpaired place_id/place_name',
);
await rejects(
  setLoc('99999999-9999-4999-8999-999999999999', null, null, 'UTC', false),
  /member_required/,
  'unknown account rejected',
);

// 8. Clearing sets all three back to null/false and bumps profile_revision.
const cleared = (await setLoc(alice.id, null, null, null, false)).r;
eq(
  {
    place_id: cleared.place_id,
    place_name: cleared.place_name,
    time_zone: cleared.time_zone,
    show_city: cleared.show_city,
    profile_revision: cleared.profile_revision,
  },
  { place_id: null, place_name: null, time_zone: null, show_city: false, profile_revision: 3 },
  'clearing resets all fields and increments profile_revision',
);
eq(
  await asRole('service_role', null, () => rows('select * from public.chat_member_public_cities($1)', [[aliceId]])),
  [],
  'cleared city no longer visible to others',
);

// 9. Rollback removes columns and functions cleanly, and re-applying works.
const up = await readFile(`${root}supabase/migrations/20261223120000_chat_member_location.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/20261223120000_chat_member_location.down.sql`, 'utf8');

await db.exec(down);
eq(
  await rows(
    `select column_name from information_schema.columns where table_schema='public' and table_name='longboard_chat_members' and column_name in ('place_id','place_name','time_zone','show_city','profile_revision')`,
  ),
  [],
  'columns removed by rollback',
);
eq(
  await rows(`select proname from pg_proc where proname in ('chat_member_set_location','chat_member_public_cities')`),
  [],
  'functions removed by rollback',
);

await db.exec(`${up}\n-- re-apply`);
const reapplied = (await setLoc(alice.id, 'tx:austin', 'Austin, TX', 'America/Chicago', true)).r;
eq(reapplied.place_name, 'Austin, TX', 'works after re-apply');
eq(
  await asRole('service_role', null, () => rows('select * from public.chat_member_public_cities($1)', [[aliceId]])),
  [{ member_id: aliceId, place_name: 'Austin, TX' }],
  'public cities works after re-apply',
);

console.log(`PASS chat-member-location-database (${checks} checks)`);
process.exit(0);
