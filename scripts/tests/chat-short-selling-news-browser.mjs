// #578 Short Selling News reports page (members only) on own ports (localhost:3578, fixture 127.0.0.1:54778).
// Synthetic accounts and mockup report text only.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3578';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54778';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const control = async (path, body = {}) => {
  const r = await fetch(fixture + '/test/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  const j = JSON.parse(text);
  return j.rows ?? j;
};
const sql = (text, args = []) => control('sql', { sql: text, args });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const shot = async (page, name, viewport, fullPage = false) => {
  if (!shots) return;
  if (viewport) await page.setViewport(viewport);
  await page.mouse.move(0, 0);
  await sleep(300);
  await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach(e => e.remove()));
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage });
};

// The two real first reports, exactly as posted (before the writer added headline lines).
const DEC_1_RAW = `📉 SHORT SELLING NEWS — Week of Nov 24 catch-up

🆕 NEW SHORT REPORTS
• INDIGO (NSE) — GMT Research: report titled "INTERGLOBE AVIATION (INDIGO IN) SELL: Flying on Illusions," posted Nov 27. [Web] (https://www.gmtresearch.com/en/research/interglobe-aviation-indigo-in-nov-26/)
• $NVDA (NASDAQ) — Muddy Waters Research: Nov 22 report on links between Nvidia's former sales chief and a former Super Micro growth executive (Super Micro faces Justice Department chip-smuggling charges). [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• $BETA (NYSE) — Gotham City Research: says the electric-aircraft maker overstates range, certification progress and orders. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• $BLLN (NASDAQ) — Fuzzy Panda Research: alleges BillionToOne's growth leans on improper insurance billing. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• $ABVX (Euronext Paris) — Scorpion Capital: challenges safety and efficacy of obefazimod; Abivax called the report inaccurate and misleading. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• $FCCN (OTCQB) — White Diamond Research: alleges Spectral Capital's sales are inflated by two-way customer dealings; the company calls such overlap normal for its industry. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• DEZ (XETRA) — NINGI Research: questions Deutz's accounting for its FFG purchase; Deutz called the conclusions unfounded. [Email] (https://ningiresearch.com/)
• GRGD (TSX) — Spruce Point Capital: argues Groupe Dynamite's margins cannot last; the company defended its model. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)
• $EMAT (NASDAQ) — Capybara Research: alleges executives discussed paying a whistleblower; the company denied it. [Email] (https://thebearcave.substack.com/p/the-bear-cave-353)

🔁 FOLLOW-UPS & COMPANY RESPONSES
• $BMM (NASDAQ) — Viceroy Research: posted "The Permit Gets Revoked" on Nov 27, saying Norwegian authorities revoked Nussir tunnel and worker-housing permits ahead of the planned Nov 30 close of the $220M sale. The municipality said the decision does not order work to stop. [X + Email + Web] (https://x.com/viceroyresearch/status/2126319274666885627)
• $BMM — Viceroy Research: on Nov 24 noted a deadline on a motion to halt the Nussir acquisition until Jan 5, 2027, and asked whether Blue Moon can complete before it is decided. [X] (https://x.com/viceroyresearch/status/2125255613043130790)
• $BLLN — Fuzzy Panda Research: on Nov 25 said it sent a letter to auditor PwC urging a deeper audit of gross margins, rising DSOs and disclosure. [X] (https://x.com/FuzzyPandaShort/status/2125656485225247205)
• $NVDA — Muddy Waters: Nov 27 post on the Nvidia executive relationship after a WSJ piece; Alice Huang denied relying on personal relationships. [X + Email] (https://x.com/muddywatersre/status/2126343111039402150)
• DEZ — NINGI Research: posted Nov 27 and Nov 30 follow-ups on Deutz, saying investors' questions remain unanswered and citing probes of a partner's companies. [X] (https://ningiresearch.com/)
• $SIVE — NINGI Research: Nov 30 post says Sivers restated financials a third time in 12 months. [X] (https://ningiresearch.com/)
• $ZM — Spruce Point: Nov 30 said Zoom's board adopted several of its recommendations, including a dividend and a marketing personnel change. [X + Email] (https://x.com/sprucepointcap/status/2127434626733920537)
• $NVDA — WSJ reporting on the Nvidia sales chief and the ChronoScale CEO; Nvidia reportedly told Dell and Super Micro to halt shipments to several Southeast Asian countries. [Email] (https://thebearcave.substack.com/p/the-bear-cave-354)

⚖️ RULES, BORROW & MARKET STRUCTURE
• Taiwan barred short sales below the prior day's close (some hedging exceptions) and raised margin requirements. (https://thebearcave.substack.com/p/the-bear-cave-354)
• TradeZero added locate suppliers, lowered locate prices and changed account-status locate discounts from Nov 24. (https://tradezero.com/en-us/locates)
• $NVDA — Reuters reported an SEC probe touching Nvidia's accounting. (https://thebearcave.substack.com/p/the-bear-cave-353)
• America's Car-Mart filed Chapter 11 on Nov 24 and agreed to sell substantially all assets. (https://thebearcave.substack.com/p/the-bear-cave-354)
• $CAPR — Capricor fell nearly 80% after the FDA again rejected its Duchenne treatment over data-integrity concerns; the company disputes this and plans to appeal. (https://thebearcave.substack.com/p/the-bear-cave-354)

👋 NOTABLE EXITS
• $PODD — Insulet's CFO replaced Dec 7; the next is its third in under three years.
• $QMCO — Quantum dismissed its Chief Revenue Officer Nov 27, alleging misconduct.
• $NTNX — Nutanix's CEO will leave in coming months.
• $BMY — Bristol Myers Squibb's CFO steps down Mar 1; its research chief is also leaving.
• $LIF — Life360's Executive Chairman retires from the role Dec 31 and sold about $7.27M of shares.
• $PYPL — PayPal's Chief Risk Officer is leaving; its CFO and COO steps down Feb 2.
• $ECVT — Ecovyst terminated its CEO Nov 17.
• $ACIW — ACI Worldwide's CEO resigned Nov 18; the CFO is covering.
• $WGS — GeneDx's CEO leaves when a successor starts, expected by Dec 15.

💬 WORTH A LOOK (commentary, no new report)
• Jim Chanos on the expected Tesla/SpaceX share-swap merger and retail investors' understanding of swap mechanics. (https://x.com/RealJimChanos/status/2125624314766791048)
• Spruce Point on SoftBank's involvement with $TEM amid circular-financing talk. (https://x.com/sprucepointcap/status/2125619857387647416)

Not investment advice. Sources: X + Rob's research inbox + firm research pages.`;

