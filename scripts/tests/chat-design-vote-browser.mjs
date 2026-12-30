// The public design vote as it ships, on a computer and a phone, against the shared synthetic fixture.
// No test switches: the content files say the vote is open, the rules are final, finished voters see
// code names, and the offer card is on. Three screens of ten designs: nine picks a screen, 27 in all.
//  - Signed out: /design-vote opens with no sign-in, the voter is an httpOnly cookie, the opening
//    line, two designs side by side, Enlarge, a pick, a reload mid-screen (resumes), Skip.
//  - A forged or out-of-order pick is refused and changes nothing.
//  - Tall phone pictures (screen 3): whole, never cropped, no taller than the window allows, side by
//    side on a computer and stacked on a phone; Enlarge shows them full size.
//  - The finished page: favourites with code names, runners-up, "See all the designs" with marks,
//    Previous and Next when enlarged, "How everyone voted" (hidden until 20 voters have finished),
//    the one question and the prize draw form. The card with the video is at the top, its solid button on
//    screen without scrolling, on a computer and on a phone that finished far down the voting page.
//  - Code names reach a browser only once that voter has finished every screen.
//  - The prize draw form: bad email and no tick refused, a good entry, the same answer for an address
//    someone else entered, the hidden trap field, the rules page (final, no Draft).
//  - A ballot of nothing but skips: "Pick at least one design to see the results.", and nothing else.
//  - Results, the CSV file and the draw: signed out goes to sign-in, a member gets "not found", an
//    admin sees the numbers; the draw waits until voting has closed (the draw itself is covered by
//    lib/__tests__/designVoteRoutes.test.ts, with the clock past the closing time).
//  - Nothing a person is about to press moves: not while the pictures arrive, and not when the totals of
//    "How everyone voted" arrive on the finished page (processor slowed six times, every frame measured).
// DESIGN_VOTE_SHOTS=<dir> saves screenshots.
import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { signIn } from './browser-login.mjs';
const base = 'http://localhost:3497';
const shots = process.env.DESIGN_VOTE_SHOTS;
const computer = { width: 1280, height: 900 }, phone = { width: 390, height: 844, isMobile: true, hasTouch: true };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const errors = [];
const NAMES = ['Alder', 'Aspen', 'Cedar', 'Elm', 'Hazel', 'Juniper', 'Linden', 'Maple', 'Rowan', 'Willow'];
const NAME = new RegExp(`\\b(${NAMES.join('|')})\\b`), EMAIL = /@example\.test/i;
// Two of the ten code names are also the labels of two chat themes, "Juniper" and "Linden"
// (lib/chatTheme.ts, on purpose), so the rest of the app legitimately sends those two words to any
// signed-in member: the theme list is in the chat's own scripts. They say nothing about which
// picture is which. So the search of everything a browser was sent is in three parts:
//   1. anything from the vote itself (its pages, routes and scripts, see ownUrl): none of the ten
//      names, except in a route's answer to a voter who has finished;
//   2. anything from the rest of the app: none of the other eight names at all, and
//   3. nothing from anywhere holds both a code name (any of the ten) and an entry id or picture
//      name, which is what it would take to tell a voter which design is which.
const THEME_LABELS = ['Juniper', 'Linden', 'Rowan', 'Alder'];
const NAME_ELSEWHERE = new RegExp(`\\b(${NAMES.filter((n) => !THEME_LABELS.includes(n)).join('|')})\\b`);
const ENTRY_IDS = [...readFileSync(new URL('../../content/designVote.ts', import.meta.url), 'utf8').matchAll(/\{ id: "([0-9a-f]{10})", screen:/g)].map((m) => m[1]);
assert.equal(ENTRY_IDS.length, 30, 'the test knows every entry id');
const ENTRY = new RegExp(ENTRY_IDS.join('|'));
const ownUrl = (url) => /design-?vote/i.test(new URL(url).pathname);
const PER = 9, ALL = 27;
const INTRO = 'We are redesigning the Booker App. Help us pick the look. Two designs at a time, choose the one you like better. There are three screens with nine quick picks each, about five minutes in all.';
const shot = async (page, name, fullPage = true) => { if (shots) { await sleep(400); await page.screenshot({ path: `${shots}/${name}.png`, fullPage }); } };

/** A visitor in their own browser profile. Everything the server sends them is kept, to search afterwards. */
async function visitor(viewport = computer) {
  const context = await browser.createBrowserContext(), page = await context.newPage();
  const received = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (response) => {
    const type = response.headers()['content-type'] ?? '';
    if (!response.url().startsWith(base) || !/html|javascript|json|text\/plain|x-component|css/.test(type)) return;
    received.push(response.text().then((text) => ({ url: response.url(), type, text }), () => null));
  });
  page.setDefaultTimeout(90000);
  await page.setViewport(viewport);
  // The dev server's round badge sits at the bottom left, where a phone with a wide font (GitHub's) has the
  // draw form's box to tick, and would take the tap. The real site has no badge.
  await page.evaluateOnNewDocument(() => addEventListener('DOMContentLoaded', () => document.head.append(Object.assign(document.createElement('style'), { textContent: 'nextjs-portal { display: none !important; }' }))));
  const api = (path, method = 'GET', body) => page.evaluate(async ({ path, method, body }) => {
    const r = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, type: r.headers.get('content-type'), text, json };
  }, { path, method, body });
  // A press goes to where the control is, as soon as it is there. Two things on the page arrive after
  // it is first drawn: the pictures, whose places are kept for them (step 17 checks nothing moves),
  // and on the finished page the totals of "How everyone voted", which are as tall as they turn out
  // to be: what stands under them is drawn only once they are in (step 18 checks nothing moves).
  const press = async (selector) => {
    const handle = await page.waitForSelector(selector, { visible: true });
    await (viewport.hasTouch ? handle.tap() : handle.click());
  };
  const progress = () => page.$eval('[data-progress]', (e) => e.textContent.trim());
  const waitProgress = (text) => page.waitForFunction((text) => document.querySelector('[data-progress]')?.textContent.trim() === text, {}, text);
  const pair = () => page.$$eval('[data-entry-id]', (cards) => cards.map((card) => card.dataset.entryId));
  const open = async () => { await page.goto(`${base}/design-vote`); await page.waitForSelector('[data-design-vote]'); };
  /** Clicks the left design `count` times, on the page. */
  const pickLeft = async (count) => {
    for (let i = 0; i < count; i++) {
      const before = await progress();
      await press('[data-entry-id] [data-pick]');
      await page.waitForFunction((before) => document.querySelector('[data-design-vote="done"]') || document.querySelector('[data-progress]')?.textContent.trim() !== before, {}, before);
    }
  };
  /** Answers `count` pairs straight through the routes (as the page would), choosing the left design. */
  const pickByApi = async (count = 99) => {
    let state = (await api('/api/design-vote/state')).json;
    for (let i = 0; i < count && state.turn; i++) state = (await api('/api/design-vote/pick', 'POST', { screen: state.turn.screenId, a: state.turn.left.id, b: state.turn.right.id, winner: state.turn.left.id, decisionMs: 1500 + i * 40, width: viewport.width })).json.state;
    return state;
  };
  const enter = async (email, { agree = true, website = '' } = {}) => {
    await page.waitForSelector('[data-draw-form]');
    await page.$eval('[data-draw-form] input[name="email"]', (input) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })); });
    if (email) await page.type('[data-draw-form] input[name="email"]', email);
    if (website) await page.$eval('[data-draw-form] input[name="website"]', (input, website) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, website); input.dispatchEvent(new Event('input', { bubbles: true })); }, website);
    if ((await page.$eval('[data-draw-form] input[name="agree"]', (input) => input.checked)) !== agree) await press('[data-draw-form] input[name="agree"]');
    await press('[data-draw-form] button[type="submit"]');
  };
  /** The two pictures on screen: how big they are drawn, and whether any of either is cut off. */
  const pictures = () => page.$$eval('[data-entry-id]', (cards) => cards.map((card) => {
    const img = card.querySelector('img'), box = img.getBoundingClientRect(), frame = card.getBoundingClientRect();
    return { id: card.dataset.entryId, top: Math.round(frame.top), left: Math.round(frame.left), right: frame.right, width: box.width, height: box.height, natural: [img.naturalWidth, img.naturalHeight], fit: getComputedStyle(img).objectFit, src: img.getAttribute('src') };
  }));
  /** The video's picture: loaded, whole (a square photo in a square place, nothing cut off), no bigger than the photo itself, and a press on it lands on the one link. */
  // The picture may still be on its way when the page has just opened.
  const videoPicture = async () => {
   await page.waitForFunction(() => { const img = document.querySelector('[data-offer] img'); return img?.complete && img.naturalWidth > 0; }, { timeout: 30000 });
   return page.$eval('[data-offer] img', (img) => {
    const box = img.getBoundingClientRect(), place = img.parentElement.getBoundingClientRect(), top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return { loaded: img.complete && img.naturalWidth === 480 && img.naturalHeight === 480, whole: Math.abs(box.width - box.height) <= 1 && box.left >= place.left - 1 && box.top >= place.top - 1 && box.right <= place.right + 1 && box.bottom <= place.bottom + 1 && getComputedStyle(img).objectFit === 'contain', small: box.width <= 480, onScreen: box.top >= 0 && box.bottom <= window.innerHeight, opens: top.closest('a')?.hasAttribute('data-offer-link') ?? false };
   });
  };
  const WHOLE = { loaded: true, whole: true, small: true, onScreen: true, opens: true };
  /** The finished page's video button: how far down the page is scrolled, whether all of it is in the window, and whether it is filled in. */
  const videoButton = () => page.$eval('[data-offer-link]', (link) => {
    const box = link.getBoundingClientRect(), look = getComputedStyle(link), pageLook = getComputedStyle(link.closest('[data-offer]'));
    return { scrolled: Math.round(window.scrollY), onScreen: box.top >= 0 && box.bottom <= window.innerHeight && box.left >= 0 && box.right <= window.innerWidth && box.height >= 44, solid: look.backgroundColor === pageLook.borderTopColor && look.color !== look.backgroundColor };
  });
  // An answer whose body never arrives (the page moved on first) is left out after a short wait.
  const everything = async () => (await Promise.all(received.map((body) => Promise.race([body, sleep(5000).then(() => null)])))).filter(Boolean);
  return { context, page, api, press, progress, waitProgress, pair, open, pickLeft, pickByApi, enter, pictures, videoButton, videoPicture, WHOLE, everything, viewport };
}
/**
 * Runs in the finished page before any of its own script: on every frame, where each button, link
 * and field is on the page (not on the screen: scrolling is not a move), and whether the totals of
 * "How everyone voted" were in when it was first drawn. Step 18 reads it.
 */
