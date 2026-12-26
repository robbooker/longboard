// Weekly Crossword browser test against the synthetic fixture on this test's own ports
// (localhost:3602, database 127.0.0.1:54802). Synthetic accounts and puzzles only.
//
// Checks, on a computer (1280x800): the Crossword has no Apps row of its own (it is in Games) and
// its own address opens this week's puzzle; typing fills a word and moves on; tapping the selected cell (and Space) switches between
// Across and Down; an arrow across the direction switches first, then moves; Backspace clears and
// steps back; finishing a word moves to the next unfinished clue; Check word marks only the wrong
// letter and the mark goes when the letter changes; a reload keeps the letters; Reveal puzzle
// shows "Solved in m:ss with N revealed" and saves it to the server (a reload with this browser's
// own copy wiped is still solved); the Archive lists the puzzles newest first with "Solved in",
// "In progress" and "Not started"; a puzzle dated next Sunday is not listed for a member and its
// puzzle and progress addresses answer 404; an admin does see it, marked Upcoming.
// On a phone (390x844, touch): the on-screen keyboard types and deletes, its keys are at least
// 40px tall, the grid is square and fits the width, nothing scrolls sideways, and the current clue
// and the whole grid are on screen above the keyboard.
// Round two: typing works on opening with no click; Enter and Shift+Enter move between clues; Tab
// jumps to the next empty square and Shift+Tab back (on a solved grid Tab leaves it); a second tab still holding older letters cannot empty or un-solve a solved
// puzzle (its Clear puzzle, and a raw older save, both come back solved); revealed marks come back
// from the server; a second member on the same browser gets a clean grid and only her own letters
// are saved; Clear puzzle stays cleared after a reload; a failed load says so with Try again and
// recovers; on a tablet (820x1180 and 1180x820, touch) the letter keyboard stays inside the app, and
// off the sidebar when it shows; the app plays inside a Quad pane.
//
// The saves here go through the real public.chat_crossword_save() in the fixture's database (the
// fixture answers /rest/v1/rpc/<name> by running the function), so its rules are what is tested.
//
// CHAT_SHOT_DIR=<dir> also saves pictures of each state there.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3602';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54802';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) await mkdir(shots, { recursive: true });

const control = async (path, body = {}) => {
  const r = await fetch(fixture + '/test/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  return text ? JSON.parse(text) : null;
};
const sql = (text, args = []) => control('sql', { sql: text, args });

const example = JSON.parse(
  await readFile(new URL('../../lib/__tests__/fixtures/crossword-example.json', import.meta.url), 'utf8'),
);
const clues = (list) => JSON.stringify(list.map(({ num, row, col, answer, clue }) => ({ num, row, col, answer, clue })));

// This week's Sunday in New York, the one before, and the next one (not out yet).
const nyToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const day = (iso, add) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + add);
  return d.toISOString().slice(0, 10);
};
const sunday = day(nyToday, -new Date(`${nyToday}T12:00:00Z`).getUTCDay());
const dateLine = (iso) =>
  new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));

const THIS_WEEK = '36020000-0000-4000-8000-000000000001';
const LAST_WEEK = '36020000-0000-4000-8000-000000000002';
const NEXT_WEEK = '36020000-0000-4000-8000-000000000003';
await sql('delete from chat_crosswords');
for (const [id, publishOn, title] of [
  [THIS_WEEK, sunday, 'Market Makers'],
  [LAST_WEEK, day(sunday, -7), 'Opening Bell'],
  [NEXT_WEEK, day(sunday, 7), 'Not Out Yet'],
]) {
  await sql(
    `insert into chat_crosswords(id,publish_on,title,size,grid,across,down) values($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)`,
    [id, publishOn, title, example.size, example.grid, clues(example.across), clues(example.down)],
  );
}

await sql("update profiles set role='admin' where email='alice@example.test'");

// Signed out: API routes refuse.
assert.equal((await fetch(`${base}/api/chat/crossword`)).status, 401, 'signed out: list refused');
assert.equal((await fetch(`${base}/api/chat/crossword/${THIS_WEEK}`)).status, 401, 'signed out: puzzle refused');

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});
const errors = [];
const watch = (page, who) => {
  page.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|favicon/.test(m.text())) errors.push(`${who} console: ${m.text()}`);
  });
  page.setDefaultTimeout(60000);
};
const shot = async (page, name) => {
  if (!shots) return;
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {})));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.screenshot({ path: `${shots}/${name}.png` });
};
// The look for the next page load: the browser's own copy and the cookie the first paint reads.
const theme = async (page, value) => {
  await page.browserContext().setCookie({ name: 'longboard-chat-theme', value, domain: 'localhost', path: '/' });
  await page.evaluate((v) => localStorage.setItem('longboard-public-chat-theme-v1', v), value);
};

// What the grid shows, read from the page.
const letterAt = (page, cell) =>
  page.$eval(`[data-cell="${cell}"]`, (el) => el.querySelector('span:last-child')?.textContent?.trim() ?? '');
const lettersAt = (page, cells) => Promise.all(cells.map((c) => letterAt(page, c)));
const selected = (page) => page.$$eval('[data-cell][data-selected="true"]', (els) => els.map((e) => e.dataset.cell));
const inWord = (page) => page.$$eval('[data-cell][data-in-word="true"]', (els) => els.map((e) => e.dataset.cell));
const clue = (page) => page.$eval('[data-crossword-active-clue] p', (el) => el.textContent.replace(/\s+/g, ' ').trim());
const waitClue = (page, start) =>
  page.waitForFunction(
    (s) => document.querySelector('[data-crossword-active-clue] p')?.textContent.replace(/\s+/g, ' ').trim().startsWith(s),
    {},
    start,
  );