const NOV_30_RAW = `📉 SHORT SELLING NEWS — Mon Nov 30

🆕 NEW SHORT REPORTS
• $INDIGO (India) — GMT Research: published "INTERGLOBE AVIATION (INDIGO IN) SELL: Flying on Illusions" on Nov 27. [Web] (https://www.gmtresearch.com/en/research/interglobe-aviation-indigo-in-nov-26/)

🔁 FOLLOW-UPS & COMPANY RESPONSES
• $BMM (NASDAQ) — Viceroy Research: said Nussir's underground tunnel and worker accommodation permits were revoked by the State Administrator of Troms and Finnmark, and that completing the $220M sale of Blue Moon's Norwegian business on the agreed terms would be "utterly indefensible." Closing was targeted for Nov 30. The municipality said the decision does not order work to stop. [X + Email + Web] (https://x.com/viceroyresearch/status/2126319274666885627) (https://viceroyresearch.org/publications/blue-moon-metals-the-permit-gets-revoked)
• $DEZ.DE — NINGI Research: said Deutz has been telling investors at conferences that NINGI's findings are unfounded, and posted questions for the company to answer. [X] (https://x.com/NingiResearch/status/2126355394528157892) Firm site: https://ningiresearch.com/
• $NVDA / $SMCI / $APLD — Muddy Waters: the WSJ examined the marriage of former Nvidia sales chief Jay Puri and Cenly Chen (ex-Super Micro, now at Applied Digital spinoff ChronoScale), building on Muddy Waters' work. Chen denies using personal relationships for professional gain. Muddy Waters also posted a sarcastic follow-up on Nov 27 about the relationships. [X + Email] (https://x.com/muddywatersre/status/2126343111039402150)

⚖️ RULES, BORROW & MARKET STRUCTURE
• Taiwan tightened short-sale rules: short sales barred below the prior day's close (some hedging exceptions) and higher margin requirements. [Email]
• $CRMT (America's Car-Mart) filed Chapter 11 on Nov 24 and agreed to sell substantially all assets. [Email]
• $CAPR (Capricor) — shares fell nearly 80% on Nov 23 after the FDA again rejected its Duchenne treatment, citing trial-data integrity problems; the company disputes this and plans to appeal. [Email]
• Situational Awareness' investor letter disclosed it has paused shorting stocks. [Email]

👋 NOTABLE EXITS
• $QMCO — Quantum terminated its Chief Revenue Officer on Nov 27, alleging misconduct; the company says it did not involve financial reporting.
• $PODD — Insulet's CFO will be replaced Dec 7; the incoming CFO is the third in under three years. The company cites no disagreements.
• $NTNX — Nutanix's CEO will leave in the coming months, after its President/Chief Commercial Officer stepped down Oct 2.
• $BMY — Bristol Myers Squibb's CFO will step down Mar 1; an internal successor is named.
• $LIF — Life360's Executive Chairman retires from the executive role Dec 31 and stays as director; he sold 180,000 shares on Nov 24–25.

💬 WORTH A LOOK (commentary, no new report)
• The Bear Cave #354 called it a quiet week with no new activist reports; its next special investigation is due Thu Dec 3. (https://thebearcave.substack.com/p/the-bear-cave-354)

Not investment advice. Sources: X + Rob's research inbox + firm research pages.`;

const NOV_27_QUIET_RAW = `📉 SHORT SELLING NEWS — Fri Nov 27
Quiet morning: no new short reports.

Not investment advice. Sources: X + Rob's research inbox + firm research pages.`;

const DEC_1_EXPECTED_STOCKS =
  'INDIGO, NVDA, BETA, BLLN, ABVX, FCCN, DEZ, GRGD, EMAT, BMM, SIVE, ZM, CAPR, PODD, QMCO, NTNX, BMY, LIF, PYPL, ECVT, ACIW, WGS, TEM';
const NOV_30_EXPECTED_STOCKS =
  'INDIGO, BMM, DEZ.DE, NVDA, SMCI, APLD, CRMT, CAPR, QMCO, PODD, NTNX, BMY, LIF';

// --- Seed accounts and the reports in short-selling-news ---
const BOT_ID = '00000000-0000-4000-8000-000000005781';

await sql(`update profiles set role='admin' where email='alice@example.test'`);
await sql(`update profiles set role='user' where email in ('bob@example.test','mallory@example.test')`);
await sql(
  `update longboard_chat_members m set display_name=n.name from (values('alice@example.test','Admin Host'),('bob@example.test','Boardroom Member'),('mallory@example.test','IC Member')) n(email,name),profiles p where p.email=n.email and m.user_id=p.id`,
);
const [{ id: aliceId }] = await sql(`select id from profiles where email='alice@example.test'`);

