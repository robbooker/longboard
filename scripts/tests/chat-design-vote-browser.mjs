// The public design vote, on a computer and a phone, against the shared synthetic fixture.
// The dev server runs with DESIGN_VOTE_TEST_FLAGS=open,rules-final (the manifest's designVote preset),
// so the vote is open here while content/designVote.ts still says closed.
//  - Signed out: /design-vote opens with no sign-in, the voter is an httpOnly cookie, two designs side
//    by side, Enlarge, a pick, a reload mid-screen (resumes), Skip, to the end of both screens.
//  - A forged or out-of-order pick is refused and changes nothing.
//  - The prize draw form: bad email and no tick refused, a good entry, one per email (same neutral
//    answer), the hidden trap field, the rules page.
//  - A phone: the two designs are stacked.
//  - Nothing a voter's browser is sent (pages, scripts, API answers) holds a style name or anyone's email.
//  - Results and the draw: signed out goes to sign-in, a member gets "not found", an admin sees style
//    names, the counts, members split from everyone else, and draws two winners once.
// DESIGN_VOTE_SHOTS=<dir> saves screenshots.
import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
import { signIn } from './browser-login.mjs';
const base = 'http://localhost:3497';
const shots = process.env.DESIGN_VOTE_SHOTS;
const computer = { width: 1280, height: 900 }, phone = { width: 390, height: 844, isMobile: true, hasTouch: true };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const errors = [];
const STYLE = /Placeholder style/i, EMAIL = /@example\.test/i;
const shot = async (page, name) => { if (shots) { await sleep(300); await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); } };

/** A visitor in their own browser profile. Everything the server sends them is kept, to search afterwards. */
async function visitor(viewport = computer) {
  const context = await browser.createBrowserContext(), page = await context.newPage();
  const received = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (response) => {
    const type = response.headers()['content-type'] ?? '';
    if (!response.url().startsWith(base) || !/html|javascript|json|text\/plain|x-component|css/.test(type)) return;
    received.push(response.text().then((text) => ({ url: response.url(), text }), () => null));
  });
  page.setDefaultTimeout(90000);
  await page.setViewport(viewport);
  const api = (path, method = 'GET', body) => page.evaluate(async ({ path, method, body }) => {
    const r = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, text, json };
  }, { path, method, body });
  const press = async (selector) => { const handle = await page.waitForSelector(selector, { visible: true }); await (viewport.hasTouch ? handle.tap() : handle.click()); };
  const progress = () => page.$eval('[data-progress]', (e) => e.textContent.trim());
  const waitProgress = (text) => page.waitForFunction((text) => document.querySelector('[data-progress]')?.textContent.trim() === text, {}, text);
  const pair = () => page.$$eval('[data-entry-id]', (cards) => cards.map((card) => card.dataset.entryId));
  const open = async () => { await page.goto(`${base}/design-vote`); await page.waitForSelector('[data-design-vote]'); };
  /** Picks the left design until the vote is done. */
  const finish = async () => {
    for (let i = 0; i < 20; i++) {
      if (await page.$('[data-design-vote="done"]')) return;
      const before = await progress();
      await press('[data-entry-id] [data-pick]');
      await page.waitForFunction((before) => document.querySelector('[data-design-vote="done"]') || document.querySelector('[data-progress]')?.textContent.trim() !== before, {}, before);
    }
    throw Error('the vote never finished');
  };
  const enter = async (email, { agree = true, website = '' } = {}) => {
    await page.waitForSelector('[data-draw-form]');
    await page.$eval('[data-draw-form] input[name="email"]', (input) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })); });
    if (email) await page.type('[data-draw-form] input[name="email"]', email);
    if (website) await page.$eval('[data-draw-form] input[name="website"]', (input, website) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, website); input.dispatchEvent(new Event('input', { bubbles: true })); }, website);
    if ((await page.$eval('[data-draw-form] input[name="agree"]', (input) => input.checked)) !== agree) await press('[data-draw-form] input[name="agree"]');
    await press('[data-draw-form] button[type="submit"]');
  };
  const everything = async () => (await Promise.all(received)).filter(Boolean);
  return { context, page, api, press, progress, waitProgress, pair, open, finish, enter, everything };
}

