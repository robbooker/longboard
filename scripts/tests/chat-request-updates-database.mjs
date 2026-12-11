// #618 Request Updates, database check on the full migration chain from the mobile fixture
// (synthetic in-memory data only): posts a reply under an admins message, idempotent retry,
// reply-to-reply flattening (#301), parent room/missing/deleted/removed refusal, body checks,
// role privileges (service_role only, security definer, fixed search_path), bot label/slug and
// actor_check confinement to admins, thread counts/summaries, and rollback + re-apply.
// Usage: node scripts/tests/chat-request-updates-database.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + '\nexport {db,people};';
const target = new URL(`.chat-request-updates-db-${process.pid}.mjs`, import.meta.url);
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
const rejects = async (p, re, m) => {
  await assert.rejects(p, re, m);
  checks++;
};
const asRole = async (role, fn) => {
  await db.exec(`reset role; set role ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
  }
};
const post = (id, replyTo, body) =>
  asRole('service_role', () =>
    one('select public.post_chat_request_update($1,$2,$3) r', [id, replyTo, body]).then((x) => x.r),
  );
const head = async (room) =>
  Number((await one('select coalesce((select seq from longboard_chat_room_event_heads where room_slug=$1),0) s', [room])).s);

const [alice, bob] = people;

// 1. Security attributes and privileges: security definer, fixed search_path, service_role only.
const meta = await one(`
  select p.prosecdef, p.proconfig
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'post_chat_request_update'
`);
eq(meta, { prosecdef: true, proconfig: ['search_path=""'] }, 'security definer with empty search_path');
for (const role of ['anon', 'authenticated']) {
  eq(
    (await one(`select has_function_privilege($1,'public.post_chat_request_update(uuid,uuid,text)','execute') e`, [role])).e,
    false,
    `${role} cannot execute`,
  );
  await rejects(
    asRole(role, () => db.query('select public.post_chat_request_update($1,$2,$3)', [randomUUID(), randomUUID(), 'hi'])),
    /permission denied/,
    `${role} execution rejected`,
  );
}
eq(
  (await one(`select has_function_privilege('service_role','public.post_chat_request_update(uuid,uuid,text)','execute') e`)).e,
  true,
  'service_role can execute',
);

// Seed a top-level request in admins, a reply in admins, a second admins message, and a message in main.
const adminRequest = (
  await one(
    `insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body)
     values($1,$1,'admins','Alice','Can we add a keyboard shortcut for threads?') returning id`,
    [alice.member.id],
  )
).id;
const adminOther = (
  await one(
    `insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body)
     values($1,$1,'admins','Alice','Another request in admins') returning id`,
    [alice.member.id],
  )
).id;
const adminChildReply = (
  await one(
    `insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body,reply_to_id)
     values($1,$1,'admins','Alice','Also on mobile please',$2) returning id`,
    [alice.member.id, adminOther],
  )
).id;
const mainMsg = (await one(`select id from longboard_chat_messages where room_slug='main' and reply_to_id is null limit 1`)).id;
const socialMsg = (await one(`select id from longboard_chat_messages where room_slug='social' and reply_to_id is null limit 1`)).id;

// 2. Post a reply under an admins message.
const updateId = randomUUID();
const headBefore = await head('admins');
const first = await post(updateId, adminRequest, '  Added to the list as #618.  ');
eq(first, { posted: true }, 'first call posts');

const row = await one(
  `select id, room_slug, author_label, body, bot_slug, member_id, guest_id, reply_to_id, answered_id, event_seq
   from longboard_chat_messages where id=$1`,
  [updateId],
);
eq(
  {
    id: row.id,
    room_slug: row.room_slug,
    author_label: row.author_label,
    body: row.body,
    bot_slug: row.bot_slug,
    member_id: row.member_id,
    guest_id: row.guest_id,
    reply_to_id: row.reply_to_id,
    answered_id: row.answered_id,
  },
  {
    id: updateId,
    room_slug: 'admins',
    author_label: 'Request Updates',
    body: 'Added to the list as #618.',
    bot_slug: 'request-updates',
    member_id: null,
    guest_id: null,
    reply_to_id: adminRequest,
    answered_id: null,
  },
  'reply carries Request Updates label and request-updates bot_slug under parent',
);
assert.ok(Number(row.event_seq) > headBefore, 'stamped room event_seq');
checks++;

// Thread bookkeeping: counts, summaries, and reply alert work identically to a human reply.
const counts = await all(`select message_id, reply_count::int from public.chat_thread_counts('admins', $1::uuid[])`, [[adminRequest]]);
eq(counts, [{ message_id: adminRequest, reply_count: 1 }], 'chat_thread_counts counts bot reply');
const summaries = await all(`select message_id, reply_count::int, repliers from public.chat_thread_summaries('admins', $1::uuid[])`, [[adminRequest]]);
eq(summaries[0].reply_count, 1, 'chat_thread_summaries counts bot reply');
eq(summaries[0].repliers, [{ bot: 'request-updates', name: 'Request Updates', guest: null, member: null }], 'chat_thread_summaries lists Request Updates');
eq(
  (await all(`select account_id, category, thread_root_id from chat_room_mentions where message_id=$1`, [updateId])),
  [{ account_id: alice.id, category: 'reply', thread_root_id: adminRequest }],
  'reply alert delivered to admin thread author',
);
eq(
  await all(`select 1 from longboard_chat_messages where bot_slug='request-updates' and room_slug<>'admins'`),
  [],
  'other rooms get nothing',
);

// 3. Idempotent retry with same id and same parent returns duplicate without advancing event_seq.
const headAfterFirst = await head('admins');
const second = await post(updateId, adminRequest, 'Added to the list as #618.');
eq(second, { posted: false }, 'duplicate retry returns posted:false');
eq(await head('admins'), headAfterFirst, 'duplicate retry stamps no new room event');
eq(
  (await one(`select count(*)::int n from longboard_chat_messages where id=$1`, [updateId])).n,
  1,
  'only one row stored',
);

// 4. Taken id refused when reused for a different parent or colliding with an existing message.
await rejects(post(updateId, adminOther, 'Different parent'), /request_update_id_taken/, 'same id for another parent refused');
await rejects(post(adminRequest, adminOther, 'Collides with human post'), /request_update_id_taken/, 'human message id refused');

// 5. Replying to a reply in admins follows #301 single-level flattening (reply_to_id = root, answered_id = child).
const nestedUpdateId = randomUUID();
eq(await post(nestedUpdateId, adminChildReply, '#618 is being worked on.'), { posted: true }, 'reply to reply posts');
const nestedRow = await one(`select reply_to_id, answered_id from longboard_chat_messages where id=$1`, [nestedUpdateId]);
eq(nestedRow, { reply_to_id: adminOther, answered_id: adminChildReply }, 'flattened under thread root with answered_id');
eq(await post(nestedUpdateId, adminChildReply, '#618 is being worked on.'), { posted: false }, 'retry of reply-to-reply returns duplicate');
await rejects(post(nestedUpdateId, adminOther, '#618 is being worked on.'), /request_update_id_taken/, 'reusing reply-to-reply id for root refused');

// 6. Parent in another room, missing, deleted, or removed is refused.
await rejects(post(randomUUID(), mainMsg, '#618 is done and live.'), /request_update_parent_not_found/, 'parent in main refused');
await rejects(post(randomUUID(), socialMsg, '#618 is done and live.'), /request_update_parent_not_found/, 'parent in social refused');
await rejects(post(randomUUID(), randomUUID(), '#618 is done and live.'), /request_update_parent_not_found/, 'missing parent refused');

const deletedAdminMsg = (
  await one(
    `insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body,deleted_at)
     values($1,$1,'admins','Alice','Message deleted',now()) returning id`,
    [alice.member.id],
  )
).id;
await rejects(post(randomUUID(), deletedAdminMsg, '#618 is done and live.'), /request_update_parent_not_found/, 'deleted parent refused');

const removedAdminMsg = (
  await one(
    `insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body,deleted_at,removed)
     values($1,$1,'admins','Alice','Message deleted',now(),true) returning id`,
    [alice.member.id],
  )
).id;
await rejects(post(randomUUID(), removedAdminMsg, '#618 is done and live.'), /request_update_parent_not_found/, 'removed parent refused');

// 7. Body length validation.
await rejects(post(randomUUID(), adminRequest, '   \n\t  '), /invalid_request_update/, 'empty body refused');
await rejects(post(randomUUID(), adminRequest, 'x'.repeat(1001)), /invalid_request_update/, 'over 1000 chars refused');
eq((await post(randomUUID(), adminRequest, 'x'.repeat(1000))).posted, true, '1000 chars allowed');

// 8. Actor check confinement: only admins, never with member_id or guest_id; existing admins bots still work.
await rejects(
  db.query(`insert into longboard_chat_messages(room_slug,author_label,body,bot_slug,reply_to_id) values('main','Request Updates','x','request-updates',$1)`, [mainMsg]),
  /actor_check/,
  'bot refused in main',
);
await rejects(
  db.query(`insert into longboard_chat_messages(room_slug,author_label,body,bot_slug,reply_to_id) values('social','Request Updates','x','request-updates',$1)`, [socialMsg]),
  /actor_check/,
  'bot refused in social',
);
await rejects(
  db.query(`insert into longboard_chat_messages(room_slug,author_label,body,bot_slug,member_id,reply_to_id) values('admins','Request Updates','x','request-updates',$1,$2)`, [bob.member.id, adminRequest]),
  /actor_check/,
  'bot with member_id refused',
);
await rejects(
  db.query(`insert into longboard_chat_messages(room_slug,author_label,body,bot_slug,guest_id,reply_to_id) values('admins','Request Updates','x','request-updates',$1,$2)`, [bob.member.id, adminRequest]),
  /actor_check/,
  'bot with guest_id refused',
);
eq(
  await all(`select 1 from longboard_chat_messages where bot_slug='request-updates' and room_slug<>'admins'`),
  [],
  'still nothing in any other room',
);
await db.query(`select public.post_chat_improvement_suggestion($1,'Test suggestion')`, [bob.member.id]);
checks++;

// 9. Rollback and re-apply cleanly.
const up = await readFile(`${root}supabase/migrations/20261222120000_chat_request_updates.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/20261222120000_chat_request_updates.down.sql`, 'utf8');
await db.exec(down);
eq((await one(`select to_regprocedure('public.post_chat_request_update(uuid,uuid,text)') f`)).f, null, 'rollback drops function');
await rejects(
  db.query(`insert into longboard_chat_messages(room_slug,author_label,body,bot_slug,reply_to_id) values('admins','Request Updates','x','request-updates',$1)`, [adminRequest]),
  /actor_check/,
  'rollback restores actor check',
);
await db.exec(`${up}\n-- reapply`);
eq(await post(randomUUID(), adminRequest, '#618 is done and live.'), { posted: true }, 're-applied migration posts');

await db.close();
console.log(`PASS chat-request-updates-database (${checks} checks)`);
process.exit(0);
