// The Find box at the top of the left column, on a computer and on a phone. Its own fixture
// (chat-find-box-fixture.mjs: current schema, /test/sql) runs with chat-helper-preload.mjs, the
// stand-in for Booker Bot's model. Message search is answered here too, since its default mode
// can use embeddings. Synthetic names and data only.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3817';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:55017';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) mkdirSync(shots, { recursive: true });
const field = 'nav[aria-label="Chat rooms"] input[placeholder="Find a room or ask a question"]';
const panel = 'section[role="dialog"] input[aria-label="Ask Booker Bot"]';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function sql(sql, args) {
  const response = await fetch(fixture + '/test/sql', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql, args }),
  });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  const body = JSON.parse(text);
  return body.rows ?? body;
}

// A public-webinar-only sign-in has no AI access even when Booker Bot is on for members.
const account = randomUUID();
const session = randomBytes(32).toString('base64url');
await sql('insert into chat_accounts(id) values($1)', [account]);
const [person] = await sql('insert into member_people(email,name,chat_account_id) values($1,$2,$3) returning id',
  ['findguest@example.test', 'Find Guest', account]);
await sql("insert into member_entitlements(person_id,entitlement_key,granted_by) values($1,'public-webinar','admin')", [person.id]);
await sql('select longboard_chat_link_member($1,$2,null)', [account, 'Find Guest']);
await sql("insert into chat_sessions(token_hash,account_id,expires_at) values($1,$2,now()+interval '1 day')",
  [createHash('sha256').update(session).digest('hex'), account]);

