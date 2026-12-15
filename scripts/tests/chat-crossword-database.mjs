// Weekly Crossword database check on the full migration chain from the mobile fixture (synthetic data
// only): tables and constraints, RLS and service-role-only grants, chat_merge_account_columns()
// classification ('move'), cascade deletes, rollback, and clean re-apply.
// Usage: /usr/bin/node scripts/tests/chat-crossword-database.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people,scoutId};`;
const target = new URL(`.crossword-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try {
  ({ db, people } = await import(target.href));
} finally {
  await unlink(target);
}

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
let checks = 0;
const ok = (v, m) => {
  assert.ok(v, m);
  checks++;
};
const eq = (a, b, m) => {
  assert.deepEqual(a, b, m);
  checks++;
};
const fails = async (sql, args, m) => {
  await assert.rejects(db.query(sql, args), undefined, m);
  checks++;
};

const [alice, bob] = people;
const fixturePuzzle = JSON.parse(
  await readFile(`${root}lib/__tests__/fixtures/crossword-example.json`, 'utf8'),
);
const puzzleId = '20270102-0000-4000-8000-000000000001';
const otherId = '20270102-0000-4000-8000-000000000002';

// 1. Insert a valid puzzle and verify constraints reject invalid shapes.
await db.query(
  'insert into chat_crosswords(id,publish_on,title,size,grid,across,down) values($1,$2,$3,$4,$5,$6,$7)',
  [
    puzzleId,
    '2027-01-03',
    'Sunday Opener',
    fixturePuzzle.size,
    fixturePuzzle.grid,
    JSON.stringify(fixturePuzzle.across),
    JSON.stringify(fixturePuzzle.down),
  ],
);
eq(
  await one('select title,size from chat_crosswords where id=$1', [puzzleId]),
  { title: 'Sunday Opener', size: 8 },
  'puzzle row inserted',
);

await fails(
  'insert into chat_crosswords(id,publish_on,title,size,grid,across,down) values($1,$2,$3,$4,$5,$6,$7)',
  [otherId, '2027-01-03', 'Duplicate Date', 8, fixturePuzzle.grid, '[]', '[]'],
  'duplicate publish_on rejected',
);
await fails(
  'insert into chat_crosswords(id,publish_on,title,size,grid,across,down) values($1,$2,$3,$4,$5,$6,$7)',
  [otherId, '2027-01-10', '   ', 8, fixturePuzzle.grid, '[]', '[]'],
  'blank title rejected',
);
await fails(
  'insert into chat_crosswords(id,publish_on,title,size,grid,across,down) values($1,$2,$3,$4,$5,$6,$7)',
  [otherId, '2027-01-10', 'Wrong Grid Length', 8, ['AAA', 'BBB'], '[]', '[]'],
  'grid cardinality mismatch rejected',
);
await fails(
  'insert into chat_crosswords(id,publish_on,title,size,grid,across,down) values($1,$2,$3,$4,$5,$6,$7)',
  [otherId, '2027-01-10', 'Bad JSON', 8, fixturePuzzle.grid, '{}', '[]'],
  'non-array across jsonb rejected',
);

// 2. Progress rows: PK (account_id, puzzle_id) and non-negative counters.
const empty = fixturePuzzle.grid.join('').replace(/[^#]/g, '.');
await db.query(
  'insert into chat_crossword_progress(account_id,puzzle_id,letters,seconds,checks,reveals) values($1,$2,$3,$4,$5,$6)',
  [alice.id, puzzleId, empty, 42, 1, 0],
);
await db.query(
  'insert into chat_crossword_progress(account_id,puzzle_id,letters,seconds,checks,reveals) values($1,$2,$3,$4,$5,$6)',
  [bob.id, puzzleId, empty, 15, 0, 0],
);
await fails(
  'insert into chat_crossword_progress(account_id,puzzle_id,letters,seconds) values($1,$2,$3,$4)',
  [alice.id, puzzleId, empty, 50],
  'duplicate (account_id, puzzle_id) rejected',
);
await fails(
  'insert into chat_crossword_progress(account_id,puzzle_id,letters,seconds) values($1,$2,$3,$4)',
  [people[2].id, puzzleId, empty, -1],
  'negative seconds rejected',
);

// 3. RLS enabled and only service_role has privileges.
for (const table of ['chat_crosswords', 'chat_crossword_progress']) {
  ok((await one('select relrowsecurity v from pg_class where relname=$1', [table])).v, `${table} RLS on`);
  for (const role of ['anon', 'authenticated']) {
    ok(!(await one(`select has_table_privilege($1,$2,'select') v`, [role, table])).v, `${role} cannot read ${table}`);
    ok(!(await one(`select has_table_privilege($1,$2,'insert') v`, [role, table])).v, `${role} cannot insert ${table}`);
  }
}

// 4. chat_merge_account_columns() classifies chat_crossword_progress.account_id as 'move' without error.
const mergeCols = (await db.query('select table_name::text t, column_name c, action a from public.chat_merge_account_columns()')).rows;
const cwCol = mergeCols.find((r) => r.t.replace(/^public\./, '') === 'chat_crossword_progress' && r.c === 'account_id');
eq(cwCol?.a, 'move', 'chat_crossword_progress.account_id classified as move');
const toastCol = mergeCols.find((r) => r.t.replace(/^public\./, '') === 'chat_toast_preferences' && r.c === 'account_id');
eq(toastCol?.a, 'move', 'chat_toast_preferences.account_id still classified as move');

// 5. Deleting a puzzle cascades to progress rows.
await db.query('delete from chat_crosswords where id=$1', [puzzleId]);
eq(Number((await one('select count(*) n from chat_crossword_progress')).n), 0, 'deleting puzzle cascades progress');

// 6. Rollback removes both tables and re-apply restores them cleanly.
await db.exec(await readFile(`${root}supabase/rollbacks/20270102120000_chat_crosswords.down.sql`, 'utf8'));
ok(
  !(await one("select to_regclass('public.chat_crosswords')::text v")).v &&
    !(await one("select to_regclass('public.chat_crossword_progress')::text v")).v,
  'rollback drops both tables',
);
await db.exec(
  (await readFile(`${root}supabase/migrations/20270102120000_chat_crosswords.sql`, 'utf8')) +
    '\n-- re-applied after rollback',
);
ok((await one("select to_regclass('public.chat_crosswords')::text v")).v, 'migration re-applies cleanly');
ok((await one("select to_regclass('public.chat_crossword_progress')::text v")).v, 'progress table restored');

console.log(
  `PASS ${checks} Crossword database assertions: constraints, RLS/service_role grants, chat_merge_account_columns(), cascades, rollback + re-apply.`,
);
