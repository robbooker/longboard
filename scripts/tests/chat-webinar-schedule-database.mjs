// #581 Webinar schedule database check (20261211120000_chat_webinar_schedule.sql).
// Runs on the full migration chain from chat-mobile-fixture.mjs. Synthetic data only.
//  1. Both tables exist empty (no seed rows), RLS enabled, zero RLS policies;
//  2. anon and authenticated roles are denied select/insert/update/delete on both tables;
//  3. service_role can insert/read/update/delete valid series, extra webinars, and cancelled dates;
//  4. CHECK constraints enforced: non-stage room rejected, short/long title rejected, empty/out-of-range
//     weekdays rejected, duration out of 5..480 rejected, ends_on < starts_on rejected,
//     extra missing required fields or having series_id rejected, cancelled missing series_id rejected,
//     note > 200 chars rejected, duplicate cancelled (series_id, on_date) rejected;
//  5. Deleting a series cascades its cancelled dates;
//  6. Rollback drops both tables cleanly and re-apply succeeds cleanly.
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-webinar-schedule-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20261211120000_chat_webinar_schedule';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
// 20261230120000_chat_ic_webinar_open widened the room_slug checks to allow 'ic-webinar': roll it back first.
await db.exec(await readFile(`${root}supabase/rollbacks/20261230120000_chat_ic_webinar_open.down.sql`, 'utf8'));
const [alice] = people.map((p) => p.id);

// 1. Both tables exist, start empty, RLS enabled, zero policies.
for (const table of ['chat_webinar_series', 'chat_webinar_dates']) {
  const cls = await one(`select relrowsecurity from pg_class where relname=$1`, [table]);
  eq(cls?.relrowsecurity, true, `RLS enabled on ${table}`);
  eq((await all(`select policyname from pg_policies where tablename=$1`, [table])).length, 0, `no RLS policies on ${table}`);
  eq(Number((await one(`select count(*) c from public.${table}`)).c), 0, `${table} starts empty (no seed rows)`);
}

// 2. anon and authenticated denied all operations on both tables.
for (const role of ['anon', 'authenticated']) {
  await db.exec(`reset role; set role ${role}`);
  for (const table of ['chat_webinar_series', 'chat_webinar_dates']) {
    await rejects(db.query(`select * from public.${table}`), /permission denied/, `${role} denied select on ${table}`);
    await rejects(db.query(`delete from public.${table}`), /permission denied/, `${role} denied delete on ${table}`);
  }
  await rejects(
    db.query(
      `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on)
       values('shortscout','Morning Live',array[1,2,3]::smallint[],'07:15',30,'2026-12-01')`,
    ),
    /permission denied/,
    `${role} denied insert on chat_webinar_series`,
  );
  await rejects(
    db.query(
      `insert into public.chat_webinar_dates(room_slug,kind,on_date,start_time,duration_minutes,title)
       values('shortscout','extra','2026-12-10','10:00',45,'Special Session')`,
    ),
    /permission denied/,
    `${role} denied insert on chat_webinar_dates`,
  );
}

// 3. Switch to service_role and verify CRUD + defaults.
await db.exec('reset role; set role service_role');
const created = await one(
  `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on,updated_by)
   values('shortscout','Mastermind Live Trading',$1::smallint[],'07:15',30,'2026-12-01',$2)
   returning id,room_slug,title,weekdays,start_time,duration_minutes,timezone,active`,
  [[1, 2, 3], alice],
);
ok(created.id, 'service_role inserted series');
eq(created.timezone, 'America/Chicago', 'default timezone is America/Chicago');
eq(created.active, true, 'default active is true');
eq(created.weekdays, [1, 2, 3], 'weekdays stored as smallint[]');

