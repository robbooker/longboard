// #628 Gainers Table sidebar pin database check (20261229120000_chat_pin_gainers_table.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic in-memory data only.
//  1. Security attributes, single unambiguous function signature, and role privileges (service_role only).
//  2. chat_conversation_pins_room_slug_check is untouched; page_slug and target checks reject bad rows.
//  3. Pin, list, idempotent repeat pin, insertion order alongside room/DM pins, and unpin.
//  4. Account isolation: pinning/unpinning for one member does not affect another member.
//  5. Access enforcement: accounts without gainers access (public-webinar-only, rockwell-only,
//     reader-only, revoked gainers) are refused; revoking gainers drops the page pin from the list.
//  6. Old 1-arg and 4-arg positional and named-parameter PostgREST calls remain unambiguous and unchanged.
//  7. 50-pin limit applies across rooms, DMs and page pins.
//  8. Idempotent second apply, rollback, and clean re-apply.
//  9. The later pinned-apps migration (20270201120000_chat_pin_app_pages.sql): see check 9 below.
// Usage: node scripts/tests/chat-pin-gainers-table-database.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + '\nexport { db, people };';
const target = new URL(`.chat-pin-gainers-table-db-${process.pid}.mjs`, import.meta.url);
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

const NAME = '20261229120000_chat_pin_gainers_table';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

// The chain also holds the later 20270201120000_chat_pin_app_pages.sql (pinned apps). Checks 1 to 8
// are about this migration as it was, so that one is rolled back first; check 9 applies it again.
const APPS = '20270201120000_chat_pin_app_pages';
const appsUp = await readFile(`${root}supabase/migrations/${APPS}.sql`, 'utf8');
const appsDown = await readFile(`${root}supabase/rollbacks/${APPS}.down.sql`, 'utf8');
await db.exec(`begin;\n${appsDown}\n-- back to the Gainers Table only\ncommit;`);

const [alice, bob] = people.map((p) => p.id);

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

const pin5 = (user, action = 'get', room = null, conversation = null, page = null) =>
  asRole('service_role', () =>
    one(`select public.chat_pins($1,$2,$3,$4,$5) as pins`, [user, action, room, conversation, page]).then((r) => r.pins),
  );
const pin4 = (user, action = 'get', room = null, conversation = null) =>
  asRole('service_role', () =>
    one(`select public.chat_pins($1,$2,$3,$4) as pins`, [user, action, room, conversation]).then((r) => r.pins),
  );
const pinNamed4 = (user, action = 'get', room = null, conversation = null) =>
  asRole('service_role', () =>
    one(
      `select public.chat_pins(p_user_id => $1, p_action => $2, p_room => $3, p_conversation => $4) as pins`,
      [user, action, room, conversation],
    ).then((r) => r.pins),
  );
const pinNamed5 = (user, action, room, conversation, page) =>
  asRole('service_role', () =>
    one(
      `select public.chat_pins(p_user_id => $1, p_action => $2, p_room => $3, p_conversation => $4, p_page => $5) as pins`,
      [user, action, room, conversation, page],
    ).then((r) => r.pins),
  );

// 1. Security attributes, single unambiguous signature, and grants.
const procs = await all(`
  select p.oid::regprocedure::text as sig, p.prosecdef, p.proconfig
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'chat_pins'
`);
eq(procs.length, 1, 'exactly one public.chat_pins function exists (no overload ambiguity)');
eq(procs[0], {
  sig: 'chat_pins(uuid,text,text,uuid,text)',
  prosecdef: false,
  proconfig: ['search_path=""'],
}, 'chat_pins keeps security invoker and empty search_path');

