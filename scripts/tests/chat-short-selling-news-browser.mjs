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

// --- Seed accounts and the two reports in short-selling-news ---
const BOT_ID = '00000000-0000-4000-8000-000000005781';

await sql(`update profiles set role='admin' where email='alice@example.test'`);
await sql(`update profiles set role='user' where email in ('bob@example.test','mallory@example.test')`);
await sql(
  `update longboard_chat_members m set display_name=n.name from (values('alice@example.test','Admin Host'),('bob@example.test','Boardroom Member'),('mallory@example.test','IC Member')) n(email,name),profiles p where p.email=n.email and m.user_id=p.id`,
);

// Grant IC Short Sellers entitlement to mallory@example.test; bob@example.test stays LB-only (no IC/SS).
const [{ id: malloryPersonId }] = await sql(
  `insert into member_people(email, name) values('mallory@example.test', 'IC Member') returning id`,
);
await sql(
  `insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, 'ic', 'admin')`,
  [malloryPersonId],
);

// Seed the Short Selling News bot and post both real reports.
await sql(`insert into auth.users(id) values($1) on conflict (id) do nothing`, [BOT_ID]);
await sql(
  `insert into profiles(id, email, role) values($1, 'ssn-bot@bot.longboard.invalid', 'user') on conflict (id) do update set role='user'`,
  [BOT_ID],
);
await sql(`insert into chat_accounts(id, longboard_user_id) values($1, $1) on conflict (id) do nothing`, [BOT_ID]);
await sql(`select longboard_chat_link_member($1, 'Short Selling News', null)`, [BOT_ID]);
await sql(
  `insert into chat_bot_accounts(account_id, allowed_rooms) values($1, array['short-selling-news'])`,
  [BOT_ID],
);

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
  await page.setViewport(viewport);
  return { ctx, page };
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
  await signIn(member.page, base, 'mallory@example.test', { timeout: 90000 * scale });

  // Open front page directly
  await member.page.goto(`${base}/chat/short-selling-news`, { waitUntil: 'networkidle0' });
  await member.page.waitForFunction(
    () => document.body.innerText.includes('Nine new short reports in a catch-up week'),
    { timeout: 60000 * scale },
  );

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
    return { text, counts, hasEmoji, hasSourceTag, bg, extLinks, backHref };
  });

  assert.equal(frontState.hasEmoji, false, 'no emoji on front page');
  assert.equal(frontState.hasSourceTag, false, 'no source tags on front page');
  assert.equal(frontState.text.includes('Sources:'), false, 'no Sources: text in footer');
  assert.equal(frontState.backHref, '/chat?room=short-selling-news', 'top strip links back to room');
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

  await shot(member.page, 'front-desktop-top', DESKTOP, false);
  await shot(member.page, 'front-desktop-full', DESKTOP, true);

  // Click through to the earlier single report (Nov 30)
  await member.page.click('a[href="/chat/short-selling-news/2026-11-30"]');
  await member.page.waitForFunction(
    () =>
      location.pathname === '/chat/short-selling-news/2026-11-30' &&
      document.body.innerText.includes('Monday, November 30, 2026'),
    { timeout: 60000 * scale },
  );

  const singleState = await member.page.evaluate(() => ({
    text: document.body.innerText,
    counts: [...document.querySelectorAll('nav[aria-label="In this report"] a')].map(a =>
      a.innerText.replace(/\s+/g, ' ').trim(),
    ),
  }));
  assert.deepEqual(singleState.counts, [
    '1 New short report',
    '3 Follow-ups and responses',
    '4 Rule and market changes',
    '5 Executive exits',
  ]);
  assert.ok(singleState.text.includes('Daily report'), 'single report edition');
  assert.match(singleState.text, /Newer report, December 1/i, 'newer report card');
  assert.ok(singleState.text.includes('Back to all reports'), 'back to all reports link');

  await shot(member.page, 'report-desktop', DESKTOP, true);

  // Click Back to all reports
  await member.page.evaluate(() => {
    const link = [...document.querySelectorAll('a')].find(a => a.textContent?.trim() === 'Back to all reports');
    link?.click();
  });
  await member.page.waitForFunction(
    () =>
      location.pathname === '/chat/short-selling-news' &&
      /Latest report/i.test(document.body.innerText),
    { timeout: 60000 * scale },
  );

  // Phone viewport (390px): no sideways scroll, tap targets >= 44px
  await member.page.setViewport(PHONE);
  await sleep(300);
  const phoneCheck = await member.page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth > window.innerWidth;
    const links = [...document.querySelectorAll('a')].filter(a => a.getBoundingClientRect().width > 0);
    const smallLinks = links
      .filter(a => a.getBoundingClientRect().height < 43.5)
      .map(a => ({ text: a.textContent?.trim().slice(0, 40), h: a.getBoundingClientRect().height }));
    return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, overflow, smallLinks };
  });
  assert.equal(
    phoneCheck.overflow,
    false,
    `390px phone has no sideways scroll (scrollWidth=${phoneCheck.scrollWidth}, innerWidth=${phoneCheck.innerWidth})`,
  );
  assert.deepEqual(phoneCheck.smallLinks, [], `all phone links >= 44px tall: ${JSON.stringify(phoneCheck.smallLinks)}`);

  await shot(member.page, 'front-phone-top', PHONE, false);
  await shot(member.page, 'front-phone-full', PHONE, true);

  // Open the short-selling-news chat room and verify the "All reports" link works
  console.log('STEP 4: Room "All reports" link check');
  await member.page.setViewport(DESKTOP);
  await member.page.goto(`${base}/chat?room=short-selling-news`, { waitUntil: 'domcontentloaded' });
  await member.page.waitForFunction(
    () =>
      [...document.querySelectorAll('a[href="/chat/short-selling-news"]')].some(
        a => a.textContent?.trim() === 'All reports' && a.checkVisibility(),
      ),
    { timeout: 60000 * scale },
  );
  await shot(member.page, 'room-all-reports', DESKTOP, false);

  // A narrow window with a mouse keeps the desktop header: the link steps aside so the room's name fits.
  await member.page.setViewport(PHONE);
  await member.page.waitForFunction(
    () =>
      ![...document.querySelectorAll('a[href="/chat/short-selling-news"]')].some(a => a.checkVisibility()) &&
      [...document.querySelectorAll('header h1')].some(h => h.textContent?.includes('Short Selling News') && h.checkVisibility()),
    { timeout: 30000 * scale },
  );

  // A real phone (narrow and touch) gets its own bar under the header with the link.
  await member.page.setViewport({ ...PHONE, isMobile: true, hasTouch: true });
  await member.page.waitForFunction(
    () =>
      [...document.querySelectorAll('a[href="/chat/short-selling-news"]')].some(
        a => a.textContent?.trim() === 'All reports' && a.checkVisibility(),
      ),
    { timeout: 30000 * scale },
  );
  await shot(member.page, 'room-all-reports-phone', { ...PHONE, isMobile: true, hasTouch: true }, false);

  // Switch back to desktop, click the "All reports" link and confirm it opens /chat/short-selling-news
  await member.page.setViewport(DESKTOP);
  await sleep(200);
  await member.page.evaluate(() => {
    const link = [...document.querySelectorAll('a[href="/chat/short-selling-news"]')].find(
      a => a.textContent?.trim() === 'All reports' && a.checkVisibility(),
    );
    link?.click();
  });
  await member.page.waitForFunction(
    () =>
      location.pathname === '/chat/short-selling-news' &&
      document.body.innerText.includes('Nine new short reports in a catch-up week'),
    { timeout: 60000 * scale },
  );

  // Confirm another room (ic-chat) does NOT show the "All reports" link
  await member.page.goto(`${base}/chat?room=ic-chat`, { waitUntil: 'domcontentloaded' });
  await member.page.waitForFunction(
    () => document.querySelector('header h1')?.textContent?.includes('IC Short Sellers'),
    { timeout: 60000 * scale },
  );
  const hasAllReportsInIcChat = await member.page.evaluate(() =>
    [...document.querySelectorAll('a[href="/chat/short-selling-news"]')].some(a => a.checkVisibility()),
  );
  assert.equal(hasAllReportsInIcChat, false, 'other rooms do not show All reports link');

  await member.ctx.close();
  console.log(
    'PASS chat-short-selling-news: front page, single report & back navigation, room "All reports" link (desktop & phone, isolated to room), access enforcement (disallowed member -> /chat/access?product=ic, signed-out -> /chat/login?room=short-selling-news), and 390px no sideways scroll.',
  );
} finally {
  await browser.close();
}
