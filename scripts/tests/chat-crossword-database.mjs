// Weekly Crossword database check on the full migration chain from the mobile fixture (synthetic data
// only): tables and constraints, chat_crossword_save() atomic function (insert, update, monotonic
// counters, seconds jump cap, revealed bitstring OR-merge & clear flag, solved only on exact match,
// immutability after solved), RLS/service_role grants, chat_merge_account_columns() classification,
// cascade deletes, rollback (including dropping the function), and clean re-apply.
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
const sol = fixturePuzzle.grid.join('');
const empty = sol.replace(/[^#]/g, '.');
const emptyRev = '0'.repeat(sol.length);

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

// 2. Progress table bounds constraints.
await fails(
  'insert into chat_crossword_progress(account_id,puzzle_id,letters,seconds) values($1,$2,$3,$4)',
  [people[2].id, puzzleId, empty, -1],
  'negative seconds rejected',
);
await fails(
  'insert into chat_crossword_progress(account_id,puzzle_id,letters,seconds) values($1,$2,$3,$4)',
  [people[2].id, puzzleId, empty, 86401],
  'seconds over 86400 rejected',
);
await fails(
  'insert into chat_crossword_progress(account_id,puzzle_id,letters,checks) values($1,$2,$3,$4)',
  [people[2].id, puzzleId, empty, 10001],
  'checks over 10000 rejected',
);
await fails(
  'insert into chat_crossword_progress(account_id,puzzle_id,letters,revealed) values($1,$2,$3,$4)',
  [people[2].id, puzzleId, empty, '012'],
  'invalid revealed bitstring rejected',
);

// 3. Atomic save function public.chat_crossword_save() (also verifying PostgREST to_jsonb shape).
const save = async (account, letters, seconds, checksVal, revealsVal, revealed = emptyRev, clear = false) =>
  (
    await one(
      'select to_jsonb(public.chat_crossword_save(p_account => $1, p_puzzle => $2, p_letters => $3, p_seconds => $4, p_checks => $5, p_reveals => $6, p_revealed => $7, p_clear => $8)) as result',
      [account, puzzleId, letters, seconds, checksVal, revealsVal, revealed, clear],
    )
  ).result;

const revA = '1' + '0'.repeat(63);
const revB = '01' + '0'.repeat(62);
const revAB = '11' + '0'.repeat(62);

// 3a. Insert
const r1 = await save(alice.id, 'R' + empty.slice(1), 40, 2, 1, revA, false);
eq(r1.letters, 'R' + empty.slice(1), 'save inserts letters');
eq(r1.seconds, 40, 'save inserts seconds');
eq(r1.checks, 2, 'save inserts checks');
eq(r1.reveals, 1, 'save inserts reveals');
eq(r1.revealed, revA, 'save inserts revealed bits');
eq(r1.solved_at, null, 'partial save does not set solved_at');

// 3b. Update: greatest-of counters, revealed bits OR-merged (only grow), lower inputs do not regress.
const r2 = await save(alice.id, 'RI' + empty.slice(2), 10, 0, 0, revB, false);
eq(r2.letters, 'RI' + empty.slice(2), 'update replaces letters');
eq(r2.seconds, 40, 'seconds never decreases');
eq(r2.checks, 2, 'checks never decreases');
eq(r2.reveals, 1, 'reveals never decreases');
eq(r2.revealed, revAB, 'revealed bits only grow (OR-merged)');
eq(r2.solved_at, null, 'still unsolved');

// 3c. Seconds jump cap: claiming 5000 seconds right away caps to prev (40) + elapsed (~0) + 120 = 160.
const rJump = await save(alice.id, 'RID' + empty.slice(3), 5000, 2, 1, emptyRev, false);
ok(rJump.seconds >= 160 && rJump.seconds <= 165, `seconds jump capped near 160 (got ${rJump.seconds})`);
eq(rJump.revealed, revAB, 'passing all-zero revealed without clear preserves stored revealed bits');

// 3d. Clear flag resets revealed bits while unsolved.
const rClear = await save(alice.id, empty, rJump.seconds + 1, 2, 1, emptyRev, true);
eq(rClear.letters, empty, 'clear stores empty letters');
eq(rClear.revealed, emptyRev, 'clear resets revealed bits while unsolved');
eq(rClear.solved_at, null, 'clear stays unsolved');

// 3e. Full grid with one wrong letter does NOT set solved_at.
const wrongFull = 'X' + sol.slice(1);
const rWrong = await save(alice.id, wrongFull, rClear.seconds + 2, 3, 1, revA, false);
eq(rWrong.solved_at, null, 'wrong full grid does not set solved_at');

// 3f. Exact solution match sets solved_at.
const rSolved = await save(alice.id, sol, rWrong.seconds + 5, 3, 2, revB, false);
ok(typeof rSolved.solved_at === 'string' && rSolved.solved_at.length > 0, 'exact match sets solved_at');
eq(rSolved.revealed, revAB, 'solved save keeps merged revealed bits');

// 3g. Once solved, further saves (even with clear=true and higher counters) change NOTHING.
const rAfter = await save(alice.id, empty, rSolved.seconds + 50, 99, 99, emptyRev, true);
eq(rAfter.letters, sol, 'letters unchanged after solved');
eq(rAfter.seconds, rSolved.seconds, 'seconds unchanged after solved');
eq(rAfter.checks, rSolved.checks, 'checks unchanged after solved');
eq(rAfter.reveals, rSolved.reveals, 'reveals unchanged after solved');
eq(rAfter.revealed, rSolved.revealed, 'revealed unchanged after solved');
eq(rAfter.solved_at, rSolved.solved_at, 'solved_at unchanged after solved');
eq(rAfter.updated_at, rSolved.updated_at, 'updated_at unchanged after solved');

// Bob has independent progress on the same puzzle.
const rBob = await save(bob.id, 'R' + empty.slice(1), 15, 0, 0, emptyRev, false);
eq(rBob.solved_at, null, 'bob has separate progress');

// 4. RLS enabled and only service_role has table and function privileges.
const fnSig = 'public.chat_crossword_save(uuid,uuid,text,integer,integer,integer,text,boolean)';
for (const table of ['chat_crosswords', 'chat_crossword_progress']) {
  ok((await one('select relrowsecurity v from pg_class where relname=$1', [table])).v, `${table} RLS on`);
  for (const role of ['anon', 'authenticated']) {
    ok(!(await one(`select has_table_privilege($1,$2,'select') v`, [role, table])).v, `${role} cannot read ${table}`);
    ok(!(await one(`select has_table_privilege($1,$2,'insert') v`, [role, table])).v, `${role} cannot insert ${table}`);
  }
}
for (const role of ['anon', 'authenticated']) {
  ok(!(await one(`select has_function_privilege($1,$2,'execute') v`, [role, fnSig])).v, `${role} cannot execute chat_crossword_save`);
}
ok((await one(`select has_function_privilege('service_role',$1,'execute') v`, [fnSig])).v, 'service_role can execute chat_crossword_save');

// 5. chat_merge_account_columns() classifies chat_crossword_progress.account_id as 'move' without error.
const mergeCols = (await db.query('select table_name::text t, column_name c, action a from public.chat_merge_account_columns()')).rows;
const cwCol = mergeCols.find((r) => r.t.replace(/^public\./, '') === 'chat_crossword_progress' && r.c === 'account_id');
eq(cwCol?.a, 'move', 'chat_crossword_progress.account_id classified as move');
const toastCol = mergeCols.find((r) => r.t.replace(/^public\./, '') === 'chat_toast_preferences' && r.c === 'account_id');
eq(toastCol?.a, 'move', 'chat_toast_preferences.account_id still classified as move');

// 6. Deleting a puzzle cascades to progress rows.
await db.query('delete from chat_crosswords where id=$1', [puzzleId]);
eq(Number((await one('select count(*) n from chat_crossword_progress')).n), 0, 'deleting puzzle cascades progress');

// 7. Rollback removes both tables and the save function; re-apply restores them cleanly.
await db.exec(await readFile(`${root}supabase/rollbacks/20270102120000_chat_crosswords.down.sql`, 'utf8'));
ok(
  !(await one("select to_regclass('public.chat_crosswords')::text v")).v &&
    !(await one("select to_regclass('public.chat_crossword_progress')::text v")).v,
  'rollback drops both tables',
);
ok(!(await one(`select to_regprocedure($1)::text v`, [fnSig])).v, 'rollback drops chat_crossword_save function');

await db.exec(
  (await readFile(`${root}supabase/migrations/20270102120000_chat_crosswords.sql`, 'utf8')) +
    '\n-- re-applied after rollback',
);
ok((await one("select to_regclass('public.chat_crosswords')::text v")).v, 'migration re-applies cleanly');
ok((await one("select to_regclass('public.chat_crossword_progress')::text v")).v, 'progress table restored');
ok((await one(`select to_regprocedure($1)::text v`, [fnSig])).v, 'chat_crossword_save function restored');

console.log(
  `PASS ${checks} Crossword database assertions: constraints, atomic chat_crossword_save(), bounds/jump cap, revealed bits/clear, solved immutability, RLS/grants, chat_merge_account_columns(), cascades, rollback + re-apply.`,
);