function recordControls() {
  const seen = (window.__finished = { controls: [], frames: 0, waiting: 0, settledAt: null, everyone: null, stop: false });
  const known = new WeakMap();
  const name = (el) => el.tagName.toLowerCase() + [...el.attributes].filter((a) => a.name.startsWith('data-') || a.name === 'name' || a.name === 'type').map((a) => `[${a.name}${a.value ? `=${a.value}` : ''}]`).join('');
  const frame = () => {
    if (seen.stop) return;
    const done = document.querySelector('[data-design-vote="done"]');
    if (done) {
      seen.frames++;
      seen.everyone = done.querySelector('[data-everyone]')?.dataset.everyone ?? 'none';
      if (seen.everyone === 'loading') seen.waiting++;
      else if (seen.settledAt === null) seen.settledAt = performance.now();
      for (const el of done.querySelectorAll('button, a[href], input, textarea')) {
        if (!el.checkVisibility()) continue;
        const box = el.getBoundingClientRect();
        const place = [box.left + window.scrollX, box.top + window.scrollY, box.width, box.height].map((n) => Math.round(n * 2) / 2).join(',');
        let control = known.get(el);
        if (!control) { control = { name: name(el), above: !!el.closest('[data-finale-screen], [data-offer], [data-draw-form]'), places: [], during: [] }; known.set(el, control); seen.controls.push(control); }
        if (control.places[control.places.length - 1] !== place) { control.places.push(place); control.during.push(seen.everyone); }
      }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
/** A picture is whole when it is drawn in its own shape (within a pixel), not stretched or cropped. */
const whole = (picture) => Math.abs(picture.width / picture.height - picture.natural[0] / picture.natural[1]) < 0.01;

/**
 * A voter with no browser: straight to the routes, from an address of their own. Used to bring the
 * number of finished voters past 20, which is when "How everyone voted" appears.
 */
async function quietVoter(index, { email = null } = {}) {
  const headers = { 'x-forwarded-for': `203.0.113.${index + 1}`, 'content-type': 'application/json' };
  const first = await fetch(`${base}/api/design-vote/state`, { headers });
  headers.cookie = first.headers.get('set-cookie').split(';')[0];
  let state = await first.json();
  const camp = index % 3;
  for (let i = 0; state.turn; i++) {
    // Three camps with different tastes, and now and then a change of mind, so the totals are not flat.
    const key = (id) => id.slice(camp * 2) + id;
    const [liked, other] = key(state.turn.left.id) < key(state.turn.right.id) ? [state.turn.left.id, state.turn.right.id] : [state.turn.right.id, state.turn.left.id];
    const winner = (index * 7 + i * 3) % 5 === 0 ? other : liked;
    state = (await (await fetch(`${base}/api/design-vote/pick`, { method: 'POST', headers, body: JSON.stringify({ screen: state.turn.screenId, a: state.turn.left.id, b: state.turn.right.id, winner, decisionMs: 900 + ((index * 131 + i * 977) % 5200), width: [390, 820, 1440][index % 3] }) })).json()).state;
  }
  assert.equal(state.done, true);
  if (email) assert.equal((await fetch(`${base}/api/design-vote/entry`, { method: 'POST', headers, body: JSON.stringify({ email, agree: true }) })).status, 200);
}

try {
  // 1. Signed out, on a computer: the page opens with no sign-in, and the voter is a cookie scripts cannot read.
  const ann = await visitor();
  const landed = await ann.page.goto(`${base}/design-vote`);
  assert.equal(landed.status(), 200);
  assert.equal(new URL(ann.page.url()).pathname, '/design-vote', 'no redirect to a sign-in page');
  await ann.page.waitForSelector('[data-design-vote="voting"]');
  assert.equal(await ann.progress(), 'Screen 1 of 3, pick 1 of 9');
  assert.equal(await ann.page.$eval('[data-intro]', (p) => p.textContent.trim()), INTRO);
  assert.equal(await ann.page.$eval('h1', (h) => h.textContent), 'Which design do you like better?');
  assert.ok((await ann.page.evaluate(() => document.body.innerText)).includes('The main room, on a computer'));
  assert.ok(!/\bthe chat\b/i.test(await ann.page.evaluate(() => document.body.innerText)), 'it is the Booker App, never "the chat"');
  const [cookie] = (await ann.page.cookies(`${base}/api/design-vote/state`)).filter((c) => c.name === 'lb-design-voter');
  assert.ok(cookie, 'the voter cookie is set');
  assert.deepEqual([cookie.httpOnly, cookie.secure, cookie.sameSite, cookie.path], [true, true, 'Lax', '/api/design-vote']);
  assert.match(cookie.value, /^[0-9a-f-]{36}\.[\w-]{43}$/);
  assert.ok(!(await ann.page.evaluate(() => document.cookie)).includes('lb-design-voter'), 'page scripts cannot read it');

  // Two unlabelled designs side by side, each with its own button and Enlarge, and one Skip.
  await ann.page.waitForFunction(() => [...document.querySelectorAll('[data-entry-id] img')].every((img) => img.complete && img.naturalWidth > 0));
  const layout = await ann.pictures();
  const cardText = await ann.page.$$eval('[data-entry-id]', (cards) => cards.map((card) => card.innerText.trim().replace(/\s+/g, ' ')));
  assert.equal(layout.length, 2);
  assert.equal(layout[0].top, layout[1].top, 'side by side on a computer');
  assert.ok(layout[0].left < layout[1].left);
  for (const [i, card] of layout.entries()) {
    assert.equal(cardText[i], 'I like this one Enlarge', 'no label on a design');
    assert.equal(card.src, `/design-vote/${card.id}.jpg`);
    assert.match(card.id, /^[a-z0-9]{10}$/, 'an id says nothing about the design');
    assert.deepEqual(card.natural, [1600, 1000], 'the real picture loaded');
    assert.ok(whole(card), 'the picture is not cropped');
  }
  assert.equal(await ann.page.$$eval('[data-skip]', (b) => b.length), 1);
  assert.equal(await ann.page.$('[data-offer]'), null, 'no offer card while voting');
  await shot(ann.page, '01-desktop-voting');

  // Enlarge opens the picture large (no name, no Previous or Next while voting); Escape closes it.
  await ann.press(`[data-entry-id="${layout[1].id}"] [data-enlarge]`);
  await ann.page.waitForSelector('[data-zoom] img', { visible: true });
  assert.equal(await ann.page.$eval('[data-zoom] img', (img) => img.getAttribute('src')), layout[1].src);
  assert.equal(await ann.page.$eval('[data-zoom-label]', (e) => e.textContent.trim()), '');
  assert.equal(await ann.page.$('[data-zoom-next]'), null);
  await shot(ann.page, '02-desktop-enlarged', false);
  await ann.page.keyboard.press('Escape');
  await ann.page.waitForSelector('[data-zoom]', { hidden: true });

  // 2. A pick, then a reload in the middle of the screen: the vote resumes at the same pair.
  await ann.press(`[data-entry-id="${layout[0].id}"] [data-pick]`);
  await ann.waitProgress('Screen 1 of 3, pick 2 of 9');
  const second = await ann.pair();
  assert.ok(!second.includes(layout[1].id), 'the design not picked is out');
  await ann.page.reload();
  await ann.page.waitForSelector('[data-design-vote="voting"]');
  assert.equal(await ann.progress(), 'Screen 1 of 3, pick 2 of 9', 'resumed after a reload');
  assert.deepEqual(await ann.pair(), second, 'the same pair, the same way round');

  // 3. A forged pick is refused and changes nothing: an old pair, a made-up design, a winner from outside the pair.
  const state = (await ann.api('/api/design-vote/state')).json;
  const refused = await ann.api('/api/design-vote/pick', 'POST', { screen: 'room', a: layout[0].id, b: layout[1].id, winner: layout[1].id });
  assert.deepEqual([refused.status, refused.json.error], [409, 'not_next'], 'the pair already answered');
  assert.equal((await ann.api('/api/design-vote/pick', 'POST', { screen: 'six', a: second[0], b: second[1], winner: second[0] })).status, 400, 'this pair on a screen it does not belong to');
  assert.equal((await ann.api('/api/design-vote/pick', 'POST', { screen: 'room', a: second[0], b: 'made-up', winner: 'made-up' })).status, 400, 'a made-up design');
  assert.equal((await ann.api('/api/design-vote/pick', 'POST', { screen: 'room', a: second[0], b: second[1], winner: layout[1].id })).status, 400, 'a winner that is not in the pair');
  assert.deepEqual((await ann.api('/api/design-vote/state')).json, state, 'nothing changed');
  // Before a whole screen is finished: no draw form, no entry; before the end: no names, no totals, no question.
  assert.equal(state.draw.offered, false);
  assert.deepEqual([state.finale, state.offer], [null, null]);
  assert.equal((await ann.api('/api/design-vote/entry', 'POST', { email: 'early@example.test', agree: true })).status, 403);
  assert.deepEqual([(await ann.api('/api/design-vote/everyone')).status, (await ann.api('/api/design-vote/comment', 'POST', { text: 'Too early.' })).status], [403, 403]);

  // 4. To the end of the first screen, then the next: the draw is offered, Skip, another reload.
  await ann.pickLeft(PER - 1);
  await ann.waitProgress('Screen 2 of 3, pick 1 of 9');
  assert.ok((await ann.page.evaluate(() => document.body.innerText)).includes('Six rooms at once'));
  assert.equal(await ann.page.$eval('[data-draw-open]', (b) => b.textContent.trim()), 'Enter the prize draw', 'offered once a whole screen is done');
  await ann.press('[data-skip]');
  await ann.waitProgress('Screen 2 of 3, pick 2 of 9');
  await ann.page.reload();
  await ann.page.waitForSelector('[data-design-vote="voting"]');
  assert.equal(await ann.progress(), 'Screen 2 of 3, pick 2 of 9', 'resumed on the second screen');
  await ann.pickLeft(PER - 1);
  await ann.waitProgress('Screen 3 of 3, pick 1 of 9');

  // 5. The phone screen on a computer: two tall pictures side by side, whole, and no taller than the window allows.
  await ann.page.waitForFunction(() => [...document.querySelectorAll('[data-entry-id] img')].every((img) => img.complete && img.naturalWidth > 0));
  const tall = await ann.pictures();
  assert.ok((await ann.page.evaluate(() => document.body.innerText)).includes('The main room, on a phone'));
  assert.equal(tall[0].top, tall[1].top, 'side by side on a computer');
  for (const picture of tall) {
    assert.deepEqual(picture.natural, [585, 1266]);
    assert.ok(whole(picture), `a tall picture is drawn whole (${picture.width} by ${picture.height})`);
    assert.equal(picture.fit, 'contain');
    assert.ok(picture.height <= 900 * 0.7 && picture.height > 400, `a sensible height: ${picture.height}`);
  }
  await shot(ann.page, '03-desktop-phone-screen', false);
  // Enlarged, it is shown at its full size, and the window scrolls to see the rest.
  await ann.press('[data-entry-id] [data-enlarge]');
  await ann.page.waitForSelector('[data-zoom] img', { visible: true });
  await ann.page.waitForFunction(() => document.querySelector('[data-zoom] img').naturalWidth > 0);
  const large = await ann.page.$eval('[data-zoom] img', (img) => ({ width: img.getBoundingClientRect().width, height: img.getBoundingClientRect().height, scroll: img.closest('div').scrollHeight > img.closest('div').clientHeight }));
  assert.deepEqual([Math.round(large.width), Math.round(large.height), large.scroll], [585, 1266, true], 'full size, scrollable');
  await ann.press('[data-zoom-close]');
  await ann.page.waitForSelector('[data-zoom]', { hidden: true });

  // One pick short of the end, nothing Ann's browser has been sent holds a code name.
  await ann.pickLeft(PER - 1);
  await ann.waitProgress('Screen 3 of 3, pick 9 of 9');
  let searchedEarly = 0;
  for (const { url, text } of await ann.everything()) {
    searchedEarly++;
    assert.ok(!NAME.test(text), `a code name was sent before the vote was finished, in ${url}`);
  }
  assert.ok(searchedEarly > 20, `searched ${searchedEarly} answers`);
  const lastPair = await ann.pair();
  await ann.press(`[data-entry-id="${lastPair[1]}"] [data-pick]`);
  await ann.page.waitForSelector('[data-design-vote="done"]');

  // 6. The finished page: a favourite for each screen with its code name, and runners-up.
  assert.equal(await ann.page.$eval('h1', (h) => h.textContent), 'Thank you. Your votes are in.');
  const finale = await ann.page.$$eval('[data-finale-screen]', (items) => items.map((item) => ({ screen: item.dataset.finaleScreen, favourite: item.dataset.favourite, title: item.querySelector('h2').textContent, name: item.querySelector('[data-favourite-name]')?.textContent.trim() ?? null, runners: [...item.querySelectorAll('[data-runner-up]')].map((b) => b.innerText.trim()) })));
  assert.deepEqual(finale.map((item) => [item.screen, item.title]), [['room', 'The main room, on a computer'], ['six', 'Six rooms at once'], ['phone-room', 'The main room, on a phone']]);
  assert.equal(finale[2].favourite, lastPair[1], 'the design picked last is the favourite');
  for (const item of finale) {
    assert.match(item.name, new RegExp(`^Your favorite: (${NAMES.join('|')})$`));
    assert.equal(item.runners.length, 2, 'the final and the semi-final losers');
    for (const runner of item.runners) assert.ok(NAMES.includes(runner) && `Your favorite: ${runner}` !== item.name, runner);
  }
  await shot(ann.page, '04-desktop-finished');
  // A runner-up opens large with its name; with two of them there is Previous and Next.
  await ann.press('[data-finale-screen="room"] [data-runner-up]');
  await ann.page.waitForSelector('[data-zoom] img', { visible: true });
  assert.equal(await ann.page.$eval('[data-zoom-label]', (e) => e.textContent.trim()), `${finale[0].runners[0]} (your runner-up), 1 of 2`);
  await ann.press('[data-zoom-next]');
  await ann.page.waitForFunction((label) => document.querySelector('[data-zoom-label]').textContent.trim() === label, {}, `${finale[0].runners[1]} (your runner-up), 2 of 2`);
  await ann.page.keyboard.press('Escape');
  await ann.page.waitForSelector('[data-zoom]', { hidden: true });

  // "See all the designs": thirty, grouped by screen, named, with the voter's own marks.
  assert.equal(await ann.page.$('[data-gallery-design]'), null, 'closed to begin with');
  await ann.press('[data-gallery-toggle]');
  await ann.page.waitForSelector('[data-gallery-design]');
  const gallery = await ann.page.$$eval('[data-gallery-screen]', (groups) => groups.map((group) => ({ screen: group.dataset.galleryScreen, designs: [...group.querySelectorAll('[data-gallery-design]')].map((b) => ({ id: b.dataset.galleryDesign, mark: b.dataset.mark, text: b.innerText.trim().replace(/\s+/g, ' ') })) })));
  assert.deepEqual(gallery.map((group) => [group.screen, group.designs.length]), [['room', 10], ['six', 10], ['phone-room', 10]]);
  for (const [i, group] of gallery.entries()) {
    assert.deepEqual(group.designs.map((design) => design.text.split(' ')[0]).sort(), NAMES, 'each code name once a screen');
    assert.deepEqual(group.designs.filter((design) => design.mark === 'favourite').map((design) => design.id), [finale[i].favourite]);
    assert.equal(group.designs.filter((design) => design.mark === 'runner-up').length, 2);
    assert.ok(group.designs.find((design) => design.mark === 'favourite').text.endsWith('Your favorite'));
  }
  await shot(ann.page, '05-desktop-all-designs');
  // Enlarged from there, Next and Previous walk through all thirty (the arrow keys too).
  await ann.press(`[data-gallery-design="${gallery[0].designs[0].id}"]`);
  await ann.page.waitForSelector('[data-zoom] img', { visible: true });
  assert.match(await ann.page.$eval('[data-zoom-label]', (e) => e.textContent.trim()), /, 1 of 30$/);
  await ann.press('[data-zoom-previous]');
  await ann.page.waitForFunction(() => /, 30 of 30$/.test(document.querySelector('[data-zoom-label]').textContent.trim()));
  assert.ok((await ann.page.$eval('[data-zoom-label]', (e) => e.textContent)).includes('The main room, on a phone'));
  await ann.page.keyboard.press('ArrowRight');
  await ann.page.waitForFunction(() => /, 1 of 30$/.test(document.querySelector('[data-zoom-label]').textContent.trim()));
  await shot(ann.page, '06-desktop-gallery-enlarged', false);
  await ann.press('[data-zoom-close]');
  await ann.page.waitForSelector('[data-zoom]', { hidden: true });

  // "How everyone voted" waits for 20 finished voters.
  await ann.page.waitForSelector('[data-everyone="waiting"]');
  assert.equal(await ann.page.$eval('[data-everyone-waiting]', (p) => p.textContent.trim()), 'Results appear once more people have voted.');
  assert.equal(await ann.page.$('[data-everyone-design]'), null);

  // The one question: sent once, then thanked, also after a reload.
  assert.equal(await ann.page.$eval('[data-comment-form] h2', (h) => h.textContent), 'What made you choose the ones you did?');
  await ann.page.type('[data-comment-form] textarea', 'The calmer ones were easier on the eyes. <b>Not bold</b>');
  await ann.press('[data-comment-form] button[type="submit"]');
  await ann.page.waitForSelector('[data-comment-sent]');
  assert.equal(await ann.page.$('[data-comment-form]'), null);

  // 7. The prize draw form: a bad email, no tick, then a good entry. A reload still says they are in.
  assert.equal(await ann.page.$eval('[data-draw-form] h2', (h) => h.textContent), 'Want to be in the draw? Two voters will each win a library of trading books worth $150.');
  assert.equal(await ann.page.$eval('[data-draw-form] a', (a) => a.getAttribute('href')), '/design-vote/rules');
  assert.deepEqual(await ann.page.$$eval('[data-offer], [data-draw-form], [data-finale-screen], [data-everyone]', (found) => found.slice(0, 3).map((el) => Object.keys(el.dataset)[0])), ['offer', 'drawForm', 'favourite'], 'the draw form is right under the video, above the favorites');
  const trap = await ann.page.$eval('[data-draw-form] input[name="website"]', (input) => ({ box: input.getBoundingClientRect().right, tab: input.tabIndex, hidden: input.closest('[aria-hidden="true"]') !== null }));
  assert.ok(trap.box < 0 && trap.tab === -1 && trap.hidden, 'the trap field is off screen and out of reach');
  await ann.enter('not-an-email');
  await ann.page.waitForFunction(() => document.querySelector('[data-draw-message]')?.textContent.includes('does not look right'));
  await ann.enter('jos\u00e9@example.test');
  await ann.page.waitForFunction(() => document.querySelector('[data-draw-message]')?.textContent.includes('plain letters and numbers only'));
  await ann.enter('ann@example.test', { agree: false });
  await ann.page.waitForFunction(() => document.querySelector('[data-draw-message]')?.textContent.includes('tick the box'));
  await ann.enter('ann@example.test');
  await ann.page.waitForSelector('[data-draw-entered]');
  assert.equal(await ann.page.$eval('[data-draw-entered]', (p) => p.textContent.trim()), 'You are in the draw.');
  assert.equal(await ann.page.$('[data-draw-form]'), null);
  assert.ok(!ann.page.url().includes('@'), 'the email is not in the address');
  await ann.page.reload();
  await ann.page.waitForSelector('[data-draw-entered]');
  await ann.page.waitForSelector('[data-comment-sent]');
  assert.equal(await ann.page.$('[data-draw-form]'), null, 'still in the draw after a reload');
  assert.equal(await ann.page.$('[data-comment-form]'), null, 'the question is not asked twice');

  // The card with the video comes first, under the thank you. One solid button, on screen without scrolling, that
  // opens the video page in a new tab, so the draw form is not lost.
  const offer = await ann.page.$eval('[data-offer]', (card) => {
    const before = (selector) => Boolean(document.querySelector(selector).compareDocumentPosition(card) & Node.DOCUMENT_POSITION_PRECEDING);
    return { text: card.innerText.trim().replace(/\s+/g, ' '), links: [...card.querySelectorAll('a,button')].map((a) => [a.textContent.trim(), a.getAttribute('href'), a.target]), first: ['[data-finale-screen]', '[data-everyone]', '[data-gallery-toggle]', '[data-comment-sent]', '[data-draw-entered]'].every(before) };
  });
  assert.equal(offer.text, 'Want to use the Booker App? You can get access to the Booker App for $1. Watch the short video to see what is inside. Watch the video');
  assert.deepEqual(offer.links, [['Watch the video', '/webinar?utm_source=robbooker&utm_medium=design_vote&utm_campaign=second_paycheck_20261218&utm_content=design_vote', '_blank']]);
  assert.ok(offer.first, 'the card is above everything else');
  assert.deepEqual(await ann.videoButton(), { scrolled: 0, onScreen: true, solid: true }, 'the button is seen without scrolling');
  assert.deepEqual(await ann.videoPicture(), ann.WHOLE, 'Rob\'s whole picture is shown');
  // Pressing it is noted with a bare POST: no body, nothing in the address.
  await ann.page.$eval('[data-offer-link]', (a) => a.addEventListener('click', (event) => event.preventDefault()));
  const noted = ann.page.waitForRequest((request) => request.url() === `${base}/api/design-vote/offer-click`);
  await ann.press('[data-offer-link]');
  const request = await noted;
  assert.deepEqual([request.method(), request.postData() ?? ''], ['POST', '']);
  await ann.page.waitForResponse((response) => response.url() === `${base}/api/design-vote/offer-click` && response.status() === 200);
  await ann.press('[data-offer-link]');
  await shot(ann.page, '07-desktop-finished-entered');

  // 8. A second voter, on a phone: stacked designs, nothing off the side, tall pictures whole.
  const ben = await visitor(phone);
  await ben.open();
  await ben.page.waitForFunction(() => [...document.querySelectorAll('[data-entry-id] img')].every((img) => img.complete && img.naturalWidth > 0));
  const stacked = await ben.pictures();
  assert.equal(stacked[0].left, stacked[1].left, 'stacked on a phone');
  assert.ok(stacked[1].top > stacked[0].top);
  assert.ok(stacked.every((card) => card.right <= 391 && whole(card)) && (await ben.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)), 'nothing runs off the side');
  assert.equal(await ben.progress(), 'Screen 1 of 3, pick 1 of 9', 'a new voter starts at the start');
  await shot(ben.page, '08-phone-voting');
  await ben.pickLeft(2);
  await ben.pickByApi(PER * 2 - 2);
  await ben.page.reload();
  await ben.page.waitForSelector('[data-design-vote="voting"]');
  assert.equal(await ben.progress(), 'Screen 3 of 3, pick 1 of 9');
  await ben.page.waitForFunction(() => [...document.querySelectorAll('[data-entry-id] img')].every((img) => img.complete && img.naturalWidth > 0));
  const tallOnPhone = await ben.pictures();
  assert.ok(tallOnPhone[1].top > tallOnPhone[0].top, 'tall pictures are stacked on a phone');
  for (const picture of tallOnPhone) {
    assert.ok(whole(picture) && picture.width <= 390, 'whole, and within the screen');
    assert.ok(picture.height <= 844 * 0.7, `no taller than the screen allows: ${picture.height}`);
  }
  assert.ok(await ben.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await shot(ben.page, '09-phone-phone-screen');
  await ben.press('[data-entry-id] [data-enlarge]');
  await ben.page.waitForSelector('[data-zoom] img', { visible: true });
  await ben.page.waitForFunction(() => document.querySelector('[data-zoom] img').naturalWidth > 0);
  const largeOnPhone = await ben.page.$eval('[data-zoom] img', (img) => ({ width: img.getBoundingClientRect().width, ratio: img.getBoundingClientRect().width / img.getBoundingClientRect().height }));
  assert.ok(largeOnPhone.width <= 390 && largeOnPhone.width > 340 && Math.abs(largeOnPhone.ratio - 585 / 1266) < 0.01, 'as large as the phone allows, whole');
  await shot(ben.page, '10-phone-enlarged', false);
  await ben.press('[data-zoom-close]');
  await ben.pickLeft(PER - 1);
  // The last pick is made far down the page; the finished page still opens at its top, button in view.
  await ben.page.evaluate(() => window.scrollTo(0, 300));
  assert.ok((await ben.page.evaluate(() => window.scrollY)) > 100, 'scrolled down before the last pick');
  await ben.pickLeft(1);
  await ben.page.waitForSelector('[data-design-vote="done"]');
  assert.deepEqual(await ben.videoButton(), { scrolled: 0, onScreen: true, solid: true }, 'the button is the first thing a phone shows');
  assert.deepEqual(await ben.videoPicture(), ben.WHOLE, 'Rob\'s whole picture is shown');
  await shot(ben.page, '10b-phone-just-finished', false);
  await shot(ben.page, '10c-phone-just-finished-whole');
  assert.equal(await ben.page.$$eval('[data-favourite-name]', (names) => names.length), 3);
  assert.ok(await ben.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'the finished page fits a phone');
  // Ann's address, in capitals: the same answer and the same page as for any new address.
  await ben.enter('ANN@example.test');
  await ben.page.waitForSelector('[data-draw-entered]');
  assert.equal(await ben.page.$eval('[data-draw-entered]', (p) => p.textContent.trim()), 'You are in the draw.');
  assert.equal((await ben.api('/api/design-vote/state')).json.draw.entered, true);

  // 9. A third voter finishes; a script fills in the hidden field: the same answer, nothing saved.
  const cat = await visitor();
  await cat.open();
  assert.equal((await cat.pickByApi()).done, true);
  const trapped = await cat.api('/api/design-vote/entry', 'POST', { email: 'cat@example.test', agree: true, website: 'https://spam.example' });
  assert.deepEqual([trapped.status, trapped.json], [200, { ok: true, message: 'You are in the draw.' }]);
  assert.equal((await cat.api('/api/design-vote/state')).json.draw.entered, false);
  const trappedComment = await cat.api('/api/design-vote/comment', 'POST', { text: 'Buy my thing', website: 'https://spam.example' });
  assert.deepEqual([trappedComment.status, (await cat.api('/api/design-vote/state')).json.commented], [200, false]);
  // A fourth starts and stops after one screen, with an entry: in the count, but cannot win, and never sees a name.
  const dee = await visitor();
  await dee.open();
  await dee.pickByApi(PER);
  await dee.page.reload();
  await dee.page.waitForSelector('[data-design-vote="voting"]');
  await dee.press('[data-draw-open]');
  await dee.enter('dee@example.test');
  await dee.page.waitForSelector('[data-draw-entered]');
  assert.equal(await dee.progress(), 'Screen 2 of 3, pick 1 of 9', 'entering does not move the vote');
  assert.deepEqual([(await dee.api('/api/design-vote/everyone')).status, (await dee.api('/api/design-vote/comment', 'POST', { text: 'Which is which?' })).status], [403, 403]);
  assert.equal((await dee.api('/api/design-vote/offer-click', 'POST')).status, 200);

  // A fifth skips every pair: finished, but with nothing chosen there is nothing to show them.
  const eve = await visitor();
  await eve.open();
  for (let state = (await eve.api('/api/design-vote/state')).json; state.turn;) state = (await eve.api('/api/design-vote/pick', 'POST', { screen: state.turn.screenId, a: state.turn.left.id, b: state.turn.right.id, winner: null, width: 1280 })).json.state;
  await eve.page.reload();
  await eve.page.waitForSelector('[data-design-vote="skipped"]');
  assert.equal(await eve.page.$eval('[data-skipped-all]', (p) => p.textContent.trim()), 'Pick at least one design to see the results.');
  assert.deepEqual(await eve.page.$$eval('[data-finale-screen],[data-everyone],[data-draw-form],[data-comment-form],[data-offer],[data-gallery-toggle]', (found) => found.length), 0);
  assert.equal((await eve.api('/api/design-vote/everyone')).status, 403);
  assert.ok(!NAME.test((await eve.api('/api/design-vote/state')).text));
  await shot(eve.page, '11b-skipped-everything');

  // 10. The rules page, signed out: final, with the approved title; and the old address sends people to the vote.
  await cat.page.goto(`${base}/design-vote/rules`);
  await cat.page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Design Vote Giveaway: Official Rules');
  assert.equal(await cat.page.$('[data-rules-draft]'), null, 'final rules do not say Draft');
  const rules = await cat.page.evaluate(() => document.body.innerText);
  for (const part of ['No purchase necessary', 'Anyone 18 or older', 'until 11:59 PM Central Time on Friday, January 8, 2027', 'approximate retail value of $150', 'Rob Booker.']) assert.ok(rules.includes(part), part);
  assert.ok(!/draft/i.test(rules));
  await shot(cat.page, '11-rules');
  await cat.page.goto(`${base}/chat/design-vote`);
  await cat.page.waitForSelector('[data-design-vote]');
  assert.equal(new URL(cat.page.url()).pathname, '/design-vote');

  // 11. Results, the file and the draw are not for the public: sign-in for the page, and nothing from the routes.
  await cat.page.goto(`${base}/chat/design-vote/results`);
  await cat.page.waitForFunction(() => location.pathname.startsWith('/chat/login') || location.pathname.startsWith('/login'));
  assert.equal(await cat.page.$('[data-design-vote-results]'), null);
  assert.equal((await cat.api('/api/chat/design-vote/draw', 'POST', {})).status, 401);
  assert.equal((await cat.api('/api/chat/design-vote/export')).status, 401);

  // 12. Twenty more voters finish (straight through the routes), one of them entering the draw.
  for (let i = 0; i < 20; i++) await quietVoter(i, { email: i === 0 ? 'zoe@example.test' : null });
  // The totals are a 60-second copy, so the page shows them once the copy made a minute ago is replaced.
  await sleep(61000);
  await ann.page.reload();
  await ann.page.waitForSelector('[data-everyone="ready"]');
  assert.equal(await ann.page.$eval('[data-everyone-voters]', (e) => e.textContent), '24', 'the ballot of skips is not counted');
  // Every small picture in the bars, and both pictures of the closest call, are there (not left blank until scrolled to).
  await ann.page.waitForFunction(() => [...document.querySelectorAll('[data-everyone] img')].every((img) => img.complete && img.naturalWidth > 0));
  const small = await ann.page.$$eval('[data-everyone] img', (images) => images.map((img) => ({ lazy: img.loading === 'lazy', width: img.getBoundingClientRect().width, height: img.getBoundingClientRect().height })));
  assert.ok(small.length >= 30 && small.every((img) => !img.lazy && img.width >= 60 && img.height >= 40), 'none is lazy or collapsed');
  assert.ok(NAMES.includes(await ann.page.$eval('[data-everyone-popular]', (e) => e.textContent)));
  const everyone = await ann.page.$$eval('[data-everyone-screen]', (screens) => screens.map((screen) => ({ id: screen.dataset.everyoneScreen, agreed: screen.querySelector('[data-everyone-agreed]')?.textContent.trim() ?? null, designs: [...screen.querySelectorAll('[data-everyone-design]')].map((row) => ({ id: row.dataset.everyoneDesign, text: row.innerText.trim().replace(/\s+/g, ' '), bar: row.querySelector('[role="img"] span').getBoundingClientRect().width })) })));
  assert.deepEqual(everyone.map((screen) => [screen.id, screen.designs.length]), [['room', 10], ['six', 10], ['phone-room', 10]]);
  for (const [i, screen] of everyone.entries()) {
    assert.match(screen.agreed, /^You agreed with \d+% of voters on this screen\.$/);
    const shares = screen.designs.map((design) => Number(design.text.match(/(\d+)% of favorites/)[1]));
    assert.deepEqual(shares, [...shares].sort((x, y) => y - x), 'most favourites first');
    assert.ok(Math.abs(shares.reduce((sum, share) => sum + share, 0) - 100) <= 5, `shares add up to about 100: ${shares}`);
    assert.ok(screen.designs[0].bar >= screen.designs[9].bar, 'a longer bar for a larger share');
    assert.deepEqual(screen.designs.map((design) => design.text.split(' ')[0]).sort(), NAMES);
    assert.equal(screen.designs.filter((design) => design.text.includes('Your favorite')).map((design) => design.id).join(), finale[i].favourite, "the voter's own favourite is marked");
    const mine = screen.designs.find((design) => design.id === finale[i].favourite);
    assert.equal(screen.agreed, `You agreed with ${mine.text.match(/(\d+)% of favorites/)[1]}% of voters on this screen.`);
  }
  if (await ann.page.$('[data-everyone-closest]')) assert.match(await ann.page.$eval('[data-everyone-closest] p', (p) => p.textContent.trim()), /^Voters were split \d+ to \d+ on these two \(/);
  await shot(ann.page, '12-desktop-how-everyone-voted');
  await ben.page.reload();
  await ben.page.waitForSelector('[data-everyone="ready"]');
  assert.ok(await ben.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'the totals fit a phone');
  await shot(ben.page, '13-phone-finished');
  // The totals say nothing about any one voter, and Dee (not finished) still cannot have them.
  const totals = await ann.api('/api/design-vote/everyone');
  assert.ok(!EMAIL.test(totals.text) && !totals.text.includes(cookie.value.split('.')[0]) && !/voter_id|member|"at"/.test(totals.text));
  assert.equal((await dee.api('/api/design-vote/everyone')).status, 403);

  // 13. What each browser was sent. Nobody was sent an email address. From the vote itself a code
  // name appears only in an answer from its routes to a voter who has finished: never in its pages,
  // scripts or stylesheets, never in an answer to a voter still voting, and never at all for Dee,
  // who did not finish. From the rest of the app, none of the eight names that are not theme labels
  // appears anywhere, and the two that are never appear beside an entry id (see the top of the file).
  let searched = 0, own = 0, elsewhere = 0, themeLabels = 0;
  for (const [who, person] of Object.entries({ ann, ben, cat, dee, eve }))
    for (const { url, type, text } of await person.everything()) {
      searched++;
      assert.ok(!EMAIL.test(text), `an email address was sent to ${who} in ${url}`);
      const path = new URL(url).pathname;
      if (!ownUrl(url)) {
        elsewhere++;
        assert.ok(!NAME_ELSEWHERE.test(text), `a code name was sent outside the vote's routes, in ${url}`);
        assert.ok(!(NAME.test(text) && ENTRY.test(text)), `a code name and an entry id were sent together outside the vote's routes, in ${url}`);
        if (NAME.test(text)) themeLabels++;
        continue;
      }
      own++;
      if (!NAME.test(text)) continue;
      assert.ok(who !== 'dee' && who !== 'eve', `a code name was sent to a voter who has not finished (or chose nothing), in ${url}`);
      assert.ok(/json/.test(type) && path.startsWith('/api/design-vote/'), `a code name was sent by the vote outside its routes, in ${url}`);
      const body = JSON.parse(text);
      assert.ok(path === '/api/design-vote/everyone' ? body.ready === true : (body.state ?? body).done === true, `a code name was sent before the voter finished, in ${url}`);
    }
  assert.ok(own > 30 && elsewhere > 20, `searched ${own} answers from the vote and ${elsewhere} from the rest of the app`);
  console.log(`searched ${searched} answers: ${own} from the vote, ${elsewhere} from the rest of the app (${themeLabels} with a chat theme label)`);
  assert.ok(searched > 60, `searched ${searched} answers`);

  // 14. Bob, a signed-in member who is not an admin: he can vote, and results, the file and the draw are "not found".
  const bob = await visitor();
  await signIn(bob.page, base, 'bob@example.test');
  const hidden = await bob.page.goto(`${base}/chat/design-vote/results`);
  assert.equal(hidden.status(), 404, 'a member cannot open results');
  assert.equal(await bob.page.$('[data-design-vote-results]'), null);
  assert.ok(!NAME.test(await bob.page.evaluate(() => document.body.innerText)));
  await bob.page.goto(`${base}/chat`);
  const bobDraw = await bob.api('/api/chat/design-vote/draw', 'POST', {});
  assert.equal(bobDraw.status, 404);
  assert.ok(!EMAIL.test(bobDraw.text));
  const bobFile = await bob.api('/api/chat/design-vote/export');
  assert.deepEqual([bobFile.status, NAME.test(bobFile.text)], [404, false]);
  await bob.open();
  const bobMidway = await bob.pickByApi(ALL - 1);
  assert.ok(!NAME.test(JSON.stringify(bobMidway)) && !bobMidway.done);
  assert.equal((await bob.pickByApi()).done, true);

  // 15. Alice, an admin: the numbers, code names, members split from everyone else, no voter named.
  const alice = await visitor();
  alice.page.on('dialog', (dialog) => dialog.accept());
  await signIn(alice.page, base, 'alice@example.test');
  const shown = await alice.page.goto(`${base}/chat/design-vote/results`);
  assert.equal(shown.status(), 200);
  await alice.page.waitForSelector('[data-design-vote-results]');
  const figures = await alice.page.$$eval('[data-figure]', (items) => Object.fromEntries(items.map((item) => [item.dataset.figure, item.querySelector('strong').textContent])));
  // Ann, Ben, Cat, Bob and the twenty finished, and so did Eve (all skips); Dee did one screen.
  // Entries: Ann, Ben (Ann's address), Dee, Zoe.
  const expected = { voters: '26', 'finished every screen': '25', 'signed-in members who voted': '1', 'other voters': '25', 'prize draw entries': '4', 'different email addresses entered': '3', 'addresses that can win (finished every screen)': '2', 'written answers': '1', 'pressed Watch the video': '1' };
  for (const [label, value] of Object.entries(expected)) assert.equal(figures[label], value, label);
  assert.match(figures['median time from first pick to last'], /^\d/);
  assert.match(figures['average time spent choosing'], /^\d/);
  const table = (group) => alice.page.$eval(`[data-results-group="${group}"] table`, (t) => [...t.querySelectorAll('tbody tr')].map((row) => [...row.children].map((cell) => cell.textContent)));
  const all = await table('all'), members = await table('members'), others = await table('others');
  assert.deepEqual(all.map((row) => row[0]).sort(), NAMES, 'code names are shown here');
  const total = (rows, column) => rows.reduce((sum, row) => sum + Number(row[column]), 0);
  // 25 voters of 27 picks and Dee's 9: 684 pairs shown, 28 of them skipped (one of Ann's, all of Eve's).
  assert.deepEqual([total(all, 1), total(all, 2)], [656, 1368]);
  assert.deepEqual([total(members, 1), total(members, 2)], [27, 54], "the member's picks");
  assert.deepEqual([total(others, 1), total(others, 2)], [629, 1314]);
  for (const row of all) assert.equal(row[3], `${Math.round((Number(row[1]) / Number(row[2])) * 100)}%`, 'win rate is wins over times shown');
  const rowsOf = (selector) => alice.page.$eval(selector, (t) => [...t.querySelectorAll('tbody tr')].map((row) => [...row.children].map((cell) => cell.textContent.trim())));
  assert.deepEqual((await rowsOf('[data-results-dropoff]')).map((row) => [row[0], row[1]]), [['Started', '26'], ['Finished screen 1', '26'], ['Finished screen 2', '25'], ['Finished screen 3', '25'], ['Entered the draw', '4']]);
  const times = await rowsOf('[data-results-times]');
  assert.deepEqual(times.map((row) => row[0]), ['The main room, on a computer', 'Six rooms at once', 'The main room, on a phone']);
  for (const row of times) assert.ok(Number(row[1]) >= 200 && /\d s$/.test(row[2]) && /\d s$/.test(row[3]), `timed picks, a median and a 90th percentile: ${row}`);
  const matrix = await rowsOf('[data-results-matrix]');
  assert.deepEqual(matrix.map((row) => row[0]), NAMES);
  assert.ok(matrix.every((row, i) => row.length === 11 && row[i + 1] === ''), 'ten by ten, blank on the diagonal');
  assert.match(await alice.page.$eval('[data-results-sides]', (p) => p.textContent), /The design on the left was picked \d+ times and the one on the right \d+ times \(\d+% left\)/);
  const devices = await alice.page.$$eval('[data-results-device]', (items) => Object.fromEntries(items.map((item) => [item.dataset.resultsDevice, item.querySelector('h3').textContent.trim()])));
  // Ben voted on a phone; a third of the twenty on each width; Ann, Cat, Dee, Eve and Bob on a computer.
  assert.match(devices.phone, /^Phone: 8 voters, /);
  assert.match(devices.tablet, /^Tablet: 7 voters, /);
  assert.match(devices.desktop, /^Desktop: 11 voters, /);
  assert.match(await alice.page.$eval('[data-results-consistency]', (p) => p.textContent), /^Of 2[34] voters with a favourite on every screen, \d+ \(\d+%\) chose the same style every time/);
  assert.match(await alice.page.$eval('[data-results-agreement]', (p) => p.textContent), /^Favourites in common: \d+%/);
  // The written answer is shown as the characters it is (no markup run), with nothing beside it.
  assert.deepEqual(await alice.page.$$eval('[data-results-comments] li', (items) => items.map((item) => [item.textContent, item.children.length])), [['The calmer ones were easier on the eyes. <b>Not bold</b>', 0]]);
  const page = await alice.page.evaluate(() => document.body.innerText);
  assert.match(page, new RegExp(`Most common knockout winner: (${NAMES.join('|')})`));
  assert.ok(page.includes('Voting is open. The giveaway rules are final.'));
  assert.ok(!/Alice|Bob|Mallory/.test(await alice.page.$eval('[data-design-vote-results]', (e) => e.innerText)), 'no member names');
  assert.ok(!EMAIL.test(page), 'no email addresses before a draw');
  assert.ok(!page.includes(cookie.value.split('.')[0]), 'no voter ids');
  await shot(alice.page, '14-admin-results');
  // The file: the same totals, and nobody in it.
  assert.equal(await alice.page.$eval('[data-results-export]', (a) => a.getAttribute('href')), '/api/chat/design-vote/export');
  const file = await alice.api('/api/chat/design-vote/export');
  assert.deepEqual([file.status, file.type], [200, 'text/csv; charset=utf-8']);
  for (const line of ['Everyone,26,25,684,28', 'Signed-in members,1,1,27,0', 'Started,26', 'Entered the draw,4']) assert.ok(file.text.split('\n').includes(line), line);
  assert.ok(!EMAIL.test(file.text) && !file.text.includes('@') && !file.text.includes(cookie.value.split('.')[0]) && !file.text.includes('calmer'), 'no emails, voter ids or written answers in the file');

  // 16. The draw waits for voting to close: the button is there but cannot be pressed, and the route refuses.
  assert.equal(await alice.page.$eval('[data-draw-waits]', (p) => p.textContent.trim()), 'The draw opens after voting closes on January 8.');
  assert.deepEqual(await alice.page.$eval('[data-draw-button]', (b) => [b.textContent.trim(), b.disabled]), ['Draw two winners', true]);
  const early = await alice.api('/api/chat/design-vote/draw', 'POST', {});
  assert.deepEqual([early.status, early.json.error], [409, 'not_closed']);
  assert.equal((await alice.api('/api/chat/design-vote/draw', 'POST', { redraw: true, reason: 'Too keen' })).status, 409);
  await alice.page.reload();
  await alice.page.waitForSelector('[data-design-vote-results]');
  assert.equal(await alice.page.$('[data-draw-record]'), null, 'no draw was recorded');
  assert.ok(!EMAIL.test(await alice.page.evaluate(() => document.body.innerText)), 'and no email address is shown');
  await shot(alice.page, '15-admin-draw-waits');
  assert.equal((await bob.api('/api/chat/design-vote/draw', 'POST', { redraw: true, reason: 'x y z' })).status, 404);

  // 17. Nothing moves while the pictures arrive. A picture's place is kept for it before it loads, so a
  // button is where it will stay from the moment it can be pressed: a tap aimed at it cannot land
  // on something else because a picture came in late. Checked with the pictures held back, on a
  // computer and on a phone, on a wide screen and on the tall one, and on the finished page.
  for (const [name, viewport] of [['computer', computer], ['phone', phone]]) {
    const slow = await visitor(viewport);
    const held = [];
    await slow.page.setRequestInterception(true);
    slow.page.on('request', (request) => (/\/(design-vote\/[a-z0-9]+|webinar\/rob-booker)\.jpg$/.test(new URL(request.url()).pathname) ? held.push(request) : void request.continue()));
    const release = async () => { for (const request of held.splice(0)) await request.continue(); await slow.page.waitForFunction(() => [...document.images].every((img) => img.complete && img.naturalWidth > 0)); };
    const places = (selector) => slow.page.$$eval(selector, (found) => found.map((e) => { const box = e.getBoundingClientRect(); return [Math.round(box.left + window.scrollX), Math.round(box.top + window.scrollY), Math.round(box.width), Math.round(box.height)]; }));
    const CONTROLS = '[data-pick], [data-enlarge], [data-skip], [data-draw-open], [data-draw-form] input, [data-draw-form] button, [data-entry-id] img';
    const steady = async (selector, needs, what) => {
      for (const need of needs) await slow.page.waitForSelector(need);
      assert.ok(await slow.page.$$eval('img', (imgs) => imgs.length > 0 && imgs.every((img) => !img.complete || img.naturalWidth === 0)), `${what}: the pictures are still held back`);
      const before = await places(selector);
      assert.ok(before.every(([, , width, height]) => width > 0 && height > 0), `${what}: everything has its size before the pictures arrive`);
      await release();
      assert.deepEqual(await places(selector), before, `${what}, ${name}: nothing moved when the pictures arrived`);
    };
    await slow.open();
    await slow.page.waitForSelector('[data-design-vote="voting"]');
    await steady(CONTROLS, ['[data-pick]', '[data-skip]'], 'the first pair');
    // The next pair, after a pick on the page: its pictures are held back too.
    await slow.press('[data-entry-id] [data-pick]');
    await slow.waitProgress('Screen 1 of 3, pick 2 of 9');
    await steady(CONTROLS, ['[data-pick]', '[data-skip]'], 'the next pair');
    // The tall screen, with the draw form open under it.
    await slow.pickByApi(PER * 2 - 1);
    await slow.page.reload();
    await slow.waitProgress('Screen 3 of 3, pick 1 of 9');
    await slow.press('[data-draw-open]');
    await steady(CONTROLS, ['[data-pick]', '[data-draw-form] button'], 'the tall pair and the draw form');
    // The finished page: the draw form and the favourites above the question.
    await slow.pickByApi();
    await slow.page.reload();
    await slow.page.waitForSelector('[data-design-vote="done"] [data-everyone]:not([data-everyone="loading"])');
    await steady('[data-finale-screen] img, [data-draw-form] input, [data-draw-form] button, [data-design-vote="done"] textarea', ['[data-finale-screen] img', '[data-comment-form] textarea', '[data-draw-form] button'], 'the finished page');
    await slow.context.close();
  }

  // 18. Nothing moves when "How everyone voted" arrives either. Its totals come in after the finished
  // page is drawn, and by now they are three screens of ten bars, thousands of pixels tall: drawn
  // under a short "Counting the votes..." first, the question and the draw form (and the offer card,
  // which was last until Dec 29) would be pushed down by all of that the moment the totals came (3,575 px on a computer and
  // 3,804 px on a phone, measured before this was fixed). So the page draws what stands under the
  // totals only once they are in, and every button and field is first drawn where it stays.
  // Checked with the processor slowed six times and the totals held back until the finished page
  // has been on screen for a while, on a computer and on a phone: every button, link and field is
  // measured on every frame until 1.5 s after the totals arrive, and none is seen in a second place.
  for (const [name, viewport] of [['computer', computer], ['phone', phone]]) {
    const late = await visitor(viewport);
    await late.open();
    assert.equal((await late.pickByApi()).done, true);
    const slowed = await late.page.createCDPSession();
    await slowed.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    await late.page.evaluateOnNewDocument(recordControls);
    const held = [];
    await late.page.setRequestInterception(true);
    late.page.on('request', (request) => (new URL(request.url()).pathname === '/api/design-vote/everyone' ? held.push(request) : void request.continue()));
    await late.page.goto(`${base}/design-vote`);
    // The finished page is on screen, its totals still on their way: nothing is drawn under them yet.
    await late.page.waitForFunction(() => window.__finished?.waiting >= 20, { polling: 200 });
    assert.ok(held.length >= 1, `${name}: the totals were asked for, and are held back`);
    assert.ok(await late.page.$eval('[data-everyone="loading"]', (section) => section.checkVisibility() && section.innerText.includes('Counting the votes...')), `${name}: the page says it is counting`);
    assert.ok(await late.page.$eval('[data-finale-screen] button', (button) => button.checkVisibility()), `${name}: the favourites are there to look at meanwhile`);
    assert.ok(await late.page.$eval('[data-offer-link]', (link) => link.checkVisibility()), `${name}: so is the button to the video`);
    assert.equal(await late.page.$$eval('[data-gallery-toggle], [data-comment-form]', (found) => found.length), 0, `${name}: nothing is drawn under the totals before they arrive`);
    // (A request the page has already given up on, as a development build's second run of an effect does, has nothing to continue.)
    for (const request of held.splice(0)) await request.continue().catch(() => {});
    await late.page.waitForFunction(() => window.__finished.settledAt !== null && performance.now() - window.__finished.settledAt >= 1500, { polling: 200 });
    const seen = await late.page.evaluate(() => { window.__finished.stop = true; return window.__finished; });
    await slowed.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const tall = await late.page.$eval('[data-everyone="ready"]', (section) => Math.round(section.getBoundingClientRect().height));
    assert.ok(tall > 2000 && (await late.page.$$('[data-everyone-design]')).length === 30, `${name}: the totals that arrived are tall (${tall} px)`);
    const under = seen.controls.filter((control) => !control.above), above = seen.controls.filter((control) => control.above);
    for (const needed of ['[data-gallery-toggle]', '[data-comment-form] textarea', '[data-comment-form] button[type="submit"]', '[data-draw-form] input[name="email"]', '[data-draw-form] input[name="agree"]', '[data-draw-form] button[type="submit"]', '[data-offer-link]'])
      assert.ok(await late.page.$eval(needed, (el) => el.checkVisibility()), `${name}: ${needed} is on the finished page`);
    assert.ok(under.length >= 3 && above.length >= 9, `${name}: every control was measured: ${seen.controls.map((control) => control.name).join(' | ')}`);
    assert.deepEqual(seen.controls.filter((control) => control.places.length !== 1).map((control) => `${control.name}: ${control.places.join(' -> ')}`), [], `${name}: no button, link or field moved when the totals arrived`);
    assert.deepEqual(under.filter((control) => control.during[0] !== 'ready').map((control) => control.name), [], `${name}: what stands under the totals was first drawn with them`);
    assert.deepEqual(above.filter((control) => control.during[0] !== 'loading').map((control) => control.name), [], `${name}: the video button and the favourites were on screen before the totals`);
    console.log(`finished page, ${name}: ${seen.frames} frames (${seen.waiting} before the totals, which are ${tall} px tall); ${seen.controls.length} controls, ${under.length} of them under the totals; none moved`);
    await late.context.close();
  }

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS chat-design-vote');
} finally {
  await browser.close();
}
