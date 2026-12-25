// #549 Public Webinar room ('public-webinar') + open name-and-email door (/join/webinar):
//  1. brand-new visitor signs in with name + email -> code -> prefilled chat name -> lands in
//     /chat?room=public-webinar, sees ONLY Public Webinar open, posts text, no attachments/Reader/
//     DMs/Pages/Gainers/News/FAQ/Developers/other rooms;
//  2. /join/webinar?stage=1 lands on /chat?room=public-webinar&stage=1 (and signed-in revisit redirects);
//  3. /chat/login chooser shows "Just here for a webinar?" FIRST for public-webinar (&stage=1), LAST otherwise;
//  4. Longboard-account email at /join/webinar?stage=1 -> Longboard sign-in returning to stage=1 (no email sent);
//  5. existing Booker Stock Club buyer through /join/webinar keeps all club rooms + Reader and gains public-webinar;
//  6. durable per-IP rate limit (8/hr) blocks the 9th request with 429.
// CHAT_SHOT_DIR saves desktop + phone screenshots of the door, room with chat, and chooser (fake names only).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3549';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54749';
const STUB = 'http://127.0.0.1:54633';
for (const url of [base, fixture, STUB]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });
const outbox = join(tmpdir(), `chat-members-outbox-${new URL(base).port}.jsonl`);
rmSync(outbox, { force: true });

const control = async (path, body = {}) => {
  const r = await fetch(fixture + '/test/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  const j = JSON.parse(text);
  return j.rows ?? j;
};
const sql = (text, args = []) => control('sql', { sql: text, args });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const readMails = () => (existsSync(outbox) ? readFileSync(outbox, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const visibleText = page => page.evaluate(() => document.body.innerText);
const shown = (page, selector) => page.evaluateHandle(s => [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true })) ?? null, selector);
const hydrated = (page, selector) =>
  page.waitForFunction(
    s => {
      const el = document.querySelector(s);
      return !!el && Object.keys(el).some(k => k.startsWith('__reactProps$'));
    },
    { timeout: 60000 * scale },
    selector,
  );
const setInput = async (page, selector, value) => {
  await hydrated(page, selector);
  await page.click(selector, { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type(selector, value);
};
const submitForm = async page => {
  await page.waitForSelector('form button[type="submit"]:not([disabled])', { timeout: 30000 * scale });
  await page.click('form button[type="submit"]');
};
const typeAndSend = async (page, selector, text) => {
  // Wait for the visible composer AND its form to be hydrated (React props attached),
  // avoiding typing/submitting into SSR HTML before React attaches handlers.
  await page.waitForFunction(
    s => {
      const el = [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true }));
      if (!el) return false;
      const form = el.form;
      const hasInputProps = Object.keys(el).some(k => k.startsWith('__reactProps$') && typeof el[k]?.onChange === 'function');
      const hasFormProps = !!form && Object.keys(form).some(k => k.startsWith('__reactProps$') && typeof form[k]?.onSubmit === 'function');
      return hasInputProps && hasFormProps;
    },
    { timeout: 60000 * scale },
    selector,
  );
  const field = await shown(page, selector);
  assert(field.asElement(), `nothing on screen for ${selector}`);
  for (let i = 0; ; i++) {
    await field.asElement().click();
    await sleep(150);
    if (await field.asElement().evaluate(e => document.activeElement === e)) break;
    assert(i < 20, 'the composer never took the focus');
  }
  await page.keyboard.type(text);
  // Wait until React has processed the draft and enabled the form's Send button (ComposerSend).
  await page.waitForFunction(
    (s, want) => {
      const el = [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true }));
      if (!el || el.value !== want) return false;
      const btn = el.form?.querySelector('button[type="submit"][title="Send"]:not([hidden]):not([disabled])');
      return !!btn && btn.checkVisibility({ visibilityProperty: true });
    },
    { timeout: 30000 * scale },
    selector,
    text,
  );
  const sendBtn = await page.evaluateHandle(s => {
    const el = [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true }));
    return el?.form?.querySelector('button[type="submit"][title="Send"]:not([hidden]):not([disabled])') ?? null;
  }, selector);
  assert(sendBtn.asElement(), `send button not found for ${selector}`);
  await sendBtn.asElement().click();
  // Assert the composer cleared immediately after clicking Send so a failed submit fails fast.
  try {
    await page.waitForFunction(
      s => {
        const el = [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true }));
        return !!el && el.value === '';
      },
      { timeout: 15000 * scale },
      selector,
    );
  } catch {
    const remaining = await page.evaluate(s => {
      const el = [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true }));
      return el?.value ?? null;
    }, selector);
    assert.fail(`composer ${selector} did not clear after clicking Send (remaining value: ${JSON.stringify(remaining)})`);
  }
};
const chooserOptions = page => page.evaluate(() => {
  const section = document.querySelector('section[aria-labelledby="membership-title"]');
  return [...(section?.querySelectorAll('a[href]') ?? [])].map(a => ({
    title: (a.querySelector('strong')?.textContent ?? '').trim(),
    href: a.getAttribute('href'),
  }));
});
const shot = async (page, name, viewport) => {
  if (!shots) return;
  if (viewport) await page.setViewport(viewport);
  await sleep(300);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

// #568: Public Webinar chat opens while a webinar is live, so keep a stand-in LiveKit ingress
// publishing and an open broadcast row on record while testing open-door sign-in + posting.
const ns = (ms) => String(BigInt(ms) * 1000000n);
const lkStartedAt = Date.now() - 1500;
const stub = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') : {};
  const send = (value, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  const call = req.url.replace('/twirp/livekit.', '');
  const room = body.room_name ?? body.roomName ?? body.room;
  if (call === 'Ingress/ListIngress') {
    const item = {
      ingress_id: 'IN_fake_pub',
      name: 'chat-public-webinar',
      stream_key: 'FAKE-STREAM-KEY-for-tests-only-pub',
      url: 'rtmps://fake-livekit.example.test/x',
      input_type: 'RTMP_INPUT',
      room_name: 'chat-public-webinar',
      participant_identity: 'stage-broadcast',
      reusable: true,
      state: { status: 'ENDPOINT_PUBLISHING', room_id: 'RM_fake', started_at: ns(lkStartedAt) },
    };
    return send({ items: !room || room === 'chat-public-webinar' ? [item] : [] });
  }
  if (call === 'RoomService/ListRooms') return send({ rooms: [] });
  return send({});
});
await new Promise((r) => stub.listen(54633, '127.0.0.1', r));
await sql(
  `insert into chat_stage_broadcasts(notice_id, room_slug, started_at, last_live_at) values($1, 'public-webinar', now(), now())`,
  [randomUUID()],
);