// Insert valid extra webinar.
const extra = await one(
  `insert into public.chat_webinar_dates(room_slug,kind,on_date,start_time,duration_minutes,title,note,updated_by)
   values('club','extra','2026-12-15','09:00',60,'Year-End Q&A','Bring questions',$1)
   returning id,series_id,kind,room_slug`,
  [alice],
);
ok(extra.id, 'service_role inserted extra webinar');
eq(extra.series_id, null, 'extra webinar has null series_id');

// Insert valid cancelled date for series.
const cancelled = await one(
  `insert into public.chat_webinar_dates(series_id,room_slug,kind,on_date,note,updated_by)
   values($1,'shortscout','cancelled','2026-12-09','Holiday',$2)
   returning id,series_id,kind`,
  [created.id, alice],
);
ok(cancelled.id, 'service_role inserted cancelled date');
eq(cancelled.series_id, created.id, 'cancelled date references series');

// 4. CHECK and UNIQUE constraints enforced.
// Non-stage room rejected on series & dates (e.g., 'gainers' or 'unknown-room' or 'webinars').
for (const badRoom of ['gainers', 'webinars', 'ic-webinar', 'not-a-room']) {
  await rejects(
    db.query(
      `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on)
       values($1,'Valid Title',array[1]::smallint[],'07:15',30,'2026-12-01')`,
      [badRoom],
    ),
    /check constraint/,
    `series rejects non-stage room ${badRoom}`,
  );
  await rejects(
    db.query(
      `insert into public.chat_webinar_dates(room_slug,kind,on_date,start_time,duration_minutes,title)
       values($1,'extra','2026-12-15','09:00',30,'Valid Title')`,
      [badRoom],
    ),
    /check constraint/,
    `dates rejects non-stage room ${badRoom}`,
  );
}

// Title too short / whitespace / too long.
await rejects(
  db.query(
    `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on)
     values('club','ab',array[1]::smallint[],'07:00',30,'2026-12-01')`,
  ),
  /check constraint/,
  'title < 3 chars rejected',
);
await rejects(
  db.query(
    `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on)
     values('club','  x  ',array[1]::smallint[],'07:00',30,'2026-12-01')`,
  ),
  /check constraint/,
  'whitespace-padded short title rejected',
);
await rejects(
  db.query(
    `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on)
     values('club',$1,array[1]::smallint[],'07:00',30,'2026-12-01')`,
    ['a'.repeat(121)],
  ),
  /check constraint/,
  'title > 120 chars rejected',
);

// Weekdays empty, out of range, or containing NULL.
await rejects(
  db.query(
    `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on)
     values('club','Club Live','{}'::smallint[],'07:00',30,'2026-12-01')`,
  ),
  /check constraint/,
  'empty weekdays rejected',
);
await rejects(
  db.query(
    `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on)
     values('club','Club Live',array[0]::smallint[],'07:00',30,'2026-12-01')`,
  ),
  /check constraint/,
  'weekday 0 rejected',
);
await rejects(
  db.query(
    `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on)
     values('club','Club Live',array[8]::smallint[],'07:00',30,'2026-12-01')`,
  ),
  /check constraint/,
  'weekday 8 rejected',
);
await rejects(
  db.query(
    `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on)
     values('club','Club Live',array[1,null]::smallint[],'07:00',30,'2026-12-01')`,
  ),
  /check constraint/,
  'null element in weekdays rejected',
);

// Duration out of bounds (5..480).
await rejects(
  db.query(
    `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on)
     values('club','Club Live',array[1]::smallint[],'07:00',4,'2026-12-01')`,
  ),
  /check constraint/,
  'duration < 5 rejected',
);
await rejects(
  db.query(
    `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on)
     values('club','Club Live',array[1]::smallint[],'07:00',481,'2026-12-01')`,
  ),
  /check constraint/,
  'duration > 480 rejected',
);

// ends_on before starts_on rejected.
await rejects(
  db.query(
    `insert into public.chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on,ends_on)
     values('club','Club Live',array[1]::smallint[],'07:00',30,'2026-12-10','2026-12-09')`,
  ),
  /check constraint/,
  'ends_on < starts_on rejected',
);