for (const role of ['anon', 'authenticated']) {
  eq(
    (await one(`select has_function_privilege($1,'public.chat_pins(uuid,text,text,uuid,text)','execute') e`, [role])).e,
    false,
    `${role} cannot execute chat_pins`,
  );
  await rejects(
    asRole(role, () => db.query(`select public.chat_pins($1)`, [alice])),
    /permission denied/,
    `${role} execution rejected`,
  );
}
eq(
  (await one(`select has_function_privilege('service_role','public.chat_pins(uuid,text,text,uuid,text)','execute') e`)).e,
  true,
  'service_role can execute chat_pins',
);

// 2. Constraints: room_slug check untouched, old check replaced, page_slug and target checks enforced.
const roomSlugCheckBefore = (await one(`
  select md5(pg_get_constraintdef(oid)) h
  from pg_constraint
  where conrelid = 'public.chat_conversation_pins'::regclass
    and conname = 'chat_conversation_pins_room_slug_check'
`)).h;
ok(roomSlugCheckBefore, 'chat_conversation_pins_room_slug_check still exists');
eq(
  (await one(`
    select count(*)::int n from pg_constraint
    where conrelid = 'public.chat_conversation_pins'::regclass
      and conname = 'chat_conversation_pins_check'
  `)).n,
  0,
  'old 2-target chat_conversation_pins_check dropped',
);
eq(
  (await one(`
    select convalidated from pg_constraint
    where conrelid = 'public.chat_conversation_pins'::regclass
      and conname = 'chat_conversation_pins_target_check'
  `)).convalidated,
  true,
  'new 3-target chat_conversation_pins_target_check is validated',
);

await rejects(
  db.query(`insert into public.chat_conversation_pins(account_id,page_slug) values($1,'faq')`, [alice]),
  /chat_conversation_pins_page_slug_check/,
  'constraint rejects page_slug other than gainers-table',
);
await rejects(
  db.query(`insert into public.chat_conversation_pins(account_id,page_slug) values($1,'')`, [alice]),
  /chat_conversation_pins_page_slug_check/,
  'constraint rejects empty page_slug',
);
await rejects(
  db.query(`insert into public.chat_conversation_pins(account_id,room_slug,page_slug) values($1,'gainers','gainers-table')`, [alice]),
  /chat_conversation_pins_target_check/,
  'constraint rejects setting both room_slug and page_slug',
);
await rejects(
  db.query(`insert into public.chat_conversation_pins(account_id) values($1)`, [alice]),
  /chat_conversation_pins_target_check/,
  'constraint rejects setting no target',
);

// Clean slate for pins.
await db.query('delete from public.chat_conversation_pins');

// Accept the existing Alice-Bob DM for room + DM + page interoperability checks.
await db.query(
  `update public.longboard_chat_conversations set status='accepted' where (requester_id=$1 and recipient_id=$2) or (requester_id=$2 and recipient_id=$1)`,
  [people[0].member.id, people[1].member.id],
);
const dmId = (await one(
  `select id from public.longboard_chat_conversations where (requester_id=$1 and recipient_id=$2) or (requester_id=$2 and recipient_id=$1)`,
  [people[0].member.id, people[1].member.id],
)).id;

// 3 & 6. Old room/DM calls (positional + PostgREST named) and new Gainers Table page pin.
eq(await asRole('service_role', () => one(`select public.chat_pins($1) as pins`, [alice]).then((r) => r.pins)), [], '1-arg get returns empty');
eq(await pin4(alice, 'get'), [], '4-arg positional get works');
eq(await pinNamed4(alice, 'get', null, null), [], '4-arg PostgREST named get works');

await pinNamed4(alice, 'pin', 'main', null);
await pinNamed5(alice, 'pin', null, null, 'gainers-table');
await pin4(alice, 'pin', null, dmId);
await pinNamed4(alice, 'pin', 'public-webinar', null);

const alicePins = await pinNamed4(alice, 'get', null, null);
eq(
  alicePins,
  [
    { kind: 'room', room: 'main' },
    { kind: 'page', page: 'gainers-table' },
    { kind: 'dm', conversationId: dmId, label: 'Bob' },
    { kind: 'room', room: 'public-webinar' },
  ],
  'pins preserve insertion order across room, page and DM',
);

