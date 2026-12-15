// Booker Bot direct messages browser test on desktop (1280x900) and phone (390x844), against
// the fixture on this test's own ports (localhost:3613, database 127.0.0.1:54813). Synthetic data only.
//  - Creates Booker Bot with create-booker-bot.mjs (twice: safe to run again) and sends the first
//    note with the real command-line tool (scripts/bot-dm.ts): sent, then duplicate on a re-run,
//    "not found" (exit 1) for an unknown member, nothing written by --dry-run, no key or email printed.
//  - The member sees an unread direct message from "Booker Bot" with the bot label, in the list
//    and in the Direct messages total.
//  - Opening it shows the note and, in place of the composer, the read-only line:
//    "Booker Bot sends updates here and can't read replies. To ask it something, use the ? button."
//  - The member cannot write to it: no composer, and the API refuses send, a file, and a new request.
//  - A second note arrives while the conversation is open (the next poll at the latest).
//  - Block: the conversation closes, a later bot send answers "blocked" and writes nothing;
//    Unblock brings the read-only line back and notes arrive again.
//  - Phone (390px): unread in the list, read-only line, no sideways scroll.
// CHAT_SHOT_DIR=<dir> also saves screenshots (desktop dark + light, phone) there.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3613';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54813';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR || '';
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const READ_ONLY = "Booker Bot sends updates here and can't read replies. To ask it something, use the ? button.";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const control = async (path, body = {}) => {
  const r = await fetch(fixture + '/test/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  return JSON.parse(text);
};
const sql = (text, args = []) => control('sql', { sql: text, args });
const { people: [alice, bob] } = await control('identity');
const SERVICE_KEY = 'test-service-role';
const toolEnv = { ...process.env, NODE_OPTIONS: '', NEXT_PUBLIC_SUPABASE_URL: fixture, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY };
// Runs a command-line tool against the fixture; never throws on a non-zero exit.
const run = async (args) => {
  try {
    const { stdout, stderr } = await promisify(execFile)('node', args, { env: toolEnv, timeout: 120000 });
    return { code: 0, out: stdout + stderr };
  } catch (error) {
    return { code: error.code ?? 1, out: `${error.stdout ?? ''}${error.stderr ?? ''}` };
  }
};
const botDm = (...args) => run(['--import', 'tsx', 'scripts/bot-dm.ts', ...args]);
const botMessages = async (conversation) =>
  Number((await sql('select count(*)::int n from longboard_chat_direct_messages where conversation_id=$1', [conversation]))[0].n);

// --- Booker Bot account -------------------------------------------------------------------------
const botAccount = '00000000-0000-4000-8000-0000000000bb';
await sql('insert into auth.users(id) values($1)', [botAccount]);
await sql("insert into profiles(id,email,role) values($1,'booker-bot@bot.longboard.invalid','user')", [botAccount]);
const created = await run(['scripts/chat-bots/create-booker-bot.mjs']);
assert.match(created.out, /Booker Bot is ready/, created.out);
const again = await run(['scripts/chat-bots/create-booker-bot.mjs']);
assert.match(again.out, /Booker Bot is ready/, 'safe to run again');
assert.equal(
  (await sql('select count(*)::int n from longboard_chat_members where user_id=$1', [botAccount]))[0].n,
  1,
  'one member row after two runs',
);
assert.deepEqual(
  (await sql('select allowed_rooms,can_dm,(select count(*)::int from chat_api_access a where a.account_id=b.account_id) tokens_allowed from chat_bot_accounts b where account_id=$1', [botAccount]))[0],
  { allowed_rooms: [], can_dm: true, tokens_allowed: 0 },
  'bot row: no rooms, may DM, no API access',
);
for (const text of [created.out, again.out]) assert.ok(!text.includes(SERVICE_KEY) && !text.includes('@'), 'create script prints no key or address');
const botMember = (await sql('select id from longboard_chat_members where user_id=$1', [botAccount]))[0].id;

// --- The command-line tool ----------------------------------------------------------------------
const noteText = 'Hourly webinar sign-ups: 42';
const unknownMember = randomUUID();
const dry = await botDm('--to', bob.member.id, '--body', noteText, '--id', 'signups-test-hour-1', '--dry-run');
assert.equal(dry.code, 0, dry.out);
assert.match(dry.out, /dry run: nothing sent/);
assert.equal(
  (await sql('select count(*)::int n from longboard_chat_conversations where $1 in (requester_id,recipient_id)', [botMember]))[0].n,
  0,
  '--dry-run writes nothing',
);
// One recipient does not exist: the other still gets the note, and the exit code says so.
const first = await botDm('--to', `${unknownMember},${bob.member.id}`, '--body', noteText, '--id', 'signups-test-hour-1');
assert.equal(first.code, 1, first.out);
assert.match(first.out, new RegExp(`${unknownMember}\\s+not found`), first.out);
assert.match(first.out, new RegExp(`${bob.member.id}\\s+sent`), first.out);
const rerun = await botDm('--to', bob.member.id, '--body', noteText, '--id', 'signups-test-hour-1');
assert.equal(rerun.code, 0, rerun.out);
assert.match(rerun.out, new RegExp(`${bob.member.id}\\s+duplicate`), rerun.out);
for (const text of [dry.out, first.out, rerun.out])
  assert.ok(!text.includes(SERVICE_KEY) && !text.includes('@'), `tool prints no key or address: ${text}`);
assert.equal((await botDm('--to', 'not-a-member-id', '--body', noteText)).code, 2, 'bad arguments exit 2');
const conversation = (await sql('select id from longboard_chat_conversations where requester_id=$1 and recipient_id=$2', [botMember, bob.member.id]))[0].id;
assert.equal(await botMessages(conversation), 1, 'the re-run sent nothing twice');
const send = async (text) =>
  (await sql('select public.send_chat_bot_dm($1,$2,$3,$4) as r', [botMember, bob.member.id, text, randomUUID()]))[0].r;

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});
const errors = [];
const api = (page, path, body) =>
  page.evaluate(
    async ({ path, body }) => {
      const r = await fetch(
        path,
        body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined,
      );
      return { status: r.status, data: await r.json().catch(() => null) };
    },
    { path, body },
  );
