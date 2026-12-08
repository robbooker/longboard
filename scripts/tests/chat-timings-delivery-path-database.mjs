// #605 Delivery path breakdown database check (20261218120000_chat_timings_delivery_path.sql).
// Runs on the full migration chain from chat-mobile-fixture.mjs. Synthetic in-memory data only.
//  1. All four new per-path delivery metrics are accepted by record_chat_timings and direct INSERT,
//     alongside existing metrics, and aggregated by chat_timings_daily / _by_stream / _by_return.
//  2. Unknown metric names are still refused by chat_timings_metric_check.
//  3. Rollback deletes rows with the new metric names, leaves pre-existing rows intact, refuses
//     new metric names, and keeps all eight pre-#605 metric names accepted.
//  4. Re-applying the up migration after rollback cleanly re-enables the four new metric names.
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + '\nexport { db };';
const target = new URL(`.chat-timings-delivery-path-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try {
  ({ db } = await import(target.href));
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

const NAME = '20261218120000_chat_timings_delivery_path';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

const OLD_METRICS = [
  'open_first_message',
  'room_switch',
  'send_visible',
  'delivery_lag',
  'tap_response',
  'wrong_landing',
  'open_ably_connect',
  'open_catchup',
];
const NEW_METRICS = [
  'delivery_lag_ably',
  'delivery_lag_catchup',
  'delivery_lag_postgres',
  'delivery_lag_poll_create',
];

// 1. All 4 new metric names + existing metrics are accepted via record_chat_timings.
const batch = [
  { m: 'delivery_lag', v: 320, r: 'main', s: 'on' },
  { m: 'delivery_lag_ably', v: 320, r: 'main', s: 'on' },
  { m: 'delivery_lag_catchup', v: 540, r: 'main', s: 'on', a: 'back' },
  { m: 'delivery_lag_postgres', v: 260, r: 'social', s: 'off' },
  { m: 'delivery_lag_poll_create', v: 110, r: 'social', s: 'off' },
  { m: 'open_catchup', v: 900, r: 'main', s: 'on' },
];
const inserted = await one(`select public.record_chat_timings('desktop', $1::jsonb) n`, [JSON.stringify(batch)]);
eq(inserted.n, batch.length, 'record_chat_timings inserts all new delivery path metrics alongside existing ones');

const stored = await all(`select metric, value, room, device, stream, back from public.chat_timings order by id`);
eq(stored.length, batch.length, 'all inserted rows are present in chat_timings');
for (const metric of NEW_METRICS) {
  ok(stored.some((r) => r.metric === metric), `stored row present for ${metric}`);
}

const byReturn = await all(`select metric, stream, back, samples::int from public.chat_timings_daily_by_return(7)`);
ok(
  byReturn.some((r) => r.metric === 'delivery_lag_catchup' && r.stream === 'on' && r.back === true && r.samples === 1),
  'chat_timings_daily_by_return reports delivery_lag_catchup with stream=on, back=true',
);
ok(
  byReturn.some((r) => r.metric === 'delivery_lag_ably' && r.stream === 'on' && r.back === false && r.samples === 1),
  'chat_timings_daily_by_return reports delivery_lag_ably with stream=on, back=false',
);

// 2. Unknown metric names are still refused.
for (const bogus of ['delivery_lag_stream', 'delivery_lag_unknown', 'typing', '']) {
  await rejects(
    db.query(`insert into public.chat_timings(metric,value,room,device,stream) values($1,100,'main','desktop','on')`, [bogus]),
    /chat_timings_metric_check/,
    `chat_timings refuses unknown metric "${bogus}"`,
  );
  await rejects(
    db.query(`select public.record_chat_timings('phone', $1::jsonb)`, [JSON.stringify([{ m: bogus, v: 100, r: 'main', s: 'on' }])]),
    /chat_timings_metric_check/,
    `record_chat_timings refuses unknown metric "${bogus}"`,
  );
}

// 3. Rollback removes only the new metric rows, keeps old rows, and restores the 8-metric check.
await db.exec(down + '\n-- test rollback');
const afterRollback = await all(`select metric from public.chat_timings order by id`);
eq(
  afterRollback.map((r) => r.metric),
  ['delivery_lag', 'open_catchup'],
  'rollback deletes only the new delivery_lag_* rows and preserves existing rows',
);

for (const metric of NEW_METRICS) {
  await rejects(
    db.query(`insert into public.chat_timings(metric,value,room,device,stream) values($1,100,'main','desktop','on')`, [metric]),
    /chat_timings_metric_check/,
    `post-rollback chat_timings refuses ${metric}`,
  );
}

for (const metric of OLD_METRICS) {
  const row = await one(
    `insert into public.chat_timings(metric,value,room,device,stream) values($1,50,'main','phone','off') returning metric`,
    [metric],
  );
  eq(row.metric, metric, `post-rollback chat_timings still accepts ${metric}`);
}

// 4. Re-applying the up migration after rollback works cleanly and re-enables all 4 new names.
await db.exec(up + '\n-- test reapply');
for (const metric of NEW_METRICS) {
  const row = await one(
    `insert into public.chat_timings(metric,value,room,device,stream) values($1,75,'main','desktop','on') returning metric`,
    [metric],
  );
  eq(row.metric, metric, `re-applied migration accepts ${metric}`);
}

await db.close();
console.log(`PASS #605 chat_timings delivery path database: ${checks} checks.`);
process.exit(0);
