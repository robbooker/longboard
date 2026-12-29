// #384 Booker Stock Club: Stripe -> members tables -> chat access, against the fixture on this
// test's own ports (localhost:3384, database 127.0.0.1:54384). Synthetic people, events and keys
// only; Stripe and Resend are answered by chat-members-join-preload.mjs (nothing leaves the
// machine). The Stripe events are signed here with stripe.webhooks.generateTestHeaderString.
//  - the webhook refuses unsigned and wrongly signed deliveries, and a resend does nothing;
//  - the thank-you link (/join/club?session_id=...) says "We're confirming your purchase…" until the
//    checkout event arrives, then offers the purchase email; the emailed code signs in, the buyer
//    picks a chat name and lands in the Booker Stock Club room (since 12-17): Gainers, Gainers Table, News Feed and
//    Reader (#385), nothing else;
//  - a wrong code is refused; a Longboard member's email is sent to the Longboard sign-in;
//  - canceling the subscription ends the access at once;
//  - a chargeback switches off only the disputed purchase, emails the team, and a win restores it;
//  - the admin page: signed out and non-admins are refused; an admin sees the buyer's purchase and
//    access, grants an entitlement by hand and revokes one.
// CHAT_SHOT_DIR saves t384-join.png (confirming), t384-join-code.png and t384-admin.png.
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import Stripe from 'stripe';
import { signIn } from './browser-login.mjs';
const base = process.env.CHAT_TEST_URL || 'http://localhost:3384', fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54384';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR, SECRET = 'whsec_synthetic_members_test_secret_never_real';
const outbox = join(tmpdir(), `chat-members-outbox-${new URL(base).port}.jsonl`);
rmSync(outbox, { force: true });
const control = async (path, body = {}) => { const r = await fetch(fixture + '/test/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), text = await r.text(); assert.equal(r.status, 200, text); return JSON.parse(text); };
const sql = (text, args = []) => control('sql', { sql: text, args });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);
let seq = 0;
const event = (type, object) => ({ id: `evt_test_members_${++seq}`, object: 'event', type, created: now() + seq, livemode: false, api_version: '2026-09-30.endive', data: { object } });
const deliver = async (payload, { secret = SECRET, sign = true } = {}) => {
  const body = JSON.stringify(payload);
  const headers = { 'content-type': 'application/json' };
  if (sign) headers['stripe-signature'] = Stripe.webhooks.generateTestHeaderString({ payload: body, secret });
  const r = await fetch(`${base}/api/stripe/webhook`, { method: 'POST', headers, body });
  return { status: r.status, body: await r.json() };
};
const lastCode = to => {
  const mails = readFileSync(outbox, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(m => m.to.includes(to));
  assert(mails.length, `an email went to ${to}`);
  const code = mails.at(-1).text.match(/\b(\d{8})\b/)?.[1];
  assert(code, 'the email has an eight-digit code');
  assert.match(mails.at(-1).subject, /Booker Stock Club/);
  return code;
};
const visibleText = page => page.evaluate(() => document.body.innerText);

// The club's Stripe price -> our product, the way it's set up after merge.
await sql(`insert into member_product_stripe_ids(stripe_id,product_key) values('price_clubtest1','booker-stock-club')`);
const SESSION = 'cs_test_a1Bea2Buyer3Club4Members5';
const checkout = {
  id: SESSION, object: 'checkout.session', mode: 'subscription', payment_status: 'paid', status: 'complete',
  amount_total: 2900, currency: 'usd', customer: 'cus_test_bea', subscription: 'sub_test_bea',
  customer_details: { email: 'Bea@Example.test', name: 'Bea Buyer' }, metadata: {},
};

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const desktop = { width: 1280, height: 860 };
try {
  // 1. The webhook only takes Stripe's signature.
  assert.equal((await deliver(event('checkout.session.completed', checkout), { sign: false })).status, 400, 'unsigned');
  assert.equal((await deliver(event('checkout.session.completed', checkout), { secret: 'whsec_wrong' })).status, 400, 'wrong secret');
  assert.equal((await sql(`select count(*)::int n from member_people`))[0].n, 0, 'nothing was written');

  // 1b. The waiting page when its checks are refused for coming too often (429): it stops asking
  // at once, says so calmly, and "Check again" works once the limit has cleared. The 429 is
  // answered here, in the browser, so the test need not make 120 real checks.
  {
    const ctx = await browser.createBrowserContext(), wait = await ctx.newPage();
    let refuse = true, asked = 0;
    await wait.setRequestInterception(true);
    wait.on('request', r => {
      if (!r.url().includes('/api/members/join/status')) return r.continue();
      asked++;
      return refuse ? r.respond({ status: 429, contentType: 'application/json', body: '{"error":"too_many_requests"}' }) : r.continue();
    });
    await wait.goto(`${base}/join/club?email=waiting@example.test`);
    await wait.waitForSelector('[data-join-step="limited"]', { timeout: 90000 });
    const said = await visibleText(wait);
    assert.match(said, /Please wait a few minutes/);
    assert.match(said, /Your payment is not affected\. Wait a few minutes, then press Check again\./);
    assert.doesNotMatch(said, /Still confirming|Something went wrong/);
    const first = asked;
    await sleep(6000);
    assert.equal(asked, first, 'no more checks are made after the refusal');
    const again = () => wait.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Check again').click());
    // Still over the limit: one more check, the same message.
    await again();
    await wait.waitForFunction(() => document.querySelector('[data-join-step]')?.dataset.joinStep === 'limited', { timeout: 20000 });
    assert.equal(asked, first + 1, 'Check again makes one check');
    // The limit has cleared: Check again goes back to waiting for the purchase, and keeps checking.
    refuse = false;
    await again();
    await wait.waitForSelector('[data-join-step="confirming"]', { timeout: 20000 });
    await sleep(6000);
    assert.equal(await wait.$eval('[data-join-step]', e => e.dataset.joinStep), 'confirming');
    assert(asked >= first + 3, 'checking carries on');
    await ctx.close();
  }

  // 2. The thank-you button lands before Stripe's event: "confirming".
  const context = await browser.createBrowserContext(), page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewport(desktop);
  await page.goto(`${base}/join/club?session_id=${SESSION}`);
  await page.waitForSelector('[data-join-step="confirming"]', { timeout: 90000 });
  await page.waitForFunction(() => document.body.innerText.includes('We’re confirming your purchase…'), { timeout: 30000 });
  if (shots) { await sleep(300); await page.screenshot({ path: `${shots}/t384-join.png` }); }
  await sleep(3000);
  assert.equal(await page.$eval('[data-join-step]', e => e.dataset.joinStep), 'confirming', 'still confirming while the event is on its way');

  // 3. Stripe's event arrives (once, then again): the page moves on with the purchase email.
  const paid = event('checkout.session.completed', checkout);
  assert.deepEqual((await deliver(paid)).body, { received: true, status: 'processed', outcome: 'granted:active' });
  assert.deepEqual((await deliver(paid)).body, { received: true, status: 'duplicate', outcome: 'already_processed' });
  const [person] = await sql(`select id,email,name,stripe_customer_id,chat_account_id from member_people`);
  assert.deepEqual({ ...person, id: undefined }, { id: undefined, email: 'bea@example.test', name: 'Bea Buyer', stripe_customer_id: 'cus_test_bea', chat_account_id: null });
  const purchases = await sql(`select product_key,kind,status,stripe_price_id,current_period_end>now()+interval '28 days' renews from member_purchases`);
  assert.deepEqual(purchases, [{ product_key: 'booker-stock-club', kind: 'subscription', status: 'active', stripe_price_id: 'price_clubtest1', renews: true }], 'line items and the subscription were read from (fake) Stripe');
  assert.deepEqual((await sql(`select entitlement_key k from member_entitlements order by 1`)).map(r => r.k), ['club-room', 'gainers', 'reader']);
  // #390: a fresh checkout offers the one-tap sign-in (chat-members-welcome tests it); this test
  // takes the code sign-in a returning member on a new device would use.
  await page.waitForSelector('[data-join-step="onetap"]', { timeout: 20000 });
  await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Use a sign-in code instead').click());
  await page.waitForSelector('[data-join-step="email"]', { timeout: 20000 });
  assert.equal(await page.$eval('#join-email', e => e.value), 'bea@example.test', 'the purchase email is filled in');

  // 4. The code: a wrong one is refused, the emailed one signs in.
  await page.click('button[type="submit"]');
  await page.waitForSelector('[data-join-step="code"]', { timeout: 20000 });
  const code = lastCode('bea@example.test');
  assert.equal(await page.$eval('label[for="join-code"]', e => e.textContent), 'Eight-digit code');
  assert.equal(await page.$eval('#join-code', e => e.autocomplete), 'one-time-code');
  const clearCode = async () => { await page.click('#join-code', { clickCount: 3 }); await page.keyboard.press('Backspace'); };
  const submitDisabled = () => page.$eval('button[type="submit"]', b => b.disabled);
  // Too short to be a code of either length: nothing to send.
  await page.type('#join-code', '1234567');
  assert.equal(await submitDisabled(), true, 'seven digits cannot be sent');
  await clearCode();
  // An older, shorter code from an email sent before codes grew: told what a code looks like.
  await page.type('#join-code', code.slice(0, 6));
  assert.equal(await submitDisabled(), false);
  await page.click('button[type="submit"]');
  await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent === 'Codes are eight digits. Enter all eight, or send yourself a new one.', { timeout: 20000 });
  assert.deepEqual(await sql(`select attempts from member_login_codes where email='bea@example.test' order by created_at desc limit 1`), [{ attempts: 0 }], 'the shorter entry does not use up a try');
  await clearCode();
  await page.type('#join-code', code === '00000000' ? '11111111' : '00000000');
  await page.click('button[type="submit"]');
  await page.waitForFunction(() => /isn.t right/.test(document.querySelector('[role="alert"]')?.textContent ?? ''), { timeout: 20000 });
  await clearCode();
  // Typed or pasted with a space, a dash or extra digits: only the first eight digits are kept.
  await page.type('#join-code', `${code.slice(0, 4)} ${code.slice(4)}-99`);
  assert.equal(await page.$eval('#join-code', e => e.value), code);
  if (shots) await page.screenshot({ path: `${shots}/t384-join-code.png` });
  await page.click('button[type="submit"]');
  await page.waitForSelector('[data-join-step="name"]', { timeout: 20000 });
  const [linked] = await sql(`select chat_account_id from member_people where email='bea@example.test'`);
  assert(linked.chat_account_id, 'the person is linked to the new chat account');
  await page.type('#join-name', 'Bea Buyer');
  await Promise.all([page.waitForNavigation({ timeout: 90000 }), page.click('button[type="submit"]')]);
  assert.match(page.url(), /\/chat\?room=club$/, page.url());
  await page.waitForFunction(() => [...document.querySelectorAll('#chat-room-navigation')].some(e => e.checkVisibility()), { timeout: 90000 });
  await page.waitForSelector('a[data-chat-gainers-table]', { visible: true, timeout: 60000 });
  // Open rows (not the locked ones every member sees for rooms they don't have).
  const open = await page.evaluate(() => { const nav = [...document.querySelectorAll('#chat-room-navigation')].find(e => e.checkVisibility()); return [...nav.querySelectorAll('a:not([data-locked])')].filter(a => a.checkVisibility()).map(a => (a.querySelector('[data-initials]')?.nextElementSibling?.firstChild?.textContent ?? a.textContent).trim()); });
  assert(!open.includes('SOL Alerts'), 'Club alone does not grant SOL Alerts');
  // #385/#386/#546: club buyer sees Booker Stock Club (Alerts + Webinars, Recordings, Research), Gainers (Alerts, Gainers Table, News Feed), Free Area (Public Webinar), and Apps (Reader, Gainer Balloons, Superstar Shorts, Games (the Crossword is inside it), and the club apps Free Willy Indicator and The $5,000 Project; Big Trades is Inner Circle only), then the Goal Grid link and the Upgrade to Inner Circle link, last, for a club member without it.
  assert.deepEqual(open.filter(n => n !== 'Features' && n !== 'FAQ'), ['Alerts + Webinars', 'Recordings', 'Research', 'Alerts', 'Gainers Table', 'News Feed', 'Public Webinar', 'Reader', 'Gainer Balloons', 'Superstar Shorts', 'Games', 'Free Willy Indicator', 'The $5,000 Project', 'Goal Grid', 'Upgrade to Inner Circle'], open.join(' | '));
  // The Goal Grid row is there because she can open the page: a club member is a real member, and the page's own rule lets her in (no redirect back to the chat).
  assert.deepEqual(await page.evaluate(async () => { const r = await fetch('/chat/goal-grid', { redirect: 'manual' }); return [r.type, r.status]; }), ['basic', 200], 'a club member can open the Goal Grid page its row links to');
  // #546: Booker Stock Club heading holds club and club-recordings (webinars retired from menus).
  const club = await page.evaluate(() => { const nav = [...document.querySelectorAll('#chat-room-navigation')].find(e => e.checkVisibility()); const text = nav.innerText.replace(/\s+/g, ' ');
    return { headingThenRows: /Booker Stock Club.*Alerts \+ Webinars.*Recordings/.test(text), rooms: [...nav.querySelectorAll('a[href*="room="]:not([data-locked])')].filter(a => a.checkVisibility() && /club/.test(a.href)).map(a => new URL(a.href).searchParams.get('room')) }; });
  assert.deepEqual(club, { headingThenRows: true, rooms: ['club', 'club-recordings'] });
  // #541/#546 round 3: a club buyer does not have the Rockwell rooms (zero open Rockwell rows;
  // Rockwell Team shows only as a locked sold product linking to /chat/access?product=rockwell,
  // and /api/chat?room=rockwell is refused with 403).
  assert.equal(await page.$('a[href="/chat?page=rockwell-journal"]'), null, "No Journal for club-only buyers");
  const rockwellState = await page.evaluate(() => {
    const nav = [...document.querySelectorAll('#chat-room-navigation')].find(e => e.checkVisibility());
    const heading = nav.querySelector('[data-sidebar-fold="rockwell"]');
    const openRockwell = [...nav.querySelectorAll('a[href*="room=rockwell"]:not([data-locked])')].filter(a => a.checkVisibility()).length;
    const lockedAccess = [...nav.querySelectorAll('a[href="/chat/access?product=rockwell"][data-locked="true"]')].filter(a => a.checkVisibility()).length;
    return { heading: !!heading, more: !!nav.querySelector('[data-sidebar-fold="more"]'),
      lockedLabels: [...nav.querySelectorAll('a[data-locked][href^="/chat/access?product="]')].map(a => a.textContent.trim()), openRockwell, lockedAccess };
  });
  assert.deepEqual(rockwellState, { heading: false, more: true, lockedLabels: ['LB Boardroom', 'SS Mastermind', 'IC Short Sellers', 'Rockwell Team', 'The Options Guy'], openRockwell: 0, lockedAccess: 1 }, 'Rockwell Team is strictly locked for a club buyer');
  assert.equal(await page.evaluate(async () => (await fetch('/api/chat?room=rockwell')).status), 403, 'and the room itself is refused');
  await (await page.$('a[data-chat-gainers-table]')).click();
  await page.waitForSelector('[data-gainers-table]', { visible: true, timeout: 30000 });
  const status = path => page.evaluate(async p => (await fetch(p)).status, path);
  assert.equal(await status('/api/chat/gainers/table'), 200, 'the Gainers Table opens');
  assert.equal(await status('/api/chat/history?room=gainers'), 200, 'the Gainers room reads');
  assert.equal(await status('/api/chat/history?room=social'), 403, 'Social does not');
  assert.equal((await sql(`select display_name from longboard_chat_members where user_id=$1`, [linked.chat_account_id]))[0].display_name, 'Bea Buyer');
  // Going back to the join page when signed in goes straight to the room.
  await page.goto(`${base}/join/club`);
  assert.match(page.url(), /\/chat\?room=club$/);

  // 5. Canceling the subscription ends it straight away.
  const deleted = event('customer.subscription.deleted', { id: 'sub_test_bea', object: 'subscription', customer: 'cus_test_bea', status: 'canceled', items: { data: [{ current_period_end: now() + 20 * 86400, price: { id: 'price_clubtest1', product: 'prod_clubtest1' } }] } });
  // Asked from here with Bea's own sign-in cookies, not from inside her page: once the subscription ends,
  // the page's own requests are answered 401 and it leaves for the sign-in page, and a request made
  // inside the page at that moment was thrown away with it ("Execution context was destroyed").
  const cookie = (await page.cookies(base)).map(c => `${c.name}=${c.value}`).join('; ');
  const signedInStatus = async path => (await fetch(base + path, { headers: { cookie }, redirect: 'manual' })).status;
  assert.equal(await signedInStatus('/api/chat/gainers/table'), 200, 'asked this way, Bea still has the Gainers Table before the cancel');
  assert.equal((await deliver(deleted)).body.outcome, 'revoked:subscription_canceled');
  assert.equal(await signedInStatus('/api/chat/gainers/table'), 401, 'no active entitlement: signed out of the club');
  await context.close();

  // 6. A Longboard member's email is sent to the Longboard sign-in instead.
  await deliver(event('checkout.session.completed', { ...checkout, id: 'cs_test_m2Mallory3Club4Members5', subscription: 'sub_test_mal', customer: 'cus_test_mal', customer_details: { email: 'mallory@example.test' } }));
  {
    const ctx = await browser.createBrowserContext(), p = await ctx.newPage();
    await p.goto(`${base}/join/club`);
    await p.waitForSelector('#join-email', { timeout: 60000 });
    await p.type('#join-email', 'mallory@example.test');
    await p.click('button[type="submit"]');
    await p.waitForSelector('[data-join-step="longboard"]', { timeout: 20000 });
    assert.match(await visibleText(p), /already have a Rob Booker Chat account/);
    await ctx.close();
  }

  // 6b. A chargeback (Liz, 12-18): Dana's club purchase is disputed. Only that purchase's access
  // goes; the Inner Circle she bought separately stays. The team gets an email (outbox), and a win
  // brings the club back.
  {
    const dana = { ...checkout, mode: 'payment', subscription: null, amount_total: 100, customer: 'cus_test_dana', customer_details: { email: 'dana@example.test', name: 'Dana Disputer' } };
    assert.equal((await deliver(event('checkout.session.completed', { ...dana, id: 'cs_test_d1Dana2Club3Members45', payment_intent: 'pi_test_dana_club' }))).body.outcome, 'granted:paid');
    assert.equal((await deliver(event('checkout.session.completed', { ...dana, id: 'cs_test_d1DanaUpgrade3Members', amount_total: 9900, payment_intent: 'pi_test_dana_ic' }))).body.outcome, 'granted:paid');
    const keys = async () => (await sql(`select member_email_entitlements('dana@example.test') k`))[0].k;
    assert.deepEqual(await keys(), ['bsc-inner-circle', 'club-room', 'gainers', 'reader']);
    const du = { id: 'du_test_dana1', object: 'dispute', amount: 100, currency: 'usd', charge: 'ch_test_dana', payment_intent: 'pi_test_dana_club', reason: 'fraudulent', status: 'needs_response', created: now(), evidence_details: { due_by: now() + 7 * 86400 } };
    const opened = event('charge.dispute.created', du);
    assert.deepEqual((await deliver(opened)).body, { received: true, status: 'processed', outcome: 'dispute_needs_response revoked:disputed' });
    assert.equal((await deliver(opened)).body.status, 'duplicate', 'a resend does nothing');
    assert.deepEqual(await keys(), ['bsc-inner-circle'], 'only the disputed purchase is switched off');
    assert.deepEqual(await sql(`select product_key,dispute_id,dispute_status,dispute_reason,dispute_amount::int amount from member_purchases p join member_people m on m.id=p.person_id where m.email='dana@example.test' order by p.created_at`),
      [{ product_key: 'booker-stock-club', dispute_id: 'du_test_dana1', dispute_status: 'needs_response', dispute_reason: 'fraudulent', amount: 100 }, { product_key: 'bsc-inner-circle', dispute_id: null, dispute_status: null, dispute_reason: null, amount: null }]);
    assert.deepEqual(await sql(`select d.dispute_id,d.status,d.inquiry,p.dispute_hold from member_purchase_disputes d join member_purchases p on p.id=d.purchase_id`), [{ dispute_id: 'du_test_dana1', status: 'needs_response', inquiry: false, dispute_hold: 'open' }], 'one dispute row, holding the club purchase');
    // A renewal-style resend of the checkout never brings it back while the dispute is open.
    assert.equal((await deliver(event('checkout.session.completed', { ...dana, id: 'cs_test_d1Dana2Club3Members45', payment_intent: 'pi_test_dana_club' }))).body.outcome, 'revoked:disputed');
    const alerts = () => readFileSync(outbox, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(m => m.tags?.[0]?.value === 'member-dispute');
    assert.equal(alerts().length, 1, 'one alert for the opened dispute');
    assert.deepEqual(alerts()[0].to, ['support@robbooker.com']);
    assert.equal(alerts()[0].subject, '[TEST] Chargeback opened: Booker Stock Club ($1.00)');
    for (const part of ['Dana Disputer <dana@example.test>', 'Reason: Fraudulent', 'du_test_dana1', 'Evidence due:', 'Access switched off: Booker Stock Club'])
      assert(alerts()[0].text.includes(part), `the alert says ${part}`);
    assert.equal((await deliver(event('charge.dispute.closed', { ...du, status: 'won' }))).body.outcome, 'dispute_won granted:paid');
    assert.deepEqual(await keys(), ['bsc-inner-circle', 'club-room', 'gainers', 'reader'], 'a win brings the club back');
    assert.equal(alerts().length, 2);
    assert.equal(alerts()[1].subject, '[TEST] Chargeback won: Booker Stock Club ($1.00)');
  }

  // 7. Admin page: signed out and non-admins are refused.
  assert.equal((await fetch(`${base}/api/admin/members`)).status, 401, 'signed out');
  {
    const ctx = await browser.createBrowserContext(), p = await ctx.newPage();
    await signIn(p, base, 'bob@example.test');
    assert.equal(await p.evaluate(async () => (await fetch('/api/admin/members')).status), 403, 'a member is not an admin');
    await p.goto(`${base}/admin/members`);
    assert(!p.url().includes('/admin/members'), `a member is sent away: ${p.url()}`);
    await ctx.close();
  }
  // This fixture keeps Alice an ordinary member; make her an admin + member manager here.
  await sql(`update profiles set role='admin' where email='alice@example.test'`);
  await sql(`insert into chat_member_managers(user_id, added_by) select id, id from profiles where email='alice@example.test' on conflict do nothing`);
  {
    const ctx = await browser.createBrowserContext(), p = await ctx.newPage();
    await p.setViewport(desktop);
    await signIn(p, base, 'alice@example.test');
    await p.goto(`${base}/admin/members`);
    await p.waitForSelector('input[aria-label="Search by name or email"]', { timeout: 90000 });
    await p.type('input[aria-label="Search by name or email"]', 'bea@example.test');
    await p.waitForSelector('[data-member-result]', { timeout: 20000 });
    await p.click('[data-member-result]');
    await p.waitForSelector('[data-member-card]', { timeout: 20000 });
    const bea = await p.$eval('[data-member-card]', e => e.innerText);
    assert.match(bea, /Removed \(subscription canceled\)/);
    // Open Purchases disclosure to confirm purchase state.
    await p.click('details summary');
    const beaWithPurchases = await p.$eval('[data-member-card]', e => e.innerText);
    assert.match(beaWithPurchases, /Booker Stock Club/); assert.match(beaWithPurchases, /canceled/);
    // Grant Bea the Reader by hand.
    await p.select('select[aria-label="Choose access to give"]', 'reader');
    await p.type('input[aria-label="Access note (optional)"]', 'comp while we sort the card');
    await p.click('section[aria-label="Access granted"] form button[type="submit"]');
    await p.waitForSelector('[role="dialog"]', { timeout: 10000 });
    await p.evaluate(() => [...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Give access')?.click());
    await p.waitForFunction(() => document.querySelector('[data-member-card]')?.innerText.includes('Given by hand'), { timeout: 20000 });
    assert.deepEqual((await sql(`select e.entitlement_key k,e.granted_by g from member_entitlements e join member_people p on p.id=e.person_id where p.email='bea@example.test' and e.revoked_at is null`)), [{ k: 'reader', g: 'admin' }]);
    // Search for Mallory, open her card, and remove her Gainers access.
    await p.click('input[aria-label="Search by name or email"]', { clickCount: 3 }); await p.keyboard.press('Backspace');
    await p.type('input[aria-label="Search by name or email"]', 'mallory');
    await p.waitForFunction(() => document.querySelectorAll('[data-member-result]').length === 1, { timeout: 20000 });
    await p.click('[data-member-result]');
    await p.waitForSelector('[data-access-key="gainers"] button', { timeout: 20000 });
    if (shots) { await sleep(300); await p.screenshot({ path: `${shots}/t384-admin.png`, fullPage: true }); }
    await p.click('[data-access-key="gainers"] button');
    await p.waitForSelector('[role="dialog"]', { timeout: 10000 });
    await p.evaluate(() => [...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Remove access')?.click());
    await p.waitForFunction(() => document.querySelector('[data-access-key="gainers"]')?.innerText.includes('Removed by support'), { timeout: 20000 });
    assert.deepEqual(await sql(`select revoked_by from member_entitlements e join member_people p on p.id=e.person_id where p.email='mallory@example.test' and e.entitlement_key='gainers'`), [{ revoked_by: 'admin' }]);
    // Dana's purchases show the chargeback on the club row only.
    await p.click('input[aria-label="Search by name or email"]', { clickCount: 3 }); await p.keyboard.press('Backspace');
    await p.type('input[aria-label="Search by name or email"]', 'dana');
    await p.waitForFunction(() => document.querySelectorAll('[data-member-result]').length === 1, { timeout: 20000 });
    await p.click('[data-member-result]');
    await p.waitForFunction(() => document.querySelector('[data-member-card]')?.innerText.includes('Dana'), { timeout: 20000 });
    await p.click('details summary');
    await p.waitForSelector('[data-purchase-dispute]', { timeout: 20000 });
    assert.deepEqual(await p.$$eval('[data-purchase-dispute]', els => els.map(e => e.textContent.trim())), ['· Disputed (won)']);
    if (shots) { await sleep(300); await p.screenshot({ path: `${shots}/t384-admin-dispute.png`, fullPage: true }); }
    await ctx.close();
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log('chat-members-join: ok');
} finally {
  await browser.close();
  rmSync(outbox, { force: true });
}