const waitSelected = (page, cell) => page.waitForSelector(`[data-cell="${cell}"][data-selected="true"]`);
// React has taken over this server-rendered control (its handler is attached), so input is not lost.
const hydrated = (page, selector, prop) =>
  page.waitForFunction(
    (s, p) => [...document.querySelectorAll(s)].some((el) => Object.keys(el).some((k) => k.startsWith('__reactProps$') && (!p || typeof el[k]?.[p] === 'function'))),
    {},
    selector,
    prop,
  );
// The puzzle is on screen and ready for input: the grid shows with its starting square selected.
// (The app is drawn by the browser only, and opens the puzzle once, so nothing resets it later.)
const gridReady = async (page, scope = '') => {
  await page.waitForSelector(`${scope} [data-crossword-grid]`, { visible: true });
  await page.waitForSelector(`${scope} [data-cell][data-selected="true"]`);
};
// The first input of a section: pick a clue (click, or tap on a touch screen) and repeat until its
// first square is the selected one. Picking a clue twice changes nothing, so repeating is safe.
const pickClue = async (page, key, cell, { touch = false, scope = '' } = {}) => {
  const target = `${scope} [data-clue="${key}"]`;
  const want = `${scope} [data-cell="${cell}"][data-selected="true"]`;
  for (let attempt = 0; ; attempt++) {
    await (touch ? page.tap(target) : page.click(target));
    try {
      await page.waitForSelector(want, { timeout: attempt < 5 ? 5000 : 60000 });
      return;
    } catch (error) {
      if (attempt >= 5) throw error;
    }
  }
};
const waitLetter = (page, cell, letter) =>
  page.waitForFunction(
    (c, l) => (document.querySelector(`[data-cell="${c}"] span:last-child`)?.textContent?.trim() ?? '') === l,
    {},
    cell,
    letter,
  );
const saved = (page, id) => {
  const wait = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith(`/api/chat/crossword/${id}/progress`) && r.status() === 200);
  wait.catch(() => {}); // a failure elsewhere closes the page first; that failure is the one to report
  return wait;
};
const menu = async (page, item) => {
  await page.click('[data-crossword-menu-btn]');
  await page.waitForSelector('[data-crossword-menu]', { visible: true });
  const button = await page.evaluateHandle(
    (label) => [...document.querySelectorAll('[data-crossword-menu] button')].find((b) => b.textContent?.trim() === label),
    item,
  );
  assert(button.asElement(), `the menu has "${item}"`);
  await button.asElement().click();
};
const archiveRows = (page) =>
  page.$$eval('[data-archive-puzzle]', (rows) =>
    rows.map((row) => ({
      id: row.dataset.archivePuzzle,
      status: row.querySelector('[data-archive-status]')?.getAttribute('data-archive-status'),
      text: row.textContent.replace(/\s+/g, ' ').trim(),
    })),
  );
const api = (page, path, init) => page.evaluate(async (p, i) => {
  const r = await fetch(p, i);
  return { status: r.status, body: await r.json().catch(() => null) };
}, path, init);

