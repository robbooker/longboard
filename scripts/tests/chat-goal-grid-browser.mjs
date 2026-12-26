// Goal Grid browser test (/chat/goal-grid) against the synthetic fixture on this test's own ports
// (localhost:3766, database 127.0.0.1:54966). Synthetic accounts only. The model behind Tips is
// chat-goal-grid-preload.mjs inside the Next server: no request leaves this machine.
//
// Checks, on a computer (1280x800):
// - Signed out, the page sends the visitor to the chat's sign-in.
// - Two panes side by side: the grid on the left, Tips on the right, and no tabs.
// - Filling cells: the goal, an area (its name shows in the centre block and in its own block, and
//   editing either changes both), an action; the count of cells filled; arrow keys and Enter move
//   between cells; an action is marked done; "Saved" shows; a reload brings everything back.
// - Tips: the line about the AI model; "Suggest areas for my goal" shows the suggestions and Add to
//   grid fills the next empty area (never a filled one); "Suggest actions for this area" fills that
//   area's next empty action; a failing model reads as a friendly sentence with Try again; what the
//   server sent the model holds the grid's text and nothing about the member, with the key in a header.
// - Zoom into one block and back; Start over asks twice and "Keep my grid" keeps it.
// - Print: the whole grid on one page.
// - How it works: an empty grid opens with three steps and an example (also at 1000 wide, a tablet);
//   "Got it" puts it away for good, and the "How it works" button brings it back. With no goal
//   written the Ask box invites "how does this work?". A question that is not about the grid gets
//   the model's note on its own, with no heading.
// - A save the server refuses is not tried again: the page says "Not saved" and stops.
// On a phone (390x844, touch): Grid and Tips are two tabs, the grid opens on one block, a tip added
// from the Tips tab is in the grid, and nothing scrolls sideways.
// The links to it: the "Goal Grid" row in the chat's Apps section opens the page (computer and
// phone), and the quick switcher (Ctrl+K) finds it by name.
//
// CHAT_SHOT_DIR=<dir> also saves pictures there.
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3766';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54966';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) await mkdir(shots, { recursive: true });
const outbox = join(tmpdir(), `chat-goal-grid-model-${new URL(base).port}.jsonl`);
await rm(outbox, { force: true });
const sent = async () => (await readFile(outbox, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));

// Signed out: the page sends the visitor to sign in.
{
  const r = await fetch(base + '/chat/goal-grid', { redirect: 'manual' });
  assert.equal(r.status, 307, 'signed out: redirected');
  assert.equal(new URL(r.headers.get('location'), base).pathname, '/chat/login', 'signed out: to the sign-in');
  const api = await fetch(base + '/api/chat/goal-grid');
  assert.equal(api.status, 401, 'signed out: no grid from the route');
}

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const errors = [];
// A page that shows the chat screen (the sign-in lands there, and so do the link checks) tries the
// chat's live socket, which the shared fixture does not have: that one line is the fixture, not a
// page error (the same line chat-club-apps-browser.mjs and others leave out). The Goal Grid page
// opens no socket, so a page that only ever shows the Goal Grid is watched with nothing left out.
const watch = (page, who, { chatScreen = false } = {}) => {
  const fixtureNoise = chatScreen ? /Failed to load resource|favicon|realtime\/v1\/websocket/ : /Failed to load resource|favicon/;
  page.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !fixtureNoise.test(m.text())) errors.push(`${who} console: ${m.text()}`);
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
const cell = (key) => `[data-goal-cell="${key}"]`;
const value = (page, key) => page.$eval(cell(key), (el) => el.value);
const hydrated = (page, selector) =>
  page.waitForFunction((s) => [...document.querySelectorAll(s)].some((el) => Object.keys(el).some((k) => k.startsWith('__reactProps$'))), {}, selector);
