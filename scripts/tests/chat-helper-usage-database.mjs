// Chat Helper database rate-limit check (20270101120000_chat_helper_usage.sql).
// Runs on the full migration chain from the mobile fixture in PGlite. Synthetic in-memory data only.
//
//  1. Table RLS, no policies, both indexes, security attributes, and 4-arg function privileges:
//     anon and authenticated cannot read/write chat_helper_usage or execute chat_helper_consume;
//     service_role can execute chat_helper_consume(uuid, int, int, int).
//  2. 6 calls within a minute return 'ok' and the 7th returns 'minute'.
//  3. With per-day limit of 3, the 4th call returns 'day' (spread across minutes).
//  4. Total daily cap: with p_total_per_day = 3, three different accounts consume 'ok' and a 4th
//     account gets 'total'; with p_total_per_day = 0, the cap is off.
//  5. Per-account cleanup removes rows older than 25 hours, another account's recent rows are
//     untouched, and the 1-in-50 sampled global sweep removes old (>25h) rows of OTHER accounts.
//  6. Idempotent second apply, rollback, and clean re-apply.
// Usage: /usr/bin/node scripts/tests/chat-helper-usage-database.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + '\nexport { db, people };';
const target = new URL(`.chat-helper-usage-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try {
  ({ db } = await import(target.href));
} finally {
  await unlink(target);
}

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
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
const asRole = async (role, fn) => {
  await db.exec(`reset role; set role ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
  }
};

const NAME = '20270101120000_chat_helper_usage';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

const consume = (accountId, perMinute = 6, perDay = 30, totalPerDay = 5000) =>
  asRole('service_role', () =>
    one(`select public.chat_helper_consume($1, $2, $3, $4) as status`, [
      accountId,
      perMinute,
      perDay,
      totalPerDay,
    ]).then((r) => r.status),
  );

// 1. Security attributes, RLS, policies, indexes, and 4-arg role privileges.
const rls = await one(`
  select c.relrowsecurity,
    (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = 'chat_helper_usage') as policies
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'chat_helper_usage'
`);
eq(rls, { relrowsecurity: true, policies: 0 }, 'chat_helper_usage has RLS enabled and no policies');

for (const indexName of ['chat_helper_usage_account_used_idx', 'chat_helper_usage_used_at_idx']) {
  const idx = await one(
    `select indexname from pg_indexes where schemaname = 'public' and tablename = 'chat_helper_usage' and indexname = $1`,
    [indexName],
  );
  ok(Boolean(idx), `index ${indexName} exists`);
}

const fnMeta = await one(`
  select p.prosecdef, p.proconfig
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'chat_helper_consume'
`);
eq(
  fnMeta,
  { prosecdef: true, proconfig: ['search_path=""'] },
  'chat_helper_consume is SECURITY DEFINER with empty search_path',
);

const fnSig = 'public.chat_helper_consume(uuid, integer, integer, integer)';
const probeId = randomUUID();
for (const role of ['anon', 'authenticated']) {
  eq(
    (await one(`select has_function_privilege($1, $2, 'execute') as e`, [role, fnSig])).e,
    false,
    `${role} cannot execute 4-arg chat_helper_consume`,
  );
  await rejects(
    asRole(role, () => db.query(`select public.chat_helper_consume($1, 6, 30, 5000)`, [probeId])),
    /permission denied/,
    `${role} execution of 4-arg chat_helper_consume rejected`,
  );
  eq(
    (await one(`select has_table_privilege($1, 'public.chat_helper_usage', 'select') as s`, [role])).s,
    false,
    `${role} cannot select from chat_helper_usage`,
  );
  await rejects(
    asRole(role, () => db.query(`select * from public.chat_helper_usage`)),
    /permission denied/,
    `${role} select on chat_helper_usage rejected`,
  );
}
eq(
  (await one(`select has_function_privilege('service_role', $1, 'execute') as e`, [fnSig])).e,
  true,
  'service_role can execute 4-arg chat_helper_consume',
);

// 2. 6 calls in a minute return 'ok', and the 7th returns 'minute'.
const acctA = randomUUID();
const acctB = randomUUID();
for (let i = 1; i <= 6; i++) {
  eq(await consume(acctA, 6, 30, 5000), 'ok', `call ${i} within a minute returns ok`);
}
eq(await consume(acctA, 6, 30, 5000), 'minute', '7th call within a minute returns minute');
eq(
  (await one(`select count(*)::int as n from public.chat_helper_usage where account_id = $1`, [acctA])).n,
  6,
  'blocked 7th call did not insert a row',
);

// Another account is unaffected by acctA hitting its minute limit.
eq(await consume(acctB, 6, 30, 5000), 'ok', 'other account still succeeds when acctA is at minute limit');