try {
  // 1. A computer.
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  watch(page, 'desktop');
  await page.setViewport({ width: 1280, height: 800, isMobile: false, hasTouch: false });
  await signIn(page, base, 'bob@example.test', { next: '/chat' });
  await theme(page, 'dark');
  await page.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });

  // The Crossword lives in Games now: the Apps list has one Games row (a link to the games library)
  // and no Crossword row. The Crossword's own address still opens this week's puzzle.
  const GAMES = '#chat-room-navigation a[data-chat-games]';
  await page.waitForSelector(GAMES, { visible: true });
  assert.equal(await page.$eval(GAMES, (a) => a.textContent.trim()), 'Games', 'Games is listed in the Apps section');
  assert.match(await page.$eval(GAMES, (a) => a.getAttribute('href')), /^\/chat\/games\?from=[a-z]+(-[a-z]+)*$/, 'and links to the games library, carrying the room to come back to');
  assert.equal(await page.$('#chat-room-navigation a[data-chat-app="crossword"]'), null, 'the Crossword has no Apps row of its own');
  await page.goto(`${base}/chat?page=crossword`, { waitUntil: 'domcontentloaded' });
  await gridReady(page);
  assert.equal(await page.$eval(GAMES, (a) => a.getAttribute('aria-current')), 'page', 'with the Crossword open, Games is the open row');
  assert.equal(await page.$eval('[data-crossword-app] h2', (el) => el.textContent.trim()), 'Market Makers', "this week's puzzle opens first");
  assert.equal(await page.$eval('[data-crossword-app] header p', (el) => el.textContent.trim()), dateLine(sunday), 'with its Sunday date');
  assert.deepEqual(await selected(page), ['0-0'], 'the first square is selected');
  assert.match(await clue(page), /^1 Across: /, 'and its clue is shown');

  // Item 8: on a desktop (fine pointer), the grid is focused on open so typing works immediately.
  // Focus is given just after the grid is drawn; wait for it, then typing must work with no click.
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-cell') === '0-0');
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('data-cell')),
    '0-0',
    'fine pointer focuses the first empty cell of 1 Across on open',
  );
  await page.keyboard.type('r');
  await waitLetter(page, '0-0', 'R');
  await waitSelected(page, '0-1');
  await page.keyboard.press('Backspace');
  await waitLetter(page, '0-0', '');
  await waitSelected(page, '0-0');

  // Item 7: Enter / Shift+Enter move between clues.
  await page.keyboard.press('Enter');
  await waitClue(page, '4 Across: ');
  await page.keyboard.down('Shift');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Shift');
  await waitClue(page, '1 Across: ');

  // Tab jumps to the next empty square, skipping filled ones; Shift+Tab goes back.
  await page.keyboard.type('ri');
  await waitSelected(page, '0-2');
  await page.keyboard.press('ArrowLeft');
  await waitSelected(page, '0-1');
  await page.keyboard.press('ArrowLeft');
  await waitSelected(page, '0-0');
  await page.keyboard.press('Tab');
  await waitSelected(page, '0-2');
  assert.deepEqual(await selected(page), ['0-2'], 'Tab skips the filled square to the next empty one');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-cell')), '0-2', 'and the keyboard stays on the grid');
  await page.keyboard.press('Tab');
  await waitSelected(page, '0-4');
  await waitClue(page, '4 Across: ');
  await page.keyboard.down('Shift');
  await page.keyboard.press('Tab');
  await page.keyboard.up('Shift');
  await waitSelected(page, '0-2');
  await waitClue(page, '1 Across: ');
  assert.deepEqual(await lettersAt(page, ['0-0', '0-1', '0-2']), ['R', 'I', ''], 'Tab changes no letters');
  await page.keyboard.press('Backspace');
  await waitLetter(page, '0-1', '');
  await waitSelected(page, '0-1');
  await page.keyboard.press('Backspace');
  await waitLetter(page, '0-0', '');
  await waitSelected(page, '0-0');

  // Typing fills the word and moves on.
  await page.click('[data-cell="0-4"]');
  await waitSelected(page, '0-4');
  assert.match(await clue(page), /^4 Across: Chapters in history$/, 'the current clue follows the selected square');
  assert.deepEqual(await inWord(page), ['0-4', '0-5', '0-6', '0-7'], 'the whole word is highlighted');
  await page.keyboard.type('era');
  await waitSelected(page, '0-7');
  assert.deepEqual(await lettersAt(page, ['0-4', '0-5', '0-6', '0-7']), ['E', 'R', 'A', ''], 'typing fills the word, one square at a time');
  assert.match(
    await page.$eval('[data-cell="0-4"]', (el) => el.getAttribute('aria-label')),
    /^Row 1, column 5, 4 Across, letter E$/,
    'a square says where it is and what is in it',
  );

  // Tapping the selected square switches direction; so does Space.
  await page.click('[data-cell="0-7"]');
  await waitClue(page, '7 Down: ');
  assert.deepEqual(await selected(page), ['0-7'], 'the same square stays selected');
  assert.deepEqual(await inWord(page), ['0-7', '1-7', '2-7', '3-7'], 'the Down word is highlighted');
  await page.click('[data-cell="0-7"]');
  await waitClue(page, '4 Across: ');
  await page.keyboard.press('Space');
  await waitClue(page, '7 Down: ');
  await page.keyboard.press('Space');
  await waitClue(page, '4 Across: ');

  // An arrow across the direction switches first, then moves. Backspace clears and steps back.
  await page.keyboard.press('ArrowDown');
  await waitClue(page, '7 Down: ');
  assert.deepEqual(await selected(page), ['0-7'], 'the first arrow only turns');
  await page.keyboard.press('ArrowDown');
  await waitSelected(page, '1-7');
  await page.keyboard.press('ArrowUp');
  await waitSelected(page, '0-7');
  await page.keyboard.type('s');
  await waitSelected(page, '1-7');
  assert.equal(await letterAt(page, '0-7'), 'S');
  await page.keyboard.press('Backspace');
  await waitSelected(page, '0-7');
  await waitLetter(page, '0-7', '');

  // Finishing a word moves to the next unfinished clue.
  await page.keyboard.press('Space');
  await waitClue(page, '4 Across: ');
  await page.click('[data-cell="0-0"]');
  await waitClue(page, '1 Across: ');
  await page.keyboard.type('rid');
  await waitClue(page, '4 Across: ');
  assert.deepEqual(await lettersAt(page, ['0-0', '0-1', '0-2']), ['R', 'I', 'D'], 'typing fills 1 Across');
  assert.deepEqual(await selected(page), ['0-7'], 'and lands on the first empty square of the next unfinished word');
  assert.equal(await page.$eval('[data-clue="across-1"]', (b) => b.dataset.filled), 'true', 'a filled clue is dimmed in the list');
  assert.equal(await page.$eval('[data-clue="across-4"]', (b) => b.dataset.active), 'true', 'the current clue is marked in the list');

  // Clicking a clue selects its word; Check word marks only the wrong letter.
  await page.click('[data-clue="across-9"]');
  await waitSelected(page, '1-4');
  await page.keyboard.type('zo');
  await waitSelected(page, '1-6');
  await menu(page, 'Check word');
  await page.waitForSelector('[data-cell="1-4"][data-wrong="true"]');
  assert.equal(await page.$eval('[data-cell="1-5"]', (el) => el.dataset.wrong ?? null), null, 'the right letter is left alone');
  assert.equal(await page.$('[data-cell="0-0"][data-wrong]'), null, 'other words are not checked');
  assert.match(await page.$eval('[data-cell="1-4"]', (el) => el.getAttribute('aria-label')), /letter Z, wrong$/, 'the mark is read out');
  assert.notEqual(
    await page.$eval('[data-cell="1-4"]', (el) => getComputedStyle(el, '::before').backgroundImage),
    'none',
    'the wrong letter has a slash through it, not only a colour',
  );
  assert.equal(await page.$('[data-crossword-menu]'), null, 'the menu closes');
  await shot(page, 'desktop-dark-mid-solve');

  // The mark goes away when the letter changes.
  await page.click('[data-cell="1-4"]');
  await waitSelected(page, '1-4');
  await page.keyboard.type('v');
  await waitLetter(page, '1-4', 'V');
  assert.equal(await page.$('[data-cell][data-wrong]'), null, 'the mark goes when the letter changes');

  // A reload keeps the letters (here in the light theme, for the picture).
  await theme(page, 'light');
  await page.goto(`${base}/chat?page=crossword`, { waitUntil: 'domcontentloaded' });
  await gridReady(page);
  assert.deepEqual(await lettersAt(page, ['0-0', '0-1', '0-2', '1-4', '1-5', '0-7']), ['R', 'I', 'D', 'V', 'O', ''], 'a reload keeps the letters');
  await pickClue(page, 'down-5', '0-5');
  await waitClue(page, '5 Down: ');
  await shot(page, 'desktop-light-mid-solve');

  // A second tab on the same puzzle, left holding these older letters.
  const stale = await context.newPage();
  watch(stale, 'second tab');
  await stale.setViewport({ width: 1280, height: 800, isMobile: false, hasTouch: false });
  await stale.goto(`${base}/chat?page=crossword`, { waitUntil: 'domcontentloaded' });
  await gridReady(stale);
  await waitLetter(stale, '1-4', 'V');
  assert.equal(await letterAt(stale, '7-7'), '');
  await page.bringToFront();

  // Reveal puzzle: solved, and saved to the server.
  const timeBefore = await page.$eval('[data-crossword-timer]', (el) => el.textContent.trim());
  assert.match(timeBefore, /^\d+:\d{2}$/, 'the timer reads m:ss');
  const solveSaved = saved(page, THIS_WEEK);
  await menu(page, 'Reveal puzzle');
  await page.waitForSelector('[data-crossword-solved]', { visible: true });
  const solvedText = await page.$eval('[data-crossword-solved] p', (el) => el.textContent.trim());
  assert.match(solvedText, /^Solved in \d+:\d{2} with \d+ revealed$/, `solved line (${solvedText})`);
  const revealedCount = await page.$$eval('[data-cell][data-revealed="true"]', (els) => els.length);
  // Every white square but the eight already right (R I D, E R A, V O).
  assert.equal(revealedCount, example.grid.join('').replace(/#/g, '').length - 8, 'only the squares that were filled in for the member are marked revealed');
  assert.equal(solvedText, `${solvedText.match(/^Solved in \d+:\d{2}/)[0]} with ${revealedCount} revealed`);
  assert.equal(await letterAt(page, '7-7'), 'G', 'the grid is filled in');
  assert.equal(await page.$('[data-crossword-menu-btn]'), null, 'nothing left to check, reveal or clear');
  assert.equal((await (await solveSaved).json()).solvedAt?.length > 0, true, 'the server marks it solved');
  const [row] = await sql('select letters,reveals,solved_at from chat_crossword_progress where puzzle_id=$1', [THIS_WEEK]);
  assert.equal(row.letters, example.grid.join(''), 'the solved grid is stored');
  assert.equal(row.reveals, revealedCount);
  assert(row.solved_at, 'with the time it was solved');
  await shot(page, 'desktop-light-solved');

  // The second tab does not know. Its Clear puzzle is answered with the solved puzzle, which it
  // then shows; nothing stored changes. The same for a plain older save.
  const stored = () => sql("select p.letters,p.revealed,p.seconds,p.checks,p.reveals,p.solved_at from chat_crossword_progress p join profiles pr on pr.id=p.account_id where pr.email='bob@example.test' and p.puzzle_id=$1", [THIS_WEEK]);
  const [solvedRow] = await stored();
  await stale.bringToFront();
  assert.equal(await stale.$('[data-crossword-solved]'), null, 'the second tab still shows the unfinished grid');
  const staleSaved = saved(stale, THIS_WEEK);
  await menu(stale, 'Clear puzzle');
  await stale.waitForSelector('[data-crossword-confirm-clear]', { visible: true });
  await stale.click('[data-crossword-confirm-clear]');
  const staleRequest = (await staleSaved).request().postData();
  assert.equal(JSON.parse(staleRequest).clear, true, 'the second tab really asked to clear');
  assert.equal((await (await staleSaved).json()).letters, example.grid.join(''), 'the answer is the solved grid');
  await stale.waitForSelector('[data-crossword-solved]', { visible: true });
  await waitLetter(stale, '7-7', 'G');
  assert.equal(await stale.$eval('[data-crossword-solved] p', (el) => el.textContent.trim()), solvedText, 'the second tab now shows it solved');
  assert.deepEqual(await stored(), [solvedRow], 'a late Clear puzzle changes nothing once solved');
  const older = await api(stale, `/api/chat/crossword/${THIS_WEEK}/progress`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ letters: example.grid.join('').replace(/[A-Z]/g, '.').replace(/^.../, 'RID'), seconds: 9000, checks: 50, reveals: 0 }),
  });
  assert.equal(older.status, 200);
  assert.equal(older.body.letters, example.grid.join(''), 'an older save is answered with the solved grid');
  assert.deepEqual(await stored(), [solvedRow], 'and changes nothing: letters, time, counts and solved time all stay');
  await stale.close();
  await page.bringToFront();

  // Still solved after a reload, from the server alone (this browser's own copy is wiped first).
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('lb-crossword')) localStorage.removeItem(key); });
  await theme(page, 'dark');
  await page.goto(`${base}/chat?page=crossword`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-crossword-solved]', { visible: true });
  assert.equal(
    (await page.$eval('[data-crossword-solved] p', (el) => el.textContent.trim())),
    solvedText,
    'the same solved line after a reload',
  );
  assert.equal(await letterAt(page, '7-7'), 'G');
  assert.equal(
    await page.$$eval('[data-cell][data-revealed="true"]', (els) => els.length),
    revealedCount,
    'revealed marks follow the member from the server after wiping localStorage',
  );
  await shot(page, 'desktop-dark-solved');

  // On a solved grid there is no empty square: Tab leaves the grid instead of trapping the keyboard.
  await page.focus('[data-cell][data-selected="true"]');
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-crossword-grid]'))), true);
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => !document.activeElement?.closest('[data-crossword-grid]'));

  // The Archive: newest first, each with its status; next Sunday's puzzle is not there.
  await page.click('[data-crossword-archive-btn]');
  await page.waitForSelector(`[data-archive-puzzle="${LAST_WEEK}"]`, { visible: true });
  let rows = await archiveRows(page);
  assert.deepEqual(rows.map((r) => [r.id, r.status]), [[THIS_WEEK, 'solved'], [LAST_WEEK, 'new']], 'the Archive lists what is out, newest first');
  assert.equal(rows[0].text, `${dateLine(sunday)}Market Makers${solvedText.match(/^Solved in \d+:\d{2}/)[0]}`);
  assert.equal(rows[1].text, `${dateLine(day(sunday, -7))}Opening BellNot started`);
  assert.equal(await page.evaluate(() => document.body.innerText.includes('Not Out Yet')), false, 'a puzzle that is not out is not shown');

  const list = await api(page, '/api/chat/crossword');
  assert.deepEqual(list.body.puzzles.map((p) => p.id), [THIS_WEEK, LAST_WEEK], 'nor sent to a member');
  assert.equal((await api(page, `/api/chat/crossword/${NEXT_WEEK}`)).status, 404, 'its address answers 404 for a member');
  const early = await api(page, `/api/chat/crossword/${NEXT_WEEK}/progress`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ letters: example.grid.join(''), seconds: 1, checks: 0, reveals: 0 }),
  });
  assert.equal(early.status, 404, 'and it cannot be played early');
  assert.deepEqual(await sql('select 1 from chat_crossword_progress where puzzle_id=$1', [NEXT_WEEK]), []);

  // An earlier puzzle opens from the Archive; one letter makes it "In progress".
  await page.click(`[data-archive-puzzle="${LAST_WEEK}"]`);
  await gridReady(page);
  assert.equal(await page.$eval('[data-crossword-app] h2', (el) => el.textContent.trim()), 'Opening Bell', 'the grid that appears is the chosen puzzle, never the one left behind');
  assert.equal(await page.$('[data-crossword-solved]'), null);
  const letterSaved = saved(page, LAST_WEEK);
  await page.click('[data-cell="0-4"]');
  await waitSelected(page, '0-4');
  await page.keyboard.type('e');
  await waitLetter(page, '0-4', 'E');
  await letterSaved;
  await page.click('[data-crossword-archive-btn]');
  await page.waitForSelector(`[data-archive-puzzle="${LAST_WEEK}"] [data-archive-status="started"]`, { visible: true });
  rows = await archiveRows(page);
  assert.equal(rows[1].text, `${dateLine(day(sunday, -7))}Opening BellIn progress`);
  await shot(page, 'desktop-dark-archive');

  // Back to this week's puzzle from the Archive.
  await (await page.evaluateHandle(() => [...document.querySelectorAll('[data-crossword-archive] button')].find((b) => b.textContent.trim() === "This week's puzzle"))).asElement().click();
  await page.waitForSelector('[data-crossword-solved]', { visible: true });
  assert.equal(await page.$eval('[data-crossword-app] h2', (el) => el.textContent.trim()), 'Market Makers');
  assert.equal(await letterAt(page, '7-7'), 'G');

  if (shots) {
    // The other looks, on last week's puzzle (nothing is typed: pictures must not change the run).
    for (const look of ['terminal', 'paper-terminal', 'blade-runner']) {
      await theme(page, look);
      await page.goto(`${base}/chat?page=crossword`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-crossword-archive-btn]', { visible: true });
      await page.click('[data-crossword-archive-btn]');
      await page.waitForSelector(`[data-archive-puzzle="${LAST_WEEK}"]`, { visible: true });
      await page.click(`[data-archive-puzzle="${LAST_WEEK}"]`);
      await gridReady(page);
      await pickClue(page, 'across-10', '2-0');
      await waitClue(page, '10 Across: ');
      await shot(page, `desktop-${look}-mid-solve`);
    }
    await theme(page, 'dark');
  }

  // 2. A phone: last week's puzzle with the on-screen keyboard.
  const phone = await context.newPage();
  watch(phone, 'phone');
  await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await phone.goto(`${base}/chat?page=crossword`, { waitUntil: 'domcontentloaded' });
  await phone.waitForSelector('[data-crossword-archive-btn]', { visible: true });
  assert.equal(await phone.evaluate(() => matchMedia('(pointer: coarse)').matches), true, 'a touch screen');
  await phone.tap('[data-crossword-archive-btn]');
  await phone.waitForSelector(`[data-archive-puzzle="${LAST_WEEK}"]`, { visible: true });
  assert.equal(await phone.$('[data-crossword-keyboard]'), null, 'no letter keyboard over the Archive');
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the Archive does not scroll sideways');
  await shot(phone, 'phone-dark-archive');
  await phone.tap(`[data-archive-puzzle="${LAST_WEEK}"]`);
  await phone.waitForSelector('[data-crossword-keyboard]', { visible: true });
  await gridReady(phone);
  await waitLetter(phone, '0-4', 'E');

  // The grid fits, is square, and sits with the current clue above the keyboard.
  const layout = () => phone.evaluate(() => {
    const box = (sel) => {
      const r = document.querySelector(sel).getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    };
    const on = (sel, x, y) => !!document.elementFromPoint(x, y)?.closest(sel);
    const grid = box('[data-crossword-grid]'), bar = box('[data-crossword-active-clue]'), keys = box('[data-crossword-keyboard]');
    const app = document.querySelector('[data-crossword-app]');
    return {
      grid, bar, keys,
      width: innerWidth, height: innerHeight,
      sideways: document.documentElement.scrollWidth > innerWidth || app.scrollWidth > app.clientWidth,
      cells: [...document.querySelectorAll('[data-cell]')].map((c) => c.getBoundingClientRect()).map((r) => Math.abs(r.width - r.height)),
      keyHeights: [...document.querySelectorAll('[data-crossword-keyboard] button')].map((b) => b.getBoundingClientRect().height),
      keysInside: [...document.querySelectorAll('[data-crossword-keyboard] button')].every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }),
      // What is really on top at each corner of the grid and the middle of the clue.
      gridOnTop: [[grid.left + 6, grid.top + 6], [grid.right - 6, grid.top + 6], [grid.left + 6, grid.bottom - 6], [grid.right - 6, grid.bottom - 6]].every(([x, y]) => on('[data-crossword-grid]', x, y)),
      barOnTop: on('[data-crossword-active-clue]', bar.left + bar.width / 2, bar.top + bar.height / 2),
    };
  });
  const fits = async (when) => {
    const l = await layout();
    assert.equal(l.sideways, false, `${when}: nothing scrolls sideways`);
    assert(l.grid.left >= 0 && l.grid.right <= l.width, `${when}: the grid fits the width (${l.grid.left} to ${l.grid.right})`);
    assert(l.grid.width >= 300, `${when}: the grid is comfortably large (${l.grid.width}px)`);
    assert(Math.abs(l.grid.width - l.grid.height) <= 1, `${when}: the grid is square (${l.grid.width} x ${l.grid.height})`);
    assert(Math.max(...l.cells) <= 1, `${when}: every square is square`);
    assert(Math.abs(l.keys.bottom - l.height) <= 1 && l.keys.left === 0 && l.keys.right === l.width, `${when}: the keyboard is across the bottom`);
    assert(l.keysInside, `${when}: every key is on screen`);
    assert(Math.min(...l.keyHeights) >= 40, `${when}: keys are at least 40px tall (${Math.min(...l.keyHeights)})`);
    assert(l.grid.bottom <= l.keys.top, `${when}: the whole grid is above the keyboard (${l.grid.bottom} vs ${l.keys.top})`);
    assert(l.bar.top >= 0 && l.bar.bottom <= l.keys.top, `${when}: the current clue is on screen`);
    assert(l.gridOnTop && l.barOnTop, `${when}: nothing covers the grid or the clue`);
  };
  await fits('on opening');

  // Tapping keys types into the grid; the backspace key clears and steps back.
  await phone.tap('[data-cell="1-0"]');
  await waitSelected(phone, '1-0');
  await waitClue(phone, '8 Across: ');
  for (const key of ['O', 'N', 'E']) await phone.tap(`[data-crossword-keyboard] [data-key="${key}"]`);
  await waitLetter(phone, '1-2', 'E');
  assert.deepEqual(await lettersAt(phone, ['1-0', '1-1', '1-2']), ['O', 'N', 'E'], 'the on-screen keyboard fills 8 Across');
  await phone.tap('[data-cell="2-0"]');
  await waitSelected(phone, '2-0');
  await waitClue(phone, '10 Across: ');
  await phone.tap('[data-crossword-keyboard] [data-key="X"]');
  await waitLetter(phone, '2-0', 'X');
  await waitSelected(phone, '2-1');
  await phone.tap('[data-crossword-keyboard] [data-key="Backspace"]');
  await waitLetter(phone, '2-0', '');
  await waitSelected(phone, '2-0');
  await phone.tap('[data-crossword-keyboard] [data-key="I"]');
  await waitLetter(phone, '2-0', 'I');
  await waitSelected(phone, '2-1');
  // A second tap on the selected square turns the word, by touch too.
  await phone.tap('[data-cell="2-1"]');
  await waitClue(phone, '2 Down: ');
  assert.deepEqual(await inWord(phone), ['0-1', '1-1', '2-1']);
  await fits('while solving');
  await shot(phone, 'phone-dark-mid-solve');

  // The clue lists are below the grid: tapping a clue there brings the grid and its word back.
  await phone.$eval('[data-clue="down-11"]', (el) => el.scrollIntoView({ block: 'center' }));
  assert((await layout()).grid.top < 0, 'the grid is scrolled away while reading the clues');
  await shot(phone, 'phone-dark-clues');
  await phone.tap('[data-clue="down-11"]');
  await waitClue(phone, '11 Down: ');
  await phone.waitForFunction(() => document.querySelector('[data-crossword-active-clue]').getBoundingClientRect().top >= 0);
  await fits('after picking a clue from the list');
  await phone.tap('[data-crossword-keyboard] [data-key="R"]');
  await waitLetter(phone, '2-3', 'R');
  await phone.close();

  // 3. An admin also sees next Sunday's puzzle, marked Upcoming, and can open it.
  const adminContext = await browser.createBrowserContext();
  const admin = await adminContext.newPage();
  watch(admin, 'admin');
  await admin.setViewport({ width: 1280, height: 800 });
  await signIn(admin, base, 'alice@example.test', { next: '/chat' });
  await admin.goto(`${base}/chat?page=crossword`, { waitUntil: 'domcontentloaded' });
  await gridReady(admin);
  assert.equal(await admin.$eval('[data-crossword-app] h2', (el) => el.textContent.trim()), 'Market Makers', "an admin still opens on this week's puzzle");
  await admin.click('[data-crossword-archive-btn]');
  await admin.waitForSelector(`[data-archive-puzzle="${NEXT_WEEK}"]`, { visible: true });
  assert.match((await archiveRows(admin))[0].text, /UpcomingNot Out YetNot started$/, 'an admin sees it, marked Upcoming');
  assert.equal((await api(admin, `/api/chat/crossword/${NEXT_WEEK}`)).status, 200);
  await adminContext.close();

  // 4. A second member signs in on the SAME browser. Bob's copy is still in its storage (and an
  // old-style copy with no account in its name is planted too). She gets a clean grid, and what is
  // saved for her is only what she types.
  await page.evaluate((id) => {
    localStorage.setItem(
      `lb-crossword-v1:${id}`,
      JSON.stringify({ letters: 'RID' + '.'.repeat(61), seconds: 30, checks: 0, reveals: 0, solvedAt: null }),
    );
  }, THIS_WEEK);
  assert(await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('lb-crossword-v2:'))), "Bob's copy is on this browser");
  await context.deleteCookie(...(await context.cookies()).filter((c) => !c.name.startsWith('longboard-chat-')));
  await signIn(page, base, 'mallory@example.test', { next: '/chat' });
  await page.goto(`${base}/chat?page=crossword`, { waitUntil: 'domcontentloaded' });
  await gridReady(page);
  assert.equal(await page.$('[data-crossword-solved]'), null, "member B does not get member A's solved puzzle");
  assert.deepEqual(await page.$$eval('[data-cell]', (cells) => cells.filter((c) => c.querySelector('span:last-child')?.textContent.trim()).length), 0, 'member B starts with an empty grid on the same browser');
  const hers = () => sql("select p.letters,p.revealed,p.reveals,p.solved_at from chat_crossword_progress p join profiles pr on pr.id=p.account_id where pr.email='mallory@example.test' and p.puzzle_id=$1", [THIS_WEEK]);
  const blank = example.grid.join('').replace(/[A-Z]/g, '.');
  const size = example.size;
  let herSave = saved(page, THIS_WEEK);
  await pickClue(page, 'across-8', '1-0');
  await page.keyboard.type('one');
  await waitLetter(page, '1-2', 'E');
  await herSave;
  let [her] = await hers();
  assert.equal(her.letters, blank.slice(0, size) + 'ONE' + blank.slice(size + 3), "only her own letters are saved, none of member A's");
  assert.equal(her.solved_at, null);
  assert.deepEqual(await stored(), [solvedRow], "and member A's puzzle is untouched");

  // Clear puzzle stays cleared: letters and revealed marks go, here and on the server, and a
  // reload does not bring them back.
  herSave = saved(page, THIS_WEEK);
  await page.click('[data-clue="across-1"]');
  await waitSelected(page, '0-0');
  await menu(page, 'Reveal word');
  await page.waitForSelector('[data-cell="0-2"][data-revealed="true"]');
  assert.deepEqual(await lettersAt(page, ['0-0', '0-1', '0-2']), ['R', 'I', 'D']);
  await herSave;
  [her] = await hers();
  assert.equal(her.revealed, '111' + '0'.repeat(size * size - 3), 'the revealed squares are stored');
  assert.equal(her.reveals, 3);
  herSave = saved(page, THIS_WEEK);
  await menu(page, 'Clear puzzle');
  await page.waitForSelector('[data-crossword-confirm-clear]', { visible: true });
  assert.equal(await page.$eval('[data-crossword-menu]', (el) => el.textContent.includes('Clear your answers?')), true, 'it asks first, on the page');
  await page.click('[data-crossword-confirm-clear]');
  await waitLetter(page, '1-0', '');
  await herSave;
  [her] = await hers();
  assert.equal(her.letters, blank, 'the server copy is cleared');
  assert.equal(her.revealed, '0'.repeat(size * size), 'with its revealed marks');
  await page.goto(`${base}/chat?page=crossword`, { waitUntil: 'domcontentloaded' });
  await gridReady(page);
  assert.deepEqual(await page.$$eval('[data-cell]', (cells) => cells.filter((c) => c.querySelector('span:last-child')?.textContent.trim()).length), 0, 'still cleared after a reload');
  assert.equal(await page.$('[data-cell][data-revealed]'), null);
  [her] = await hers();
  assert.equal(her.letters, blank, 'and the reload did not send the old letters back');

  // 5. Item 6: a failed load shows "Could not load the crossword." with a "Try again" button
  // (never "The first crossword arrives on Sunday."), and Try again recovers cleanly.
  const retryPage = await context.newPage();
  watch(retryPage, 'retry');
  await retryPage.setViewport({ width: 1280, height: 800, isMobile: false, hasTouch: false });
  await retryPage.setRequestInterception(true);
  // Every list request fails until the member presses Try again (a dev server asks twice on opening).
  let failing = true;
  retryPage.on('request', (request) => {
    const u = new URL(request.url());
    if (failing && u.pathname === '/api/chat/crossword') {
      return request.respond({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'crossword_unavailable' }) });
    }
    return request.continue();
  });
  await retryPage.goto(`${base}/chat?page=crossword`, { waitUntil: 'domcontentloaded' });
  await retryPage.waitForSelector('[data-crossword-retry]', { visible: true });
  const errText = await retryPage.$eval('[data-crossword-error]', (el) => el.textContent || '');
  assert.ok(errText.includes('Could not load the crossword.'), `load error message shown (${errText})`);
  assert.equal(
    await retryPage.evaluate(() => document.body.innerText.includes('The first crossword arrives on Sunday.')),
    false,
    'failed load never claims no crossword is published yet',
  );
  assert.equal(await retryPage.$eval('[data-crossword-retry]', (b) => b.tagName + ':' + b.textContent.trim()), 'BUTTON:Try again');
  await shot(retryPage, 'desktop-dark-load-error');
  failing = false;
  await retryPage.click('[data-crossword-retry]');
  await gridReady(retryPage);
  assert.equal(await retryPage.$eval('[data-crossword-app] h2', (el) => el.textContent.trim()), 'Market Makers', 'Try again recovers');
  await retryPage.close();

  // 6. A tablet (touch). Upright (820x1180) the chat keeps its sidebar in a drawer; on its side
  // (1180x820) the sidebar is showing, and the letter keyboard must stay inside the app beside it.
  for (const [name, width, height, sidebar] of [['tablet', 820, 1180, false], ['tablet-landscape', 1180, 820, true]]) {
    const tablet = await context.newPage();
    watch(tablet, name);
    await tablet.setViewport({ width, height, isMobile: true, hasTouch: true });
    await tablet.goto(`${base}/chat?page=crossword`, { waitUntil: 'domcontentloaded' });
    await tablet.waitForSelector('[data-crossword-keyboard]', { visible: true });
    await gridReady(tablet);
    await pickClue(tablet, 'across-12', '3-2', { touch: true });
    await tablet.tap('[data-crossword-keyboard] [data-key="R"]');
    await waitLetter(tablet, '3-2', 'R');
    await waitSelected(tablet, '3-3');
    await tablet.tap('[data-crossword-keyboard] [data-key="Backspace"]');
    await waitLetter(tablet, '3-2', '');
    const t = await tablet.evaluate(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
      const nav = document.querySelector('#chat-room-navigation'), keysEl = document.querySelector('[data-crossword-keyboard]');
      const navBox = box(nav), keys = box(keysEl), app = box(document.querySelector('[data-crossword-app]'));
      const grid = box(document.querySelector('[data-crossword-grid]')), bar = box(document.querySelector('[data-crossword-active-clue]'));
      const at = (x, y) => document.elementFromPoint(x, y);
      return {
        navBox, keys, app, grid, bar, width: innerWidth, height: innerHeight,
        navVisible: nav.checkVisibility() && navBox.width > 100 && navBox.right > 0 && nav.contains(at(navBox.left + navBox.width / 2, navBox.top + 40)),
        // Down the sidebar's middle, at the keyboard's height: still the sidebar.
        navOnTop: [keys.top + 10, keys.bottom - 10].every((y) => nav.contains(at(navBox.left + navBox.width / 2, y))),
        keysOnTop: keysEl.contains(at(keys.left + keys.width / 2, keys.top + keys.height / 2)),
        sideways: document.documentElement.scrollWidth > innerWidth,
      };
    });
    assert.equal(t.navVisible, sidebar, `${name}: the sidebar is ${sidebar ? 'showing' : 'in its drawer'}`);
    if (sidebar) {
      assert(t.keys.left >= t.navBox.right - 1, `${name}: the keyboard starts after the sidebar (${t.keys.left} vs ${t.navBox.right})`);
      assert(t.navOnTop, `${name}: the keyboard does not cover the sidebar`);
    }
    assert(t.keysOnTop, `${name}: the keyboard is on screen`);
    assert(t.keys.left >= t.app.left - 1 && t.keys.right <= t.app.right + 1 && Math.abs(t.keys.bottom - t.app.bottom) <= 1 && t.keys.bottom <= t.height + 1, `${name}: the keyboard is the bottom of the app, no wider`);
    assert(t.grid.bottom <= t.keys.top && t.grid.top >= t.app.top && t.grid.left >= t.app.left && t.grid.right <= t.app.right, `${name}: the whole grid is on screen above the keyboard (${t.grid.top} to ${t.grid.bottom}, keyboard at ${t.keys.top})`);
    assert(t.bar.top >= t.app.top && t.bar.bottom <= t.keys.top, `${name}: the current clue is on screen`);
    assert(Math.abs(t.grid.width - t.grid.height) <= 1 && t.grid.width >= 300, `${name}: the grid is square and a good size (${t.grid.width})`);
    assert.equal(t.sideways, false, `${name}: nothing scrolls sideways`);
    await shot(tablet, `${name}-dark-mid-solve`);
    await tablet.close();
  }

  // 7. In a Quad pane: the puzzle plays inside its own pane.
  const pane = 'section[aria-label^="Pane 2:"]';
  await page.setViewport({ width: 1600, height: 1100, isMobile: false, hasTouch: false });
  await page.goto(`${base}/chat/quad`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${pane} select option[value="app:crossword"]`);
  await hydrated(page, `${pane} select`, 'onChange');
  await page.select(`${pane} select`, 'app:crossword');
  await gridReady(page, pane);
  await pickClue(page, 'across-10', '2-0', { scope: pane });
  await page.keyboard.type('in');
  await waitLetter(page, '2-1', 'N');
  const inPane = await page.evaluate((sel) => {
    const box = (q) => document.querySelector(q).getBoundingClientRect();
    const paneBox = box(sel), grid = box(`${sel} [data-crossword-grid]`), bar = box(`${sel} [data-crossword-active-clue]`), app = box(`${sel} [data-crossword-app]`);
    return {
      inside: grid.left >= paneBox.left && grid.right <= paneBox.right,
      together: bar.top >= app.top - 1 && grid.bottom <= app.bottom + 1,
      square: Math.abs(grid.width - grid.height) <= 1, width: grid.width,
      noKeyboard: !document.querySelector(`${sel} [data-crossword-keyboard]`)?.checkVisibility(),
    };
  }, pane);
  assert(inPane.inside && inPane.square && inPane.width >= 220, `the grid fits its pane, square (${inPane.width}px)`);
  assert(inPane.together, 'the current clue and the whole grid show together in the pane');
  assert(inPane.noKeyboard, 'no letter keyboard on a computer');
  await shot(page, 'card-dark');

  assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  await context.close();
  console.log('PASS chat-crossword: in Games (no Apps row of its own), its own address, typing at once on opening, Enter, Tab to the next empty square, direction switch, arrows, Backspace, next unfinished clue, Check word, reload keeps letters, Reveal puzzle solved and saved by the database function, a second tab cannot clear or un-solve it, revealed marks from the server, Archive statuses, unpublished hidden and 404 for a member and Upcoming for an admin, phone and tablet on-screen keyboard and layout, a second member on the same browser, Clear puzzle stays cleared, load failure and Try again, Quad pane.');
} finally {
  await browser.close();
}
