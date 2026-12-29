// Games browser test against the synthetic fixture on this test's own ports (localhost:3765,
// database 127.0.0.1:54965). Synthetic accounts only.
//
// Checks, on a computer (1280x800):
// - Signed out, every Games page sends the visitor to the chat's sign-in, to come back to Games.
// - Games is one row in the sidebar's Apps list (where the Crossword's row was; the Crossword has no
//   row of its own) and opens the library: three cards, Crossword, Blocks and Backgammon.
// - Blocks: Play starts a game, the arrow keys move the piece, Space drops it (four squares set, the
//   score and the Next list change), P pauses and resumes, and the best score is kept on a reload.
// - Backgammon: the opening roll decides who starts and shows the dice; the member picks a checker,
//   sees where it may go, moves; a reload keeps the game; Undo takes a move back; the turn is played out and Done pressed;
//   bearing off the last checker ends the game at once; a finished or impossible saved game is not restored;
//   the computer rolls and replies, and it is the member's roll again.
// - The Crossword's old link (/chat?page=crossword) still opens the puzzle, with Games marked as the
//   open row; from the chat, Games (no whole-page reload) and then the Crossword card open it in
//   the member's room; Back to Chat returns to that room; an unknown ?from= is dropped.
// On a phone (390x844, touch): the library, Blocks (on-screen buttons move and drop the piece) and
// Backgammon fit the screen with no sideways scroll.
//
// CHAT_SHOT_DIR=<dir> also saves pictures there, in every chat look.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3765';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54965';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) await mkdir(shots, { recursive: true });

