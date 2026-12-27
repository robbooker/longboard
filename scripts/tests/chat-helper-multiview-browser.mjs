// Booker Bot (the "?" helper) in the Six, Quad and Dual views. The "?" sits in each view's toolbar,
// opens the same panel as the single chat, and a question gets an answer from the stand-in model
// (chat-helper-preload.mjs; nothing leaves this machine). The actions are checked where several
// cards make them different: a theme change repaints every card at once, and anything that works on
// one room names the card it acted on, or says why it did not. At 1440 wide and on a phone (390).
// CHAT_HELPER_SHOTS=<folder> also saves pictures (Six at 1440 and Quad at 390, each with the panel open).
import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = 'http://localhost:3762', rest = 'http://127.0.0.1:54962/rest/v1';
const SCALE = Number(process.env.CHAT_TIMING_SCALE) || 1;
const shots = process.env.CHAT_HELPER_SHOTS || '';
if (shots) mkdirSync(shots, { recursive: true });
const step = name => console.log(`STEP ${name}`);

const r = await fetch(`${rest}/chat_webinar_series`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test-service-role', apikey: 'test-service-role' }, body: JSON.stringify({ room_slug: 'social', title: 'Social Hour', weekdays: [1, 2, 3, 4, 5, 6, 7], start_time: '18:00:00', duration_minutes: 60, timezone: 'America/Chicago', starts_on: '2026-01-01', active: true }) });
assert.ok(r.ok, `chat_webinar_series: ${r.status} ${await r.text()}`);

const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
try {
  const errors = [];
  // Signs in on the single chat, then opens the view. Each person asks at most six questions a minute.
  async function open(email, view, { width = 1440, height = 900 } = {}) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewport({ width, height });
    await page.evaluateOnNewDocument(() => { try { if (!localStorage.getItem('longboard-public-chat-theme-v1')) localStorage.setItem('longboard-public-chat-theme-v1', 'dark'); } catch {} });
    await page.goto(`${base}/login?next=%2Fchat`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('#li-email');
    await page.reload({ waitUntil: 'networkidle0' });
    await page.type('#li-email', email);
    await page.type('#li-password', 'demo-only');
    await page.click('button[type=submit]');
    await page.waitForSelector('textarea[aria-label^="Message "]', { timeout: 60000 * SCALE });
    await go(page, view);
    return page;
  }
  async function go(page, view) {
    await page.goto(`${base}/chat/${view}`, { waitUntil: 'domcontentloaded', timeout: 60000 * SCALE });
    await page.waitForFunction(() => [...document.querySelectorAll('section textarea')].some(t => t.getClientRects().length), { timeout: 90000 * SCALE });
  }
  const PANEL = 'section[role="dialog"]';
  const HELP = 'header button[aria-label="Ask Booker Bot"]';
  // The "?" can be on screen before React has wired its click: click it until the panel is there.
  async function openBot(page) {
    await page.waitForFunction((sel, help) => {
      if ([...document.querySelectorAll(sel)].some(d => d.querySelector('h2')?.textContent.trim() === 'Booker Bot')) return true;
      const b = document.querySelector(help);
      if (b && b.getAttribute('aria-expanded') !== 'true' && Object.keys(b).some(k => k.startsWith('__reactProps$'))) b.click();
      return false;
    }, { polling: 300, timeout: 30000 * SCALE }, PANEL, HELP);
    await page.waitForSelector(`${PANEL} input[aria-label="Ask Booker Bot"]`, { visible: true });
  }
  const said = (page, text) => page.waitForFunction((sel, text) => document.querySelector(sel)?.innerText.includes(text), { timeout: 45000 * SCALE }, PANEL, text);
  async function ask(page, question, expected) {
    await page.click(`${PANEL} input[aria-label="Ask Booker Bot"]`);
    await page.type(`${PANEL} input[aria-label="Ask Booker Bot"]`, question);
    await page.keyboard.press('Enter');
    await said(page, expected);
  }
  // Ask for an action (the stand-in proposes it), press "Yes, do it", and read the line it answers with.
  async function act(page, action, params, label, expected) {
    await ask(page, `tool ${action} ${JSON.stringify(params)}`, label);
    // An earlier answer can carry the same label, so wait for the new offer's own button.
    await page.waitForFunction(sel => { const yes = [...document.querySelectorAll(`${sel} button`)].find(b => b.textContent.trim() === 'Yes, do it'); yes?.click(); return !!yes; }, { timeout: 45000 * SCALE }, PANEL);
    await said(page, expected);
    return page.$eval(PANEL, d => d.innerText);
  }
  // The one "?" in the toolbar, drawn like the buttons beside it.
  async function button(page) {
    const found = await page.$$eval('button[aria-label="Ask Booker Bot"]', bs => bs.filter(b => b.getClientRects().length).map(b => {
      const mine = getComputedStyle(b), next = getComputedStyle([...b.parentElement.children].find(e => e.tagName === 'BUTTON' && e !== b && e.getClientRects().length));
      return { text: b.textContent.trim(), title: b.title, popup: b.getAttribute('aria-haspopup'), inToolbar: b.parentElement.tagName === 'HEADER', sameLook: mine.backgroundColor === next.backgroundColor && mine.borderColor === next.borderColor && mine.color === next.color && mine.borderRadius === next.borderRadius };
    }));
    assert.deepEqual(found, [{ text: '?', title: 'Ask Booker Bot', popup: 'dialog', inToolbar: true, sameLook: true }]);
  }
  // The view's own root and everything themed inside it (the site's <html> has a theme of its own).
  const themed = page => page.$eval('[data-six-view],[data-panes]', root => [root, ...root.querySelectorAll('[data-theme]')].map(e => e.dataset.theme));
  const themes = async page => [...new Set(await themed(page))];
  const fits = async (page, width) => {
    const box = await page.$eval(PANEL, d => { const r = d.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
    assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= await page.evaluate(() => innerHeight), `the panel is on screen: ${JSON.stringify(box)}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'no sideways scroll');
  };

  step('Six view at 1440: the "?" and a question');
  const bob = await open('bob@example.test', 'six');
  await button(bob);
  // The panel's code is not part of the page until the "?" is pressed.
  assert.equal(await bob.$(PANEL), null);
  await openBot(bob);
  await ask(bob, 'When is the next webinar?', 'Your next webinar is Social Hour in Social.');
  await fits(bob, 1440);
  assert.doesNotMatch(await bob.$eval(PANEL, d => d.innerText), /\u2014/, 'no em dashes');
  if (shots) await bob.screenshot({ path: join(shots, 'six-helper-1440.png') });

  step('Six view: a theme change repaints every card at once');
  const cards = await bob.$$eval('section[data-card]', s => s.length);
  assert.equal(cards, 6);
  assert.deepEqual(await themes(bob), ['dark']);
  assert.ok((await themed(bob)).length > 2, 'the cards carry the theme too');
  await act(bob, 'set_theme', { theme: 'light' }, 'Switch theme to Light', 'Done. Your theme is now Light.');
  assert.deepEqual(await themes(bob), ['light'], 'the toolbar and every card are Light');
  assert.equal(await bob.evaluate(() => localStorage.getItem('longboard-public-chat-theme-v1')), 'light');

  step('Six view: room actions name the card');
  const titles = await bob.$$eval('section[data-card] h2', hs => hs.map(h => h.lastChild.textContent.trim()));
  // Nothing clicked yet, so "the current room" is card 1. It is the Gainers Table, which has no chat:
  // the answer says so instead of scrolling some other card.
  assert.equal(titles[0], 'Gainers Table');
  await act(bob, 'jump_to_latest', {}, 'Jump to latest messages', 'There is no chat on card 1 to jump in. Click the card you mean, then ask again.');
  // After a click on a room's card, that card is the one, and the answer names it.
  await bob.click('section[data-card="2"] h2');
  const jumped = await act(bob, 'jump_to_latest', {}, 'Jump to latest messages', 'Done. Jumped to the latest messages in');
  assert.ok(jumped.includes(`Done. Jumped to the latest messages in ${titles[1]} (card 2).`), jumped);
  // Every card is taken, so a new room joins one of them as a new card in its stack (card stacks:
  // nothing is replaced until a stack is full). The offer names the card before Bob agrees: the one
  // he last clicked (card 2).
  const titlesNow = () => bob.$$eval('section[data-card] h2', hs => hs.map(h => h.lastChild.textContent.trim()));
  assert.ok(!titles.includes("What's New?") && titles.every(Boolean), `six full cards, none of them What's New?: ${titles}`);
  const offer = () => bob.$$eval(`${PANEL} span`, ss => ss.map(s => s.textContent.trim()).filter(t => t.startsWith("Open What's New?")).at(-1));
  await ask(bob, 'tool open_room {"room":"whats-new"}', `Open What's New? as a new card on card 2`);
  // Scrolling another card to read it does not move the offer away from the card he is working in.
  const five = await (await bob.$('section[data-card="5"]')).boundingBox();
  await bob.mouse.move(five.x + five.width / 2, five.y + five.height / 2);
  await bob.mouse.wheel({ deltaY: 200 });
  await new Promise(r => setTimeout(r, 400));
  assert.equal(await offer(), `Open What's New? as a new card on card 2`);
  // Clicking another card does, and the offer says so before he agrees.
  await bob.click('section[data-card="5"] h2');
  await said(bob, `Open What's New? as a new card on card 5`);
  assert.equal(JSON.stringify(await titlesNow()), JSON.stringify(titles), 'nothing changed before "Yes, do it"');
  await bob.evaluate(sel => [...document.querySelectorAll(`${sel} button`)].find(b => b.textContent.trim() === 'Yes, do it').click(), PANEL);
  await said(bob, `Done. What's New? is now on card 5. ${titles[4]} is still there: swipe the top of the card, or use its arrows, to go back to it.`);
  assert.deepEqual(await titlesNow(), titles.map((t, i) => (i === 4 ? "What's New?" : t)), 'only card 5 changed');
  // The card it joined is one swipe (or one press of the arrow) back, and nothing was lost.
  assert.deepEqual(await bob.$eval('section[data-card="5"] [data-card-strip]', e => [e.dataset.cardAt, e.dataset.cardCount]), ['2', '2'], 'card 2 of 2 is showing');
  await bob.click('section[data-card="5"] button[aria-label="Previous card"]');
  await bob.waitForFunction(t => document.querySelector('section[data-card="5"] h2').lastChild.textContent.trim() === t, {}, titles[4]);
  await bob.click('section[data-card="5"] button[aria-label="Next card"]');
  await bob.waitForFunction(() => document.querySelector('section[data-card="5"] h2').lastChild.textContent.trim() === "What's New?");
  // CHAT_HELPER_SHOTS: the panel at its tallest, to see what it covers in the top right card.
  if (shots) await bob.screenshot({ path: join(shots, 'six-helper-1440-long.png') });

  step('Quad view at 1440');
  const alice = await open('alice@example.test', 'quad');
  await button(alice);
  await openBot(alice);
  await ask(alice, 'Is there a webinar today?', 'Your next webinar is');
  await fits(alice, 1440);
  const paneTitles = await alice.$$eval('section select', ss => ss.map(s => s.selectedOptions[0]?.textContent.replace(/^# /, '').trim()));
  if (shots) await alice.screenshot({ path: join(shots, 'quad-helper-1440.png') });
  const quadJump = await act(alice, 'jump_to_latest', {}, 'Jump to latest messages', 'Done. Jumped to the latest messages in');
  assert.ok(quadJump.includes(`Done. Jumped to the latest messages in ${paneTitles[0]} (pane 1).`), quadJump);
  await act(alice, 'set_theme', { theme: 'terminal' }, 'Switch theme to Terminal', 'Done. Your theme is now Terminal.');
  assert.deepEqual(await themes(alice), ['terminal'], 'the toolbar and every pane are Terminal');

  step('Dual view at 1440');
  await go(alice, 'dual');
  await button(alice);
  await openBot(alice);
  await ask(alice, 'When is the next webinar?', 'Your next webinar is');
  assert.deepEqual(await themes(alice), ['terminal']);
  // Search belongs to the single chat: it says so instead of guessing a pane.
  await act(alice, 'open_search', {}, 'Open chat search', 'Search is part of Single chat.');

  step('Quad view on a phone (390)');
  const phone = await open('mallory@example.test', 'quad', { width: 390, height: 844 });
  await button(phone);
  await openBot(phone);
  await ask(phone, 'Is there a webinar today?', 'Your next webinar is');
  await fits(phone, 390);
  if (shots) await phone.screenshot({ path: join(shots, 'quad-helper-390.png') });
  // Asking for the view already on screen says so (not "needs a wider screen").
  await act(phone, 'open_view', { view: 'quad' }, 'Open Quad view', 'You are already in Quad view.');
  assert.doesNotMatch(await phone.$eval(PANEL, d => d.innerText), /wider screen/);

  step('Six view on a phone: the room list could not be read');
  let failRooms = true;
  await phone.setRequestInterception(true);
  phone.on('request', req => (failRooms && req.url().includes('/api/chat/quad-options') ? req.respond({ status: 500, contentType: 'application/json', body: '{}' }) : req.continue()));
  await phone.goto(`${base}/chat/six`, { waitUntil: 'domcontentloaded', timeout: 60000 * SCALE });
  await phone.waitForFunction(() => document.body.innerText.includes('Could not refresh conversations'), { timeout: 60000 * SCALE });
  await openBot(phone);
  const noRooms = await act(phone, 'open_room', { room: 'social' }, 'Open Social', 'Your room list could not be loaded. Try again in a moment.');
  assert.doesNotMatch(noRooms, /do not have access/);
  failRooms = false;

  step('Six view on a phone (390)');
  await go(phone, 'six');
  await button(phone);
  await openBot(phone);
  await ask(phone, 'When is the next webinar?', 'Your next webinar is');
  await fits(phone, 390);

  assert.deepEqual(errors, []);
  console.log('PASS Booker Bot in Six, Quad and Dual: the "?" in the toolbar, an answer in the panel at 1440 and 390, a theme change on every card at once, and room actions that name the card.');
} finally { await browser.close(); }