try {
  // 1. Signed out, on a computer: the page opens with no sign-in, and the voter is a cookie scripts cannot read.
  const ann = await visitor();
  const landed = await ann.page.goto(`${base}/design-vote`);
  assert.equal(landed.status(), 200);
  assert.equal(new URL(ann.page.url()).pathname, '/design-vote', 'no redirect to a sign-in page');
  await ann.page.waitForSelector('[data-design-vote="voting"]');
  assert.equal(await ann.progress(), 'Screen 1 of 2, pick 1 of 2');
  assert.equal(await ann.page.$eval('h1', (h) => h.textContent), 'Which design do you like better?');
  const [cookie] = (await ann.page.cookies(`${base}/api/design-vote/state`)).filter((c) => c.name === 'lb-design-voter');
  assert.ok(cookie, 'the voter cookie is set');
  assert.deepEqual([cookie.httpOnly, cookie.secure, cookie.sameSite, cookie.path], [true, true, 'Lax', '/api/design-vote']);
  assert.match(cookie.value, /^[0-9a-f-]{36}\.[\w-]{43}$/);
  assert.ok(!(await ann.page.evaluate(() => document.cookie)).includes('lb-design-voter'), 'page scripts cannot read it');

  // Two unlabelled designs side by side, each with its own button and Enlarge, and one Skip.
  const layout = await ann.page.$$eval('[data-entry-id]', (cards) => cards.map((card) => ({ top: Math.round(card.getBoundingClientRect().top), left: Math.round(card.getBoundingClientRect().left), text: card.innerText.trim().replace(/\s+/g, ' '), image: card.querySelector('img').getAttribute('src'), loaded: card.querySelector('img').naturalWidth > 0, id: card.dataset.entryId })));
  assert.equal(layout.length, 2);
  assert.equal(layout[0].top, layout[1].top, 'side by side on a computer');
  assert.ok(layout[0].left < layout[1].left);
  for (const card of layout) {
    assert.equal(card.text, 'I like this one Enlarge', 'no label on a design');
    assert.equal(card.image, `/design-vote/${card.id}.jpg`);
    assert.equal(card.loaded, true, 'the picture loaded');
  }
  assert.equal(await ann.page.$$eval('[data-skip]', (b) => b.length), 1);
  await shot(ann.page, '1-desktop-voting');

  // Enlarge opens the picture large; Escape closes it.
  await ann.press(`[data-entry-id="${layout[1].id}"] [data-enlarge]`);
  await ann.page.waitForSelector('[data-zoom] img', { visible: true });
  assert.equal(await ann.page.$eval('[data-zoom] img', (img) => img.getAttribute('src')), layout[1].image);
  await shot(ann.page, '2-desktop-enlarged');
  await ann.page.keyboard.press('Escape');
  await ann.page.waitForSelector('[data-zoom]', { hidden: true });

  // 2. A pick, then a reload in the middle of the screen: the vote resumes at the same pair.
  await ann.press(`[data-entry-id="${layout[0].id}"] [data-pick]`);
  await ann.waitProgress('Screen 1 of 2, pick 2 of 2');
  const second = await ann.pair();
  assert.ok(second.includes(layout[0].id), 'the design picked goes through to the next pair');
  assert.ok(!second.includes(layout[1].id), 'the design not picked is out');
  await ann.page.reload();
  await ann.page.waitForSelector('[data-design-vote="voting"]');
  assert.equal(await ann.progress(), 'Screen 1 of 2, pick 2 of 2', 'resumed after a reload');
  assert.deepEqual(await ann.pair(), second, 'the same pair, the same way round');

  // 3. A forged pick is refused and changes nothing: an old pair, a pair from the next screen, a made-up design.
  const state = (await ann.api('/api/design-vote/state')).json;
  const refused = await ann.api('/api/design-vote/pick', 'POST', { screen: 'screen-one', a: layout[0].id, b: layout[1].id, winner: layout[1].id });
  assert.deepEqual([refused.status, refused.json.error], [409, 'not_next'], 'the pair already answered');
  assert.equal((await ann.api('/api/design-vote/pick', 'POST', { screen: 'screen-two', a: 'p9c5wz', b: 'd2j7fs', winner: 'p9c5wz' })).status, 409, 'a pair from a screen not reached yet');
  assert.equal((await ann.api('/api/design-vote/pick', 'POST', { screen: 'screen-one', a: second[0], b: 'made-up', winner: 'made-up' })).status, 400, 'a made-up design');
  assert.equal((await ann.api('/api/design-vote/pick', 'POST', { screen: 'screen-one', a: second[0], b: second[1], winner: layout[1].id })).status, 400, 'a winner that is not in the pair');
  assert.deepEqual((await ann.api('/api/design-vote/state')).json, state, 'nothing changed');
  // The draw is not offered, and an entry is refused, before a whole screen is finished.
  assert.equal(state.draw.offered, false);
  assert.equal((await ann.api('/api/design-vote/entry', 'POST', { email: 'early@example.test', agree: true })).status, 403);

  // 4. To the end of the screen, then the next one: Skip, another reload, the last pick, the thank-you.
  await ann.press(`[data-entry-id="${second[0]}"] [data-pick]`);
  await ann.waitProgress('Screen 2 of 2, pick 1 of 2');
  assert.equal(await ann.page.$eval('[data-draw-open]', (b) => b.textContent.trim()), 'Enter the prize draw', 'offered once a whole screen is done');
  await ann.press('[data-skip]');
  await ann.waitProgress('Screen 2 of 2, pick 2 of 2');
  await ann.page.reload();
  await ann.page.waitForSelector('[data-design-vote="voting"]');
  assert.equal(await ann.progress(), 'Screen 2 of 2, pick 2 of 2', 'resumed on the second screen');
  const last = await ann.pair();
  await ann.press(`[data-entry-id="${last[1]}"] [data-pick]`);
  await ann.page.waitForSelector('[data-design-vote="done"]');
  assert.equal(await ann.page.$eval('h1', (h) => h.textContent), 'Thank you. Your votes are in.');
  assert.deepEqual(await ann.page.$$eval('[data-favourite]', (items) => items.map((item) => item.dataset.favourite)), [second[0], last[1]], 'their own favourites');
  assert.ok(!STYLE.test(await ann.page.evaluate(() => document.body.innerText)), 'no style names on the thank-you');
  await shot(ann.page, '3-desktop-thank-you');

  // 5. The prize draw form: a bad email, no tick, then a good entry. A reload still says they are in.
  assert.equal(await ann.page.$eval('[data-draw-form] h2', (h) => h.textContent), 'Want to be in the draw? Two voters will each win a library of trading books worth $150.');
  assert.equal(await ann.page.$eval('[data-draw-form] a', (a) => a.getAttribute('href')), '/design-vote/rules');
  const trap = await ann.page.$eval('[data-draw-form] input[name="website"]', (input) => ({ box: input.getBoundingClientRect().right, tab: input.tabIndex, hidden: input.closest('[aria-hidden="true"]') !== null }));
  assert.ok(trap.box < 0 && trap.tab === -1 && trap.hidden, 'the trap field is off screen and out of reach');
  await ann.enter('not-an-email');
  await ann.page.waitForFunction(() => document.querySelector('[data-draw-message]')?.textContent.includes('does not look right'));
  await ann.enter('ann@example.test', { agree: false });
  await ann.page.waitForFunction(() => document.querySelector('[data-draw-message]')?.textContent.includes('tick the box'));
  await ann.enter('ann@example.test');
  await ann.page.waitForSelector('[data-draw-entered]');
  assert.equal(await ann.page.$eval('[data-draw-entered]', (p) => p.textContent.trim()), 'You are in the draw.');
  assert.equal(await ann.page.$('[data-draw-form]'), null);
  assert.ok(!ann.page.url().includes('@'), 'the email is not in the address');
  await ann.page.reload();
  await ann.page.waitForSelector('[data-draw-entered]');
  assert.equal(await ann.page.$('[data-draw-form]'), null, 'still in the draw after a reload');
  await shot(ann.page, '4-desktop-in-the-draw');

  // 6. A second voter, on a phone: stacked designs, the whole vote, and an email that is already entered.
  const ben = await visitor(phone);
  await ben.open();
  const stacked = await ben.page.$$eval('[data-entry-id]', (cards) => cards.map((card) => ({ top: Math.round(card.getBoundingClientRect().top), left: Math.round(card.getBoundingClientRect().left), right: card.getBoundingClientRect().right })));
  assert.equal(stacked[0].left, stacked[1].left, 'stacked on a phone');
  assert.ok(stacked[1].top > stacked[0].top);
  assert.ok(stacked.every((card) => card.right <= 391) && (await ben.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)), 'nothing runs off the side');
  assert.equal(await ben.progress(), 'Screen 1 of 2, pick 1 of 2', 'a new voter starts at the start');
  await shot(ben.page, '5-phone-voting');
  await ben.finish();
  await shot(ben.page, '6-phone-thank-you');
  // Ann's address, in capitals: the same neutral answer, and no second entry.
  const duplicate = await ben.api('/api/design-vote/entry', 'POST', { email: 'ANN@example.test', agree: true });
  assert.deepEqual([duplicate.status, duplicate.json], [200, { ok: true, message: 'You are in the draw.' }]);
  assert.equal((await ben.api('/api/design-vote/state')).json.draw.entered, false, 'no entry was made for this voter');
  await ben.enter('ben@example.test');
  await ben.page.waitForSelector('[data-draw-entered]');

  // 7. A third voter finishes; a script fills in the hidden field: the same answer, nothing saved.
  const cat = await visitor();
  await cat.open();
  await cat.finish();
  const trapped = await cat.api('/api/design-vote/entry', 'POST', { email: 'cat@example.test', agree: true, website: 'https://spam.example' });
  assert.deepEqual([trapped.status, trapped.json], [200, { ok: true, message: 'You are in the draw.' }]);
  assert.equal((await cat.api('/api/design-vote/state')).json.draw.entered, false);
  // A fourth starts and stops after one screen, with an entry: in the count, but cannot win.
  const dee = await visitor();
  await dee.open();
  await dee.press('[data-entry-id] [data-pick]');
  await dee.waitProgress('Screen 1 of 2, pick 2 of 2');
  await dee.press('[data-entry-id] [data-pick]');
  await dee.waitProgress('Screen 2 of 2, pick 1 of 2');
  await dee.press('[data-draw-open]');
  await dee.enter('dee@example.test');
  await dee.page.waitForSelector('[data-draw-entered]');
  assert.equal(await dee.progress(), 'Screen 2 of 2, pick 1 of 2', 'entering does not move the vote');

  // 8. The rules page, signed out; and the old address sends people to the vote.
  await cat.page.goto(`${base}/design-vote/rules`);
  await cat.page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Giveaway rules');
  assert.equal(await cat.page.$('[data-rules-draft]'), null, 'final rules do not say Draft');
  assert.ok((await cat.page.evaluate(() => document.body.innerText)).includes('No purchase necessary'));
  await cat.page.goto(`${base}/chat/design-vote`);
  await cat.page.waitForSelector('[data-design-vote]');
  assert.equal(new URL(cat.page.url()).pathname, '/design-vote');

  // 9. Results and the draw are not for the public: sign-in for the page, and nothing from the route.
  await cat.page.goto(`${base}/chat/design-vote/results`);
  await cat.page.waitForFunction(() => location.pathname.startsWith('/chat/login') || location.pathname.startsWith('/login'));
  assert.equal(await cat.page.$('[data-design-vote-results]'), null);
  assert.equal((await cat.api('/api/chat/design-vote/draw', 'POST', {})).status, 401);

  // 10. Nothing sent to these four browsers holds a style name or an email address.
  let searched = 0;
  for (const person of [ann, ben, cat, dee])
    for (const { url, text } of await person.everything()) {
      searched++;
      assert.ok(!STYLE.test(text), `a style name was sent to a voter in ${url}`);
      assert.ok(!EMAIL.test(text), `an email address was sent to a voter in ${url}`);
    }
  assert.ok(searched > 20, `searched ${searched} answers`);

  // 11. Bob, a signed-in member who is not an admin: he can vote, and results and the draw are "not found".
  const bob = await visitor();
  await signIn(bob.page, base, 'bob@example.test');
  const hidden = await bob.page.goto(`${base}/chat/design-vote/results`);
  assert.equal(hidden.status(), 404, 'a member cannot open results');
  assert.equal(await bob.page.$('[data-design-vote-results]'), null);
  assert.ok(!STYLE.test(await bob.page.evaluate(() => document.body.innerText)));
  await bob.page.goto(`${base}/chat`);
  const bobDraw = await bob.api('/api/chat/design-vote/draw', 'POST', {});
  assert.equal(bobDraw.status, 404);
  assert.ok(!EMAIL.test(bobDraw.text));
  await bob.open();
  await bob.finish();
  const bobState = await bob.api('/api/design-vote/state');
  assert.ok(!STYLE.test(bobState.text) && bobState.json.done);

  // 12. Alice, an admin: the numbers, style names, members split from everyone else, no voter named.
  const alice = await visitor();
  alice.page.on('dialog', (dialog) => dialog.accept());
  await signIn(alice.page, base, 'alice@example.test');
  const shown = await alice.page.goto(`${base}/chat/design-vote/results`);
  assert.equal(shown.status(), 200);
  await alice.page.waitForSelector('[data-design-vote-results]');
  const figures = await alice.page.$$eval('[data-design-vote-results] ul li', (items) => Object.fromEntries(items.map((item) => [item.querySelector('span').textContent, Number(item.querySelector('strong').textContent)])));
  assert.deepEqual(figures, { voters: 5, 'finished every screen': 4, 'signed-in members who voted': 1, 'other voters': 4, 'prize draw entries': 3, 'entries that can win (finished every screen)': 2 });
  const table = (group) => alice.page.$eval(`[data-results-group="${group}"] table`, (t) => [...t.querySelectorAll('tbody tr')].map((row) => [...row.children].map((cell) => cell.textContent)));
  const all = await table('all'), members = await table('members'), others = await table('others');
  assert.deepEqual(all.map((row) => row[0]).sort(), ['Placeholder style A', 'Placeholder style B', 'Placeholder style C'], 'style names are shown here');
  const total = (rows, column) => rows.reduce((sum, row) => sum + Number(row[column]), 0);
  // Ann 4 picks (1 skip), Ben, Cat and Bob 4 each, Dee 2: 18 pairs shown, 17 of them with a winner.
  assert.deepEqual([total(all, 1), total(all, 2)], [17, 36]);
  assert.deepEqual([total(members, 1), total(members, 2)], [4, 8], "the member's picks");
  assert.deepEqual([total(others, 1), total(others, 2)], [13, 28]);
  for (const row of all) assert.equal(row[3], `${Math.round((Number(row[1]) / Number(row[2])) * 100)}%`, 'win rate is wins over times shown');
  const page = await alice.page.evaluate(() => document.body.innerText);
  assert.match(page, /Most common knockout winner: Placeholder style [ABC]/);
  assert.ok(!/Alice|Bob|Mallory/.test(await alice.page.$eval('[data-design-vote-results]', (e) => e.innerText)), 'no member names');
  assert.ok(!EMAIL.test(page), 'no email addresses before a draw');
  await shot(alice.page, '7-admin-results');

  // 13. The draw: two winners from the entries that finished every screen, recorded, and not re-run by a second ask.
  await alice.press('[data-draw-button]');
  await alice.page.waitForSelector('[data-draw-record="1"]');
  const winners = await alice.page.$$eval('[data-draw-record="1"] [data-draw-winner]', (spans) => spans.map((span) => span.textContent).sort());
  assert.deepEqual(winners, ['ann@example.test', 'ben@example.test'], 'only entries that finished every screen (not Dee, not the trapped one)');
  await alice.page.waitForFunction(() => document.querySelector('[data-draw-button]')?.textContent.trim() === 'Draw again');
  assert.equal(await alice.page.$eval('[data-draw-button]', (b) => b.disabled), true, 'drawing again needs a reason first');
  const again = await alice.api('/api/chat/design-vote/draw', 'POST', {});
  assert.deepEqual([again.status, again.json.error], [409, 'already_drawn']);
  assert.equal((await alice.api('/api/chat/design-vote/draw', 'POST', { redraw: true })).json.error, 'reason_needed');
  await alice.page.reload();
  await alice.page.waitForSelector('[data-draw-record="1"]');
  assert.deepEqual(await alice.page.$$eval('[data-draw-winner]', (spans) => spans.map((span) => span.textContent).sort()), winners, 'the draw stands after a reload');
  // Drawing again is its own action with a reason, and both stay on the record.
  await alice.page.type('[data-redraw-reason]', 'A winner did not answer');
  await alice.press('[data-draw-button]');
  await alice.page.waitForSelector('[data-draw-record="2"]');
  assert.ok((await alice.page.$eval('[data-draw-record="2"]', (e) => e.innerText)).includes('Reason for drawing again: A winner did not answer'));
  assert.equal(await alice.page.$$eval('[data-draw-record]', (records) => records.length), 2);
  await shot(alice.page, '8-admin-draw');
  // And still nothing about it reaches a voter or a member.
  assert.ok(!EMAIL.test((await ann.api('/api/design-vote/state')).text));
  assert.equal((await bob.api('/api/chat/design-vote/draw', 'POST', { redraw: true, reason: 'x y z' })).status, 404);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS chat-design-vote');
} finally {
  await browser.close();
}
