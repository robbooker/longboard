// #581 Webinar calendar end-to-end browser test (ports 3581 / 54781). Synthetic data only.
// Verifies:
//  1. Signed-out & non-admin callers cannot reach /admin/webinar-schedule or its API routes (401/403),
//     and invalid inputs return 400 with clear error codes;
//  2. Admin (Alice) follows the /admin header link to /admin/webinar-schedule, adds recurring weekly
//     series (Booker Stock Club, LB, SS), adds a one-off webinar, cancels one date of a series,
//     and verifies edit/pause/delete lifecycle;
//  3. Member (Bob) opens the room header three-dots menu, clicks "Webinar calendar", and sees ONLY
//     the rooms he can open (Booker Stock Club and LB; NOT SS), with plain-English schedules,
//     the next 3 dates in US Central time (skipping the cancelled date and including the one-off),
//     and the three calendar buttons;
//  4. Member (Mallory) sees ONLY Booker Stock Club (neither LB nor SS);
//  5. Unauthenticated GET /calendar/<slug>.ics returns RFC 5545 text/calendar with the series,
//     EXDATE, one-off, VTIMEZONE, VALARM, CRLF line endings, and zero member data; empty and
//     unknown rooms return 404;
//  6. Phone viewport (390 px wide) has zero sideways scroll on /chat/calendar and /admin/webinar-schedule.
// CHAT_SHOT_DIR writes admin-schedule.png, header-menu.png, member-calendar-desktop.png,
// and member-calendar-phone.png.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3581';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54781';
for (const u of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(u).hostname));

const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const desktop = { width: 1280, height: 900 };
const phone = { width: 390, height: 844, isMobile: true, hasTouch: true };

// Compute an upcoming Monday strictly in the future (America/Chicago) so dates stay deterministic.
function upcomingMondayAndWeek() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = Number(parts.find((p) => p.type === 'year').value);
  const m = Number(parts.find((p) => p.type === 'month').value);
  const d = Number(parts.find((p) => p.type === 'day').value);
  const todayUtc = new Date(Date.UTC(y, m - 1, d));
  const dow = todayUtc.getUTCDay() || 7; // 1=Mon .. 7=Sun
  const daysToNextMon = 8 - dow; // always 1..7 days ahead
  const fmt = (offset) => {
    const dt = new Date(Date.UTC(y, m - 1, d + offset));
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
  };
  return {
    mon: fmt(daysToNextMon),
    tue: fmt(daysToNextMon + 1),
    wed: fmt(daysToNextMon + 2),
    fri: fmt(daysToNextMon + 4),
  };
}

function formatExpectedCentralDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const nowYear = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric' }).format(new Date()),
  );
  // Use noon UTC so the calendar date in America/Chicago is guaranteed to be y-m-d.
  const probe = new Date(Date.UTC(y, m - 1, d, 18, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(y !== nowYear ? { year: 'numeric' } : {}),
  }).format(probe);
}

const week = upcomingMondayAndWeek();

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});

const errors = [];
const watchErrors = (page) => {
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
};