// 3. With per-day limit of 3, the 4th call returns 'day' (spread across >1 minute so minute limit is not hit).
const acctDay = randomUUID();
eq(await consume(acctDay, 6, 3, 5000), 'ok', 'day test call 1 returns ok');
await db.query(
  `update public.chat_helper_usage set used_at = now() - interval '10 minutes' where account_id = $1`,
  [acctDay],
);
eq(await consume(acctDay, 6, 3, 5000), 'ok', 'day test call 2 returns ok');
await db.query(
  `update public.chat_helper_usage set used_at = now() - interval '5 minutes' where account_id = $1 and used_at > now() - interval '1 minute'`,
  [acctDay],
);
eq(await consume(acctDay, 6, 3, 5000), 'ok', 'day test call 3 returns ok');
await db.query(
  `update public.chat_helper_usage set used_at = now() - interval '2 minutes' where account_id = $1 and used_at > now() - interval '1 minute'`,
  [acctDay],
);
eq(await consume(acctDay, 6, 3, 5000), 'day', '4th call with per-day 3 returns day');
eq(
  (await one(`select count(*)::int as n from public.chat_helper_usage where account_id = $1`, [acctDay])).n,
  3,
  'blocked 4th call did not insert a row',
);

// 4. Total daily cap across accounts: clear table first so count starts at 0.
await db.query(`delete from public.chat_helper_usage`);
const t1 = randomUUID();
const t2 = randomUUID();
const t3 = randomUUID();
const t4 = randomUUID();
eq(await consume(t1, 6, 30, 3), 'ok', 'total cap test: account 1 returns ok');
eq(await consume(t2, 6, 30, 3), 'ok', 'total cap test: account 2 returns ok');
eq(await consume(t3, 6, 30, 3), 'ok', 'total cap test: account 3 returns ok');
eq(await consume(t4, 6, 30, 3), 'total', 'total cap test: 4th account returns total when cap is 3');
eq(
  (await one(`select count(*)::int as n from public.chat_helper_usage`)).n,
  3,
  'blocked total-cap call did not insert a row',
);
// With p_total_per_day = 0, the cap is off.
eq(await consume(t4, 6, 30, 0), 'ok', 'with p_total_per_day = 0 the total cap is off');
eq(
  (await one(`select count(*)::int as n from public.chat_helper_usage`)).n,
  4,
  'call with total cap off inserted its row',
);

// 5. Per-account 25h cleanup, recent-row isolation, and sampled global sweep removing OTHER accounts' old rows.
await db.query(`delete from public.chat_helper_usage`);
const acctClean = randomUUID();
const acctOther = randomUUID();
await db.query(
  `insert into public.chat_helper_usage (account_id, used_at) values
     ($1, now() - interval '26 hours'),
     ($1, now() - interval '30 hours'),
     ($1, now() - interval '24 hours 30 minutes'),
     ($2, now() - interval '1 hour')`,
  [acctClean, acctOther],
);
eq(await consume(acctClean, 6, 30, 5000), 'ok', 'consume after old rows returns ok');
eq(
  (
    await one(
      `select count(*)::int as n from public.chat_helper_usage where account_id = $1 and used_at < now() - interval '25 hours'`,
      [acctClean],
    )
  ).n,
  0,
  'rows older than 25 hours for acctClean were deleted',
);
eq(
  (await one(`select count(*)::int as n from public.chat_helper_usage where account_id = $1`, [acctClean])).n,
  2,
  'row at 24h30m and newly inserted row remain for acctClean',
);
eq(
  (await one(`select count(*)::int as n from public.chat_helper_usage where account_id = $1`, [acctOther])).n,
  1,
  'another account recent row was not touched',
);

// Sampled global sweep (~1 in 50): insert an old (>25h) row for an inactive account and loop another account until removed.
const acctStale = randomUUID();
const acctSweeper = randomUUID();
await db.query(
  `insert into public.chat_helper_usage (account_id, used_at) values
     ($1, now() - interval '26 hours'),
     ($1, now() - interval '1 hour')`,
  [acctStale],
);
let swept = false;
for (let attempt = 1; attempt <= 600; attempt++) {
  await consume(acctSweeper, 1000, 1000, 0);
  const remainingOld = (
    await one(
      `select count(*)::int as n from public.chat_helper_usage where account_id = $1 and used_at < now() - interval '25 hours'`,
      [acctStale],
    )
  ).n;
  if (remainingOld === 0) {
    swept = true;
    break;
  }
}
ok(swept, 'sampled global sweep removed old (>25h) row belonging to another account within 600 calls');
eq(
  (await one(`select count(*)::int as n from public.chat_helper_usage where account_id = $1`, [acctStale])).n,
  1,
  'sampled global sweep preserved the recent (<24h) row of that other account',
);

// 6. Idempotent re-apply, rollback, and clean re-apply.
await db.exec(`${up}\n-- second idempotent run`);
eq(await consume(randomUUID(), 6, 30, 0), 'ok', 'function still works after idempotent second apply');

await db.exec(`${down}\n-- rollback`);
eq(
  (await one(`select to_regprocedure($1)::text as f`, [fnSig])).f,
  null,
  'rollback drops 4-arg chat_helper_consume',
);
eq(
  (await one(`select to_regclass('public.chat_helper_usage')::text as t`)).t,
  null,
  'rollback drops chat_helper_usage table',
);

await db.exec(`${up}\n-- reapply`);
eq(await consume(randomUUID(), 6, 30, 5000), 'ok', 'clean re-apply restores table and 4-arg function');

await db.close();
console.log(`PASS chat-helper-usage-database (${checks} checks)`);
process.exit(0);