const shot = async (page, name) => {
  if (!shots) return;
  await sleep(700);
  await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
  await page.screenshot({ path: `${shots}/${name}.png` });
};
const LIST = 'aside[aria-label="Private conversations"]';
const OPEN = 'section[aria-label="Selected conversation"]';
// The Booker Bot row of the list on screen: name, bot label and unread count.
const botRow = (page) =>
  page.evaluate((list) => {
    const row = [...document.querySelectorAll(`${list} button`)].find(
      (b) => b.checkVisibility() && b.querySelector('[class*="itemText"]')?.textContent === 'Booker Bot',
    );
    if (!row) return null;
    return {
      bot: row.querySelector('[data-membership="bot"]')?.textContent.trim().toLowerCase() ?? null,
      unread: row.querySelector('[aria-label$="unread messages or requests"]')?.textContent.trim() ?? '0',
      preview: row.querySelector('[class*="preview"]')?.textContent.trim() ?? '',
    };
  }, LIST);
// Waits for the row's whole state. After a reload the list first paints from this device's saved
// copy, which keeps names and counts but never message text (lib/chatDeviceStore.ts), so the
// preview arrives a moment later with the list from the server: pass it to wait for that too.
const waitRow = (page, unread, preview = null, timeout = 60000 * scale) =>
  page.waitForFunction(
    (list, unread, preview) => {
      const row = [...document.querySelectorAll(`${list} button`)].find(
        (b) => b.checkVisibility() && b.querySelector('[class*="itemText"]')?.textContent === 'Booker Bot',
      );
      if (!row || (row.querySelector('[aria-label$="unread messages or requests"]')?.textContent.trim() ?? '0') !== unread) return false;
      return preview === null || (row.querySelector('[class*="preview"]')?.textContent.trim() ?? '') === preview;
    },
    { timeout, polling: 250 },
    LIST,
    unread,
    preview,
  );