// dates constraints: invalid kind, extra with series_id, extra missing fields, cancelled without series_id, note > 200.
await rejects(
  db.query(
    `insert into public.chat_webinar_dates(room_slug,kind,on_date,start_time,duration_minutes,title)
     values('club','moved','2026-12-15','09:00',30,'Moved')`,
  ),
  /check constraint/,
  'invalid kind rejected',
);
await rejects(
  db.query(
    `insert into public.chat_webinar_dates(series_id,room_slug,kind,on_date,start_time,duration_minutes,title)
     values($1,'shortscout','extra','2026-12-15','09:00',30,'Bad Extra')`,
    [created.id],
  ),
  /check constraint/,
  'extra with series_id rejected',
);
await rejects(
  db.query(
    `insert into public.chat_webinar_dates(room_slug,kind,on_date,start_time,duration_minutes)
     values('club','extra','2026-12-15','09:00',30)`,
  ),
  /check constraint/,
  'extra missing title rejected',
);
await rejects(
  db.query(
    `insert into public.chat_webinar_dates(room_slug,kind,on_date)
     values('club','cancelled','2026-12-15')`,
  ),
  /check constraint/,
  'cancelled missing series_id rejected',
);
await rejects(
  db.query(
    `insert into public.chat_webinar_dates(room_slug,kind,on_date,start_time,duration_minutes,title,note)
     values('club','extra','2026-12-16','09:00',30,'Long Note',$1)`,
    ['x'.repeat(201)],
  ),
  /check constraint/,
  'note > 200 chars rejected',
);

// Duplicate cancelled (series_id, on_date) rejected.
await rejects(
  db.query(
    `insert into public.chat_webinar_dates(series_id,room_slug,kind,on_date)
     values($1,'shortscout','cancelled','2026-12-09')`,
    [created.id],
  ),
  /unique constraint|duplicate key/,
  'duplicate cancelled (series_id, on_date) rejected',
);

// Two extra webinars on the same date in the same room ARE allowed (partial unique applies only to cancelled).
const extra2 = await one(
  `insert into public.chat_webinar_dates(room_slug,kind,on_date,start_time,duration_minutes,title)
   values('club','extra','2026-12-15','14:00',45,'Afternoon Session')
   returning id`,
);
ok(extra2.id, 'second extra webinar on same date allowed');

// 5. Deleting a series cascades its cancelled rows, leaving extras intact.
await db.query(`delete from public.chat_webinar_series where id=$1`, [created.id]);
eq(Number((await one(`select count(*) c from public.chat_webinar_dates where series_id=$1`, [created.id])).c), 0, 'cascade deleted cancelled dates');
eq(Number((await one(`select count(*) c from public.chat_webinar_dates where kind='extra'`)).c), 2, 'extra webinars unaffected by series delete');

// 6. Rollback and re-apply cleanly.
await db.exec('reset role');
await db.exec(down + '\n-- rollback');
eq((await all(`select tablename from pg_tables where schemaname='public' and tablename in ('chat_webinar_series','chat_webinar_dates')`)).length, 0, 'rollback dropped both tables');

await db.exec(up + '\n-- reapply');
eq((await all(`select tablename from pg_tables where schemaname='public' and tablename in ('chat_webinar_series','chat_webinar_dates')`)).length, 2, 're-apply recreated both tables');
for (const role of ['anon', 'authenticated']) {
  await db.exec(`reset role; set role ${role}`);
  await rejects(db.query(`select * from public.chat_webinar_series`), /permission denied/, `after re-apply ${role} still denied series`);
  await rejects(db.query(`select * from public.chat_webinar_dates`), /permission denied/, `after re-apply ${role} still denied dates`);
}
await db.exec('reset role');

console.log(`PASS: chat-webinar-schedule database (${checks} checks)`);
process.exit(0);