// Repeat pin is idempotent and preserves order.
eq(await pin5(alice, 'pin', null, null, 'gainers-table'), alicePins, 'repeat page pin is idempotent and keeps order');

// 4. Second account is unaffected.
eq(await pinNamed4(bob, 'get', null, null), [], 'bob has no pins after alice pins');
await pin5(bob, 'unpin', null, null, 'gainers-table');
eq(await pinNamed4(alice, 'get', null, null), alicePins, 'bob unpinning gainers-table does not affect alice');

// Unpin Gainers Table for Alice, leaving rooms and DM intact.
const afterUnpin = await pinNamed5(alice, 'unpin', null, null, 'gainers-table');
eq(
  afterUnpin,
  [
    { kind: 'room', room: 'main' },
    { kind: 'dm', conversationId: dmId, label: 'Bob' },
    { kind: 'room', room: 'public-webinar' },
  ],
  'unpinning gainers-table removes only the page pin',
);

// Re-pinning puts Gainers Table at the end (insertion order).
const repinned = await pinNamed5(alice, 'pin', null, null, 'gainers-table');
eq(repinned.at(-1), { kind: 'page', page: 'gainers-table' }, 're-pinned page appends in insertion order');

// Invalid page slugs and multi-target calls rejected via RPC.
await rejects(() => pin5(alice, 'pin', null, null, 'faq'), /pin_unavailable/, 'RPC rejects unknown page slug');
await rejects(() => pin5(alice, 'pin', 'gainers', null, 'gainers-table'), /invalid_target/, 'RPC rejects room + page together');
await rejects(() => pin5(alice, 'pin', null, null, null), /invalid_target/, 'RPC rejects zero targets');
await rejects(() => pin5(randomUUID(), 'pin', null, null, 'gainers-table'), /member_required/, 'RPC requires member');

// 5. Access control: gainers entitlement allowed; non-gainers accounts refused; revocation drops from list.
const gainersUser = await makeMemberAccount('gainers-pin@example.test', 'Gainers Pin', ['gainers']);
const icUser = await makeMemberAccount('ic-pin@example.test', 'IC Pin', ['ic']);
const pubOnly = await makeMemberAccount('pub-pin@example.test', 'Pub Pin', ['public-webinar']);
const rwOnly = await makeMemberAccount('rw-pin@example.test', 'RW Pin', ['rockwell']);
const readerOnly = await makeMemberAccount('reader-pin@example.test', 'Reader Pin', ['reader']);

eq(
  await pin5(gainersUser.acct, 'pin', null, null, 'gainers-table'),
  [{ kind: 'page', page: 'gainers-table' }],
  'gainers-entitled member can pin Gainers Table',
);
eq(
  await pin5(icUser.acct, 'pin', null, null, 'gainers-table'),
  [{ kind: 'page', page: 'gainers-table' }],
  'IC member with gainers access can pin Gainers Table',
);

for (const [label, user] of [
  ['public-webinar-only', pubOnly],
  ['rockwell-only', rwOnly],
  ['reader-only', readerOnly],
]) {
  await rejects(
    () => pin5(user.acct, 'pin', null, null, 'gainers-table'),
    /pin_unavailable/,
    `${label} account refused gainers-table pin`,
  );
  eq(await pin4(user.acct, 'get'), [], `${label} account lists no pins`);
}