const openText = (page) => page.$eval(OPEN, (e) => e.innerText);
const waitOpenText = (page, text, timeout = 90000 * scale) =>
  page.waitForFunction((open, text) => document.querySelector(open)?.innerText.includes(text), { timeout, polling: 250 }, OPEN, text);
const readOnlyLine = (page) =>
  page.evaluate((open) => {
    const line = document.querySelector(`${open} [data-bot-dm-readonly]`);
    return line && line.checkVisibility() ? line.textContent.trim() : null;
  }, OPEN);
// Anything a member could write a message with, inside the open conversation.
const writable = (page) =>
  page.evaluate(
    (open) => [...document.querySelectorAll(`${open} textarea, ${open} input[type="file"], ${open} [contenteditable="true"]`)].filter((e) => e.checkVisibility()).length,
    OPEN,
  );
const setTheme = async (page, theme) => {
  await page.evaluate((t) => {
    localStorage.setItem('longboard-public-chat-theme-v1', t);
    document.cookie = `longboard-chat-theme=${t}; Path=/chat; Max-Age=31536000; SameSite=Lax`;
  }, theme);
};

try {
  const context = await browser.createBrowserContext();
  let page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(60000 * scale);
  await page.setViewport({ width: 1280, height: 900, isMobile: false, hasTouch: false });
  await signIn(page, base, bob.email, { next: '/chat?room=social', composer: 'textarea[aria-label="Message Social"]' });

  // 1. The list: an unread direct message from Booker Bot, with the bot label.
  await waitRow(page, '1');
  await setTheme(page, 'dark');
  await page.reload();
  await waitRow(page, '1', noteText);
  assert.deepEqual(await botRow(page), { bot: 'bot', unread: '1', preview: noteText });
  const total = await page.$eval(`${LIST} h2`, (h) => h.querySelector('[aria-label$="unread messages or requests"]')?.getAttribute('aria-label') ?? '');
  assert.match(total, /^\d+ unread messages or requests$/, 'the Direct messages heading counts it');
  assert.ok(Number.parseInt(total, 10) >= 1);
  const showList = () => page.$eval(LIST, (e) => e.scrollIntoView({ block: 'end' }));
  await showList();
  await shot(page, 'desktop-dark-list-unread');
  await setTheme(page, 'light');
  await page.reload();
  await waitRow(page, '1', noteText);
  await showList();
  await shot(page, 'desktop-light-list-unread');
  await setTheme(page, 'dark');
  await page.reload();
  await waitRow(page, '1');

  // 2. Open it: the note, the read-only line, nothing to write with; it is now read.
  await page.evaluate((list) => {
    [...document.querySelectorAll(`${list} button`)]
      .find((b) => b.checkVisibility() && b.querySelector('[class*="itemText"]')?.textContent === 'Booker Bot')
      .click();
  }, LIST);
  await waitOpenText(page, noteText);
  await page.waitForSelector(`${OPEN} [data-bot-dm-readonly]`, { visible: true });
  assert.equal(await readOnlyLine(page), READ_ONLY);
  assert.equal(await writable(page), 0, 'no composer, file picker or other input for Booker Bot');
  assert.equal(await page.$(`${OPEN} form`), null, 'no form in the open bot conversation');
  assert.ok(
    await page.$eval(OPEN, (e) => [...e.querySelectorAll('[data-membership="bot"]')].some((b) => b.checkVisibility())),
    'the bot label shows by the sender name of the note',
  );
  await waitRow(page, '0');
  await shot(page, 'desktop-dark-conversation');

  // 3. The member cannot write to it, also not by calling the API directly.
  const before = await botMessages(conversation);
  const sendAttempt = await api(page, '/api/chat/inbox', { action: 'send', target: conversation, body: 'Trying to reply', clientId: randomUUID() });
  assert.equal(sendAttempt.status, 409, JSON.stringify(sendAttempt.data));
  assert.equal(sendAttempt.data.error, READ_ONLY);
  const requestAttempt = await api(page, '/api/chat/inbox', { action: 'request', target: botMember, body: 'Hello bot', clientId: randomUUID() });
  assert.equal(requestAttempt.status, 409, JSON.stringify(requestAttempt.data));
  assert.equal(requestAttempt.data.error, READ_ONLY);
  const fileAttempt = await api(page, '/api/chat/attachments', { conversationId: conversation, filename: 'note.png', mime_type: 'image/png', byte_size: 1024 });
  assert.ok(fileAttempt.status >= 400, `a file upload to the bot conversation is refused: ${JSON.stringify(fileAttempt)}`);
  assert.equal(await botMessages(conversation), before, 'nothing was written by the refused attempts');
  assert.equal(
    (await sql('select count(*)::int n from chat_attachments where conversation_id=$1', [conversation]))[0].n,
    0,
    'no file was stored for the bot conversation',
  );
  assert.deepEqual((await api(page, '/api/chat/dm-members?q=Booker')).data.members, [], 'Booker Bot is not in the people directory');
  // A member who never heard from the bot cannot start a conversation with it either.
  const alicePage = await (await browser.createBrowserContext()).newPage();
  alicePage.on('pageerror', (e) => errors.push(`alice: ${e.message}`));
  await alicePage.setViewport({ width: 1280, height: 900 });
  await signIn(alicePage, base, alice.email, { next: '/chat?room=social', composer: 'textarea[aria-label="Message Social"]' });
  assert.deepEqual((await api(alicePage, '/api/chat/dm-members?q=Booker')).data.members, []);
  const aliceRequest = await api(alicePage, '/api/chat/inbox', { action: 'request', target: botMember, body: 'Hello bot', clientId: randomUUID() });
  assert.equal(aliceRequest.status, 409, JSON.stringify(aliceRequest.data));
  assert.equal(
    (await sql('select count(*)::int n from longboard_chat_conversations where $1 in (requester_id,recipient_id) and $2 in (requester_id,recipient_id)', [alice.member.id, botMember]))[0].n,
    0,
    'no conversation between Alice and the bot',
  );
  await alicePage.close();

  // 4. A second note arrives while the conversation is open.
  const second = 'Hourly webinar sign-ups: 57';
  assert.equal((await send(second)).status, 'sent');
  await waitOpenText(page, second);
  assert.equal(await readOnlyLine(page), READ_ONLY);

  // 5. Block: closed for the bot too. A later send answers "blocked" and writes nothing.
  // Conversation settings live under Chat settings > DM settings.
  const clickShown = (label) =>
    page.evaluate((label) => {
      const button = [...document.querySelectorAll('button')].find((b) => b.checkVisibility() && b.textContent.trim() === label);
      button?.click();
      return Boolean(button);
    }, label);
  const clickTool = async (label) => {
    if (!(await page.$('[data-dm-settings]'))) {
      await page.click('button[aria-label="Chat settings"]');
      assert.ok(await clickShown('DM settings'), 'Chat settings offers DM settings');
      await page.waitForSelector('[data-dm-settings]');
    }
    return page.evaluate((label) => {
      const button = [...document.querySelectorAll('[data-dm-settings] button')].find((b) => b.textContent.trim() === label);
      button?.click();
      return Boolean(button);
    }, label);
  };
  assert.ok(await page.waitForFunction(() => document.querySelector('h1')?.textContent.includes('Booker Bot')), 'the header names Booker Bot');
  assert.ok(await clickTool('Block'), 'the conversation settings offer Block for Booker Bot');
  await waitOpenText(page, 'You blocked this member. No new messages can be sent.');
  assert.equal(await readOnlyLine(page), null, 'a blocked conversation shows the blocked line, not both');
  assert.equal(await writable(page), 0);
  const whileBlocked = await botMessages(conversation);
  const blocked = await send('Hourly webinar sign-ups: 60');
  assert.deepEqual([blocked.status, blocked.sent, blocked.message], ['blocked', false, null]);
  const blockedTool = await botDm('--to', bob.member.id, '--body', 'Hourly webinar sign-ups: 61', '--id', 'signups-test-hour-4');
  assert.equal(blockedTool.code, 0, blockedTool.out);
  assert.match(blockedTool.out, new RegExp(`${bob.member.id}\\s+blocked`), blockedTool.out);
  assert.equal(await botMessages(conversation), whileBlocked, 'a blocked send writes nothing');

  // 6. Unblock: the read-only line is back and notes arrive again.
  assert.ok(await clickTool('Unblock'));
  await page.waitForSelector(`${OPEN} [data-bot-dm-readonly]`, { visible: true });
  const third = 'Hourly webinar sign-ups: 63';
  assert.equal((await send(third)).status, 'sent');
  await waitOpenText(page, third);
  assert.ok(!(await openText(page)).includes('sign-ups: 60'), 'the note sent while blocked never arrives');

  // Light theme, open conversation.
  await setTheme(page, 'light');
  await page.goto(`${base}/chat?dm=${conversation}`);
  await page.waitForSelector(`${OPEN} [data-bot-dm-readonly]`, { visible: true });
  await waitOpenText(page, third);
  await shot(page, 'desktop-light-conversation');
  await setTheme(page, 'dark');

  // 7. Phone (a fresh tab): a new note is unread in the list; the open conversation fits with the
  //    read-only line.
  const fourth = 'Hourly webinar sign-ups: 70';
  assert.equal((await send(fourth)).status, 'sent');
  const desktopPage = page;
  await desktopPage.close();
  page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`phone: ${e.message}`));
  page.setDefaultTimeout(60000 * scale);
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.goto(`${base}/chat?room=social`);
  const unreadButton = await page.waitForFunction(
    () => [...document.querySelectorAll('[data-unread-dms]')].find((e) => e.checkVisibility({ visibilityProperty: true })),
    { timeout: 90000 * scale, polling: 250 },
  );
  await unreadButton.asElement().tap();
  // The list is on screen: its heading is inside the window.
  await page.waitForFunction(
    (list) => {
      const a = document.querySelector(list);
      if (!a || !a.checkVisibility({ visibilityProperty: true })) return false;
      const h = a.querySelector('h2').getBoundingClientRect();
      return h.height > 0 && h.top >= 0 && h.bottom <= innerHeight;
    },
    { timeout: 20000 * scale, polling: 100 },
    LIST,
  );
  await waitRow(page, '1', fourth);
  assert.deepEqual(await botRow(page), { bot: 'bot', unread: '1', preview: fourth });
  assert.equal(await page.$(OPEN), null, 'the phone shows the list, no conversation is open yet');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'phone list: no sideways scroll');
  await shot(page, 'phone-list-unread');
  await page.evaluate((list) => {
    [...document.querySelectorAll(`${list} button`)]
      .find((b) => b.checkVisibility() && b.querySelector('[class*="itemText"]')?.textContent === 'Booker Bot')
      .click();
  }, LIST);
  await waitOpenText(page, fourth);
  await page.waitForSelector(`${OPEN} [data-bot-dm-readonly]`, { visible: true });
  assert.equal(await readOnlyLine(page), READ_ONLY);
  assert.equal(await writable(page), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'phone conversation: no sideways scroll');
  const line = await page.$eval(`${OPEN} [data-bot-dm-readonly]`, (e) => {
    const r = e.getBoundingClientRect();
    return { left: r.left, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight, clipped: e.scrollWidth > e.clientWidth };
  });
  assert.ok(line.left >= 0 && line.right <= line.width + 1 && line.bottom <= line.height + 1 && !line.clipped, `the read-only line is fully on screen: ${JSON.stringify(line)}`);
  await shot(page, 'phone-conversation');

  assert.deepEqual(errors, [], `page errors: ${errors.join('; ')}`);
  console.log('PASS chat bot DM browser: tool (sent, duplicate, not found, blocked, dry run), unread from Booker Bot, read-only line with no composer, API refusals, second note arrives, block and unblock, phone');
} finally {
  await browser.close();
}