// Seed existing Booker Stock Club buyer (no Longboard account, no public-webinar yet).
const [{ id: beaId }] = await sql(`insert into member_people(email, name) values('bea549@example.test', 'Bea Buyer') returning id`);
for (const key of ['gainers', 'club-room', 'reader']) {
  await sql(`insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin')`, [beaId, key]);
}
// Seed one message from an existing member in Public Webinar (and one in Social with the same keyword
// so search isolation is proven end to end).
const [{ id: bobMemberId }] = await sql(`select m.id from longboard_chat_members m join profiles p on p.id=m.user_id where p.email='bob@example.test'`);
await sql(`insert into longboard_chat_messages(room_slug, member_id, author_label, body) values('public-webinar', $1, 'Sample Member', 'Welcome everyone! Drop your questions here during the webinar.')`, [bobMemberId]);
await sql(`insert into longboard_chat_messages(room_slug, member_id, author_label, body) values('social', $1, 'Sample Member', 'Welcome to Social — private member-only message')`, [bobMemberId]);

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const DESKTOP = { width: 1280, height: 860 };
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const COMPOSER = 'textarea[aria-label="Message Public Webinar"]';

const newPage = async () => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.evaluateOnNewDocument(() => {
    if (!navigator.onLine) Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    // Stand-in stage feed so ?stage=1 visits never open a real LiveKit socket.
    window.__chatStageFeedForTests = async ({ events }) => {
      events.connection('connected');
      events.audioBlocked(false);
      events.viewers(1);
      events.video(true);
      return { startAudio: async () => {}, setVolume: () => {}, close: () => {} };
    };
  });
  await page.setViewport(DESKTOP);
  return { context, page, errors };
};