// Revoke gainers entitlement: existing pin is dropped from list and new pin is refused.
await db.query(`update member_entitlements set revoked_at=now(), revoked_by='admin' where person_id=$1`, [gainersUser.pid]);
eq(await pin4(gainersUser.acct, 'get'), [], 'revoking gainers access drops gainers-table pin from list');
await rejects(
  () => pin5(gainersUser.acct, 'pin', null, null, 'gainers-table'),
  /pin_unavailable/,
  'revoked gainers account cannot pin gainers-table',
);
// Unpinning while revoked still removes the stored row cleanly.
await pin5(gainersUser.acct, 'unpin', null, null, 'gainers-table');
eq(
  (await one(`select count(*)::int n from public.chat_conversation_pins where account_id=$1`, [gainersUser.acct])).n,
  0,
  'unpin removes hidden revoked page pin row',
);

// 7. 50-pin limit applies to page pins alongside rooms and DMs.
await db.query('delete from public.chat_conversation_pins where account_id=$1', [bob]);
for (let i = 0; i < 50; i++) {
  const peerAcct = randomUUID();
  const convId = randomUUID();
  await db.query(`insert into auth.users(id) values($1)`, [peerAcct]);
  await db.query(`insert into public.profiles(id,email,role) values($1,$2,'user')`, [peerAcct, `pin-peer-${i}@example.test`]);
  await db.query(`insert into public.chat_accounts(id,longboard_user_id) values($1,$1)`, [peerAcct]);
  const peerMem = (await one(`select public.longboard_chat_link_member($1,$2,null) m`, [peerAcct, `Peer ${i}`])).m.id;
  await db.query(
    `insert into public.longboard_chat_conversations(id,requester_id,recipient_id,status) values($1,$2,$3,'accepted')`,
    [convId, people[1].member.id, peerMem],
  );
  await pin4(bob, 'pin', null, convId);
}
await rejects(() => pin5(bob, 'pin', null, null, 'gainers-table'), /pin_limit/, '50-pin limit blocks page pin');
const bobFull = await pin4(bob, 'get');
await pin4(bob, 'unpin', null, bobFull[0].conversationId);
const bobWithPage = await pin5(bob, 'pin', null, null, 'gainers-table');
eq(bobWithPage.length, 50, 'after freeing 1 slot, page pin succeeds at limit 50');
eq(bobWithPage.at(-1), { kind: 'page', page: 'gainers-table' }, 'page pin is 50th item');

// 8. Idempotent second apply, rollback, and clean re-apply.
const snapshot = async () => ({
  roomSlugCheck: (await one(`select md5(pg_get_constraintdef(oid)) h from pg_constraint where conrelid='public.chat_conversation_pins'::regclass and conname='chat_conversation_pins_room_slug_check'`)).h,
  constraints: (await all(`select conname from pg_constraint where conrelid='public.chat_conversation_pins'::regclass order by conname`)).map((r) => r.conname),
  sigs: (await all(`select p.oid::regprocedure::text s from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='chat_pins' order by 1`)).map((r) => r.s),
});

const afterUp = await snapshot();
eq(afterUp.roomSlugCheck, roomSlugCheckBefore, 'room_slug check hash unchanged');
await db.exec(`${up}\n-- second idempotent apply`);
eq(await snapshot(), afterUp, 'second migration apply is a clean no-op');

await db.exec(`${down}\n-- rollback`);
const afterDown = await snapshot();
eq(afterDown.roomSlugCheck, roomSlugCheckBefore, 'rollback leaves room_slug check untouched');
eq(afterDown.sigs, ['chat_pins(uuid,text,text,uuid)'], 'rollback restores 4-arg chat_pins');
ok(afterDown.constraints.includes('chat_conversation_pins_check'), 'rollback restores chat_conversation_pins_check');
ok(!afterDown.constraints.includes('chat_conversation_pins_target_check'), 'rollback drops chat_conversation_pins_target_check');
eq(
  (await one(`select count(*)::int n from information_schema.columns where table_schema='public' and table_name='chat_conversation_pins' and column_name='page_slug'`)).n,
  0,
  'rollback drops page_slug column',
);
eq(
  await pin4(alice, 'get'),
  [
    { kind: 'room', room: 'main' },
    { kind: 'dm', conversationId: dmId, label: 'Bob' },
    { kind: 'room', room: 'public-webinar' },
  ],
  'existing room and DM pins survive rollback cleanly',
);