const sql = async (text, args = []) => {
  const r = await fetch(fixture + '/test/sql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: text, args }) });
  const body = await r.text();
  assert.equal(r.status, 200, body);
  return body ? JSON.parse(body) : null;
};

// One Crossword, out this week, so the old link has a puzzle to open.
const example = JSON.parse(await readFile(new URL('../../lib/__tests__/fixtures/crossword-example.json', import.meta.url), 'utf8'));
const clues = (list) => JSON.stringify(list.map(({ num, row, col, answer, clue }) => ({ num, row, col, answer, clue })));
const nyToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const sunday = (() => {
  const d = new Date(`${nyToday}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
})();
await sql('delete from chat_crosswords');
await sql(`insert into chat_crosswords(id,publish_on,title,size,grid,across,down) values($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)`, [
  '37650000-0000-4000-8000-000000000001', sunday, 'Market Makers', example.size, example.grid, clues(example.across), clues(example.down),
]);

// Signed out: each Games page sends the visitor to sign in, carrying "games" so they come back.
for (const path of ['/chat/games', '/chat/games/blocks', '/chat/games/backgammon']) {
  const r = await fetch(base + path, { redirect: 'manual' });
  assert.equal(r.status, 307, `${path} signed out: redirected`);
  assert.equal(new URL(r.headers.get('location'), base).pathname + new URL(r.headers.get('location'), base).search, '/chat/login?page=games', `${path} signed out: to the sign-in, to come back to Games`);
}

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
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
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.screenshot({ path: `${shots}/${name}.png` });
};
// The look for the next page load: the browser's own copy and the cookie the first paint reads.
const look = async (page, value) => {
  await page.browserContext().setCookie({ name: 'longboard-chat-theme', value, domain: 'localhost', path: '/' });
  await page.evaluate((v) => localStorage.setItem('longboard-public-chat-theme-v1', v), value);
};
// React has taken over this server-rendered control, so a click is not lost.
const hydrated = (page, selector) =>
  page.waitForFunction((s) => [...document.querySelectorAll(s)].some((el) => Object.keys(el).some((k) => k.startsWith('__reactProps$'))), {}, selector);
const noSidewaysScroll = async (page, what) =>
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `${what}: nothing scrolls sideways`);

// Games links are in-app links: the address changes without the browser loading a whole new page.
const go = async (page, selector, pathname, { touch = false } = {}) => {
  await hydrated(page, selector);
  await (touch ? page.tap(selector) : page.click(selector));
  await page.waitForFunction((p) => location.pathname === p, {}, pathname);
};

// Blocks, read from the page.
const blocks = (page) =>
  page.evaluate(() => {
    const cells = (sel) => [...document.querySelectorAll(`[data-blocks-well] ${sel}`)].map((el) => [Number(el.dataset.x), Number(el.dataset.y)]);
    return {
      state: document.querySelector('[data-blocks]').dataset.blocksState,
      active: cells('[data-active]'),
      filled: cells('[data-filled]'),
      score: Number(document.querySelector('[data-blocks-score]').textContent.replace(/,/g, '')),
      best: Number(document.querySelector('[data-blocks-best]').textContent.replace(/,/g, '')),
      next: document.querySelector('[data-blocks-next]').dataset.blocksNext,
    };
  });
const minX = (cells) => Math.min(...cells.map(([x]) => x));
const waitBlocks = (page, check, arg) => page.waitForFunction(check, {}, arg);
const startBlocks = async (page, { touch = false } = {}) => {
  await page.waitForSelector('[data-blocks-start]', { visible: true });
  await hydrated(page, '[data-blocks-start]');
  await (touch ? page.tap('[data-blocks-start]') : page.click('[data-blocks-start]'));
  await page.waitForSelector('[data-blocks][data-blocks-state="playing"]');
  // The piece appears above the well and falls into view.
  await waitBlocks(page, () => document.querySelectorAll('[data-blocks-well] [data-active]').length >= 2);
};

// Backgammon, read from the page.
const bg = (page) =>
  page.evaluate(() => {
    const root = document.querySelector('[data-bg]');
    const pips = (who) => Number(/(\d+) to go/.exec(document.querySelector(`[data-bg-pips="${who}"]`).textContent)[1]);
    return {
      phase: root.dataset.bgPhase,
      turn: root.dataset.bgTurn,
      dice: document.querySelector('[data-bg-dice]').dataset.bgDice,
      diceSide: document.querySelector('[data-bg-dice]').dataset.bgDiceSide,
      you: pips('you'),
      cpu: pips('cpu'),
      movable: [...document.querySelectorAll('[data-bg] [data-movable]')].map((el) => el.dataset.point ?? 'bar'),
      targets: [...document.querySelectorAll('[data-bg] [data-target]')].map((el) => el.dataset.point ?? 'off'),
      doneReady: !!document.querySelector('[data-bg-done]:not(:disabled)'),
      undoReady: !!document.querySelector('[data-bg-undo]:not(:disabled)'),
      status: document.querySelector('[data-bg-status]').textContent.trim(),
      checkers: [...document.querySelectorAll('[data-bg] [data-point]')].reduce((sum, el) => sum + Number(el.dataset.count), 0),
    };
  });
const waitBg = (page, phase) => page.waitForSelector(`[data-bg][data-bg-phase="${phase}"]`);
// The member's turn has come: roll if it is time to, and wait until a checker may be moved.
const myTurn = async (page, press) => {
  await page.waitForFunction(() => ['roll', 'move', 'over'].includes(document.querySelector('[data-bg]').dataset.bgPhase), { timeout: 30000 });
  if ((await bg(page)).phase === 'roll') await press('[data-bg-roll]');
  await waitBg(page, 'move');
};
// One move: pick a checker that may move, then the first place it may go.
const moveOnce = async (page, press) => {
  const before = await bg(page);
  if (!before.targets.length) {
    assert(before.movable.length, 'a checker may move');
    const from = before.movable[0];
    await press(`[data-bg] [data-point="${from}"][data-movable]`);
    await page.waitForSelector('[data-bg] [data-target]');
    assert.equal(await page.$eval(`[data-bg] [data-point="${from}"]`, (el) => el.hasAttribute('data-selected')), true, 'the picked checker is marked');
  }
  const target = (await bg(page)).targets[0];
  await press(target === 'off' ? '[data-bg-off="you"][data-target]' : `[data-bg] [data-point="${target}"][data-target]`);
  await page.waitForFunction((pips) => Number(/(\d+) to go/.exec(document.querySelector('[data-bg-pips="you"]').textContent)[1]) < pips, {}, before.you);
  return before;
};

try {
  // 1. A computer.
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  watch(page, 'desktop');
  await page.setViewport({ width: 1280, height: 800, isMobile: false, hasTouch: false });
  const click = (selector) => page.click(selector);
  await signIn(page, base, 'bob@example.test', { next: '/chat' });
  await look(page, 'dark');
  await page.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });

  // Games is in the Apps list; the Crossword's own row is gone.
  const GAMES = '#chat-room-navigation a[data-chat-games]';
  await page.waitForSelector(GAMES, { visible: true });
  assert.equal(await page.$eval(GAMES, (a) => a.textContent.trim()), 'Games', 'Games is listed in the Apps section');
  // The link carries the room the member is in (the address may leave the first room unnamed).
  const gamesHref = await page.$eval(GAMES, (a) => a.getAttribute('href'));
  assert.match(gamesHref, /^\/chat\/games\?from=[a-z]+(-[a-z]+)*$/, 'a stable address, carrying the room to come back to');
  const room = gamesHref.split('from=')[1];
  assert.equal(new URL(page.url()).searchParams.get('room') ?? 'main', room, 'the room the chat is open in');
  assert.equal(await page.$('#chat-room-navigation a[data-chat-app="crossword"]'), null, 'the Crossword has no row of its own');
  const rows = await page.$$eval('#chat-room-navigation a[data-chat-app], #chat-room-navigation a[data-chat-games]', (a) => a.filter((e) => e.checkVisibility()).map((e) => e.textContent.trim()));
  assert.equal(rows.filter((r) => r === 'Games').length, 1, 'one Games row');
  assert.equal(rows.includes('Crossword'), false, rows.join(' | '));
  assert.equal(await page.$eval(GAMES, (a) => a.closest('nav').querySelector('[data-sidebar-group="apps"]') !== null && !!(a.compareDocumentPosition(a.closest('nav').querySelector('[data-sidebar-group="apps"]')) & Node.DOCUMENT_POSITION_PRECEDING)), true, 'under the Apps heading');
  if (rows.includes('Superstar Shorts')) assert.equal(rows[rows.indexOf('Superstar Shorts') + 1], 'Games', 'Games stands where the Crossword did, after Superstar Shorts');

  // It opens the library: three cards.
  // No whole-page reload on the way: a mark left on the window is still there in the library.
  await page.evaluate(() => (window.__sameDocument = true));
  await go(page, GAMES, '/chat/games');
  assert.equal(await page.evaluate(() => window.__sameDocument === true), true, 'Games opens without a whole-page reload');
  await page.waitForSelector('[data-games-library]', { visible: true });
  assert.equal(await page.$eval('h1', (h) => h.textContent.trim()), 'Games');
  assert.equal(await page.title(), 'BOOKER · Games');
  assert.deepEqual(
    await page.$$eval('[data-game-card]', (cards) => cards.map((c) => [c.dataset.gameCard, c.querySelector('strong').textContent.trim(), c.getAttribute('href'), !!c.querySelector('svg')])),
    [['crossword', 'Crossword', `/chat?page=crossword&room=${room}`, true], ['blocks', 'Blocks', `/chat/games/blocks?from=${room}`, true], ['backgammon', 'Backgammon', `/chat/games/backgammon?from=${room}`, true]],
    'the three games, each with its drawing; the Crossword card opens the puzzle in the chat, in the same room',
  );
  for (const line of await page.$$eval('[data-game-card] span span', (els) => els.map((e) => e.textContent.trim()))) {
    assert(line.length > 10, 'each card has a line about the game');
    assert.doesNotMatch(line, /[\u2014\u2013]/);
  }
  assert.equal(await page.$eval('[data-games-page]', (el) => el.dataset.theme), 'dark', "the page wears the member's chat look");
  assert.equal(await page.$eval('[data-games-back]', (a) => a.getAttribute('href')), `/chat?room=${room}`, 'the way back goes to the room the member came from');
  await shot(page, '1-games-library');

  // 2. Blocks.
  await go(page, '[data-game-card="blocks"]', '/chat/games/blocks');
  await page.waitForSelector('[data-blocks][data-blocks-state="ready"]');
  // Before Play the game takes no keys from the page: the arrows and Space still scroll it.
  await hydrated(page, '[data-blocks-start]');
  assert.deepEqual(await page.evaluate(() => ['ArrowDown', 'ArrowUp', 'ArrowLeft', ' ', 'c', 'p'].map((key) => !document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))), [false, false, false, false, false, false], 'not playing: no key is swallowed');
  assert.equal(await page.$eval('h1', (h) => h.textContent.trim()), 'Blocks');
  assert.equal(await page.$$eval('[data-blocks-well] [data-x]', (c) => c.length), 200, 'a well ten wide and twenty tall');
  assert.equal(await page.$eval('[data-games-back]', (a) => a.getAttribute('href')), `/chat/games?from=${room}`, 'a way back to the library');
  await startBlocks(page);
  await page.evaluate(() => {
    window.__bestBehind = 0;
    const read = (sel) => Number(document.querySelector(sel).textContent.replace(/,/g, ''));
    new MutationObserver(() => { if (read('[data-blocks-best]') < read('[data-blocks-score]')) window.__bestBehind += 1; }).observe(document.querySelector('[data-blocks]'), { subtree: true, childList: true, characterData: true });
  });
  let b = await blocks(page);
  assert.equal(b.active.length, 4, 'the whole piece is in view as soon as the game starts');
  assert.equal(Math.min(...b.active.map(([, y]) => y)) <= 1, true, 'at the top of the well');
  assert.equal(await page.evaluate(() => !document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true, cancelable: true }))), false, 'playing: a key the game does not use is left alone');
  assert.equal(b.score, 0);
  assert.equal(b.filled.length, 0, 'an empty well');
  assert.equal(b.next.split(',').length, 3, 'three pieces coming up');
  assert.equal(await page.$$eval('[data-blocks-next] [data-piece]', (p) => p.every((e) => e.children.length === 4)), true, 'each drawn as four squares');

  // The arrow keys move the piece one column.
  const x0 = minX(b.active);
  await page.keyboard.press('ArrowLeft');
  await waitBlocks(page, (x) => Math.min(...[...document.querySelectorAll('[data-blocks-well] [data-active]')].map((el) => Number(el.dataset.x))) === x, x0 - 1);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await waitBlocks(page, (x) => Math.min(...[...document.querySelectorAll('[data-blocks-well] [data-active]')].map((el) => Number(el.dataset.x))) === x, x0 + 1);
  // Pushing down scores a point a row.
  await page.keyboard.press('ArrowDown');
  await waitBlocks(page, () => Number(document.querySelector('[data-blocks-score]').textContent) === 1);
  // P pauses: nothing moves, the keys do nothing; P again resumes.
  await page.keyboard.press('p');
  await page.waitForSelector('[data-blocks][data-blocks-state="paused"]');
  const paused = await blocks(page);
  await page.keyboard.press('ArrowLeft');
  await new Promise((r) => setTimeout(r, 1200));
  assert.deepEqual((await blocks(page)).active, paused.active, 'paused: the piece neither falls nor moves');
  assert.equal(await page.evaluate(() => !document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))), false, 'paused: the arrows scroll the page again');
  await page.keyboard.press('p');
  await page.waitForSelector('[data-blocks][data-blocks-state="playing"]');
  // Space drops it: four squares are set, the score goes up, and the Next list moves on.
  b = await blocks(page);
  await page.keyboard.press(' ');
  await waitBlocks(page, () => document.querySelectorAll('[data-blocks-well] [data-filled]').length === 4);
  const dropped = await blocks(page);
  assert(dropped.score > b.score, `the drop scored (${b.score} -> ${dropped.score})`);
  assert.equal(Math.max(...dropped.filled.map(([, y]) => y)), 19, 'it landed on the floor');
  assert.notEqual(dropped.next, b.next, 'the Next list moved on');
  assert.equal(dropped.next.split(',')[0], b.next.split(',')[1], 'by one piece');
  assert.equal(dropped.best, dropped.score, 'a new best is shown as it is reached');
  // Score and Best are drawn from one number, so no frame ever shows a best below the score.
  assert.equal(await page.evaluate(() => window.__bestBehind), 0, 'Best never lags behind Score');
  // A turn, a hold, and a few more drops.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('c');
  await page.waitForFunction(() => document.querySelector('[data-blocks-hold]').dataset.blocksHold !== '');
  for (const keys of [['ArrowLeft', 'ArrowLeft', 'ArrowLeft', ' '], ['ArrowRight', 'ArrowRight', 'ArrowRight', ' '], ['ArrowUp', 'ArrowLeft', ' ']]) {
    const count = (await blocks(page)).filled.length;
    for (const key of keys) await page.keyboard.press(key);
    await waitBlocks(page, (n) => document.querySelectorAll('[data-blocks-well] [data-filled]').length !== n, count);
  }
  await shot(page, '2-blocks');
  // The best score is kept on this device.
  const best = (await blocks(page)).best;
  assert(best > 0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction((n) => Number(document.querySelector('[data-blocks-best]')?.textContent.replace(/,/g, '')) === n, {}, best);

  // 3. Backgammon.
  await go(page, '[data-games-back="games"]', '/chat/games');
  await page.waitForSelector('[data-game-card="backgammon"]', { visible: true });
  await go(page, '[data-game-card="backgammon"]', '/chat/games/backgammon');
  await page.waitForSelector('[data-bg][data-bg-ready][data-bg-phase="start"]');
  assert.equal(await page.$eval('h1', (h) => h.textContent.trim()), 'Backgammon');
  let g = await bg(page);
  assert.deepEqual([g.you, g.cpu, g.checkers], [167, 167, 30], 'the standard start: 167 to go each');
  assert.equal(g.dice, '', 'no roll yet');
  assert.match(await page.$eval('[data-bg]', (el) => el.textContent), /No doubling cube\./);
  await hydrated(page, '[data-bg-start]');
  await click('[data-bg-start]');
  // The opening roll is shown, and decides who starts.
  await page.waitForFunction(() => document.querySelector('[data-bg-dice]').dataset.bgDice !== '');
  g = await bg(page);
  const [mine, theirs] = g.dice.split(',').map(Number);
  assert(mine >= 1 && mine <= 6 && theirs >= 1 && theirs <= 6 && mine !== theirs, `an opening roll: ${g.dice}`);
  assert.equal(g.diceSide, mine > theirs ? 'you' : 'cpu', 'the higher die starts');
  assert.equal(await page.$$eval('[data-bg-dice] [data-die]', (d) => d.map((e) => `${e.dataset.die}:${e.querySelectorAll('[data-on]').length}`).join(',')), `${mine}:${mine},${theirs}:${theirs}`, 'the dice show their pips');
  await myTurn(page, click);
  g = await bg(page);
  assert.equal(g.turn, 'you');
  assert.equal(g.diceSide, 'you', 'the roll on the table is the member\'s');
  assert(g.movable.length > 0, 'some checkers may move');
  assert.equal(g.doneReady, false, 'the turn cannot end while a die can still be played');
  assert.equal(g.undoReady, false);
  // A point that may not move does nothing.
  const still = ['24', '13', '8', '6'].find((p) => !g.movable.includes(p));
  if (still) {
    await click(`[data-bg] [data-point="${still}"]`);
    assert.equal((await bg(page)).targets.length, 0, 'a checker with no move offers no places');
  }
  // Pick a checker, see where it may go, move it.
  const before = await moveOnce(page, click);
  g = await bg(page);
  assert(before.you - g.you >= 1 && before.you - g.you <= 6, `the checker moved by one die (${before.you} -> ${g.you})`);
  assert.equal(g.checkers + Number(await page.$eval('[data-bg-bar="cpu"]', (el) => el.dataset.count)), 30, 'no checker lost');
  // Two different dice: the one played is dimmed, the other is not. A double is four moves on two dice,
  // so one move of the four leaves both bright (the first dims when three are played, the second at four).
  const [dieA, dieB] = g.dice.split(',');
  assert.equal(await page.$$eval('[data-bg-dice] [data-die][data-spent]', (d) => d.length), dieA === dieB ? 0 : 1, `the die played is dimmed, and only it (${g.dice})`);
  // A reload keeps the game: the same position, the same roll, the same die still to play.
  const kept = await page.$$eval('[data-bg] [data-point]', (els) => els.map((el) => `${el.dataset.point}:${el.dataset.owner}${el.dataset.count}`).join(' '));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-bg][data-bg-ready]');
  assert.equal(await page.$$eval('[data-bg] [data-point]', (els) => els.map((el) => `${el.dataset.point}:${el.dataset.owner}${el.dataset.count}`).join(' ')), kept, 'after a reload the checkers are where they were');
  const back = await bg(page);
  assert.deepEqual([back.phase, back.dice, back.diceSide, back.you, back.cpu], ['move', g.dice, 'you', g.you, g.cpu], 'and it is still the same turn with the same roll');
  await moveOnce(page, click);
  await hydrated(page, '[data-bg-undo]');
  g = await bg(page);
  // Undo takes it back.
  assert.equal(g.undoReady, true);
  await click('[data-bg-undo]');
  await page.waitForFunction((pips) => Number(/(\d+) to go/.exec(document.querySelector('[data-bg-pips="you"]').textContent)[1]) === pips, {}, back.you);
  assert.equal((await bg(page)).undoReady, false);
  // Play the turn out, then Done.
  for (let i = 0; i < 4 && !(await bg(page)).doneReady; i++) await moveOnce(page, click);
  g = await bg(page);
  assert.equal(g.doneReady, true, 'every die is played');
  assert.equal(g.movable.length, 0);
  const afterMine = g;
  await shot(page, '3-backgammon');
  await click('[data-bg-done]');
  // The computer rolls (its dice are shown) and replies; then it is the member's roll.
  await page.waitForFunction(() => document.querySelector('[data-bg-dice]').dataset.bgDiceSide === 'cpu', { timeout: 30000 });
  await waitBg(page, 'roll');
  g = await bg(page);
  assert.equal(g.turn, 'you');
  assert.match(g.dice, /^[1-6],[1-6]$/, "the computer's roll stays on the table");
  assert(g.cpu < afterMine.cpu || g.you > afterMine.you, `the computer moved (${afterMine.cpu} -> ${g.cpu})`);
  assert.match(g.status, /^The computer played \d+ to \d+/, g.status);
  assert.match(g.status, /Your roll\.$/);
  await click('[data-bg-roll]');
  await waitBg(page, 'move');
  assert.equal((await bg(page)).diceSide, 'you');
  await shot(page, '3b-backgammon-second-turn');

  // The game ends the moment the last checker is borne off, with no Done to press. (The position
  // is put in the browser's saved game: one checker left on the 1 point, a roll in hand.)
  const lastChecker = (mine) => {
    const points = Array(24).fill(0);
    points[0] = mine;
    points[23] = -12;
    return JSON.stringify({ v: 1, board: { points, bar: [0, 0], off: [14, 3] }, phase: 'move', dice: [6, 5], diceSide: 0, left: [6, 5] });
  };
  await page.evaluate((text) => localStorage.setItem('longboard-games-backgammon-game-v1', text), lastChecker(1));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-bg][data-bg-ready][data-bg-phase="move"]');
  assert.equal((await bg(page)).you, 1, 'the saved position is on the board');
  await hydrated(page, '[data-bg] [data-point="1"]');
  await click('[data-bg] [data-point="1"][data-movable]');
  await click('[data-bg-off="you"][data-target]');
  await waitBg(page, 'over');
  assert.equal(await page.$('[data-bg-done]'), null, 'no Done to press');
  assert.equal((await bg(page)).status, 'You win.');
  await page.waitForFunction(() => document.querySelector('[data-bg-tally]').textContent.trim() === 'Won 1, lost 0');
  // A finished game is not brought back; neither is a saved position the rules do not allow.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-bg][data-bg-ready][data-bg-phase="start"]');
  assert.equal(await page.$eval('[data-bg-tally]', (el) => el.textContent.trim()), 'Won 1, lost 0', 'the tally is kept');
  await page.evaluate((text) => localStorage.setItem('longboard-games-backgammon-game-v1', text), lastChecker(2));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-bg][data-bg-ready][data-bg-phase="start"]');
  assert.deepEqual([(await bg(page)).you, (await bg(page)).cpu], [167, 167], 'sixteen checkers: thrown away, a new game');
  assert.equal(await page.evaluate(() => localStorage.getItem('longboard-games-backgammon-game-v1')), null);

  // 4. The Crossword's old link still opens the puzzle; Games is the open row.
  await page.goto(`${base}/chat?page=crossword`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-crossword-grid]', { visible: true });
  assert.equal(await page.$eval('[data-crossword-app] h2', (el) => el.textContent.trim()), 'Market Makers', "the Crossword's own link opens this week's puzzle");
  await page.waitForSelector(`${GAMES}[aria-current="page"]`, { visible: true });
  // Its card in the library goes to the same place.
  // From the chat: Games (no whole-page reload), then the Crossword card, which opens the puzzle
  // straight in the chat, in the room the member was in.
  await go(page, GAMES, '/chat/games');
  await page.waitForSelector('[data-game-card="crossword"]', { visible: true });
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('[data-game-card="crossword"]')]);
  await page.waitForSelector('[data-crossword-grid]', { visible: true });
  assert.equal(new URL(page.url()).pathname, '/chat');
  assert.equal(new URL(page.url()).searchParams.get('page'), 'crossword');
  assert.equal(new URL(page.url()).searchParams.get('room'), room, 'in the room the member came from');
  assert.equal(await page.$eval('[data-crossword-app] h2', (el) => el.textContent.trim()), 'Market Makers');
  // Back to Chat from the library returns to that room; a made-up room name is ignored.
  await page.waitForSelector(GAMES, { visible: true });
  await go(page, GAMES, '/chat/games');
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('[data-games-back="chat"]')]);
  await page.waitForSelector('textarea[aria-label^="Message "]', { visible: true });
  assert.equal(new URL(page.url()).searchParams.get('room'), room, 'Back to Chat returns to the room the member came from');
  await page.goto(`${base}/chat/games?from=${encodeURIComponent('https://example.test/x')}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-games-library]', { visible: true });
  assert.equal(await page.$eval('[data-games-back]', (a) => a.getAttribute('href')), '/chat', 'an unknown room is dropped: Back to Chat goes to the chat');
  assert.deepEqual(await page.$$eval('[data-game-card]', (cards) => cards.map((c) => c.getAttribute('href'))), ['/chat?page=crossword', '/chat/games/blocks', '/chat/games/backgammon']);
  // The name the sign-in carries lands on the library.
  await page.goto(`${base}/chat?page=games`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-games-library]', { visible: true });
  assert.equal(new URL(page.url()).pathname, '/chat/games');
  await context.close();

  // 5. A phone.
  const phoneContext = await browser.createBrowserContext();
  const phone = await phoneContext.newPage();
  watch(phone, 'phone');
  await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  const tap = (selector) => phone.tap(selector);
  await signIn(phone, base, 'bob@example.test', { next: '/chat' });
  await look(phone, 'light');
  await phone.goto(`${base}/chat/games`, { waitUntil: 'domcontentloaded' });
  await phone.waitForSelector('[data-games-library]', { visible: true });
  assert.equal(await phone.$$eval('[data-game-card]', (c) => c.length), 3);
  assert.equal(await phone.$eval('[data-games-page]', (el) => el.dataset.theme), 'light');
  await noSidewaysScroll(phone, 'library on a phone');
  await shot(phone, 'phone-1-games-library');

  await phone.goto(`${base}/chat/games/blocks`, { waitUntil: 'domcontentloaded' });
  await startBlocks(phone, { touch: true });
  await noSidewaysScroll(phone, 'Blocks on a phone');
  const fit = await phone.evaluate(() => {
    const well = document.querySelector('[data-blocks-well]').getBoundingClientRect();
    const pads = [...document.querySelectorAll('[data-blocks-pad]')].map((p) => p.getBoundingClientRect());
    return { wellFits: well.left >= 0 && well.right <= innerWidth && well.top >= 0, padsShown: pads.length === 6 && pads.every((p) => p.width >= 40 && p.height >= 44), padsOnScreen: pads.every((p) => p.bottom <= innerHeight && p.right <= innerWidth), wellAbovePads: well.bottom <= pads[0].top };
  });
  assert.deepEqual(fit, { wellFits: true, padsShown: true, padsOnScreen: true, wellAbovePads: true }, 'the well and the six buttons fit a phone screen');
  const px = minX((await blocks(phone)).active);
  await tap('[data-blocks-pad="right"]');
  await waitBlocks(phone, (x) => Math.min(...[...document.querySelectorAll('[data-blocks-well] [data-active]')].map((el) => Number(el.dataset.x))) === x, px + 1);
  await tap('[data-blocks-pad="drop"]');
  await waitBlocks(phone, () => document.querySelectorAll('[data-blocks-well] [data-filled]').length === 4);
  // A swipe in the well moves the piece: drag two squares to the left.
  const well = await phone.$eval('[data-blocks-well]', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height * 0.6, cell: r.width / 10 }; });
  await waitBlocks(phone, () => document.querySelectorAll('[data-blocks-well] [data-active]').length >= 2);
  const sx = minX((await blocks(phone)).active);
  await phone.touchscreen.touchStart(well.x, well.y);
  await phone.touchscreen.touchMove(well.x - well.cell * 1.2, well.y);
  await phone.touchscreen.touchMove(well.x - well.cell * 2.3, well.y);
  await phone.touchscreen.touchEnd();
  await waitBlocks(phone, (x) => Math.min(...[...document.querySelectorAll('[data-blocks-well] [data-active]')].map((el) => Number(el.dataset.x))) === x, sx - 2);
  await shot(phone, 'phone-2-blocks');

  await phone.goto(`${base}/chat/games/backgammon`, { waitUntil: 'domcontentloaded' });
  await phone.waitForSelector('[data-bg][data-bg-ready][data-bg-phase="start"]');
  await hydrated(phone, '[data-bg-start]');
  await tap('[data-bg-start]');
  await myTurn(phone, tap);
  await moveOnce(phone, tap);
  await noSidewaysScroll(phone, 'Backgammon on a phone');
  const board = await phone.evaluate(() => {
    const r = document.querySelector('[data-bg-board]').getBoundingClientRect();
    const points = [...document.querySelectorAll('[data-bg] [data-point]')].map((p) => p.getBoundingClientRect());
    return { fits: r.left >= 0 && r.right <= innerWidth, points: points.length, wideEnough: points.every((p) => p.width >= 22 && p.height >= 120) };
  });
  assert.deepEqual(board, { fits: true, points: 24, wideEnough: true }, 'the whole board fits a phone, each point big enough to tap');
  await shot(phone, 'phone-3-backgammon');

  // Pictures of every chat look (only when asked for).
  if (shots) {
    for (const value of ['light', 'blade-runner', 'terminal', 'paper-terminal', 'paper-mono', 'clean', 'juniper', 'linden', 'rowan', 'alder']) {
      await look(phone, value);
      for (const [path, ready, name] of [['/chat/games', '[data-games-library]', 'library'], ['/chat/games/blocks', '[data-blocks]', 'blocks'], ['/chat/games/backgammon', '[data-bg]', 'backgammon']]) {
        await phone.goto(`${base}${path}`, { waitUntil: 'domcontentloaded' });
        await phone.waitForSelector(ready, { visible: true });
        if (name === 'blocks') {
          await startBlocks(phone, { touch: true });
          for (const padName of ['left', 'left', 'drop', 'right', 'turn', 'drop', 'drop']) await tap(`[data-blocks-pad="${padName}"]`);
        }
        if (name === 'backgammon') {
          // The game begun earlier on this phone is picked up again.
          await phone.waitForSelector('[data-bg][data-bg-ready]');
          await myTurn(phone, tap);
        }
        await shot(phone, `look-${value}-${name}`);
      }
    }
  }
  await phoneContext.close();

  assert.deepEqual(errors, [], 'no page errors');
  console.log('chat-games: ok');
} finally {
  await browser.close();
}