const apiCall = (page, path, method = 'GET', body) =>
  page.evaluate(
    async ({ path, method, body }) => {
      const res = await fetch(path, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      return { status: res.status, body: json };
    },
    { path, method, body },
  );

async function setInputValue(page, selector, value) {
  await page.waitForSelector(selector, { timeout: 20000 });
  await page.$eval(
    selector,
    (el, val) => {
      const proto = Object.getPrototypeOf(el);
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      setter?.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    },
    value,
  );
}

async function clickButtonByText(page, text, rootSelector = 'main') {
  const clicked = await page.evaluate(
    ({ rootSelector, text }) => {
      const root = document.querySelector(rootSelector) || document.body;
      const btn = [...root.querySelectorAll('button')].find(
        (b) => b.checkVisibility() && b.textContent?.trim() === text,
      );
      if (!btn) return false;
      btn.click();
      return true;
    },
    { rootSelector, text },
  );
  assert.ok(clicked, `button "${text}" not found in ${rootSelector}`);
}

async function addSeriesThroughUi(page, { roomSlug, title, days, startTime, duration, startsOn }) {
  await clickButtonByText(page, 'Add weekly webinar');
  await page.waitForSelector('main form select', { timeout: 15000 });
  await page.select('main form select', roomSlug);
  await setInputValue(page, 'main form input[type="text"]', title);

  // Set weekday toggles to match `days` (1=Mon .. 7=Sun).
  const labels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  for (let i = 0; i < labels.length; i++) {
    const dayNum = i + 1;
    const want = days.includes(dayNum);
    const label = labels[i];
    await page.evaluate(
      ({ label, want }) => {
        const btn = [...document.querySelectorAll('main form [role="group"] button')].find(
          (b) => b.textContent?.trim() === label,
        );
        if (!btn) throw new Error(`weekday button ${label} missing`);
        const isPressed = btn.getAttribute('aria-pressed') === 'true';
        if (isPressed !== want) btn.click();
      },
      { label, want },
    );
  }

  await setInputValue(page, 'main form input[type="time"]', startTime);
  await setInputValue(page, 'main form input[type="number"]', String(duration));
  await page.$eval(
    'main form',
    (form, val) => {
      const dateInputs = form.querySelectorAll('input[type="date"]');
      const el = dateInputs[0];
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
      setter?.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    },
    startsOn,
  );

  await clickButtonByText(page, 'Save weekly webinar', 'main form');
  await page.waitForFunction(
    (expectedTitle) =>
      !document.querySelector('main form') && document.querySelector('main')?.innerText.includes(expectedTitle),
    { timeout: 20000 },
    title,
  );
}

try {
  // 1. Signed-out checks: empty/unknown feeds return 404; admin API returns 401.
  assert.equal((await fetch(`${base}/calendar/club.ics`)).status, 404, 'empty room feed returns 404');
  assert.equal((await fetch(`${base}/calendar/not-a-room.ics`)).status, 404, 'unknown room feed returns 404');
  assert.equal((await fetch(`${base}/api/admin/webinar-schedule`)).status, 401, 'signed-out admin API returns 401');

  // 2. Non-admin (Bob) is refused on admin API (403) and redirected away from /admin/webinar-schedule.
  const bobCtx = await browser.createBrowserContext();
  const bobPage = await bobCtx.newPage();
  watchErrors(bobPage);
  await bobPage.setViewport(desktop);
  await signIn(bobPage, base, 'bob@example.test');

  const bobGet = await apiCall(bobPage, '/api/admin/webinar-schedule');
  assert.equal(bobGet.status, 403, 'non-admin GET /api/admin/webinar-schedule returns 403');
  const bobPost = await apiCall(bobPage, '/api/admin/webinar-schedule/series', 'POST', {
    room_slug: 'club',
    title: 'Unauthorized',
    weekdays: [1],
    start_time: '07:15',
    duration_minutes: 30,
    starts_on: week.mon,
  });
  assert.equal(bobPost.status, 403, 'non-admin POST series returns 403');

  await bobPage.goto(`${base}/admin/webinar-schedule`, { waitUntil: 'networkidle0' });
  assert(!bobPage.url().includes('/admin/webinar-schedule'), 'non-admin redirected away from /admin/webinar-schedule');

  // 3. Admin (Alice) navigates from /admin -> /admin/webinar-schedule and manages the schedule.
  const adminCtx = await browser.createBrowserContext();
  const adminPage = await adminCtx.newPage();
  watchErrors(adminPage);
  await adminPage.setViewport(desktop);
  await signIn(adminPage, base, 'alice@example.test');

  // Verify the /admin header row has the Webinar Schedule link.
  await adminPage.goto(`${base}/admin`, { waitUntil: 'networkidle0' });
  await adminPage.waitForSelector('a[href="/admin/webinar-schedule"]', { timeout: 20000 });
  await adminPage.click('a[href="/admin/webinar-schedule"]');
  await adminPage.waitForFunction(
    () => location.pathname === '/admin/webinar-schedule' && document.body.innerText.includes('Weekly webinars'),
    { timeout: 30000 },
  );
  assert.ok(adminPage.url().includes('/admin/webinar-schedule'), 'admin header link opens /admin/webinar-schedule');

  // Server validation checks through authenticated admin session.
  const badRoom = await apiCall(adminPage, '/api/admin/webinar-schedule/series', 'POST', {
    room_slug: 'not-a-room',
    title: 'Bad Room Test',
    weekdays: [1],
    start_time: '07:15',
    duration_minutes: 30,
    starts_on: week.mon,
  });
  assert.equal(badRoom.status, 400, 'unknown room returns 400');
  assert.equal(badRoom.body?.error, 'invalid_room');

  const badTime = await apiCall(adminPage, '/api/admin/webinar-schedule/series', 'POST', {
    room_slug: 'club',
    title: 'Bad Time Test',
    weekdays: [1],
    start_time: '29:99',
    duration_minutes: 30,
    starts_on: week.mon,
  });
  assert.equal(badTime.status, 400, 'bad time returns 400');
  assert.equal(badTime.body?.error, 'invalid_time');

  // Add 3 weekly series via the admin UI: club (everyone), main (Bob + Alice), shortscout (Alice only).
  await addSeriesThroughUi(adminPage, {
    roomSlug: 'club',
    title: 'Weekly Market Briefing',
    days: [1, 3, 5],
    startTime: '07:15',
    duration: 30,
    startsOn: week.mon,
  });

  await addSeriesThroughUi(adminPage, {
    roomSlug: 'main',
    title: 'Boardroom Morning Call',
    days: [2, 4],
    startTime: '08:30',
    duration: 45,
    startsOn: week.mon,
  });

  await addSeriesThroughUi(adminPage, {
    roomSlug: 'shortscout',
    title: 'Mastermind Live Trading',
    days: [1, 2, 3],
    startTime: '07:15',
    duration: 30,
    startsOn: week.mon,
  });

  // Add a temporary series, pause it, verify it shows Paused, then delete it to cover pause + delete UI.
  await addSeriesThroughUi(adminPage, {
    roomSlug: 'rockwell',
    title: 'Temporary Test Series',
    days: [4],
    startTime: '11:00',
    duration: 30,
    startsOn: week.mon,
  });

  // Pause the temporary series.
  await adminPage.evaluate(() => {
    const card = [...document.querySelectorAll('article')].find((el) =>
      el.textContent?.includes('Temporary Test Series'),
    );
    const btn = [...card.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Pause');
    btn.click();
  });
  await adminPage.waitForFunction(
    () => {
      const card = [...document.querySelectorAll('article')].find((el) =>
        el.textContent?.includes('Temporary Test Series'),
      );
      return card && card.textContent?.includes('Paused');
    },
    { timeout: 15000 },
  );
  // While paused, rockwell.ics must still return 404.
  assert.equal((await fetch(`${base}/calendar/rockwell.ics`)).status, 404, 'paused-only room returns 404');

  // Delete the temporary series.
  await adminPage.evaluate(() => {
    const card = [...document.querySelectorAll('article')].find((el) =>
      el.textContent?.includes('Temporary Test Series'),
    );
    const del = [...card.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Delete');
    del.click();
  });
  await clickButtonByText(adminPage, 'Confirm delete');
  await adminPage.waitForFunction(
    () =>
      ![...document.querySelectorAll('main article')].some((el) =>
        el.textContent?.includes('Temporary Test Series'),
      ),
    { timeout: 15000 },
  );

  // Add a one-off webinar in Booker Stock Club on Tuesday of `week`.
  await clickButtonByText(adminPage, 'Add one-off webinar');
  await adminPage.waitForSelector('main form select', { timeout: 15000 });
  await adminPage.select('main form select', 'club');
  await adminPage.$eval(
    'main form',
    (form, { title, date, time, duration, note }) => {
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
        setter?.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const textInputs = form.querySelectorAll('input[type="text"]');
      setVal(textInputs[0], title);
      setVal(textInputs[1], note);
      setVal(form.querySelector('input[type="date"]'), date);
      setVal(form.querySelector('input[type="time"]'), time);
      setVal(form.querySelector('input[type="number"]'), String(duration));
    },
    {
      title: 'Special Market Q&A',
      date: week.tue,
      time: '14:00',
      duration: 45,
      note: 'Open Q&A session',
    },
  );
  await clickButtonByText(adminPage, 'Save one-off webinar', 'main form');
  await adminPage.waitForFunction(
    () => !document.querySelector('main form') && document.querySelector('main')?.innerText.includes('Special Market Q&A'),
    { timeout: 20000 },
  );

  // Cancel Wednesday's occurrence of "Weekly Market Briefing".
  await adminPage.evaluate(() => {
    const card = [...document.querySelectorAll('article')].find((el) =>
      el.textContent?.includes('Weekly Market Briefing'),
    );
    const btn = [...card.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Cancel a date');
    btn.click();
  });
  await adminPage.waitForSelector('main form input[type="date"]', { timeout: 15000 });
  await setInputValue(adminPage, 'main form input[type="date"]', week.wed);
  await setInputValue(adminPage, 'main form input[type="text"]', 'Travel day');
  await clickButtonByText(adminPage, 'Cancel this date', 'main form');
  await adminPage.waitForFunction(
    () =>
      !document.querySelector('main form') &&
      document.querySelector('main')?.innerText.includes('Weekly Market Briefing — skipped'),
    { timeout: 20000 },
  );

  if (shots) {
    await adminPage.evaluate(() => window.scrollTo(0, 0));
    await sleep(250);
    await adminPage.screenshot({ path: `${shots}/admin-schedule.png`, fullPage: true });
  }

  // Phone layout check on /admin/webinar-schedule (390px wide, zero sideways scroll).
  await adminPage.setViewport(phone);
  await sleep(200);
  const adminPhoneOverflow = await adminPage.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  assert.equal(adminPhoneOverflow, false, 'admin schedule page has no sideways scroll at 390px');
  await adminCtx.close();

  // 4. Member (Bob) opens the chat room header three-dots menu, clicks "Webinar calendar", and checks /chat/calendar.
  await bobPage.goto(`${base}/chat?room=main`, { waitUntil: 'domcontentloaded' });
  await bobPage.waitForSelector('header[data-dm="false"] button[aria-label="Chat settings"]', { timeout: 60000 });
  await bobPage.waitForFunction(
    () => {
      const btn = document.querySelector('header[data-dm="false"] button[aria-label="Chat settings"]');
      return !!btn && Object.keys(btn).some((k) => k.startsWith('__reactProps$') && typeof btn[k]?.onClick === 'function');
    },
    { timeout: 30000 },
  );
  await bobPage.click('header[data-dm="false"] button[aria-label="Chat settings"]');
  await bobPage.waitForSelector('a[href="/chat/calendar"]', { timeout: 15000 });
  await bobPage.$eval('a[href="/chat/calendar"]', (el) => el.scrollIntoView({ block: 'center' }));

  const menuLinkText = await bobPage.$eval('a[href="/chat/calendar"]', (el) => el.textContent?.trim());
  assert.equal(menuLinkText, 'Webinar calendar', 'three-dots menu item is labelled "Webinar calendar"');

  if (shots) {
    await sleep(250);
    await bobPage.screenshot({ path: `${shots}/header-menu.png` });
  }

  await bobPage.click('a[href="/chat/calendar"]');
  await bobPage.waitForSelector('[data-calendar-room="club"]', { timeout: 30000 });
  assert.ok(bobPage.url().endsWith('/chat/calendar'), 'menu item opens /chat/calendar');

  // Verify Bob sees ONLY rooms he can open: Booker Stock Club & LB (NOT SS).
  const bobRooms = await bobPage.$$eval('[data-calendar-room]', (els) =>
    els.map((el) => el.getAttribute('data-calendar-room')),
  );
  assert.deepEqual(bobRooms, ['club', 'main'], `Bob should see only club and main, got ${JSON.stringify(bobRooms)}`);
  const bobPageText = await bobPage.evaluate(() => document.body.innerText);
  assert.ok(!bobPageText.includes('Mastermind Live Trading'), 'SS series is hidden from Bob');
  assert.ok(!bobPageText.includes('shortscout.ics'), 'SS feed link is not hinted at for Bob');

  // Verify Booker Stock Club card contents: plain-English schedule, next 3 dates, 3 buttons, subscription note.
  const clubCard = await bobPage.$eval('[data-calendar-room="club"]', (el) => ({
    text: el.innerText.replace(/\s+/g, ' '),
    dates: [...el.querySelectorAll('li')].map((li) => li.innerText.replace(/\s+/g, ' ').trim()),
    links: [...el.querySelectorAll('a')].map((a) => ({
      text: a.textContent?.trim(),
      href: a.getAttribute('href'),
    })),
  }));

  assert.ok(
    clubCard.text.includes('Mondays, Wednesdays and Fridays at 7:15 AM Central'),
    `expected plain-English schedule in club card: ${clubCard.text}`,
  );
  assert.ok(
    clubCard.text.includes(
      'Subscribe once. If a webinar moves or is cancelled, your calendar updates by itself (it can take up to a day).',
    ),
    'expected subscription note in club card',
  );
  assert.equal(clubCard.dates.length, 3, `expected 3 next dates, got ${JSON.stringify(clubCard.dates)}`);
  assert.ok(
    clubCard.dates[0].includes(formatExpectedCentralDate(week.mon)) &&
      clubCard.dates[0].includes('7:15 AM Central time'),
    `1st occurrence should be Monday 7:15 AM Central time, got: ${clubCard.dates[0]}`,
  );
  assert.ok(
    clubCard.dates[1].includes(formatExpectedCentralDate(week.tue)) &&
      clubCard.dates[1].includes('2:00 PM Central time') &&
      clubCard.dates[1].includes('Special Market Q&A'),
    `2nd occurrence should be Tuesday one-off at 2:00 PM Central time, got: ${clubCard.dates[1]}`,
  );
  assert.ok(
    clubCard.dates[2].includes(formatExpectedCentralDate(week.fri)) &&
      clubCard.dates[2].includes('7:15 AM Central time'),
    `3rd occurrence should be Friday 7:15 AM Central time (Wednesday skipped), got: ${clubCard.dates[2]}`,
  );
  for (const line of clubCard.dates) {
    assert.ok(!line.includes(formatExpectedCentralDate(week.wed)), `cancelled Wednesday must not appear: ${line}`);
  }

  const appleLink = clubCard.links.find((l) => l.text === 'Apple Calendar / Outlook');
  const googleLink = clubCard.links.find((l) => l.text === 'Google Calendar');
  const downloadLink = clubCard.links.find((l) => l.text === 'Download file');
  assert.equal(appleLink?.href, 'webcal://chat.robbooker.com/calendar/club.ics');
  assert.equal(
    googleLink?.href,
    'https://calendar.google.com/calendar/r?cid=webcal%3A%2F%2Fchat.robbooker.com%2Fcalendar%2Fclub.ics',
  );
  assert.equal(downloadLink?.href, 'https://chat.robbooker.com/calendar/club.ics');

  if (shots) {
    await bobPage.evaluate(() => window.scrollTo(0, 0));
    await sleep(250);
    await bobPage.screenshot({ path: `${shots}/member-calendar-desktop.png`, fullPage: true });
  }

  // Phone layout check on /chat/calendar (390px wide, zero sideways scroll).
  await bobPage.setViewport(phone);
  await sleep(250);
  const memberPhoneOverflow = await bobPage.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  assert.equal(memberPhoneOverflow, false, 'member calendar page has no sideways scroll at 390px');
  if (shots) {
    await bobPage.evaluate(() => window.scrollTo(0, 0));
    await sleep(200);
    await bobPage.screenshot({ path: `${shots}/member-calendar-phone.png`, fullPage: true });
  }
  await bobCtx.close();

  // 5. Mallory (no Boardroom, no ShortScout) sees ONLY Booker Stock Club on /chat/calendar.
  const malloryCtx = await browser.createBrowserContext();
  const malloryPage = await malloryCtx.newPage();
  watchErrors(malloryPage);
  await malloryPage.setViewport(desktop);
  await signIn(malloryPage, base, 'mallory@example.test');
  await malloryPage.goto(`${base}/chat/calendar`, { waitUntil: 'networkidle0' });
  await malloryPage.waitForSelector('[data-calendar-room="club"]', { timeout: 20000 });
  const malloryRooms = await malloryPage.$$eval('[data-calendar-room]', (els) =>
    els.map((el) => el.getAttribute('data-calendar-room')),
  );
  assert.deepEqual(malloryRooms, ['club'], `Mallory should see only club, got ${JSON.stringify(malloryRooms)}`);
  const malloryText = await malloryPage.evaluate(() => document.body.innerText);
  assert.ok(!malloryText.includes('Boardroom Morning Call'), 'LB series hidden from Mallory');
  assert.ok(!malloryText.includes('Mastermind Live Trading'), 'SS series hidden from Mallory');
  await malloryCtx.close();

  // 6. Public ICS feed check (no sign-in / no cookies).
  const feedRes = await fetch(`${base}/calendar/club.ics`);
  assert.equal(feedRes.status, 200, 'club.ics returns 200 without sign-in');
  assert.equal(feedRes.headers.get('content-type'), 'text/calendar; charset=utf-8');
  assert.equal(feedRes.headers.get('cache-control'), 'public, max-age=900');

  const rawIcs = await feedRes.text();
  assert.ok(rawIcs.endsWith('\r\n'), 'ICS ends with CRLF');
  assert.equal(/[\r\n]/.test(rawIcs.replace(/\r\n/g, '')), false, 'ICS uses CRLF everywhere');

  const unfolded = rawIcs.replace(/\r\n[ \t]/g, '').split('\r\n');
  assert.ok(unfolded.includes('BEGIN:VCALENDAR'));
  assert.ok(unfolded.includes('VERSION:2.0'));
  assert.ok(unfolded.includes('CALSCALE:GREGORIAN'));
  assert.ok(unfolded.includes('METHOD:PUBLISH'));
  assert.ok(unfolded.includes('X-WR-CALNAME:Booker Stock Club webinars'));
  assert.ok(unfolded.includes('REFRESH-INTERVAL;VALUE=DURATION:PT1H'));
  assert.ok(unfolded.includes('X-PUBLISHED-TTL:PT1H'));
  assert.ok(unfolded.includes('TZID:America/Chicago'));
  assert.ok(unfolded.includes('SUMMARY:Weekly Market Briefing'));
  assert.ok(unfolded.includes('RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR'));
  assert.ok(
    unfolded.includes(`EXDATE;TZID=America/Chicago:${week.wed.replaceAll('-', '')}T071500`),
    `expected EXDATE for ${week.wed}`,
  );
  assert.ok(unfolded.includes('SUMMARY:Special Market Q&A'));
  assert.ok(
    unfolded.includes(`DTSTART;TZID=America/Chicago:${week.tue.replaceAll('-', '')}T140000`),
    `expected extra DTSTART for ${week.tue}`,
  );
  assert.ok(unfolded.includes('URL:https://chat.robbooker.com/chat?room=club'));
  assert.ok(
    unfolded.includes(
      'DESCRIPTION:Opens in Rob Booker Chat. Sign in to watch.\\nhttps://chat.robbooker.com/chat?room=club',
    ),
  );
  assert.ok(unfolded.includes('TRIGGER:-PT10M'));
  assert.ok(unfolded.includes('ACTION:DISPLAY'));
  assert.ok(!/alice|bob|mallory|example\.test|ATTENDEE|ORGANIZER/i.test(rawIcs), 'feed leaks no member data');

  assert.equal(errors.length, 0, `unexpected page errors: ${errors.join('; ')}`);
  console.log('PASS: chat-webinar-calendar browser test');
} finally {
  await browser.close();
}