// Grant IC Short Sellers entitlement to mallory@example.test; bob@example.test stays LB-only (no IC/SS).
const [{ id: malloryPersonId }] = await sql(
  `insert into member_people(email, name) values('mallory@example.test', 'IC Member') returning id`,
);
await sql(
  `insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, 'ic', 'admin')`,
  [malloryPersonId],
);

// Seed the Short Selling News bot (allowed in short-selling-news and ic-chat to test room isolation).
await sql(`insert into auth.users(id) values($1) on conflict (id) do nothing`, [BOT_ID]);
await sql(
  `insert into profiles(id, email, role) values($1, 'ssn-bot@bot.longboard.invalid', 'user') on conflict (id) do update set role='user'`,
  [BOT_ID],
);
await sql(`insert into chat_accounts(id, longboard_user_id) values($1, $1) on conflict (id) do nothing`, [BOT_ID]);
await sql(`select longboard_chat_link_member($1, 'Short Selling News', null)`, [BOT_ID]);
await sql(
  `insert into chat_bot_accounts(account_id, allowed_rooms) values($1, array['short-selling-news','ic-chat'])`,
  [BOT_ID],
);

const nov27Send = (
  await sql(
    `select send_chat_room_message($1, 'short-selling-news', $2, null, '{}'::uuid[], $3) r`,
    [BOT_ID, NOV_27_QUIET_RAW, '00000000-0000-4000-8000-000000578000'],
  )
)[0].r;
assert.equal(nov27Send.status, 'sent', `Nov 27 quiet report seeded: ${JSON.stringify(nov27Send)}`);
await sql(`update longboard_chat_messages set created_at = '2026-11-27T12:20:00Z' where id = $1`, [
  nov27Send.message.id,
]);

const nov30Send = (
  await sql(
    `select send_chat_room_message($1, 'short-selling-news', $2, null, '{}'::uuid[], $3) r`,
    [BOT_ID, NOV_30_RAW, '00000000-0000-4000-8000-000000578001'],
  )
)[0].r;
assert.equal(nov30Send.status, 'sent', `Nov 30 report seeded: ${JSON.stringify(nov30Send)}`);
await sql(`update longboard_chat_messages set created_at = '2026-11-30T12:20:00Z' where id = $1`, [
  nov30Send.message.id,
]);

const dec1Send = (
  await sql(
    `select send_chat_room_message($1, 'short-selling-news', $2, null, '{}'::uuid[], $3) r`,
    [BOT_ID, DEC_1_RAW, '00000000-0000-4000-8000-000000578002'],
  )
)[0].r;
assert.equal(dec1Send.status, 'sent', `Dec 1 report seeded: ${JSON.stringify(dec1Send)}`);
await sql(`update longboard_chat_messages set created_at = '2026-12-01T12:20:00Z' where id = $1`, [
  dec1Send.message.id,
]);

// Seed an admin note in short-selling-news (not a report -> no page link or stocks bar).
const adminNoteSend = (
  await sql(
    `select send_chat_room_message($1, 'short-selling-news', $2, null, '{}'::uuid[], $3) r`,
    [aliceId, 'Admin note: tomorrow morning digest posts at 6:20 AM Central.', '00000000-0000-4000-8000-000000578003'],
  )
)[0].r;
assert.equal(adminNoteSend.status, 'sent', `admin note seeded: ${JSON.stringify(adminNoteSend)}`);
await sql(`update longboard_chat_messages set created_at = '2026-12-01T13:00:00Z' where id = $1`, [
  adminNoteSend.message.id,
]);

// Seed a bot post with report title in another room (ic-chat -> no page link or stocks bar).
const otherRoomBotSend = (
  await sql(
    `select send_chat_room_message($1, 'ic-chat', $2, null, '{}'::uuid[], $3) r`,
    [
      BOT_ID,
      '📉 SHORT SELLING NEWS — Tue Dec 1\n\n🆕 NEW SHORT REPORTS\n• $NVDA (NASDAQ) — Muddy Waters: Cross-posted sample in IC Chat.',
      '00000000-0000-4000-8000-000000578004',
    ],
  )
)[0].r;
assert.equal(otherRoomBotSend.status, 'sent', `other-room bot post seeded: ${JSON.stringify(otherRoomBotSend)}`);

const DESKTOP = { width: 1320, height: 900 };
const PHONE = { width: 390, height: 844 };

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/chromium',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const openContext = async (viewport = DESKTOP) => {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000 * scale);
  await page.setViewport(viewport);
  return { ctx, page };
};

const settleFrames = page =>
  page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

const waitHydrated = (page, selector, prop = null, timeout = 60000 * scale) =>
  page.waitForFunction(
    (sel, p) => {
      const el = [...document.querySelectorAll(sel)].find(e => e.checkVisibility());
      if (!el) return false;
      return Object.keys(el).some(k => k.startsWith('__reactProps$') && (!p || typeof el[k]?.[p] === 'function'));
    },
    { timeout },
    selector,
    prop,
  );