const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
try {
  for (const phone of [false, true]) {
    const view = phone ? 'phone' : 'desktop';
    const step = name => console.log('STEP ' + view + ': ' + name);
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [], sent = [], searches = [], requests = [];
    page.setDefaultTimeout(60000 * (Number(process.env.CHAT_TIMING_SCALE) || 1));
    page.on('pageerror', e => errors.push(e.message));
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = new URL(request.url());
      requests.push({ path: url.pathname, text: decodeURIComponent(url.search.replaceAll('+', ' ')) + (request.postData() ?? '') });
      if (url.pathname === '/api/chat/search') {
        searches.push(url.searchParams.get('q'));
        return request.respond({ status: 200, contentType: 'application/json', body: '{"messages":[],"hasMore":false}' });
      }
      if (url.pathname === '/api/chat/helper') sent.push(JSON.parse(request.postData()).messages.at(-1));
      return request.continue();
    });
    await page.setViewport({ width: 1440, height: 900 });
    await signIn(page, base, 'bob@example.test', { next: '/chat?room=main', composer: 'textarea[aria-label="Message LB"]' });
    if (phone) await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    // The page's own first reads are over once no request has started for a while (a streaming
    // read stays open for good, so "no request in flight" would never come).
    const quiet = async (ms = 700) => { for (let n = -1; n !== requests.length;) { n = requests.length; await pause(ms); } };
    // Typing asks nobody: no request to Booker Bot or to message search, and none that carries the
    // typed words. (The page's own late reads, such as the Big News card, are not the box's.)
    const asked = (from, words) => requests.slice(from)
      .filter(r => r.path === '/api/chat/helper' || r.path === '/api/chat/search' || (words && r.text.includes(words)))
      .map(r => r.path);
    const list = async () => {
      await page.goto(base + '/chat', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(sel => [...document.querySelectorAll(sel)].some(e =>
        e.checkVisibility() && !e.closest('[inert]') && Object.keys(e).some(k => k.startsWith('__reactProps'))), {}, field);
      step('box ready');
      await page.waitForSelector('[data-sidebar-fold="more"]', { visible: true });
      step('more memberships shown');
      await quiet();
      assert.equal(await page.$$eval(field, nodes => nodes.filter(e => e.checkVisibility()).length), 1);
    };
    const shot = async suffix => {
      if (!shots) return;
      await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
      await page.screenshot({ path: join(shots, 'find-box-' + view + suffix + '.png') });
    };
    const active = () => page.$eval(field, e => document.getElementById(e.getAttribute('aria-activedescendant'))?.dataset.find);
    const enterText = async value => {
      await page.focus(field);
      await page.keyboard.type(value);
      await page.waitForSelector('[data-find="search"]', { visible: true });
    };
    step('signed in');
    await list();
    step('list ready');
    await shot('');
    await page.focus(field);
    const before = requests.length;
    await enterText('rec');
    await pause(300);
    assert.deepEqual(asked(before), [], view + ' asks nobody while typing');
    assert.equal(await active(), 'name');
    assert.deepEqual(await page.$eval('[data-find="name"]', e => [e.firstChild.textContent, e.querySelector('small').textContent]), ['Recordings', 'LB Boardroom']);
    assert(await page.$eval('[role="combobox"][aria-expanded="true"]', e => {
      const box = document.getElementById(e.getAttribute('aria-controls'));
      return box.contains(document.getElementById(e.getAttribute('aria-activedescendant'))) &&
        box.getBoundingClientRect().bottom <= visualViewport.height + visualViewport.offsetTop &&
        document.documentElement.scrollWidth <= innerWidth;
    }));
    step('matches shown');
    await shot('-results');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.$eval('[data-find="name"]', e => e.getAttribute('aria-selected')), 'false');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.$eval(field, e => [e.value, e.getAttribute('aria-expanded'), e === document.activeElement]), ['', 'false', true]);
    step('escape clears');
    await enterText('SS Recordings');
    assert.equal(await page.$('[data-find="name"]'), null, 'locked room absent');
    await page.click('[data-sidebar-fold="more"]');
    assert.deepEqual(await page.$eval(field, e => [e.value, e.getAttribute('aria-expanded')]), ['SS Recordings', 'false']);
    await page.focus(field);
    await page.keyboard.press('Escape');
    step('locked room absent');
    await enterText('Social');
    if (phone) await page.tap('[data-find="name"]');
    else await page.keyboard.press('Enter');
    await page.waitForSelector('textarea[aria-label="Message Social"]', { visible: true });
    if (!phone) await page.waitForFunction(() => document.activeElement.closest('[data-news-conversation]') !== null);
    await list();
    step('room opened');
    if (!phone) {
      await enterText('FAQ');
      // The hand-over leaves no lasting tabindex behind: with one, a click on a message would focus
      // the whole column and the keyboard would scroll the page instead of the messages.
      assert.equal(await page.evaluate(() => { const c = document.querySelector('[data-news-conversation]'); return c.hasAttribute('tabindex') || !!c.querySelector('[role="log"][tabindex]'); }), false, 'no lasting tabindex on the conversation');
      await page.keyboard.press('Enter');
      await page.waitForSelector('input[aria-label="Search the FAQ"]', { visible: true });
      await page.waitForFunction(() => document.activeElement.closest('[data-news-conversation]') !== null);
      await list();
      step('page opened with keyboard focus');
    }
    const beforeNotes = requests.length;
    await enterText('market notes');
    await pause(300);
    assert.deepEqual(asked(beforeNotes, 'market notes'), [], view + ' keeps the typed words in the browser');
    assert.equal(await page.$eval('[data-find="search"]', e => e.textContent), 'Search messages for "market notes"');
    await page.click('[data-find="search"]');
    await page.waitForFunction(() => [...document.querySelectorAll('section[aria-label="Search chat"] input')].some(e => e.checkVisibility() && e.value === 'market notes'));
    await page.waitForSelector('section[aria-label="Search chat"] input', { visible: true });
    await pause(300);
    assert.deepEqual(searches, ['market notes']);
    await list();
    step('search ran');
    const expected = [];
    for (const question of ['When is the next webinar?', 'How do I change my settings?']) {
      await enterText(question);
      assert.equal(await active(), 'helper');
      assert.equal(await page.$eval('[data-find="helper"]', e => e.textContent), 'Ask Booker Bot: "' + question + '"');
      assert.deepEqual(sent, expected);
      const answer = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chat/helper');
      if (expected.length) await page.keyboard.press('Enter');
      else await page.click('[data-find="helper"]');
      assert.equal((await answer).status(), 200);
      await page.waitForSelector(panel, { visible: true });
      await page.waitForFunction(q => [...document.querySelectorAll('section[role="dialog"]')].some(e => e.innerText.includes(q)), {}, question);
      expected.push({ role: 'user', text: question });
      await pause(300);
      assert.deepEqual(sent, expected, 'one send per choice');
      step('asked: ' + question);
      if (phone && expected.length === 2) await page.tap('button[aria-label="Close Booker Bot"]');
      else await page.keyboard.press('Escape');
      await page.waitForSelector(panel, { hidden: true });
      if (phone) {
        assert.equal(await page.evaluate(sel => document.activeElement.matches(sel), field), false);
        step('Booker Bot closed without focusing the phone input');
      } else {
        await page.waitForFunction(sel => document.activeElement.matches(sel), {}, field);
        step('focus back in the box');
      }
    }
    assert.deepEqual(errors, []);
    await context.close();

    step('member done');
    const guest = await browser.createBrowserContext();
    await guest.setCookie({ name: 'lb-chat-session', value: session, url: base, httpOnly: true });
    const publicPage = await guest.newPage();
    publicPage.on('pageerror', e => errors.push(e.message));
    await publicPage.setViewport(phone ? { width: 390, height: 844, isMobile: true, hasTouch: true } : { width: 1440, height: 900 });
    await publicPage.goto(base + '/chat?room=public-webinar', { waitUntil: 'domcontentloaded' });
    if (phone) {
      const back = 'button[aria-label="Back to all chats"]';
      await publicPage.waitForSelector(back, { visible: true });
      await publicPage.click(back);
    }
    await publicPage.waitForFunction(sel => {
      const input = document.querySelector(sel);
      return input && !input.closest('[inert]') && Object.keys(input).some(k => k.startsWith('__reactProps'));
    }, {}, field);
    await publicPage.type(field, 'How do I change my settings?');
    await publicPage.waitForSelector('[data-find="search"][aria-selected="true"]', { visible: true });
    assert.equal(await publicPage.$('[data-find="helper"]'), null);
    step('guest has no Booker Bot row');
    assert.deepEqual(errors, []);
    await guest.close();
  }
} finally {
  await browser.close();
}
