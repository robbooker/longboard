// #390 Booker Stock Club welcome email and one-tap sign-in, against the fixture on this test's own
// ports (localhost:3490, database 127.0.0.1:54490). Synthetic people, events and keys only; Stripe
// and Resend are answered by chat-members-join-preload.mjs (nothing leaves the machine; emails go
// to an outbox file). The Stripe events are signed here with stripe.webhooks.generateTestHeaderString.
//  - a signed $1 lifetime purchase sends exactly one "Welcome to the Booker Stock Club!" email with
//    one button to https://chat.robbooker.com/join/club/welcome?t=...; a resend of the event sends none;
//  - opening the link doesn't use it; its "Open the club chat" button signs in, the chat name is
//    filled in from Stripe, and the buyer lands in the Booker Stock Club room;
//  - the same link again says it was used and "Email me a new link" sends a fresh one;
//  - the thank-you page (/join/club?session_id=...) waits for the purchase, then signs a second
//    buyer in with one tap and nothing typed; the same session later only offers the code sign-in;
//  - the Members admin page shows the welcome as sent and "Resend welcome" sends another;
//  - (Liz, 12-18) the welcome's Inner Circle P.S.: signed out, /chat/upgrade?src=email's email
//    sign-in comes back to the page; the $99 checkout with another email is attached to the
//    member, sends Email 03 once to the account email, and the page then says "already in";
//    the opt-out link under the P.S. records a promotional opt-out only when its button is tapped.
//  - (#640) the member access reminders cron, 24 hours on: Reminder 01 to buyers with no club visit
//    since buying (a new buyer, and an existing account whose only visit was before buying), nothing
//    to one who visited after, nothing twice; the links sign them in; then no Reminder 02.
// CHAT_SHOT_DIR saves t390-email.png (the welcome email's HTML) and t390-welcome.png (the link's page).
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import Stripe from 'stripe';
import { signIn } from './browser-login.mjs';
const base = process.env.CHAT_TEST_URL || 'http://localhost:3490', fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54490';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR, SECRET = 'whsec_synthetic_members_test_secret_never_real';
const outbox = join(tmpdir(), `chat-members-outbox-${new URL(base).port}.jsonl`);
rmSync(outbox, { force: true });
const control = async (path, body = {}) => { const r = await fetch(fixture + '/test/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), text = await r.text(); assert.equal(r.status, 200, text); return JSON.parse(text); };
const sql = (text, args = []) => control('sql', { sql: text, args });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);
let seq = 0;
const event = (type, object) => ({ id: `evt_test_welcome_${++seq}`, object: 'event', type, created: now() + seq, livemode: false, api_version: '2026-09-30.endive', data: { object } });
const deliver = async payload => {
  const body = JSON.stringify(payload);
  const r = await fetch(`${base}/api/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET }) }, body });
  return { status: r.status, body: await r.json() };
};
const mails = to => (existsSync(outbox) ? readFileSync(outbox, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []).filter(m => m.to.includes(to));
const welcomeLink = mail => {
  const link = mail.text.match(/https:\/\/chat\.robbooker\.com\/join\/club\/welcome\?t=[A-Za-z0-9_-]{43}/)?.[0];
  assert(link, 'the welcome has a one-tap link to the club chat');
  // The same path on this test's server.
  return base + new URL(link).pathname + new URL(link).search;
};
const step = (page, value) => page.waitForSelector(`[data-welcome-state="${value}"]`, { timeout: 90000 });
const hydrated = page => page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => Object.keys(b).some(k => k.startsWith('__reactProps'))), { timeout: 90000 });
const clickText = (page, text) => page.evaluate(t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t)?.click(), text);
const pickNameAndGo = async page => {
  await page.waitForSelector('#join-name', { timeout: 20000 });
  const prefilled = await page.$eval('#join-name', e => e.value);
  await Promise.all([page.waitForNavigation({ timeout: 90000 }), page.click('button[type="submit"]')]);
  assert.match(page.url(), /\/chat\?room=club$/, page.url());
  const status = await page.evaluate(async () => (await fetch('/api/chat/gainers/table')).status);
  assert.equal(status, 200, 'the Gainers Table opens');
  return prefilled;
};

await sql(`insert into member_product_stripe_ids(stripe_id,product_key) values('price_clubtest1','booker-stock-club')`);
// Rob's real test: a $1 one-time purchase with lifetime access.
const purchase = (id, email, name, pi) => ({
  id, object: 'checkout.session', mode: 'payment', payment_status: 'paid', status: 'complete', amount_total: 100, currency: 'usd',
  customer: null, payment_intent: pi, customer_details: { email, name }, metadata: {},
});

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const desktop = { width: 1280, height: 860 };
const errors = [];
const fresh = async () => {
  const context = await browser.createBrowserContext(), page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewport(desktop);
  return { context, page };
};
try {
  // 1. The purchase sends one welcome, once.
  const paid = event('checkout.session.completed', purchase('cs_test_d1Dee2Welcome3Club4', 'Dee@Example.test', 'Dee Buyer', 'pi_test_dee'));
  assert.deepEqual((await deliver(paid)).body, { received: true, status: 'processed', outcome: 'granted:paid' });
  assert.deepEqual((await deliver(paid)).body, { received: true, status: 'duplicate', outcome: 'already_processed' });
  assert.equal(mails('dee@example.test').length, 1, 'exactly one welcome');
  const [welcome] = mails('dee@example.test');
  assert.equal(welcome.subject, 'Welcome to the Booker Stock Club!');
  assert.equal(welcome.from, 'Rob Booker <club@example.test>');
  assert.equal((welcome.html.match(/>Enter the Booker Stock Club &rarr;<\/a>/g) ?? []).length, 1, 'one button');
  assert.deepEqual(await sql(`select welcome_status s,welcome_kind k,welcome_attempts a from member_people where email='dee@example.test'`), [{ s: 'sent', k: 'club', a: 1 }]);
  const tokens = await sql(`select token_hash,purpose,consumed_at from member_welcome_tokens`);
  assert.equal(tokens.length, 1);
  assert(!welcome.text.includes(tokens[0].token_hash), 'only the hash is stored');
  const link = welcomeLink(welcome);
  if (shots) {
    const { context, page } = await fresh();
    await page.setViewport({ width: 720, height: 760 });
    await page.setContent(welcome.html, { waitUntil: 'load' });
    await page.screenshot({ path: `${shots}/t390-email.png`, fullPage: true });
    await context.close();
  }

  // 2. Opening the link (as a mail scanner would) leaves it unused; the button signs in.
  {
    const scanner = await fetch(link);
    assert.equal(scanner.status, 200);
    const { context, page } = await fresh();
    await page.goto(link);
    await step(page, 'ready');
    assert.match(await page.evaluate(() => document.body.innerText), /The #1 Stock of the Day\. My top stock to watch before the market opens, every trading day\./);
    assert.match(await page.evaluate(() => document.body.innerText), /January 30–31 Online Trading Workshop\./);
    assert.equal((await sql(`select count(*)::int n from member_welcome_tokens where consumed_at is not null`))[0].n, 0, 'opening never uses it');
    await hydrated(page);
    if (shots) { await sleep(300); await page.screenshot({ path: `${shots}/t390-welcome.png` }); }
    await clickText(page, 'Open the club chat');
    await step(page, 'name');
    assert.equal(await pickNameAndGo(page), 'Dee Buyer', 'the chat name comes from Stripe');
    const [dee] = await sql(`select p.chat_account_id,m.display_name from member_people p left join longboard_chat_members m on m.user_id=p.chat_account_id where p.email='dee@example.test'`);
    assert(dee.chat_account_id, 'linked to a new chat account');
    assert.equal(dee.display_name, 'Dee Buyer');
    await context.close();
  }

  // 3. The same link again: used; "Email me a new link" sends a fresh one.
  {
    const { context, page } = await fresh();
    await page.goto(link);
    await step(page, 'used');
    assert.match(await page.evaluate(() => document.body.innerText), /already used/);
    assert(await page.$('a[href="/join/club"]'), 'the code sign-in is offered');
    await hydrated(page);
    await clickText(page, 'Email me a new link');
    await step(page, 'sent');
    assert.equal(mails('dee@example.test').length, 2, 'a new link went to the purchase email');
    assert.notEqual(welcomeLink(mails('dee@example.test')[1]), link);
    await context.close();
  }

  // 4. The thank-you page: lands before Stripe's event, then one tap with nothing typed.
  const EVE = 'cs_test_e1Eve2Thanks3Club4Welcome';
  {
    const { context, page } = await fresh();
    await page.goto(`${base}/join/club?session_id=${EVE}`);
    await page.waitForSelector('[data-join-step="confirming"]', { timeout: 90000 });
    await sleep(1500);
    assert.equal((await deliver(event('checkout.session.completed', purchase(EVE, 'eve@example.test', 'Eve Early', 'pi_test_eve')))).body.outcome, 'granted:paid');
    await page.waitForSelector('[data-join-step="onetap"]', { timeout: 30000 });
    assert.equal(await page.$('#join-email'), null, 'no email to type');
    await clickText(page, 'Open the club chat');
    await page.waitForSelector('[data-join-step="name"]', { timeout: 20000 });
    assert.equal(await pickNameAndGo(page), 'Eve Early');
    assert.equal((await sql(`select count(*)::int n from member_welcome_tokens where checkout_session_id=$1 and consumed_at is not null`, [EVE]))[0].n, 1);
    await context.close();
  }
  // The same session in another browser: no second one-tap sign-in, the code sign-in instead.
  {
    const { context, page } = await fresh();
    await page.goto(`${base}/join/club?session_id=${EVE}`);
    await page.waitForSelector('[data-join-step="email"]', { timeout: 90000 });
    assert.equal(await page.$eval('#join-email', e => e.value), 'eve@example.test');
    const tries = await page.evaluate(async s => (await fetch('/api/members/join/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: s }) })).status, EVE);
    assert.equal(tries, 409, 'the session already signed in');
    await context.close();
  }

  // 5. The Members admin page shows the welcome and resends it.
  await sql(`update profiles set role='admin' where email='alice@example.test'`);
  await sql(`insert into chat_member_managers(user_id, added_by) select id, id from profiles where email='alice@example.test' on conflict do nothing`);
  {
    const { context, page } = await fresh();
    await signIn(page, base, 'alice@example.test');
    await page.goto(`${base}/admin/members`);
    await page.waitForSelector('input[aria-label="Search by name or email"]', { timeout: 90000 });
    await page.type('input[aria-label="Search by name or email"]', 'dee@example.test');
    await page.waitForSelector('[data-member-result]', { timeout: 20000 });
    await page.click('[data-member-result]');
    await page.waitForSelector('[data-member-card] [data-welcome="sent"]', { timeout: 20000 });
    assert.match(await page.$eval('[data-member-card] [data-welcome]', e => e.textContent), /Welcome sent/i);
    await page.evaluate(() => [...document.querySelectorAll('[data-member-card] button')].find(b => b.textContent.includes('Resend welcome'))?.click());
    await page.waitForSelector('[role="dialog"]', { timeout: 10000 });
    await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Send welcome')?.click());
    for (let i = 0; i < 100 && mails('dee@example.test').length < 3; i++) await sleep(200);
    assert.equal(mails('dee@example.test').length, 3, 'the admin resend went out');
    assert.deepEqual(await sql(`select welcome_status s,welcome_attempts a from member_people where email='dee@example.test'`), [{ s: 'sent', a: 2 }]);
    await context.close();
  }

  // 6. Liz, 12-18: the Inner Circle upgrade from the welcome's P.S. Dee's Email 01 carries the P.S.
  // and its opt-out line; signed out, the upgrade page's email sign-in comes back to the page (same
  // src); the buy link names her member record; she pays with another email; Email 03 goes to her
  // account email only, once; the page then says she's already in.
  const [deeRow] = await sql(`select id from member_people where email='dee@example.test'`);
  assert.match(welcome.text, /P\.S\. With the Inner Circle/);
  assert.match(welcome.text, /https:\/\/chat\.robbooker\.com\/chat\/upgrade\?src=email/);
  const optOut = welcome.text.match(/Unsubscribe from promotional emails: (https:\/\/chat\.robbooker\.com\/members\/unsubscribe\?t=\S+)/)?.[1];
  assert(optOut, 'the opt-out line is under the P.S.');
  assert(!optOut.includes('dee'), 'no email in the opt-out link');
  assert.equal(welcome.headers?.['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  {
    const { context, page } = await fresh();
    await page.goto(`${base}/chat/upgrade?src=email`);
    await page.waitForSelector('[data-upgrade-state="sign_in"]', { timeout: 90000 });
    const emailSignIn = await page.$eval('a[href^="/join/club?next="]', a => a.getAttribute('href'));
    assert.equal(emailSignIn, '/join/club?next=%2Fchat%2Fupgrade%3Fsrc%3Demail');
    await page.goto(base + emailSignIn);
    await page.waitForSelector('#join-email', { timeout: 90000 });
    await page.type('#join-email', 'dee@example.test');
    const before = mails('dee@example.test').length;
    await page.click('button[type="submit"]');
    await page.waitForSelector('[data-join-step="code"]', { timeout: 20000 });
    assert.equal(mails('dee@example.test').length, before + 1, 'a sign-in code went out');
    const code = mails('dee@example.test').at(-1).text.match(/\b(\d{8})\b/)?.[1];
    assert(code, 'the code email has an eight-digit code');
    await page.type('#join-code', code);
    // Dee already has a chat name: straight back to the upgrade page, same source.
    await Promise.all([page.waitForNavigation({ timeout: 90000 }), page.click('button[type="submit"]')]);
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, '/chat/upgrade?src=email', page.url());
    await page.waitForSelector('[data-upgrade-state="buy"]', { timeout: 90000 });
    const buy = new URL(await page.$eval('a[data-upgrade-buy]', a => a.href));
    // The one-time link until midnight Central into January 1, 2027, then the yearly one (lib/members/clubPricing.ts).
    assert.equal(buy.origin + buy.pathname, Date.now() < Date.parse('2027-01-01T06:00:00Z') ? 'https://buy.stripe.com/6oU8wP9mJgI55PM0yy4Vy08' : 'https://buy.stripe.com/6oUdR956tajH5PM1CC4Vy0a');
    assert.equal(buy.searchParams.get('client_reference_id'), `icup_${deeRow.id}_email`);

    // The chat's sidebar: "Upgrade to Inner Circle" is the last row in Apps, after the apps she has,
    // and goes to the upgrade page (no price in its name). Folding Apps puts it away with the rest.
    const UPGRADE_ROW = '#chat-room-navigation a[data-chat-app-link="inner-circle-upgrade"]';
    const appsRows = () => page.$$eval('#chat-room-navigation a[data-chat-app], #chat-room-navigation a[data-chat-app-link]', a => a.filter(e => e.checkVisibility()).map(e => [e.dataset.chatApp ?? e.dataset.chatAppLink, e.textContent.trim(), e.getAttribute('href')]));
    await page.goto(`${base}/chat?room=club`);
    await page.waitForSelector(UPGRADE_ROW, { visible: true, timeout: 90000 });
    const rowsBefore = await appsRows();
    assert.deepEqual(rowsBefore.at(-1), ['inner-circle-upgrade', 'Upgrade to Inner Circle', '/chat/upgrade?src=app'], 'the upgrade row is last in Apps');
    // Before it: the apps she has, then the Goal Grid row (a link to a page of its own, like this one).
    assert.deepEqual(rowsBefore.at(-2), ['goal-grid', 'Goal Grid', '/chat/goal-grid'], 'the Goal Grid row stands just before it');
    assert(rowsBefore.length > 2 && rowsBefore.slice(0, -2).every(r => r[2].startsWith('/chat?page=')), 'her apps come first, unchanged');
    assert.equal(await page.$eval(UPGRADE_ROW, a => a.getAttribute('aria-current')), null, 'not the current item in the chat');
    const sameBox = await page.evaluate(sel => { const a = document.querySelector(sel).getBoundingClientRect(), b = document.querySelector('#chat-room-navigation a[data-chat-app]').getBoundingClientRect(); return [a.height === b.height, a.left === b.left, a.width === b.width]; }, UPGRADE_ROW);
    assert.deepEqual(sameBox, [true, true, true], 'drawn like the other Apps rows');
    const appsFold = '#chat-room-navigation [data-sidebar-group="apps"] button';
    await page.waitForFunction(sel => { const b = document.querySelector(sel); return !!b && Object.keys(b).some(k => k.startsWith('__reactProps')); }, { timeout: 90000 }, appsFold);
    await page.click(appsFold);
    await page.waitForFunction(sel => !document.querySelector(sel), { timeout: 20000 }, UPGRADE_ROW);
    await page.click(appsFold);
    await page.waitForSelector(UPGRADE_ROW, { visible: true, timeout: 20000 });
    await Promise.all([page.waitForNavigation({ timeout: 90000 }), page.click(UPGRADE_ROW)]);
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, '/chat/upgrade?src=app', page.url());
    await page.waitForSelector('[data-upgrade-state="buy"]', { timeout: 90000 });

    // Stripe: the $99 checkout, paid with Dee's work email.
    const mailsBefore = mails('dee@example.test').length;
    const upgrade = { ...purchase('cs_test_u1DeeUpgrade2Work3Email', 'Dee.Work@Example.test', 'Dee At Work', 'pi_test_dee_upgrade'), amount_total: 9900, client_reference_id: `icup_${deeRow.id}_email` };
    const paidUp = event('checkout.session.completed', upgrade);
    assert.deepEqual((await deliver(paidUp)).body, { received: true, status: 'processed', outcome: 'granted:paid' });
    assert.deepEqual((await deliver(paidUp)).body, { received: true, status: 'duplicate', outcome: 'already_processed' });
    await deliver(event('checkout.session.completed', upgrade)); // the same checkout under a new event id
    const sent = mails('dee@example.test').slice(mailsBefore);
    assert.deepEqual(sent.map(m => m.subject), ['You’re in the Inner Circle!'], 'Email 03 only, once, no club welcome');
    assert.equal(mails('dee.work@example.test').length, 0, 'nothing to the checkout email');
    assert.deepEqual(await sql(`select person_id=$1 mine,product_key p,source s,checkout_email c,upgrade_email_status u from member_purchases where stripe_checkout_session_id='cs_test_u1DeeUpgrade2Work3Email'`, [deeRow.id]),
      [{ mine: true, p: 'bsc-inner-circle', s: 'email', c: 'dee.work@example.test', u: 'sent' }]);
    assert.equal((await sql(`select count(*)::int n from member_people where email='dee.work@example.test'`))[0].n, 0, 'no new person for the work email');
    assert.equal((await sql(`select count(*)::int n from member_entitlements where person_id=$1 and entitlement_key='bsc-inner-circle' and revoked_at is null`, [deeRow.id]))[0].n, 1, 'the Inner Circle is on her account');

    // Back on the page: already in, no buy button.
    await page.goto(`${base}/chat/upgrade?src=email`);
    await page.waitForSelector('[data-upgrade-state="already"]', { timeout: 90000 });
    assert.equal(await page.$('a[data-upgrade-buy]'), null);
    // And the chat no longer offers the upgrade: her Apps are there, the row is not.
    await page.goto(`${base}/chat?room=club`);
    await page.waitForSelector('#chat-room-navigation a[data-chat-app]', { visible: true, timeout: 90000 });
    assert.equal(await page.$(UPGRADE_ROW), null, 'no upgrade row once she has the Inner Circle');
    assert((await appsRows()).some(r => r[0] === 'big-trades'), 'her Inner Circle app is listed instead');
    await context.close();
  }

  // 7. The opt-out link under the P.S.: opening it changes nothing; the button records it.
  {
    const { context, page } = await fresh();
    await page.goto(base + new URL(optOut).pathname + new URL(optOut).search);
    await page.waitForSelector('[data-view="ready"]', { timeout: 90000 });
    assert.equal((await sql(`select promo_opted_out_at is null n from member_people where email='dee@example.test'`))[0].n, true, 'opening it changes nothing');
    await hydrated(page);
    await page.click('button[type="submit"]');
    await page.waitForSelector('[data-view="done"]', { timeout: 20000 });
    assert.equal((await sql(`select promo_opted_out_at is not null n from member_people where email='dee@example.test'`))[0].n, true, 'recorded');
    await context.close();
  }
  // 8. Liz, 12-18: a purchase sends its welcome whether or not the buyer has a chat account. Eve
  // signed in from the thank-you page (step 4); she buys again: one welcome for that purchase,
  // none on replays, her one chat account, and the link signs that account in. A purchase recorded
  // before per-purchase welcomes (status null) is never emailed.
  {
    assert.deepEqual(await sql(`select welcome_email_status s,welcome_email_attempts a from member_purchases where stripe_checkout_session_id=$1`, [EVE]), [{ s: 'sent', a: 1 }]);
    const [eveBefore] = await sql(`select id,chat_account_id from member_people where email='eve@example.test'`);
    assert(eveBefore.chat_account_id, 'Eve already has a chat account');
    const before = mails('eve@example.test').length;
    const AGAIN = 'cs_test_e2Eve3Again4Club5Welcome';
    const again = event('checkout.session.completed', purchase(AGAIN, 'eve@example.test', 'Eve Early', 'pi_test_eve_again'));
    assert.deepEqual((await deliver(again)).body, { received: true, status: 'processed', outcome: 'granted:paid' });
    assert.deepEqual((await deliver(again)).body, { received: true, status: 'duplicate', outcome: 'already_processed' });
    await deliver(event('checkout.session.completed', purchase(AGAIN, 'eve@example.test', 'Eve Early', 'pi_test_eve_again'))); // the same checkout under a new event id
    const sent = mails('eve@example.test').slice(before);
    assert.deepEqual(sent.map(m => m.subject), ['Welcome to the Booker Stock Club!'], 'one welcome for the new purchase, though she has a chat account');
    assert.deepEqual(await sql(`select welcome_email_status s,welcome_email_attempts a from member_purchases where stripe_checkout_session_id=$1`, [AGAIN]), [{ s: 'sent', a: 1 }]);
    assert.deepEqual(await sql(`select welcome_status s,welcome_kind k from member_people where email='eve@example.test'`), [{ s: 'sent', k: 'club' }]);
    // An older purchase (status null, as every purchase before this change): nothing, whatever arrives.
    await sql(`update member_purchases set welcome_email_status=null where stripe_checkout_session_id=$1`, [EVE]);
    await deliver(event('checkout.session.completed', purchase(EVE, 'eve@example.test', 'Eve Early', 'pi_test_eve')));
    assert.equal(mails('eve@example.test').length, before + 1, 'an already-recorded purchase is never emailed');
    assert.deepEqual(await sql(`select welcome_email_status s from member_purchases where stripe_checkout_session_id=$1`, [EVE]), [{ s: null }]);
    // The link signs her existing account in: no name step, no second account.
    const { context, page } = await fresh();
    await page.goto(welcomeLink(sent[0]));
    await step(page, 'ready');
    await hydrated(page);
    await Promise.all([page.waitForNavigation({ timeout: 90000 }), clickText(page, 'Open the club chat')]);
    assert.match(page.url(), /\/chat\?room=club$/, page.url());
    assert.deepEqual(await sql(`select id,chat_account_id from member_people where email='eve@example.test'`), [eveBefore], 'the same person and chat account');
    assert.equal(mails('eve@example.test').length, before + 1, 'signing in sends nothing');
    await context.close();
  }
  // 9. #640 member access reminders (Liz, 12-16). 25 hours after the purchases: Dee opened the club
  // after buying (nothing); Eve had her chat account before and opened the club only before buying
  // (Reminder 01, its one-tap link signs her existing account in); Fay bought and never came in
  // (Reminder 01 from "Booker Stock Club"). A second run sends nothing. Fay's link signs her in,
  // her club room open is recorded by the chat itself, and then no Reminder 02.
  {
    const cron = async (query = '') => {
      const r = await fetch(`${base}/api/cron/member-access-reminders${query}`, { headers: { authorization: 'Bearer synthetic-local-cron' } });
      const body = await r.json();
      assert.equal(r.status, 200, JSON.stringify(body));
      return body;
    };
    assert.equal((await fetch(`${base}/api/cron/member-access-reminders`)).status, 401, 'cron secret required');
    const FAY = 'cs_test_f1Fay2Never3Signed4In';
    assert.equal((await deliver(event('checkout.session.completed', purchase(FAY, 'fay@example.test', 'Fay Later', 'pi_test_fay')))).body.outcome, 'granted:paid');
    assert.equal(mails('fay@example.test').length, 1, 'her welcome');
    // Live-mode club purchases, made 25 hours ago (the test events are test mode).
    const hoursAgo = h => new Date(Date.now() - h * 3600_000).toISOString();
    await sql(`update member_purchases set livemode=true, created_at=$1 where product_key='booker-stock-club' and parent_purchase_id is null`, [hoursAgo(25)]);
    // Club room opens on record: Dee after her purchase, Eve only before hers.
    const [deeAcct] = await sql(`select chat_account_id a from member_people where email='dee@example.test'`);
    const [eveAcct] = await sql(`select chat_account_id a from member_people where email='eve@example.test'`);
    await sql(`delete from chat_feature_usage_daily where feature='room:club'`);
    const visitAt = (account, at) => sql(`insert into chat_feature_usage_daily(day,account_id,feature,opens,first_at,last_at) values(($2::timestamptz at time zone 'America/Chicago')::date,$1,'room:club',1,$2,$2)`, [account, at]);
    await visitAt(deeAcct.a, hoursAgo(1));
    await visitAt(eveAcct.a, hoursAgo(26));
    const dry = await cron('?dry=1');
    assert.deepEqual([dry.dry, dry.quietHours, dry.due, dry.visited], [true, false, { access_1: 2, access_2: 0 }, 1], JSON.stringify(dry));
    assert.equal((await sql(`select count(*)::int n from member_access_reminders`))[0].n, 0, 'the dry run writes nothing');
    const live = await cron();
    assert.deepEqual([live.sending, live.sent], [true, { access_1: 2, access_2: 0 }], JSON.stringify(live));
    assert.equal((await cron()).sent.access_1, 0, 'a second run sends nothing');
    const key = m => m.subject === 'Here’s your key to the Booker Stock Club.';
    assert.equal(mails('dee@example.test').filter(key).length, 0, 'opened the club after buying: nothing');
    const [eveReminder, ...eveMore] = mails('eve@example.test').filter(key);
    assert(eveReminder && !eveMore.length, 'an existing account with no club visit since buying: one Reminder 01');
    const reminders = mails('fay@example.test').slice(1);
    assert.deepEqual(reminders.map(m => [m.subject, m.from]), [['Here’s your key to the Booker Stock Club.', 'Booker Stock Club <club@example.test>']]);
    assert.match(reminders[0].text, /I’m excited to have you in the Booker Stock Club!/);
    assert.match(reminders[0].text, /I love the heck out of you,\n\nRob/);
    const [row] = await sql(`select r.reminder_key k, r.status s, t.consumed_at is null unused from member_access_reminders r join member_people p on p.id=r.person_id join member_welcome_tokens t on t.token_hash=r.token_hash where p.email='fay@example.test'`);
    assert.deepEqual(row, { k: 'access_1', s: 'sent', unused: true }, 'the row holds the hash of the link it sent');
    if (shots) {
      const { context, page } = await fresh();
      await page.setViewport({ width: 720, height: 760 });
      await page.setContent(reminders[0].html, { waitUntil: 'load' });
      await page.screenshot({ path: `${shots}/t640-reminder-1.png`, fullPage: true });
      await context.close();
    }
    // Eve's link signs her existing chat account in: no name step, no second account.
    {
      const { context, page } = await fresh();
      await page.goto(welcomeLink(eveReminder));
      await step(page, 'ready');
      await hydrated(page);
      await Promise.all([page.waitForNavigation({ timeout: 90000 }), clickText(page, 'Open the club chat')]);
      assert.match(page.url(), /\/chat\?room=club$/, page.url());
      assert.deepEqual(await sql(`select chat_account_id a from member_people where email='eve@example.test'`), [eveAcct], 'the same chat account');
      await context.close();
    }
    // Fay's link signs her in and lands in the club room; the chat records that open itself.
    {
      const { context, page } = await fresh();
      await page.goto(welcomeLink(reminders[0]));
      await step(page, 'ready');
      await hydrated(page);
      await clickText(page, 'Open the club chat');
      await step(page, 'name');
      assert.equal(await pickNameAndGo(page), 'Fay Later');
      const opened = async () => (await sql(`select count(*)::int n from chat_feature_usage_daily u join member_people p on p.chat_account_id=u.account_id where p.email='fay@example.test' and u.feature='room:club'`))[0].n;
      for (let i = 0; i < 60 && !(await opened()); i++) await sleep(250);
      await context.close();
      for (let i = 0; i < 40 && !(await opened()); i++) await sleep(250);
      assert.equal(await opened(), 1, 'her club room open is on record');
    }
    assert.equal((await sql(`select count(*)::int n from member_access_reminders r join member_welcome_tokens t on t.token_hash=r.token_hash where t.consumed_at is not null`))[0].n, 2, 'both signed in from their reminders');
    // 48 hours after the purchase, a day after 01: both opened the club since, so no 02.
    await sql(`update member_purchases set created_at=$1 where product_key='booker-stock-club' and parent_purchase_id is null`, [hoursAgo(49)]);
    await sql(`update member_access_reminders set sent_at=$1`, [hoursAgo(25)]);
    const after = await cron();
    assert.deepEqual([after.sent, after.visited], [{ access_1: 0, access_2: 0 }, 3], JSON.stringify(after));
    assert.equal(mails('fay@example.test').length, 2, 'no Reminder 02 after opening the club');
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log('chat-members-welcome: ok');
} finally {
  await browser.close();
  rmSync(outbox, { force: true });
}