// Poll a condition from Node so a full-document navigation never breaks an in-page wait.
const waitForPage = async (page, check, label, timeout = 60000 * scale) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await page.evaluate(check)) return;
    } catch {
      // Context replaced while navigating: check again on the next tick.
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

try {
  // 1. Signed-out visitor goes to /chat/login?room=short-selling-news and gets no report text.
  console.log('STEP 1: Signed-out redirect check');
  const rawSignedOut = await fetch(`${base}/chat/short-selling-news`, { redirect: 'manual' });
  assert.ok([302, 303, 307, 308].includes(rawSignedOut.status), `signed-out status ${rawSignedOut.status}`);
  assert.ok(
    (rawSignedOut.headers.get('location') ?? '').includes('/chat/login?room=short-selling-news'),
    `signed-out redirect location: ${rawSignedOut.headers.get('location')}`,
  );
  const rawSignedOutText = await rawSignedOut.text();
  assert.equal(rawSignedOutText.includes('Flying on Illusions'), false, 'signed-out response leaks no report text');

  const out = await openContext(DESKTOP);
  await out.page.goto(`${base}/chat/short-selling-news`, { waitUntil: 'domcontentloaded' });
  await out.page.waitForFunction(
    () => location.pathname === '/chat/login' && new URL(location.href).searchParams.get('room') === 'short-selling-news',
    { timeout: 60000 * scale },
  );
  await out.ctx.close();

  // 2. Signed-in LB-only member (bob@example.test) has no short-selling-news access -> /chat/access?product=ic, no report text.
  console.log('STEP 2: Disallowed signed-in account check');
  const bob = await openContext(DESKTOP);
  await signIn(bob.page, base, 'bob@example.test', { timeout: 90000 * scale });
  const bobRaw = await bob.page.evaluate(async () => {
    const res = await fetch('/chat/short-selling-news', { redirect: 'manual' });
    return { type: res.type, status: res.status, text: await res.text() };
  });
  assert.equal(bobRaw.text.includes('Flying on Illusions'), false, 'disallowed fetch leaks no report text');
  assert.equal(bobRaw.text.includes('Nine new short reports'), false, 'disallowed fetch leaks no headline');

  await bob.page.goto(`${base}/chat/short-selling-news`, { waitUntil: 'domcontentloaded' });
  await bob.page.waitForFunction(
    () => location.pathname === '/chat/access' && new URL(location.href).searchParams.get('product') === 'ic',
    { timeout: 60000 * scale },
  );
  const bobBody = await bob.page.evaluate(() => document.body.innerText);
  assert.equal(bobBody.includes('Flying on Illusions'), false, 'disallowed page shows no report text');

  await bob.page.goto(`${base}/chat/short-selling-news/2026-11-30`, { waitUntil: 'domcontentloaded' });
  await bob.page.waitForFunction(
    () => location.pathname === '/chat/access' && new URL(location.href).searchParams.get('product') === 'ic',
    { timeout: 60000 * scale },
  );
  await bob.ctx.close();

  // 3. Authorized IC member (mallory@example.test) opens front page, single report, phone layout, and room link.
  console.log('STEP 3: Authorized member front page, single report, phone, and room link');
  const member = await openContext(DESKTOP);
  await member.ctx.overridePermissions(base, ['clipboard-read', 'clipboard-write']);
  await signIn(member.page, base, 'mallory@example.test', { timeout: 90000 * scale });

  // Open front page directly
  await member.page.goto(`${base}/chat/short-selling-news`, { waitUntil: 'domcontentloaded', timeout: 60000 * scale });
  await member.page.waitForFunction(
    () => document.body.innerText.includes('Nine new short reports in a catch-up week'),
    { timeout: 60000 * scale },
  );

  // Verify raw SSR HTML already includes "Stocks mentioned" and the list (works with JS off).
  const frontRawHtml = await member.page.evaluate(async () => {
    const r = await fetch('/chat/short-selling-news');
    return r.text();
  });
  assert.ok(frontRawHtml.includes('Stocks mentioned'), 'SSR HTML includes Stocks mentioned label');
  assert.ok(frontRawHtml.includes(DEC_1_EXPECTED_STOCKS), 'SSR HTML includes exact comma-separated ticker list');

  const frontState = await member.page.evaluate(() => {
    const text = document.body.innerText;
    const counts = [...document.querySelectorAll('nav[aria-label="In this report"] a')].map(a =>
      a.innerText.replace(/\s+/g, ' ').trim(),
    );
    const hasEmoji = /[\p{Extended_Pictographic}]/u.test(text);
    const hasSourceTag = /\[(X|Email|Web|X \+ Email)\]/i.test(text);
    const bg = getComputedStyle(document.querySelector('div[class*="root"]')).backgroundColor;
    const extLinks = [...document.querySelectorAll('a[target="_blank"]')].map(a => ({
      href: a.getAttribute('href'),
      rel: a.getAttribute('rel'),
      text: a.textContent?.trim(),
    }));
    const backHref = document.querySelector('header a')?.getAttribute('href');
    const stocksBar = document.querySelector('[data-ssn-stocks]');
    const stocksList = document.querySelector('[data-ssn-stocks-list]')?.textContent?.trim() ?? '';
    const countsNav = document.querySelector('nav[aria-label="In this report"]');
    const headline = document.querySelector('article h2');
    const stocksBelowHeadline =
      Boolean(stocksBar && headline) && stocksBar.getBoundingClientRect().top > headline.getBoundingClientRect().top;
    const stocksAboveCounts =
      Boolean(stocksBar && countsNav) &&
      stocksBar.getBoundingClientRect().bottom <= countsNav.getBoundingClientRect().top + 2;
    return {
      text,
      counts,
      hasEmoji,
      hasSourceTag,
      bg,
      extLinks,
      backHref,
      stocksList,
      stocksBelowHeadline,
      stocksAboveCounts,
    };
  });

  assert.equal(frontState.hasEmoji, false, 'no emoji on front page');
  assert.equal(frontState.hasSourceTag, false, 'no source tags on front page');
  assert.equal(frontState.text.includes('Sources:'), false, 'no Sources: text in footer');
  assert.equal(frontState.backHref, '/chat?room=short-selling-news', 'top strip links back to room');
  assert.equal(frontState.stocksList, DEC_1_EXPECTED_STOCKS, 'front page shows exact Dec 1 stocks list');
  assert.equal(frontState.stocksBelowHeadline, true, 'stocks list sits below headline');
  assert.equal(frontState.stocksAboveCounts, true, 'stocks list sits above counts strip');
  assert.deepEqual(frontState.counts, [
    '9 New short reports',
    '8 Follow-ups and responses',
    '5 Rule and market changes',
    '9 Executive exits',
  ]);
  assert.ok(frontState.text.includes('Tuesday, December 1, 2026'), 'newest date shown');
  assert.ok(frontState.text.includes('Catch-up for the week of November 24'), 'catch-up edition shown');
  assert.ok(frontState.text.includes('Earlier reports'), 'Earlier reports section shown');
  assert.ok(
    frontState.text.includes("IndiGo draws a sell report, and Viceroy says Blue Moon's Norway permits were revoked"),
    'Nov 30 earlier card shown',
  );
  assert.ok(frontState.extLinks.length >= 10, 'external links present');
  for (const link of frontState.extLinks) {
    assert.ok(link.href?.startsWith('https://'), `https link: ${link.href}`);
    assert.equal(link.rel, 'noopener noreferrer', `safe rel on ${link.href}`);
    assert.ok(link.text?.startsWith('Read more at '), `link wording: ${link.text}`);
  }

  await shot(member.page, 'page-stocks-desktop', DESKTOP, false);

  // Click Copy on the front page and verify Copied state + clipboard text
  await waitHydrated(member.page, '[data-ssn-stocks-copy]', 'onClick');
  await member.page.click('[data-ssn-stocks-copy]');
  await member.page.waitForFunction(
    () => document.querySelector('[data-ssn-stocks-copy]')?.textContent?.trim() === 'Copied',
    { timeout: 10000 * scale },
  );
  const frontCopiedText = await member.page.evaluate(() => navigator.clipboard.readText());
  assert.equal(frontCopiedText, DEC_1_EXPECTED_STOCKS, 'front page Copy puts exact list on clipboard');

  // Click through to the earlier single report (Nov 30)
  await waitHydrated(member.page, 'a[href="/chat/short-selling-news/2026-11-30"]');
  await member.page.click('a[href="/chat/short-selling-news/2026-11-30"]');
  await waitForPage(
    member.page,
    () =>
      location.pathname === '/chat/short-selling-news/2026-11-30' &&
      document.body.innerText.includes('Monday, November 30, 2026'),
    'Nov 30 single report page',
  );

  const singleState = await member.page.evaluate(() => ({
    text: document.body.innerText,
    stocksList: document.querySelector('[data-ssn-stocks-list]')?.textContent?.trim() ?? '',
    counts: [...document.querySelectorAll('nav[aria-label="In this report"] a')].map(a =>
      a.innerText.replace(/\s+/g, ' ').trim(),
    ),
  }));
  assert.equal(singleState.stocksList, NOV_30_EXPECTED_STOCKS, 'single report page shows exact Nov 30 stocks list');
  assert.deepEqual(singleState.counts, [
    '1 New short report',
    '3 Follow-ups and responses',
    '4 Rule and market changes',
    '5 Executive exits',
  ]);
  assert.ok(singleState.text.includes('Daily report'), 'single report edition');
  assert.match(singleState.text, /Newer report, December 1/i, 'newer report card');
  assert.ok(singleState.text.includes('Back to all reports'), 'back to all reports link');

  await waitHydrated(member.page, '[data-ssn-stocks-copy]', 'onClick');
  await member.page.click('[data-ssn-stocks-copy]');
  await member.page.waitForFunction(
    () => document.querySelector('[data-ssn-stocks-copy]')?.textContent?.trim() === 'Copied',
    { timeout: 10000 * scale },
  );
  const singleCopiedText = await member.page.evaluate(() => navigator.clipboard.readText());
  assert.equal(singleCopiedText, NOV_30_EXPECTED_STOCKS, 'single report Copy puts exact list on clipboard');

  // Verify quiet-morning single report page shows no Stocks mentioned label or Copy button
  await member.page.goto(`${base}/chat/short-selling-news/2026-11-27`, { waitUntil: 'domcontentloaded', timeout: 60000 * scale });
  await member.page.waitForFunction(
    () => document.body.innerText.includes('A quiet morning'),
    { timeout: 60000 * scale },
  );
  const quietPageState = await member.page.evaluate(() => ({
    hasStocksBar: Boolean(document.querySelector('[data-ssn-stocks]')),
    hasStocksLabel: document.body.innerText.includes('Stocks mentioned'),
  }));
  assert.equal(quietPageState.hasStocksBar, false, 'quiet morning page has no stocks bar');
  assert.equal(quietPageState.hasStocksLabel, false, 'quiet morning page has no Stocks mentioned label');

  // Click Back to all reports
  await member.page.waitForFunction(
    () => {
      const link = [...document.querySelectorAll('a')].find(
        a => a.textContent?.trim() === 'Back to all reports' && a.checkVisibility(),
      );
      return Boolean(link && Object.keys(link).some(k => k.startsWith('__reactProps$')));
    },
    { timeout: 60000 * scale },
  );
  await member.page.evaluate(() => {
    const link = [...document.querySelectorAll('a')].find(a => a.textContent?.trim() === 'Back to all reports');
    link?.click();
  });
  await waitForPage(
    member.page,
    () =>
      location.pathname === '/chat/short-selling-news' &&
      /Latest report/i.test(document.body.innerText),
    'front page via Back to all reports',
  );

  // Phone viewport (390px): no sideways scroll, tap targets >= 44px
  await member.page.setViewport(PHONE);
  await member.page.waitForFunction(w => window.innerWidth === w, { timeout: 15000 * scale }, PHONE.width);
  await settleFrames(member.page);
  const phoneCheck = await member.page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth > window.innerWidth;
    const links = [...document.querySelectorAll('a')].filter(a => a.getBoundingClientRect().width > 0);
    const smallLinks = links
      .filter(a => a.getBoundingClientRect().height < 43.5)
      .map(a => ({ text: a.textContent?.trim().slice(0, 40), h: a.getBoundingClientRect().height }));
    const copyHeight = document.querySelector('[data-ssn-stocks-copy]')?.getBoundingClientRect().height ?? 0;
    return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, overflow, smallLinks, copyHeight };
  });
  assert.equal(
    phoneCheck.overflow,
    false,
    `390px phone has no sideways scroll (scrollWidth=${phoneCheck.scrollWidth}, innerWidth=${phoneCheck.innerWidth})`,
  );
  assert.deepEqual(phoneCheck.smallLinks, [], `all phone links >= 44px tall: ${JSON.stringify(phoneCheck.smallLinks)}`);
  assert.ok(phoneCheck.copyHeight >= 43.5, `page phone Copy button >= 44px tall (got ${phoneCheck.copyHeight})`);

  await shot(member.page, 'page-stocks-phone', PHONE, false);

  // Open the short-selling-news chat room and verify links, stocks bars, admin note, themes, phone layout
  console.log('STEP 4: Room report links, stocks list, admin note, and "All reports" link check');
  const setChatTheme = async (theme) => {
    await member.page.evaluate(async (t) => {
      localStorage.setItem('longboard-public-chat-theme-v1', t);
      localStorage.removeItem('longboard-chat-palette-v1');
      document.cookie = `longboard-chat-theme=${t}; Path=/chat; Max-Age=31536000; SameSite=Lax`;
      await fetch('/api/chat/theme', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: t, palette: null }),
      });
    }, theme);
  };

  await member.page.setViewport(DESKTOP);
  await member.page.goto(`${base}/chat?room=short-selling-news`, { waitUntil: 'domcontentloaded' });
  await member.page.waitForFunction(
    () =>
      [...document.querySelectorAll('a[href="/chat/short-selling-news"]')].some(
        a => a.textContent?.trim() === 'All reports' && a.checkVisibility(),
      ) &&
      document.querySelectorAll('[data-ssn-report-link] a').length === 3 &&
      document.body.innerText.includes('Admin note: tomorrow morning digest'),
    { timeout: 60000 * scale },
  );

  // Check every message in short-selling-news: 3 reports have link at top (2 with stocks, 1 quiet without), admin note has none
  const roomMessageChecks = await member.page.evaluate(
    ({ dec1Id, nov30Id, nov27Id, adminNoteId }) => {
      const inspect = (id) => {
        const el = document.getElementById(`chat-message-${id}`);
        if (!el) return null;
        const link = el.querySelector('[data-ssn-report-link] a');
        const stocks = el.querySelector('[data-ssn-stocks]');
        const stocksList = el.querySelector('[data-ssn-stocks-list]')?.textContent?.trim() ?? '';
        const copyBtn = el.querySelector('[data-ssn-stocks-copy]');
        const body = el.querySelector('p');
        return {
          linkText: link?.textContent?.trim() ?? null,
          linkHref: link?.getAttribute('href') ?? null,
          linkTarget: link?.getAttribute('target') ?? null,
          linkAboveBody: Boolean(link && body) && link.getBoundingClientRect().top < body.getBoundingClientRect().top,
          stocksBelowLink:
            Boolean(link && stocks) && stocks.getBoundingClientRect().top >= link.getBoundingClientRect().bottom - 2,
          stocksAboveBody:
            Boolean(stocks && body) && stocks.getBoundingClientRect().top < body.getBoundingClientRect().top,
          stocksText: stocks?.textContent?.trim() ?? null,
          stocksList,
          hasCopyBtn: Boolean(copyBtn),
        };
      };
      return {
        dec1: inspect(dec1Id),
        nov30: inspect(nov30Id),
        nov27: inspect(nov27Id),
        adminNote: inspect(adminNoteId),
      };
    },
    {
      dec1Id: dec1Send.message.id,
      nov30Id: nov30Send.message.id,
      nov27Id: nov27Send.message.id,
      adminNoteId: adminNoteSend.message.id,
    },
  );

  assert.equal(roomMessageChecks.dec1?.linkText, 'Read this as a page →');
  assert.equal(roomMessageChecks.dec1?.linkHref, '/chat/short-selling-news/2026-12-01');
  assert.equal(roomMessageChecks.dec1?.linkTarget, null, 'opens in same tab');
  assert.equal(roomMessageChecks.dec1?.linkAboveBody, true, 'Dec 1 link sits above body text');
  assert.equal(roomMessageChecks.dec1?.stocksBelowLink, true, 'Dec 1 stocks sit below link');
  assert.equal(roomMessageChecks.dec1?.stocksAboveBody, true, 'Dec 1 stocks sit above body text');
  assert.ok(roomMessageChecks.dec1?.stocksText?.startsWith('Stocks: '), 'Dec 1 room stocks prefixed with Stocks:');
  assert.equal(roomMessageChecks.dec1?.stocksList, DEC_1_EXPECTED_STOCKS);
  assert.equal(roomMessageChecks.dec1?.hasCopyBtn, true);

  assert.equal(roomMessageChecks.nov30?.linkText, 'Read this as a page →');
  assert.equal(roomMessageChecks.nov30?.linkHref, '/chat/short-selling-news/2026-11-30');
  assert.equal(roomMessageChecks.nov30?.linkTarget, null);
  assert.equal(roomMessageChecks.nov30?.linkAboveBody, true);
  assert.equal(roomMessageChecks.nov30?.stocksList, NOV_30_EXPECTED_STOCKS);
  assert.equal(roomMessageChecks.nov30?.hasCopyBtn, true);

  assert.equal(roomMessageChecks.nov27?.linkText, 'Read this as a page →');
  assert.equal(roomMessageChecks.nov27?.linkHref, '/chat/short-selling-news/2026-11-27');
  assert.equal(roomMessageChecks.nov27?.stocksList, '', 'quiet morning report has no stocks in room');
  assert.equal(roomMessageChecks.nov27?.hasCopyBtn, false, 'quiet morning report has no Copy button in room');

  assert.equal(roomMessageChecks.adminNote?.linkHref, null, 'admin note has no page link');
  assert.equal(roomMessageChecks.adminNote?.stocksText, null, 'admin note has no stocks bar');

  // Test room Copy button on Dec 1 report
  await waitHydrated(member.page, `#chat-message-${dec1Send.message.id} [data-ssn-stocks-copy]`, 'onClick');
  await member.page.click(`#chat-message-${dec1Send.message.id} [data-ssn-stocks-copy]`);
  await member.page.waitForFunction(
    (id) =>
      document.querySelector(`#chat-message-${id} [data-ssn-stocks-copy]`)?.textContent?.trim() === 'Copied',
    { timeout: 10000 * scale },
    dec1Send.message.id,
  );
  const roomCopiedText = await member.page.evaluate(() => navigator.clipboard.readText());
  assert.equal(roomCopiedText, DEC_1_EXPECTED_STOCKS, 'room Copy puts exact comma-separated list on clipboard');

  // Capture desktop dark screenshot with Dec 1 report in view
  await setChatTheme('dark');
  await member.page.reload({ waitUntil: 'domcontentloaded' });
  await member.page.waitForFunction(
    (id) =>
      document.querySelector('[data-room="short-selling-news"][data-theme="dark"]') &&
      document.querySelector(`#chat-message-${id} [data-ssn-report-link] a`)?.checkVisibility(),
    { timeout: 60000 * scale },
    dec1Send.message.id,
  );
  await member.page.evaluate((id) => {
    document.getElementById(`chat-message-${id}`)?.scrollIntoView({ block: 'center' });
  }, dec1Send.message.id);
  await shot(member.page, 'room-report-desktop-dark', DESKTOP, false);

  // Capture desktop light screenshot with Dec 1 report in view
  await setChatTheme('light');
  await member.page.reload({ waitUntil: 'domcontentloaded' });
  await member.page.waitForFunction(
    (id) =>
      document.querySelector('[data-room="short-selling-news"][data-theme="light"]') &&
      document.querySelector(`#chat-message-${id} [data-ssn-report-link] a`)?.checkVisibility(),
    { timeout: 60000 * scale },
    dec1Send.message.id,
  );
  await member.page.evaluate((id) => {
    document.getElementById(`chat-message-${id}`)?.scrollIntoView({ block: 'center' });
  }, dec1Send.message.id);
  await shot(member.page, 'room-report-desktop-light', DESKTOP, false);

  // A narrow window with a mouse keeps the desktop header: the header link steps aside, and "All reports" is in the ••• menu.
  await member.page.setViewport(PHONE);
  await member.page.waitForFunction(
    () =>
      ![...document.querySelectorAll('a[href="/chat/short-selling-news"]')].some(a => a.checkVisibility()) &&
      [...document.querySelectorAll('header h1')].some(h => h.textContent?.includes('Short Selling News') && h.checkVisibility()),
    { timeout: 30000 * scale },
  );
  // The header can still be settling after the resize, so a single click may land on a button that is
  // about to be re-rendered: open the menu again whenever it is found closed.
  await member.page.waitForFunction(
    () => {
      const shown = [...document.querySelectorAll('#chat-settings-panel a[href="/chat/short-selling-news"]')].some(
        a => a.textContent?.includes('All reports') && a.checkVisibility(),
      );
      if (shown) return true;
      const panel = document.querySelector('#chat-settings-panel');
      if (!panel || !panel.checkVisibility()) {
        const btn = [...document.querySelectorAll('button[aria-label="Chat settings"]')].find(b => b.checkVisibility());
        btn?.click();
      }
      return false;
    },
    { timeout: 30000 * scale, polling: 1000 },
  );
  await member.page.keyboard.press('Escape');
  await member.page.waitForSelector('#chat-settings-panel', { hidden: true, timeout: 15000 * scale });

  // A real phone (narrow and touch) gets its own bar under the header with "All reports", and 44px tap targets on report link + Copy.
  // Toggling hasTouch reloads the page in Puppeteer, so wait for phone mode AND the lazy report link + Copy button.
  await member.page.setViewport({ ...PHONE, isMobile: true, hasTouch: true });
  await member.page.waitForFunction(
    (id) => {
      if (!document.querySelector('[data-phone="true"]')) return false;
      const allReports = [...document.querySelectorAll('a[href="/chat/short-selling-news"]')].some(
        a => a.textContent?.trim() === 'All reports' && a.checkVisibility(),
      );
      const link = document.querySelector(`#chat-message-${id} [data-ssn-report-link] a`);
      const copy = document.querySelector(`#chat-message-${id} [data-ssn-stocks-copy]`);
      return allReports && Boolean(link?.checkVisibility()) && Boolean(copy?.checkVisibility());
    },
    { timeout: 60000 * scale },
    dec1Send.message.id,
  );
  await member.page.evaluate((id) => {
    document.getElementById(`chat-message-${id}`)?.scrollIntoView({ block: 'start' });
  }, dec1Send.message.id);
  await settleFrames(member.page);
  const roomPhoneCheck = await member.page.evaluate((id) => {
    const overflow = document.documentElement.scrollWidth > window.innerWidth;
    const link = document.querySelector(`#chat-message-${id} [data-ssn-report-link] a`);
    const copy = document.querySelector(`#chat-message-${id} [data-ssn-stocks-copy]`);
    return {
      overflow,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      linkHeight: link?.getBoundingClientRect().height ?? 0,
      copyHeight: copy?.getBoundingClientRect().height ?? 0,
    };
  }, dec1Send.message.id);
  assert.equal(
    roomPhoneCheck.overflow,
    false,
    `room 390px has no sideways scroll (${roomPhoneCheck.scrollWidth} vs ${roomPhoneCheck.innerWidth})`,
  );
  assert.ok(roomPhoneCheck.linkHeight >= 43.5, `room phone report link >= 44px tall (got ${roomPhoneCheck.linkHeight})`);
  assert.ok(roomPhoneCheck.copyHeight >= 43.5, `room phone Copy button >= 44px tall (got ${roomPhoneCheck.copyHeight})`);
  await shot(member.page, 'room-report-phone', { ...PHONE, isMobile: true, hasTouch: true }, false);

  // Switch back to desktop, click the Nov 30 "Read this as a page →" link in the room and confirm it opens /chat/short-selling-news/2026-11-30.
  // Leaving phone emulation (hasTouch: true -> false) reloads the page in Puppeteer, so wait for desktop
  // mode and the hydrated report link before clicking ONCE (re-clicking every second can abort a slow navigation).
  await member.page.setViewport(DESKTOP);
  await member.page.waitForFunction(
    (id, width) => {
      if (window.innerWidth !== width || document.querySelector('[data-phone="true"]')) return false;
      const el = document.querySelector(`#chat-message-${id} [data-ssn-report-link] a`);
      return Boolean(el && el.checkVisibility() && Object.keys(el).some(k => k.startsWith('__reactProps$')));
    },
    { timeout: 60000 * scale },
    nov30Send.message.id,
    DESKTOP.width,
  );
  await member.page.evaluate((id) => {
    const el = document.querySelector(`#chat-message-${id} [data-ssn-report-link] a`);
    el?.scrollIntoView({ block: 'center' });
    el?.click();
  }, nov30Send.message.id);
  await waitForPage(
    member.page,
    () =>
      location.pathname === '/chat/short-selling-news/2026-11-30' &&
      document.body.innerText.includes('Monday, November 30, 2026'),
    'Nov 30 report page from room link',
    90000 * scale,
  );

  // Confirm the header "All reports" link opens /chat/short-selling-news
  await member.page.goto(`${base}/chat?room=short-selling-news`, { waitUntil: 'domcontentloaded', timeout: 60000 * scale });
  await member.page.waitForFunction(
    () =>
      [...document.querySelectorAll('a[href="/chat/short-selling-news"]')].some(
        a =>
          a.textContent?.trim() === 'All reports' &&
          a.checkVisibility() &&
          Object.keys(a).some(k => k.startsWith('__reactProps$')),
      ),
    { timeout: 60000 * scale },
  );
  await member.page.evaluate(() => {
    const link = [...document.querySelectorAll('a[href="/chat/short-selling-news"]')].find(
      a => a.textContent?.trim() === 'All reports' && a.checkVisibility(),
    );
    link?.click();
  });
  await waitForPage(
    member.page,
    () =>
      location.pathname === '/chat/short-selling-news' &&
      document.body.innerText.includes('Nine new short reports in a catch-up week'),
    'front page from All reports link',
  );

  // Confirm another room (ic-chat) does NOT show the "All reports" link OR any report link/stocks on a bot post
  await member.page.goto(`${base}/chat?room=ic-chat`, { waitUntil: 'domcontentloaded' });
  await member.page.waitForFunction(
    () =>
      document.querySelector('header h1')?.textContent?.includes('IC Short Sellers') &&
      document.body.innerText.includes('Cross-posted sample in IC Chat'),
    { timeout: 60000 * scale },
  );
  const icChatState = await member.page.evaluate((id) => ({
    hasAllReports: [...document.querySelectorAll('a[href="/chat/short-selling-news"]')].some(a => a.checkVisibility()),
    botPostHasLink: Boolean(document.querySelector(`#chat-message-${id} [data-ssn-report-link]`)),
    botPostHasStocks: Boolean(document.querySelector(`#chat-message-${id} [data-ssn-stocks]`)),
  }), otherRoomBotSend.message.id);
  assert.equal(icChatState.hasAllReports, false, 'other rooms do not show All reports link');
  assert.equal(icChatState.botPostHasLink, false, 'other rooms bot post gets no Read this as a page link');
  assert.equal(icChatState.botPostHasStocks, false, 'other rooms bot post gets no stocks bar');

  await member.ctx.close();
  console.log(
    'PASS chat-short-selling-news: front page & single report stocks mentioned + Copy + quiet morning omission + SSR without JS, room per-report "Read this as a page →" link + Stocks + Copy, admin note & other-room bot post isolation, All reports header/menu/phone bar, access enforcement, and 390px no sideways scroll with 44px tap targets.',
  );
} finally {
  await browser.close();
}