// Guard fails loudly if a differently named legacy CHECK constraint remains on chat_conversation_pins.
await db.exec(`alter table public.chat_conversation_pins rename constraint chat_conversation_pins_check to legacy_pins_one_target_check;`);
await rejects(
  db.exec(`begin;\n${up}\n-- unexpected check guard\ncommit;`),
  /20261229120000_chat_pin_gainers_table: unexpected CHECK constraint\(s\) on public\.chat_conversation_pins: .*legacy_pins_one_target_check/,
  'migration fails loudly if an unexpected legacy CHECK constraint remains',
);
await db.exec('rollback').catch(() => {});
await db.exec(`alter table public.chat_conversation_pins rename constraint legacy_pins_one_target_check to chat_conversation_pins_check;`);

// Clean re-apply works and restores page pins capability.
await db.exec(`begin;\n${up}\n-- reapply\ncommit;`);
eq(await snapshot(), afterUp, 're-apply reproduces exact post-migration schema');
eq(
  (await pin5(alice, 'pin', null, null, 'gainers-table')).at(-1),
  { kind: 'page', page: 'gainers-table' },
  'page pin works after re-apply',
);

// 9. Pinned apps (20270201120000_chat_pin_app_pages.sql): any page slug of the right shape is saved and
//    returned (the server decides which are apps and who may open them); the Gainers Table keeps
//    its rule here; second apply, rollback (pinned apps removed, the rest kept) and re-apply.
const slugCheck = async () => (await one(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.chat_conversation_pins'::regclass and conname='chat_conversation_pins_page_slug_check'`)).d;
const before9 = { snap: await snapshot(), check: await slugCheck(), pins: await pin5(alice, 'get') };
await rejects(pin5(alice, 'pin', null, null, 'tasks'), /pin_unavailable/, 'before the migration an app cannot be pinned');
await db.exec(`begin;\n${appsUp}\n-- pinned apps\ncommit;`);
const after9 = { snap: await snapshot(), check: await slugCheck() };
eq(after9.snap.sigs, ['chat_pins(uuid,text,text,uuid,text,text[])'], 'still exactly one chat_pins, now with p_hidden_pages');
eq((await one(`select has_function_privilege('service_role','public.chat_pins(uuid,text,text,uuid,text,text[])','execute') e`)).e, true, 'service_role can execute it');
eq(await pinNamed4(alice, 'get'), before9.pins, 'a call with the older named arguments still works');
eq(after9.snap.roomSlugCheck, roomSlugCheckBefore, 'room_slug check untouched by the apps migration');
ok(after9.check !== before9.check, 'the page_slug check was replaced');
for (const role of ['anon', 'authenticated']) eq((await one(`select has_function_privilege($1,'public.chat_pins(uuid,text,text,uuid,text,text[])','execute') e`, [role])).e, false, `${role} still cannot execute chat_pins`);
eq(await pin5(alice, 'get'), before9.pins, 'existing pins (the Gainers Table among them) are unchanged');
eq((await pin5(alice, 'pin', null, null, 'tasks')).at(-1), { kind: 'page', page: 'tasks' }, 'an app slug is saved and returned');
eq((await pin5(alice, 'pin', null, null, 'tasks')).filter((p) => p.page === 'tasks').length, 1, 'pinning it again adds nothing');
eq((await pin5(alice, 'pin', null, null, 'trading-desk')).at(-1), { kind: 'page', page: 'trading-desk' }, 'a hyphenated slug too');
eq((await pin5(bob, 'get')).some((p) => p.kind === 'page' && p.page === 'tasks'), false, 'another account does not get it');
for (const bad of ['Tasks', 'tasks ', '-tasks', 'tasks-', 'a--b', 'a_b', 'a/b', '', 'x'.repeat(41)]) await rejects(pin5(alice, 'pin', null, null, bad), /pin_unavailable/, `a slug of the wrong shape is refused: ${JSON.stringify(bad)}`);
await rejects(db.query(`insert into chat_conversation_pins(account_id,page_slug) values($1,'Not A Slug')`, [alice]), /chat_conversation_pins_page_slug_check/, 'the table refuses a slug of the wrong shape');
await rejects(pin5(pubOnly.acct, 'pin', null, null, 'gainers-table'), /pin_unavailable/, 'the Gainers Table still needs the Gainers room');
eq((await pin5(pubOnly.acct, 'pin', null, null, 'reader')).at(-1), { kind: 'page', page: 'reader' }, 'the database saves an app slug for any member: the server checks who may open the app');
eq((await pin5(alice, 'unpin', null, null, 'trading-desk')).some((p) => p.page === 'trading-desk'), false, 'unpin removes it');
// A pinned app the server is hiding from the member does not use up one of their 50.
const pin6 = (user, action, page, hidden) => asRole('service_role', () => one(`select public.chat_pins($1,$2,null,null,$3,$4::text[]) as pins`, [user, action, page, hidden]).then((r) => r.pins));
await db.query(`delete from chat_conversation_pins where account_id=$1 and (page_slug is not null or id in (select id from chat_conversation_pins where account_id=$1 and page_slug is null order by id offset 49))`, [bob]);
eq((await one(`select count(*)::int n from chat_conversation_pins where account_id=$1`, [bob])).n, 49, 'Bob has 49 pins he can see');
await db.query(`insert into chat_conversation_pins(account_id,page_slug) values($1,'tasks')`, [bob]);
await rejects(pin5(bob, 'pin', null, null, 'reader'), /pin_limit/, 'counted as before when the server names no hidden pin');
eq((await pin6(bob, 'pin', 'reader', ['tasks'])).at(-1), { kind: 'page', page: 'reader' }, 'a hidden pin does not use up the 50th place');
await rejects(pin6(bob, 'pin', 'superstar', ['tasks']), /pin_limit/, 'the limit still holds at 50 pins he can see');
eq((await one(`select count(*)::int n from chat_conversation_pins where account_id=$1`, [bob])).n, 51, 'the hidden row is kept');
await rejects(pin6(bob, 'pin', 'superstar', null), /pin_limit/, 'a null list is an empty list');
const withApp = await pin5(alice, 'get');
await db.exec(`begin;\n${appsUp}\n-- second apply\ncommit;`);
eq([await snapshot(), await slugCheck(), await pin5(alice, 'get')], [after9.snap, after9.check, withApp], 'a second apply changes nothing');
await db.exec(`begin;\n${appsDown}\n-- rollback\ncommit;`);
eq([await snapshot(), await slugCheck()], [before9.snap, before9.check], 'rollback restores the schema as it was');
eq(await pin5(alice, 'get'), before9.pins, 'rollback removes pinned apps and keeps rooms, DMs and the Gainers Table');
eq((await one(`select count(*)::int n from chat_conversation_pins where page_slug is not null and page_slug<>'gainers-table'`)).n, 0, 'no app rows are left');
await db.exec(`begin;\n${appsDown}\n-- second rollback\ncommit;`);
eq([await snapshot(), await slugCheck()], [before9.snap, before9.check], 'a second rollback changes nothing');
await db.exec(`begin;\n${appsUp}\n-- re-apply\ncommit;`);
eq([await snapshot(), await slugCheck()], [after9.snap, after9.check], 're-apply reproduces the schema');
eq((await pin5(alice, 'pin', null, null, 'reader')).at(-1), { kind: 'page', page: 'reader' }, 'an app pins again after re-apply');

await db.close();
console.log(`PASS chat-pin-gainers-table-database (${checks} checks)`);
process.exit(0);