const open = async (page) => {
  await page.goto(base + '/chat/goal-grid');
  await hydrated(page, cell('4-4'));
};
const saved = (page) => page.waitForFunction(() => document.querySelector('[data-goal-save]')?.dataset.goalSave === 'saved');
const write = async (page, key, text, { touch = false } = {}) => {
  await (touch ? page.tap(cell(key)) : page.click(cell(key)));
  await page.type(cell(key), text);
};
const visible = (page, selector) => page.$eval(selector, (el) => el.checkVisibility());
const progress = (page) => page.$eval('[data-goal-progress]', (el) => Number(el.dataset.goalProgress));
const tipsState = (page, state) => page.waitForFunction((s) => document.querySelector('[data-goal-tips-state]')?.dataset.goalTipsState === s, {}, state);
const suggestions = (page) => page.$$eval('[data-goal-suggestion]', (items) => items.map((li) => ({ text: li.querySelector('span').textContent, state: li.dataset.goalSuggestion, add: !!li.querySelector('[data-goal-add]') })));
const noSidewaysScroll = async (page, what) =>
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `${what}: nothing scrolls sideways`);

try {
  // ---------- a computer ----------
  const page = await browser.newPage();
  watch(page, 'desktop', { chatScreen: true });
  await page.setViewport({ width: 1280, height: 800 });
  await signIn(page, base, 'bob@example.test');
  await open(page);

  // Two panes side by side, no tabs.
  const panes = await page.evaluate(() => {
    const box = (s) => document.querySelector(s).getBoundingClientRect();
    const grid = box('[data-goal-pane="grid"]'), tips = box('[data-goal-pane="tips"]');
    return { gridRight: grid.right, tipsLeft: tips.left, tipsWidth: tips.width, gridWidth: grid.width };
  });
  assert(panes.gridRight <= panes.tipsLeft, 'the grid is to the left of Tips');
  assert(panes.gridWidth > panes.tipsWidth, 'the grid is the wider pane');
  assert.equal(await visible(page, '[data-goal-tab="grid"]'), false, 'no tabs on a computer');
  assert.equal(await visible(page, '[data-goal-pane="tips"]'), true, 'Tips is on screen beside the grid');
  assert.equal(await page.$$eval('[data-goal-cell]', (cells) => cells.length), 81, '81 cells');
  assert.equal(await progress(page), 0, 'a new grid: nothing filled');
  assert.equal(await page.$eval('[data-goal-tips-notice]', (el) => el.textContent), 'Tips come from an AI model. Your grid text is sent to it to get the tips.', 'the line about the AI model');

  // An empty grid opens with "How it works": three steps and an example. "Got it" puts it away,
  // a reload does not bring it back, and the "How it works" button does.
  const INTRO = '[data-goal-intro]';
  await page.waitForSelector(INTRO, { visible: true });
  assert.equal(await page.$eval(`${INTRO} h2`, (el) => el.textContent.trim()), 'How it works', 'an empty grid opens with How it works');
  assert.deepEqual(await page.$$eval(`${INTRO} ol li`, (items) => items.map((li) => li.textContent.trim())), ['Write one big goal in the centre square.', 'Name up to 8 areas that goal depends on, in the squares around it.', 'Add up to 8 small actions for each area, and tick them off as you do them.'], 'three steps');
  assert.match(await page.$eval('[data-goal-intro-example]', (el) => el.textContent), /Run a 10k.*Sleep, Food, Training plan.*Lights out by 10pm/s, 'with one small example');
  assert.equal(await page.$eval(INTRO, (el) => !/\u2014/.test(el.textContent)), true, 'no em dash in it');
  assert.equal(await page.$eval('[data-goal-tools] [data-goal-intro-open]', (el) => [el.textContent.trim(), el.getAttribute('aria-expanded')].join('|')), 'How it works|true', 'the How it works button stands with Zoom, Print and Start over, and says it is open');
  // With no goal written, the Ask box invites the first question.
  assert.equal(await page.$eval('#goal-grid-question', (el) => el.placeholder), 'For example: how does this work?', 'no goal yet: the Ask box suggests asking how it works');
  assert.equal(await page.$eval('[data-goal-ask-hint]', (el) => el.textContent.trim()), 'New here? Ask "How does this work?" or "Where do I start?"', 'and says so under it');
  await noSidewaysScroll(page, 'computer, How it works');
  await shot(page, 'intro-desktop');
  // A tablet (1000 wide): still two panes, the introduction above the grid.
  await page.setViewport({ width: 1000, height: 1100 });
  assert.equal(await visible(page, INTRO), true, 'tablet: How it works is on screen');
  assert.equal(await visible(page, '[data-goal-pane="tips"]'), true, 'tablet: Tips is still beside the grid');
  await noSidewaysScroll(page, 'tablet, How it works');
  await shot(page, 'intro-tablet');
  await page.setViewport({ width: 1280, height: 800 });
  await page.click('[data-goal-intro-close]');
  assert.equal(await page.$(INTRO), null, 'Got it puts it away');
  assert.equal(await page.$eval('[data-goal-intro-open]', (el) => el.getAttribute('aria-expanded')), 'false', 'and the button says it is closed');
  await open(page);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.equal(await page.$(INTRO), null, 'after a reload it stays away, though the grid is still empty');
  await page.click('[data-goal-intro-open]');
  await page.waitForSelector(INTRO, { visible: true });
  await page.click('[data-goal-intro-open]');
  assert.equal(await page.$(INTRO), null, 'the button opens it again, and closes it');
  assert.equal(await page.$eval('[data-goal-tip="areas"]', (el) => el.disabled), true, 'no goal yet: areas cannot be suggested');

  // Fill cells. An area's name is one thing shown in two cells.
  await write(page, '4-4', 'Run a 10k');
  await write(page, '4-0', 'Sleep');
  assert.equal(await value(page, '0-4'), 'Sleep', 'the area named in the centre block names its own block');
  await page.click(cell('0-4'));
  await page.keyboard.press('End');
  await page.type(cell('0-4'), ' well');
  assert.equal(await value(page, '4-0'), 'Sleep well', 'and editing it in its own block changes the centre block');
  await write(page, '0-0', 'Lights out by 10pm');
  assert.equal(await progress(page), 4, 'the goal, the area in its two cells, and one action: 4 of 81');
  assert.equal(await page.$eval('[data-goal-tip="areas"]', (el) => el.disabled), false, 'with a goal, areas can be suggested');

  // Keyboard: the arrows cross from block to block, Enter goes to the next cell.
  await page.click(cell('4-4'));
  const focused = () => page.evaluate(() => document.activeElement?.dataset.goalCell ?? null);
  await page.keyboard.press('ArrowUp');
  assert.equal(await focused(), '4-1', 'Arrow Up: the cell above');
  await page.keyboard.press('ArrowUp');
  assert.equal(await focused(), '1-7', 'Arrow Up again: into the block above');
  await page.keyboard.press('Enter');
  assert.equal(await focused(), '1-8', 'Enter: the next cell');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(), '4-2', 'Arrow Down: back into the centre block');
  const outline = await page.$eval(cell('4-2'), (el) => getComputedStyle(el.parentElement).outlineStyle);
  assert.notEqual(outline, 'none', 'the cell being typed in is outlined');

  // Mark the action done.
  await page.click('[data-goal-done="0-0"]');
  assert.equal(await page.$eval('[data-goal-done="0-0"]', (el) => el.getAttribute('aria-pressed')), 'true', 'the action is marked done');
  await saved(page);
  assert.equal(await page.$eval('[data-goal-save]', (el) => el.textContent), 'Saved', 'the page says Saved');

  // A reload brings it all back from the server.
  await open(page);
  assert.equal(await value(page, '4-4'), 'Run a 10k', 'after a reload: the goal');
  assert.equal(await value(page, '4-0'), 'Sleep well', 'after a reload: the area, in the centre block');
  assert.equal(await value(page, '0-4'), 'Sleep well', 'after a reload: the area, in its own block');
  assert.equal(await value(page, '0-0'), 'Lights out by 10pm', 'after a reload: the action');
  assert.equal(await page.$eval('[data-goal-done="0-0"]', (el) => el.getAttribute('aria-pressed')), 'true', 'after a reload: still done');
  assert.equal(await progress(page), 4, 'after a reload: 4 of 81');
  await shot(page, 'desktop-two-panes');

  // Tips: areas for the goal. Add to grid fills the next empty area, never the filled one.
  await hydrated(page, '[data-goal-tip="areas"]');
  await page.click('[data-goal-tip="areas"]');
  await tipsState(page, 'ready');
  assert.deepEqual((await suggestions(page)).map((s) => [s.text, s.state, s.add]), [['Food', 'new', true], ['Training plan', 'new', true], ['Recovery', 'new', true]], 'three suggested areas, each with Add to grid');
  await page.click('[data-goal-suggestion]:nth-child(1) [data-goal-add]');
  assert.equal(await value(page, '4-0'), 'Sleep well', 'the filled area is untouched');
  assert.equal(await value(page, '4-1'), 'Food', 'the suggestion is in the next empty area, in the centre block');
  assert.equal(await value(page, '1-4'), 'Food', 'and in the middle of its own block');
  await page.click('[data-goal-suggestion]:nth-child(2) [data-goal-add]');
  assert.equal(await value(page, '4-2'), 'Training plan', 'a second one goes in the next empty area after that');
  assert.deepEqual((await suggestions(page)).map((s) => [s.state, s.add]), [['added', false], ['added', false], ['new', true]], 'an added suggestion has no Add button any more');
  assert.match(await page.$eval('[data-goal-suggestion]:nth-child(1)', (el) => el.textContent), /Added as area 2/, 'it says where it went');

  // Tips: actions for the picked area go in that area's next empty action.
  await page.select('#goal-grid-area', '0');
  await page.click('[data-goal-tip="actions"]');
  await page.waitForFunction(() => document.querySelector('[data-goal-tips-state]')?.dataset.goalTipsState === 'ready' && /Actions for Sleep well/.test(document.querySelector('[data-goal-tips-state]').textContent));
  await page.click('[data-goal-suggestion]:nth-child(1) [data-goal-add]');
  assert.equal(await value(page, '0-0'), 'Lights out by 10pm', "the area's first action is untouched");
  assert.equal(await value(page, '0-1'), 'No screens after 9pm', "the suggestion is in the area's next empty action");
  assert.equal(await progress(page), 9, 'the goal, three areas in two cells each, two actions: 9 of 81');
  await shot(page, 'desktop-tips-added');

  // A model that fails reads as one friendly sentence, and the grid is as it was.
  await page.type('#goal-grid-question', 'model down, please');
  await page.click('[data-goal-tip="ask"]');
  await tipsState(page, 'error');
  assert.match(await page.$eval('[data-goal-tips-state]', (el) => el.textContent), /Tips could not be fetched just now\. Your grid is fine\. Try again in a moment\./, 'a friendly failure');
  assert.equal(await visible(page, '[data-goal-tip="retry"]'), true, 'with a Try again button');
  assert.equal(await value(page, '4-4'), 'Run a 10k', 'the grid is as it was');
  // A review works again straight after.
  await page.click('[data-goal-tip="review"]');
  await tipsState(page, 'ready');
  assert.deepEqual((await suggestions(page)).map((s) => s.add), [false, false], 'review tips are read, not added');

  // What the server sent the model: the grid's text, nothing about the member, the key in a header.
  const calls = await sent();
  assert.equal(calls.length, 4, 'four calls to the model: areas, actions, the question, the review');
  for (const call of calls) {
    assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent', 'the address has no key in it');
    assert.deepEqual(call.headers.sort(), ['Content-Type', 'x-goog-api-key'], 'the key rides in a header');
    assert.deepEqual(Object.keys(call.body).sort(), ['contents', 'generationConfig', 'systemInstruction'], 'instructions, one message and the settings');
    assert.doesNotMatch(JSON.stringify(call), /bob|Bob|example\.test|00000000-0000-4000-8000/, 'nothing about the member');
  }
  const first = JSON.parse(calls[0].body.contents[0].parts[0].text);
  assert.deepEqual(first, { task: 'suggest_areas', want: 7, maxChars: 40, grid: { goal: 'Run a 10k', areas: [{ name: 'Sleep well', actions: [{ text: 'Lights out by 10pm', done: true }] }] } }, 'the areas request is the task and the grid text');
  assert.equal(JSON.parse(calls[1].body.contents[0].parts[0].text).area, 'Sleep well', 'the actions request names the area');

  // A question that is not about the grid: the model's note is the whole answer, with no heading over it.
  assert.equal(await page.$eval('#goal-grid-question', (el) => el.placeholder), 'For example: which area should I start with?', 'with a goal written, the Ask box suggests a question about the grid');
  assert.equal(await page.$('[data-goal-ask-hint]'), null, 'and the line for a new member is gone');
  await page.click('#goal-grid-question', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('#goal-grid-question', 'what is the weather tomorrow');
  await page.click('[data-goal-tip="ask"]');
  await tipsState(page, 'ready');
  assert.equal(await page.$eval('[data-goal-tips-note]', (el) => el.textContent.trim()), 'I can help with your goal grid. Try asking how to start, or what to put in an area.', 'the note says what to ask');
  assert.equal(await page.$('[data-goal-tips-state] h3'), null, 'a note on its own has no heading over it');
  assert.deepEqual(await suggestions(page), [], 'and no empty list');

  // Zoom into one block, and back.
  await page.click('[data-goal-zoom]');
  assert.equal(await page.$$eval('[data-goal-block]', (blocks) => blocks.filter((b) => b.checkVisibility()).length), 1, 'zoomed: one block on screen');
  assert.equal(await visible(page, '[data-goal-minimap]'), true, 'zoomed: the nine blocks to pick from');
  await page.click('[data-goal-map="1"]');
  assert.equal(await visible(page, cell('1-4')), true, "picking a block shows it");
  assert.equal(await visible(page, cell('0-0')), false, 'and hides the others');
  await page.click('[data-goal-zoom]');
  assert.equal(await page.$$eval('[data-goal-block]', (blocks) => blocks.filter((b) => b.checkVisibility()).length), 9, 'whole grid: nine blocks again');

  // Start over asks twice; "Keep my grid" keeps it.
  await page.click('[data-goal-clear]');
  assert.equal(await page.$eval('[data-goal-clear-yes]', (el) => el.textContent), 'Yes, clear all 81 cells', 'Start over asks first');
  assert.equal(await value(page, '4-4'), 'Run a 10k', 'nothing is cleared by the first click');
  await page.click('[data-goal-clear-no]');
  assert.equal(await page.$('[data-goal-clear-yes]'), null, 'Keep my grid: the question goes away');
  assert.equal(await progress(page), 9, 'and the grid is kept');
  await saved(page);

  // Print: the whole grid, Tips and buttons left out, on one page.
  await page.emulateMediaType('print');
  assert.equal(await visible(page, '[data-goal-pane="tips"]'), false, 'print: no Tips');
  assert.equal(await visible(page, '[data-goal-print]'), false, 'print: no buttons');
  assert.equal(await page.$$eval('[data-goal-block]', (blocks) => blocks.filter((b) => b.checkVisibility()).length), 9, 'print: all nine blocks');
  const pdf = await page.pdf({ format: 'Letter', printBackground: true });
  const pdfPages = (Buffer.from(pdf).toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  assert.equal(pdfPages, 1, 'print: one page');
  if (shots) {
    await writeFile(`${shots}/print.pdf`, pdf);
    await page.setViewport({ width: 816, height: 1056 });
    await shot(page, 'print-layout');
    await page.setViewport({ width: 1280, height: 800 });
  }
  await page.emulateMediaType('screen');

  // A save the server refuses (a 4xx) is not tried again and again: one try, then "Not saved".
  let refusedSaves = 0;
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (request.method() !== 'PUT' || !request.url().endsWith('/api/chat/goal-grid')) return request.continue();
    refusedSaves++;
    return request.respond({ status: 400, contentType: 'application/json', body: '{"error":"invalid_grid"}' });
  });
  await write(page, '8-8', 'Never saved');
  await page.waitForFunction(() => document.querySelector('[data-goal-save]')?.dataset.goalSave === 'stopped');
  assert.match(await page.$eval('[data-goal-save]', (el) => el.textContent), /^Not saved\./, 'a refused save reads Not saved');
  await write(page, '8-7', 'Nor this');
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(refusedSaves, 1, 'a refused save is not tried again');
  assert.equal(await value(page, '8-8'), 'Never saved', 'what was typed stays on screen');
  await page.close();

  // ---------- a phone ----------
  const phone = await browser.newPage();
  watch(phone, 'phone');
  await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await open(phone);
  await phone.waitForFunction(() => document.querySelector('[data-goal-board]')?.dataset.zoom === '4');
  assert.equal(await visible(phone, '[data-goal-tab="grid"]'), true, 'phone: Grid and Tips are tabs');
  assert.equal(await phone.$eval('[data-goal-tab="grid"]', (el) => el.getAttribute('aria-pressed')), 'true', 'phone: opens on the Grid tab');
  assert.equal(await visible(phone, '[data-goal-pane="grid"]'), true, 'phone: the grid is on screen');
  assert.equal(await visible(phone, '[data-goal-pane="tips"]'), false, 'phone: Tips is behind its tab');
  assert.equal(await phone.$$eval('[data-goal-block]', (blocks) => blocks.filter((b) => b.checkVisibility()).length), 1, 'phone: the grid opens zoomed into one block');
  assert.equal(await value(phone, '4-4'), 'Run a 10k', 'phone: the same grid, from the server');
  assert(await phone.$eval(cell('4-4'), (el) => el.parentElement.getBoundingClientRect().width) >= 100, 'phone: a zoomed cell is big enough to type in');
  await noSidewaysScroll(phone, 'phone, Grid tab');
  await shot(phone, 'phone-grid-tab');
  // How it works on a phone: the button brings it up above the grid, and nothing scrolls sideways.
  await phone.tap('[data-goal-intro-open]');
  await phone.waitForSelector('[data-goal-intro]', { visible: true });
  await noSidewaysScroll(phone, 'phone, How it works');
  await phone.$eval('[data-goal-intro]', (el) => el.scrollIntoView({ block: 'start' }));
  await shot(phone, 'intro-phone');
  await phone.tap('[data-goal-intro-close]');
  assert.equal(await phone.$('[data-goal-intro]'), null, 'phone: Got it puts it away');

  // Pick another block from the nine, and write in it.
  await phone.tap('[data-goal-map="2"]');
  await write(phone, '2-0', 'Long run on Sunday', { touch: true });
  assert.equal(await phone.$eval('[data-goal-board]', (el) => el.dataset.zoom), '2', 'phone: the picked block is the one on show');

  // The Tips tab; a tip added there is in the grid.
  await phone.tap('[data-goal-tab="tips"]');
  assert.equal(await visible(phone, '[data-goal-pane="tips"]'), true, 'phone: the Tips tab shows Tips');
  assert.equal(await visible(phone, '[data-goal-pane="grid"]'), false, 'phone: and hides the grid');
  await phone.tap('[data-goal-tip="areas"]');
  await tipsState(phone, 'ready');
  await phone.tap('[data-goal-suggestion]:nth-child(3) [data-goal-add]');
  assert.match(await phone.$eval('[data-goal-suggestion]:nth-child(3)', (el) => el.textContent), /Added as area 4/, 'phone: the tip went into the next empty area');
  await noSidewaysScroll(phone, 'phone, Tips tab');
  await shot(phone, 'phone-tips-tab');
  await phone.tap('[data-goal-tab="grid"]');
  await phone.tap('[data-goal-map="4"]');
  assert.equal(await value(phone, '4-3'), 'Recovery', 'phone: back on the Grid tab, the added area is in the centre block');
  await saved(phone);

  // The whole grid on a phone: a tap on a block zooms into it.
  await phone.tap('[data-goal-zoom]');
  assert.equal(await phone.$$eval('[data-goal-block]', (blocks) => blocks.filter((b) => b.checkVisibility()).length), 9, 'phone: the whole grid can be shown');
  await noSidewaysScroll(phone, 'phone, whole grid');
  const board = await phone.$eval('[data-goal-board]', (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; });
  assert.equal(board[0], board[1], 'phone: the whole grid is a square, whatever its cells hold');
  await shot(phone, 'phone-whole-grid');
  await phone.tap('[data-goal-open="0"]');
  assert.equal(await phone.$eval('[data-goal-board]', (el) => el.dataset.zoom), '0', 'phone: tapping a block zooms into it');
  await phone.close();

  // ---------- the links to it, from the chat ----------
  const LINK = '#chat-room-navigation a[data-chat-app-link="goal-grid"]';
  const landed = async (p, what) => {
    await p.waitForFunction(() => window.location.pathname === '/chat/goal-grid');
    await hydrated(p, cell('4-4'));
    assert.equal(await value(p, '4-4'), 'Run a 10k', `${what}: lands on the member's own grid`);
  };
  const nav = await browser.newPage();
  watch(nav, 'desktop link', { chatScreen: true });
  await nav.setViewport({ width: 1280, height: 800 });
  await nav.goto(base + '/chat?room=main');
  await nav.waitForSelector(LINK, { visible: true });
  await hydrated(nav, LINK);
  assert.equal(await nav.$eval(LINK, (a) => a.textContent.trim()), 'Goal Grid', 'the Apps section has a Goal Grid row');
  assert.equal(await nav.$eval(LINK, (a) => a.getAttribute('href')), '/chat/goal-grid', 'the row is a plain link to the page');
  assert.equal(await nav.$$eval('#chat-room-navigation a', (links) => links.filter((a) => a.textContent.trim() === 'Goal Grid').length), 1, 'one Goal Grid row');
  assert.equal(await nav.$eval('#chat-room-navigation', (el) => !/\u2014/.test(el.textContent)), true, 'no em dash in the room list');
  await nav.$eval(LINK, (a) => a.scrollIntoView({ block: 'center' }));
  await shot(nav, 'link-desktop');
  await nav.click(LINK);
  await landed(nav, 'the Apps row');
  // The quick switcher (Ctrl+K) finds it by name.
  await nav.goto(base + '/chat?room=main');
  await hydrated(nav, LINK);
  await nav.keyboard.down('Control');
  await nav.keyboard.press('KeyK');
  await nav.keyboard.up('Control');
  await nav.waitForSelector('dialog[open] input');
  await nav.type('dialog[open] input', 'goal');
  await nav.waitForFunction(() => /Goal Grid/.test(document.querySelector('dialog[open]')?.textContent ?? ''));
  await shot(nav, 'link-quick-switcher');
  await nav.keyboard.press('Enter');
  await landed(nav, 'the quick switcher');
  await nav.close();

  const navPhone = await browser.newPage();
  watch(navPhone, 'phone link', { chatScreen: true });
  await navPhone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  // Plain /chat on a phone opens on the room list.
  await navPhone.goto(base + '/chat');
  // The page first draws the room list as the wide layout's drawer and turns it into the phone's
  // list once it has measured the screen: the rows are redrawn, larger, and move. Wait for the
  // phone's list, and for the row to hold still, before touching it (a tap on a row that is still
  // moving lands on its neighbour).
  const PHONE_LINK = `[data-phone="true"] ${LINK}`;
  await navPhone.waitForSelector(PHONE_LINK, { visible: true });
  await hydrated(navPhone, PHONE_LINK);
  await navPhone.$eval(LINK, (a) => a.scrollIntoView({ block: 'center' }));
  await navPhone.waitForFunction((sel) => {
    const top = document.querySelector(sel)?.getBoundingClientRect().top;
    const seen = (window.__goalGridRow ??= { top: null, frames: 0 });
    seen.frames = top !== undefined && top === seen.top ? seen.frames + 1 : 0;
    seen.top = top ?? null;
    return seen.frames >= 10;
  }, { polling: 'raf' }, PHONE_LINK);
  assert.equal(await navPhone.$eval(LINK, (a) => a.textContent.trim()), 'Goal Grid', 'phone: the room list has a Goal Grid row');
  await noSidewaysScroll(navPhone, 'phone, room list');
  await shot(navPhone, 'link-phone');
  await navPhone.tap(PHONE_LINK);
  await landed(navPhone, 'phone, the room list row');
  await navPhone.close();

  assert.deepEqual(errors, [], 'no page errors');
  console.log('chat-goal-grid-browser: ok');
} finally {
  await browser.close();
}
