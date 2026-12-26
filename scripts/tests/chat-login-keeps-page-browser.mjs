// Signing in keeps the page you asked for, against the shared synthetic fixture (localhost:3623).
// Bob is a Longboard member, so he has the Free Willy page.
//
// Checks, on a computer (1280x800) and a phone (390x844, touch):
// - Signed out, /chat?page=free-willy goes to the sign-in page, and the address still names the page.
// - Each sign-in choice that can return to a page carries it: the Rob Booker account, ShortScout,
//   and the Booker Stock Club email sign-in.
// - Choosing the Rob Booker account and signing in lands on the Free Willy page (its title and its
//   code showing), with ?page=free-willy in the address, and nothing scrolls sideways.
// - A made-up page or a web address in ?page= is dropped: the sign-in page has no page on it and
//   no link to anywhere else.
// - With no page, the sign-in page is as it was, and signing in lands in the room.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3623';
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));

const computer = { width: 1280, height: 800 };
const phone = { width: 390, height: 844, isMobile: true, hasTouch: true };
const ROB_BOOKER = 'a[href^="/login?next="]';
const SHORTSCOUT = 'a[href^="/api/chat/login/start"]';
const CLUB = 'a[href^="/join/club"]';

const browser = await puppeteer.launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});

async function open(viewport) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|favicon|realtime\/v1\/websocket/.test(m.text())) errors.push(`console: ${m.text()}`);
  });
  page.setDefaultTimeout(60000);
  await page.setViewport(viewport);
  return { context, page, errors };
}

const hrefs = (page) => page.evaluate((selectors) => selectors.map((s) => document.querySelector(s)?.getAttribute('href') ?? null), [ROB_BOOKER, SHORTSCOUT, CLUB]);

async function noSideways(page, label) {
  const widths = await page.evaluate(() => ({ doc: document.scrollingElement.scrollWidth, view: window.innerWidth }));
  assert(widths.doc <= widths.view + 1, `${label}: nothing scrolls sideways (${widths.doc} > ${widths.view})`);
}

try {
  for (const [label, viewport] of [['computer', computer], ['phone', phone]]) {
    // 1. Signed out, the page's link: the sign-in page keeps the page.
    const { context, page, errors } = await open(viewport);
    await page.goto(`${base}/chat?page=free-willy`);
    await page.waitForSelector(ROB_BOOKER, { visible: true });
    const at = new URL(page.url());
    assert.equal(at.pathname, '/chat/login', `${label}: signed out goes to the sign-in page`);
    assert.equal(at.searchParams.get('page'), 'free-willy', `${label}: the sign-in page's address names the page`);
    assert.deepEqual(await hrefs(page), [
      `/login?next=${encodeURIComponent('/chat?room=main&page=free-willy')}`,
      '/api/chat/login/start?room=main&page=free-willy',
      `/join/club?next=${encodeURIComponent('/chat?page=free-willy')}`,
    ], `${label}: each sign-in carries the page`);
    await noSideways(page, `${label} sign-in page`);

    // 2. The Rob Booker account: sign in, land on Free Willy.
    await Promise.all([page.waitForNavigation(), page.click(ROB_BOOKER)]);
    assert.equal(new URL(page.url()).pathname, '/login', `${label}: the Rob Booker sign-in form`);
    await signIn(page, base, 'bob@example.test', { open: false, landed: '[data-club-app="free-willy"] h1' });
    assert.equal(await page.$eval('[data-club-app="free-willy"] h1', (h) => h.textContent.trim()), 'Free Willy Indicator', `${label}: the Free Willy page is showing`);
    await page.waitForSelector('[data-free-willy-code]', { visible: true });
    const landed = new URL(page.url());
    assert.equal(landed.pathname, '/chat', `${label}: back in the chat`);
    assert.equal(landed.searchParams.get('page'), 'free-willy', `${label}: the address still names the page`);
    await noSideways(page, `${label} Free Willy`);
    assert.deepEqual(errors, [], `no errors on the ${label}`);
    await context.close();
  }

  // 3. A made-up page, or a web address: dropped, and nothing on the sign-in page leads elsewhere.
  const anon = await open(computer);
  for (const bad of ['no-such-page', 'https://evil.example/', '//evil.example', 'free-willy&page=faq']) {
    await anon.page.goto(`${base}/chat?page=${bad.includes('&') ? bad : encodeURIComponent(bad)}`);
    await anon.page.waitForSelector(ROB_BOOKER, { visible: true });
    assert.equal(new URL(anon.page.url()).search, '?room=main', `"${bad}": the sign-in page has no page`);
    assert.deepEqual(await hrefs(anon.page), [`/login?next=${encodeURIComponent('/chat?room=main')}`, '/api/chat/login/start?room=main', '/join/club'], `"${bad}": the sign-ins are the usual ones`);
    assert(!(await anon.page.content()).includes('evil.example'), `"${bad}": nothing on the page names another site`);
  }

  // 4. No page: as before, and signing in lands in the room.
  await anon.page.goto(`${base}/chat`);
  await anon.page.waitForSelector(ROB_BOOKER, { visible: true });
  assert.equal(new URL(anon.page.url()).search, '?room=main', 'no page: the usual sign-in page');
  assert.deepEqual(await hrefs(anon.page), [`/login?next=${encodeURIComponent('/chat?room=main')}`, '/api/chat/login/start?room=main', '/join/club'], 'no page: the usual sign-ins');
  await Promise.all([anon.page.waitForNavigation(), anon.page.click(ROB_BOOKER)]);
  await signIn(anon.page, base, 'bob@example.test', { open: false });
  assert.equal(new URL(anon.page.url()).searchParams.get('page'), null, 'no page: signing in lands in the room');
  assert.equal(await anon.page.$('[data-club-app]'), null, 'no page: no app page is showing');
  assert.deepEqual(anon.errors, [], 'no errors signed out');
  await anon.context.close();

  console.log('Sign-in keeps the page: /chat?page=free-willy signed out reaches the sign-in page with the page, every sign-in carries it, signing in lands on Free Willy at 1280 and 390 wide, a made-up or off-site page is dropped, and no page is as before.');
} finally {
  await browser.close();
}