try {
  // 1. Brand-new visitor at /join/webinar.
  console.log('STEP 1: brand-new visitor sign-in at /join/webinar');
  const casey = await newPage();
  await casey.page.goto(`${base}/join/webinar`, { waitUntil: 'domcontentloaded' });
  await hydrated(casey.page, '[data-join-step="email"] #join-door-name');
  {
    const text = await visibleText(casey.page);
    assert.match(text, /Join the webinar/, 'door heading shown');
    assert.match(text, /Enter your name and email\. We'll email you an eight-digit code to get in\./, 'door lead shown');
    assert.doesNotMatch(text, /Booker Stock Club|Rockwell/i, 'no club or Rockwell wording');
  }
  await shot(casey.page, 'door-desktop', DESKTOP);
  await shot(casey.page, 'door-phone', PHONE);
  await casey.page.setViewport(DESKTOP);

  // Link as name is refused before any email goes out.
  await setInput(casey.page, '#join-door-name', 'https://spam.example');
  await setInput(casey.page, '#join-email', 'casey@example.test');
  await submitForm(casey.page);
  await casey.page.waitForSelector('[role="alert"]', { timeout: 30000 * scale });
  assert.equal(readMails().length, 0, 'no email sent for link-as-name');

  // Valid name + email -> code email sent.
  await setInput(casey.page, '#join-door-name', 'Casey Guest');
  await setInput(casey.page, '#join-email', 'casey@example.test');
  await submitForm(casey.page);
  await hydrated(casey.page, '[data-join-step="code"] #join-code');

  const caseyMails = readMails().filter(m => m.to.includes('casey@example.test'));
  assert.equal(caseyMails.length, 1, 'exactly one webinar code email sent');
  const caseyCode = caseyMails[0].text.match(/\b(\d{8})\b/)?.[1];
  assert(caseyCode, 'email contains 8-digit code');
  assert.equal(caseyMails[0].subject, `${caseyCode} is your webinar sign-in code`);
  assert.match(caseyMails[0].text, /webinar sign-in/i);
  assert.match(caseyMails[0].text, /ignore this email/i);
  assert.doesNotMatch(caseyMails[0].subject + caseyMails[0].text + caseyMails[0].html, /Booker Stock Club|Rockwell/i);

  // Verify code -> name step prefilled with "Casey Guest" -> confirm without retyping.
  await setInput(casey.page, '#join-code', caseyCode);
  await submitForm(casey.page);
  await hydrated(casey.page, '[data-join-step="name"] #join-name');
  assert.equal(await casey.page.$eval('#join-name', e => e.value), 'Casey Guest', 'chat name prefilled from step 1');
  await Promise.all([
    casey.page.waitForNavigation({ timeout: 90000 * scale }),
    submitForm(casey.page),
  ]);
  {
    const landed = new URL(casey.page.url());
    assert.equal(landed.pathname, '/chat');
    assert.equal(landed.searchParams.get('room'), 'public-webinar');
    assert.equal(landed.searchParams.get('stage'), null);
  }
  await casey.page.waitForFunction(() => [...document.querySelectorAll('h1,h2')].some(e => e.checkVisibility() && e.textContent.trim() === 'Public Webinar'), { timeout: 60000 * scale });
  await casey.page.waitForFunction(sel => [...document.querySelectorAll(sel)].some(e => e.checkVisibility({ visibilityProperty: true })), { timeout: 60000 * scale }, COMPOSER);

  // Verify DB grant metadata.
  const [grantRow] = await sql(`select e.entitlement_key, e.granted_by, e.note, p.name from member_entitlements e join member_people p on p.id=e.person_id where p.email='casey@example.test'`);
  assert.deepEqual(grantRow, { entitlement_key: 'public-webinar', granted_by: 'public-door', note: 'Public webinar sign-up', name: 'Casey Guest' });

  // Sidebar: ONLY Public Webinar open (under Free Area); the six sold products show as locked products
  // linking to /chat/access?product=<fold>; no Apps/Reader, no Direct Messages.
  await casey.page.waitForFunction(() => [...document.querySelectorAll('#chat-room-navigation')].some(e => e.checkVisibility()), { timeout: 60000 * scale });
  {
    const nav = await casey.page.evaluate(() => {
      const el = [...document.querySelectorAll('#chat-room-navigation')].find(e => e.checkVisibility());
      const openRooms = [...el.querySelectorAll('a[href*="room="]:not([data-locked])')].filter(a => a.checkVisibility()).map(a => new URL(a.href).searchParams.get('room'));
      const openLabels = [...el.querySelectorAll('a:not([data-locked])')].filter(a => a.checkVisibility()).map(a => (a.querySelector('[data-initials]')?.nextElementSibling?.firstChild?.textContent ?? a.textContent).trim());
      const lockedAccessHrefs = [...el.querySelectorAll('a[data-locked="true"]')].filter(a => a.checkVisibility()).map(a => a.getAttribute('href'));
      const hasReader = [...el.querySelectorAll('a')].some(a => a.checkVisibility() && /Reader/i.test(a.textContent));
      const hasDms = /Direct Messages|Start New DM/i.test(el.innerText);
      const hasFileInput = [...document.querySelectorAll('input[type="file"]')].length > 0;
      const hasAddButton = [...document.querySelectorAll('button[aria-label="Add to message"]')].some(b => b.checkVisibility());
      const composerForm = document.querySelector('textarea[aria-label="Message Public Webinar"]')?.closest('form');
      const composerHintText = composerForm?.querySelector('#longboard-chat-feedback')?.textContent ?? '';
      const privacyDetails = composerForm?.querySelector('details');
      const privacyText = privacyDetails?.textContent ?? '';
      return { openRooms, openLabels, lockedAccessHrefs, hasReader, hasDms, hasFileInput, hasAddButton, composerHintText, hasPrivacy: !!privacyDetails, privacyText };
    });
    assert.deepEqual(nav.openRooms, ['public-webinar'], 'only Public Webinar is open');
    assert.deepEqual(nav.openLabels, ['Public Webinar'], `public-only guest has only Public Webinar open under Free Area (${nav.openLabels.join(' | ')})`);
    assert.deepEqual(
      nav.lockedAccessHrefs,
      [
        '/chat/access?product=lb',
        '/chat/access?product=ss',
        '/chat/access?product=ic',
        '/chat/access?product=club',
        '/chat/access?product=rockwell',
        '/chat/access?product=options',
      ],
      'public-only guest sees the six sold products as locked links to /chat/access',
    );
    assert.equal(nav.hasReader, false, 'no Reader app in sidebar');
    assert.equal(nav.hasDms, false, 'no Direct Messages in sidebar');
    assert.equal(nav.hasFileInput, false, 'no file upload input for public-only user');
    assert.equal(nav.hasAddButton, false, 'no "+" add menu button for public-only user');
    assert.doesNotMatch(nav.composerHintText, /\/summary/i, 'no /summary hint in composer for public-only user');
    assert.equal(nav.hasPrivacy, true, 'About privacy stays visible below the composer');
    assert.doesNotMatch(nav.privacyText, /Type \/summary/i, 'About privacy omits /summary instruction for public-only user');
  }

  // Post a message in Public Webinar.
  const POST_BODY = 'Hello from the open webinar door!';
  await typeAndSend(casey.page, COMPOSER, POST_BODY);
  await casey.page.waitForFunction(
    text => [...document.querySelectorAll('article[id^="chat-message-"]:not([data-pending])')].some(a => a.checkVisibility() && a.innerText.includes(text)),
    { timeout: 45000 * scale },
    POST_BODY,
  );
  await shot(casey.page, 'room-desktop', DESKTOP);
  await shot(casey.page, 'room-phone', PHONE);
  await casey.page.setViewport(DESKTOP);

  // Server-enforced public-only restrictions.
  console.log('STEP 2: verify all server-enforced restrictions for public-only account');
  const checks = await casey.page.evaluate(async () => {
    const getStatus = async url => (await fetch(url, { cache: 'no-store' })).status;
    const postStatus = async (url, body) => (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
    return {
      readerBooks: await getStatus('/api/chat/reader/books'),
      inboxGet: await getStatus('/api/chat/inbox'),
      inboxPost: await postStatus('/api/chat/inbox', { action: 'settings', value: true }),
      dmMembers: await getStatus('/api/chat/dm-members?q=Sample'),
      attachPost: await postStatus('/api/chat/attachments', { room: 'public-webinar', filename: 'x.png', mime_type: 'image/png', byte_size: 100 }),
      chatWithAttach: await postStatus('/api/chat', { room: 'public-webinar', action: 'send', body: 'hi', attachmentIds: ['11111111-1111-4111-8111-111111111111'] }),
      socialHistory: await getStatus('/api/chat/history?room=social'),
      webinarsHistory: await getStatus('/api/chat/history?room=webinars'),
      rockwellHistory: await getStatus('/api/chat/history?room=rockwell'),
      gainersTable: await getStatus('/api/chat/gainers/table'),
      newsFeed: await getStatus('/api/chat/news/feed'),
      pages: await getStatus('/api/chat/pages'),
      faq: await getStatus('/api/chat/faq'),
      summaryOther: await postStatus('/api/chat/summary', { room: 'social', clientId: '22222222-2222-4222-8222-222222222222' }),
      summaryPublic: await postStatus('/api/chat/summary', { room: 'public-webinar', clientId: '22222222-2222-4222-8222-222222222222' }),
      searchMeaning: await getStatus('/api/chat/search?room=public-webinar&q=Welcome&mode=meaning'),
      searchAll: await getStatus('/api/chat/search?room=all&q=Welcome&mode=keywords'),
      searchSocial: await getStatus('/api/chat/search?room=social&q=Welcome&mode=keywords'),
      pollCreate: await postStatus('/api/chat/polls', { action: 'create', room: 'public-webinar', question: 'Test?', options: ['Yes', 'No'] }),
      rosterSocial: await getStatus('/api/chat/room-members?room=social'),
      rosterWebinars: await getStatus('/api/chat/room-members?room=webinars'),
    };
  });
  for (const [name, status] of Object.entries(checks)) {
    assert.equal(status, 403, `public-only blocked from ${name} (got ${status})`);
  }
  // Hidden Clarity feature returns 404 so public-only guests learn nothing about it.
  {
    const clarityStatus = await casey.page.evaluate(async () =>
      (await fetch('/api/chat/clarity/transform', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ conversationId: '11111111-1111-4111-8111-111111111111', draft: 'hello' }),
      })).status,
    );
    assert.equal(clarityStatus, 404, `public-only gets 404 on clarity transform (got ${clarityStatus})`);
  }
  // Keyword search inside public-webinar works (200) and NEVER returns Social's matching message.
  {
    const kw = await casey.page.evaluate(async () => {
      const r = await fetch('/api/chat/search?room=public-webinar&q=Welcome&mode=keywords', { cache: 'no-store' });
      return { status: r.status, data: await r.json() };
    });
    assert.equal(kw.status, 200, 'keyword search in public-webinar succeeds');
    assert(kw.data.messages.length >= 1, 'keyword search finds Public Webinar Welcome message');
    for (const m of kw.data.messages) {
      assert.equal(m.room_slug, 'public-webinar', `search returned only public-webinar (got ${m.room_slug})`);
      assert.doesNotMatch(m.body, /private member-only message/i, 'never returns Social message');
    }
    const roster = await casey.page.evaluate(async () => {
      const r = await fetch('/api/chat/room-members?room=public-webinar', { cache: 'no-store' });
      return { status: r.status, data: await r.json() };
    });
    assert.equal(roster.status, 200, 'public-webinar roster succeeds');
    for (const m of roster.data.members ?? []) {
      assert.equal('email' in m, false, 'roster never exposes email');
      assert.equal('user_id' in m, false, 'roster never exposes user_id');
    }
  }
  // Search UI hides "Meaning + words" for public-only accounts.
  await casey.page.click('button[aria-label="Search chat"]');
  await casey.page.waitForFunction(() => [...document.querySelectorAll('section[aria-label="Search chat"]')].some(e => e.checkVisibility()), { timeout: 30000 * scale });
  {
    const searchUi = await casey.page.evaluate(() => {
      const section = [...document.querySelectorAll('section[aria-label="Search chat"]')].find(e => e.checkVisibility());
      return {
        hasMethodSelect: !!section?.querySelector('select[aria-label="Search method"]'),
        text: section?.innerText ?? '',
      };
    });
    assert.equal(searchUi.hasMethodSelect, false, 'Search method selector (Meaning + words) hidden for public-only');
    assert.doesNotMatch(searchUi.text, /Meaning \+ words/i, 'no Meaning + words option shown');
  }
  // /chat/developers redirects away from developers back to /chat.
  await casey.page.goto(`${base}/chat/developers`, { waitUntil: 'domcontentloaded' });
  await casey.page.waitForFunction(() => location.pathname === '/chat', { timeout: 60000 * scale });
  assert.equal(new URL(casey.page.url()).searchParams.get('room'), 'public-webinar');

  // Already signed-in visit to /join/webinar?stage=1 redirects straight to /chat?room=public-webinar&stage=1.
  await casey.page.goto(`${base}/join/webinar?stage=1`, { waitUntil: 'domcontentloaded' });
  await casey.page.waitForFunction(() => location.pathname === '/chat' && new URL(location.href).searchParams.get('stage') === '1', { timeout: 60000 * scale });
  assert.equal(new URL(casey.page.url()).searchParams.get('room'), 'public-webinar');
  assert.deepEqual(casey.errors, [], 'casey: no page errors');
  await casey.context.close();

  // 3. Full sign-in at /join/webinar?stage=1 lands on /chat?room=public-webinar&stage=1.
  console.log('STEP 3: /join/webinar?stage=1 full sign-in hand-off');
  const dana = await newPage();
  await dana.page.goto(`${base}/join/webinar?stage=1`, { waitUntil: 'domcontentloaded' });
  await setInput(dana.page, '#join-door-name', 'Dana Stage');
  await setInput(dana.page, '#join-email', 'dana@example.test');
  await submitForm(dana.page);
  await hydrated(dana.page, '[data-join-step="code"] #join-code');
  const danaCode = readMails().filter(m => m.to.includes('dana@example.test')).at(-1).text.match(/\b(\d{8})\b/)[1];
  await setInput(dana.page, '#join-code', danaCode);
  await submitForm(dana.page);
  await hydrated(dana.page, '[data-join-step="name"] #join-name');
  await Promise.all([
    dana.page.waitForNavigation({ timeout: 90000 * scale }),
    submitForm(dana.page),
  ]);
  {
    const landed = new URL(dana.page.url());
    assert.equal(landed.pathname, '/chat');
    assert.equal(landed.searchParams.get('room'), 'public-webinar');
    assert.equal(landed.searchParams.get('stage'), '1', 'stage=1 preserved end to end');
  }
  assert.deepEqual(dana.errors, [], 'dana: no page errors');
  await dana.context.close();

  // 4. Signed-out chooser ordering and links (+ screenshots).
  console.log('STEP 4: signed-out /chat/login chooser ordering');
  const out = await newPage();
  await out.page.goto(`${base}/chat?room=public-webinar&stage=1`, { waitUntil: 'domcontentloaded' });
  await out.page.waitForFunction(() => location.pathname === '/chat/login', { timeout: 60000 * scale });
  {
    const options = await chooserOptions(out.page);
    assert.equal(options.length, 6);
    assert.deepEqual(options[0], { title: 'Just here for a webinar?', href: '/join/webinar?stage=1' }, 'webinar option FIRST for room=public-webinar&stage=1');
  }
  await shot(out.page, 'chooser-desktop', DESKTOP);
  await shot(out.page, 'chooser-phone', PHONE);
  await out.page.setViewport(DESKTOP);

  await out.page.goto(`${base}/chat?room=main`, { waitUntil: 'domcontentloaded' });
  await out.page.waitForFunction(() => location.pathname === '/chat/login' && new URL(location.href).searchParams.get('room') === 'main', { timeout: 60000 * scale });
  {
    const options = await chooserOptions(out.page);
    assert.equal(options.length, 6);
    assert.deepEqual(options.at(-1), { title: 'Just here for a webinar?', href: '/join/webinar' }, 'webinar option LAST for room=main');
  }

  // 5. Longboard account at /join/webinar?stage=1.
  console.log('STEP 5: Longboard account at /join/webinar?stage=1');
  const mailsBeforeLb = readMails().length;
  await out.page.goto(`${base}/join/webinar?stage=1`, { waitUntil: 'domcontentloaded' });
  await setInput(out.page, '#join-door-name', 'Mallory Member');
  await setInput(out.page, '#join-email', 'mallory@example.test');
  await submitForm(out.page);
  await out.page.waitForSelector('[data-join-step="longboard"]', { timeout: 30000 * scale });
  assert.equal(
    await out.page.$eval('[data-join-step="longboard"] a[href^="/login"]', e => e.getAttribute('href')),
    '/login?next=%2Fchat%3Froom%3Dpublic-webinar%26stage%3D1',
  );
  assert.equal(readMails().length, mailsBeforeLb, 'no code email sent for Longboard account');
  assert.deepEqual(out.errors, [], 'out: no page errors');
  await out.context.close();

  // 6. Existing club buyer through /join/webinar keeps all club rooms + Reader and gains public-webinar.
  console.log('STEP 6: existing club buyer signs in at /join/webinar and keeps all club rooms + Reader');
  const bea = await newPage();
  await bea.page.goto(`${base}/join/webinar`, { waitUntil: 'domcontentloaded' });
  await setInput(bea.page, '#join-door-name', 'Bea Buyer');
  await setInput(bea.page, '#join-email', 'bea549@example.test');
  await submitForm(bea.page);
  await hydrated(bea.page, '[data-join-step="code"] #join-code');
  const beaCode = readMails().filter(m => m.to.includes('bea549@example.test')).at(-1).text.match(/\b(\d{8})\b/)[1];
  await setInput(bea.page, '#join-code', beaCode);
  await submitForm(bea.page);
  await hydrated(bea.page, '[data-join-step="name"] #join-name');
  await Promise.all([
    bea.page.waitForNavigation({ timeout: 90000 * scale }),
    submitForm(bea.page),
  ]);
  await bea.page.waitForFunction(() => [...document.querySelectorAll('#chat-room-navigation')].some(e => e.checkVisibility()), { timeout: 60000 * scale });
  await bea.page.waitForFunction(sel => [...document.querySelectorAll(sel)].some(e => e.checkVisibility({ visibilityProperty: true })), { timeout: 60000 * scale }, COMPOSER);
  {
    const beaState = await bea.page.evaluate(async () => {
      const el = [...document.querySelectorAll('#chat-room-navigation')].find(e => e.checkVisibility());
      const openRooms = [...el.querySelectorAll('a[href*="room="]:not([data-locked])')].filter(a => a.checkVisibility()).map(a => new URL(a.href).searchParams.get('room'));
      const readerStatus = (await fetch('/api/chat/reader/books', { cache: 'no-store' })).status;
      const hasAddButton = [...document.querySelectorAll('button[aria-label="Add to message"]')].some(b => b.checkVisibility());
      const composerHint = document.querySelector('#longboard-chat-feedback')?.textContent ?? '';
      return { openRooms, readerStatus, hasAddButton, composerHint };
    });
    assert.deepEqual(beaState.openRooms, ['club', 'club-recordings', 'gainers', 'public-webinar'], 'club buyer keeps all club rooms + public-webinar');
    assert.equal(beaState.readerStatus, 200, 'club buyer keeps Reader access');
    assert.equal(beaState.hasAddButton, true, 'real member in public-webinar keeps "+" composer button');
    assert.match(beaState.composerHint, /\/summary for a private recap/, 'real member in public-webinar keeps /summary hint');
  }
  assert.deepEqual(bea.errors, [], 'bea: no page errors');
  await bea.context.close();

  // 7. Durable per-IP rate limit (8/hr): 9th code request from same IP gets 429 too_many_codes.
  console.log('STEP 7: durable per-IP rate limit on open door');
  await sql(`delete from member_open_door_code_requests where door='public'`);
  const rl = await newPage();
  await rl.page.goto(`${base}/join/webinar`, { waitUntil: 'domcontentloaded' });
  const statuses = await rl.page.evaluate(async () => {
    const out = [];
    for (let i = 1; i <= 9; i++) {
      const r = await fetch('/api/members/join/code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ door: 'public', name: `Guest ${i}`, email: `rl${i}@example.test` }),
      });
      out.push({ status: r.status, body: await r.json() });
    }
    return out;
  });
  for (let i = 0; i < 8; i++) assert.equal(statuses[i].status, 200, `request ${i + 1} allowed`);
  assert.deepEqual(statuses[8], { status: 429, body: { error: 'too_many_codes' } }, '9th request from same IP rate-limited');
  await rl.context.close();

  console.log('chat-public-webinar: ok');
} finally {
  await browser.close();
  stub.close();
  rmSync(outbox, { force: true });
}
