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
    today: fmt(0),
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

  // 4. Member (Bob) checks Pages entry "Calendar of Events", room header three-dots menu item,
  //    in-chat desktop (light & dark), in-chat phone (390px), and /chat/calendar with real webinar names.
  await bobCtx.setCookie({ name: 'longboard-chat-theme', value: 'light', domain: 'localhost', path: '/' });
  await bobPage.evaluate(() => {
    try { localStorage.setItem('longboard-public-chat-theme-v1', 'light'); } catch {}
  });
  await bobPage.goto(`${base}/chat?room=main`, { waitUntil: 'domcontentloaded' });
  await bobPage.waitForSelector('nav[aria-label="Chat rooms"] a[data-chat-page="calendar-of-events"]', { timeout: 60000 });
  const sidebarEntryText = await bobPage.$eval(
    'nav[aria-label="Chat rooms"] a[data-chat-page="calendar-of-events"]',
    (el) => el.textContent?.trim(),
  );
  assert.equal(sidebarEntryText, 'Calendar of Events', 'Pages sidebar lists built-in "Calendar of Events"');
  // #644: Calendar of Events sits right under What's New and right above FAQ, once.
  const topOrder = await bobPage.$eval('nav[aria-label="Chat rooms"]', (nav) => {
    const rows = [...nav.querySelectorAll('a')];
    const at = (test) => rows.findIndex(test);
    return {
      whatsNew: at((a) => (a.getAttribute('href') || '').includes('room=whats-new')),
      calendar: at((a) => a.getAttribute('data-chat-page') === 'calendar-of-events'),
      faq: at((a) => a.hasAttribute('data-chat-faq')),
      calendarRows: rows.filter((a) => a.getAttribute('data-chat-page') === 'calendar-of-events').length,
    };
  });
  assert.ok(topOrder.whatsNew >= 0 && topOrder.faq >= 0, `What's New and FAQ rows present: ${JSON.stringify(topOrder)}`);
  assert.equal(topOrder.calendar, topOrder.whatsNew + 1, `Calendar right under What's New: ${JSON.stringify(topOrder)}`);
  assert.equal(topOrder.faq, topOrder.calendar + 1, `FAQ right under Calendar: ${JSON.stringify(topOrder)}`);
  assert.equal(topOrder.calendarRows, 1, 'Calendar of Events shows once in the sidebar');
  // The Calendar of Events is also an app (for Six cards and Quad panes), but never a second row under Apps.
  assert.equal(await bobPage.$('nav[aria-label="Chat rooms"] a[data-chat-app="calendar"]'), null, 'Calendar of Events is not listed under Apps');

  await bobPage.waitForSelector('header[data-dm="false"] button[aria-label="Chat settings"]', { timeout: 60000 });
  await bobPage.waitForFunction(
    () => {
      const btn = document.querySelector('header[data-dm="false"] button[aria-label="Chat settings"]');
      return !!btn && Object.keys(btn).some((k) => k.startsWith('__reactProps$') && typeof btn[k]?.onClick === 'function');
    },
    { timeout: 30000 },
  );
  await bobPage.click('header[data-dm="false"] button[aria-label="Chat settings"]');
  await bobPage.waitForSelector('[data-menu-webinar-calendar="true"]', { timeout: 15000 });
  await bobPage.$eval('[data-menu-webinar-calendar="true"]', (el) => el.scrollIntoView({ block: 'center' }));

  const menuLinkText = await bobPage.$eval('[data-menu-webinar-calendar="true"]', (el) => el.textContent?.trim());
  assert.equal(menuLinkText, 'Webinar calendar', 'three-dots menu item is labelled "Webinar calendar"');

  if (shots) {
    await sleep(250);
    await bobPage.screenshot({ path: `${shots}/header-menu.png` });
  }

  // Clicking the three-dots menu item opens Calendar of Events INSIDE the chat (not /chat/calendar, no iframe).
  await bobPage.click('[data-menu-webinar-calendar="true"]');
  await bobPage.waitForSelector('[data-webinar-calendar="ready"] [data-calendar-room="club"]', { timeout: 30000 });
  assert.equal(new URL(bobPage.url()).pathname, '/chat', 'menu item stays inside /chat');
  assert.equal(new URL(bobPage.url()).searchParams.get('page'), 'calendar-of-events', 'menu item opens page=calendar-of-events');
  assert.equal(
    await bobPage.$eval('nav[aria-label="Chat rooms"] a[data-chat-page="calendar-of-events"]', (el) => el.getAttribute('aria-current')),
    'page',
    'Calendar of Events sidebar row is active',
  );
  assert.equal(await bobPage.$('[data-webinar-calendar] iframe'), null, 'in-chat calendar does NOT use an iframe');

  // Verify signed-out API returns 401 + no-store, and signed-in API returns 200 + no-store.
  const signedOutApi = await fetch(`${base}/api/chat/pages/webinar-calendar`);
  assert.equal(signedOutApi.status, 401, 'signed-out /api/chat/pages/webinar-calendar returns 401');
  assert.equal(signedOutApi.headers.get('cache-control'), 'no-store', '401 response has Cache-Control: no-store');
  const bobApiRes = await bobPage.evaluate(async () => {
    const r = await fetch('/api/chat/pages/webinar-calendar', { cache: 'no-store' });
    return { status: r.status, cache: r.headers.get('cache-control'), body: await r.json() };
  });
  assert.equal(bobApiRes.status, 200, 'signed-in /api/chat/pages/webinar-calendar returns 200');
  assert.equal(bobApiRes.cache, 'no-store', '200 response has Cache-Control: no-store');
  assert.deepEqual(bobApiRes.body.rooms.map((r) => r.slug), ['club', 'main'], 'API returns only Bob allowed rooms');
  assert.ok(Array.isArray(bobApiRes.body.occurrences) && bobApiRes.body.occurrences.length > 0, 'API returns calendar occurrences');
  assert.ok(
    bobApiRes.body.occurrences.every((o) => ['club', 'main'].includes(o.roomSlug)),
    'API occurrences exclude disallowed rooms',
  );

  // Verify the calendar month grid at desktop width (top of page, above "Add these to your own calendar").
  await bobPage.waitForSelector('[data-webinar-calendar="ready"] [data-calendar-grid="true"]', { timeout: 20000 });
  const gridMeta = await bobPage.evaluate((todayStr) => {
    const gridWrap = document.querySelector('[data-calendar-layout="grid"]');
    const agendaWrap = document.querySelector('[data-calendar-layout="agenda"]');
    const table = document.querySelector('[data-calendar-grid="true"]');
    const caption = table?.querySelector('caption')?.textContent?.trim() ?? '';
    const headers = [...(table?.querySelectorAll('thead th[scope="col"]') ?? [])].map((th) => th.textContent?.trim());
    const prevBtn = document.querySelector('[data-calendar-prev="true"]');
    const nextBtn = document.querySelector('[data-calendar-next="true"]');
    const todayCell = document.querySelector(`[data-calendar-date="${todayStr}"]`);
    const monthLabel = document.querySelector('[data-calendar-month-label="true"]')?.textContent?.trim() ?? '';
    const subHeading = [...document.querySelectorAll('[data-webinar-calendar="ready"] h3')].find(
      (h) => h.textContent?.trim() === 'Add these to your own calendar',
    );
    const legendText = document.querySelector('[data-calendar-legend="true"]')?.textContent ?? '';
    return {
      gridVisible: Boolean(gridWrap?.checkVisibility()),
      agendaVisible: Boolean(agendaWrap?.checkVisibility()),
      caption,
      headers,
      monthLabel,
      headerText: gridWrap?.textContent ?? '',
      prevDisabled: Boolean(prevBtn?.hasAttribute('disabled')),
      nextDisabled: Boolean(nextBtn?.hasAttribute('disabled')),
      hasTodayMarker: todayCell?.getAttribute('data-today') === 'true',
      todaySrText: todayCell?.textContent ?? '',
      gridAboveCards:
        Boolean(gridWrap && subHeading) &&
        gridWrap.getBoundingClientRect().top < subHeading.getBoundingClientRect().top,
      legendText,
    };
  }, week.today);

  assert.equal(gridMeta.gridVisible, true, 'month grid is visible at desktop width');
  assert.equal(gridMeta.agendaVisible, false, 'phone agenda is hidden at desktop width');
  assert.deepEqual(gridMeta.headers, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], 'Monday-first 7-column grid');
  assert.ok(gridMeta.caption.includes('Central time'), `table caption mentions Central time: ${gridMeta.caption}`);
  assert.ok(gridMeta.headerText.includes('Central time'), 'calendar header states Central time');
  assert.equal(gridMeta.prevDisabled, true, 'previous month button is disabled on current month');
  assert.equal(gridMeta.nextDisabled, false, 'next month button is enabled on current month');
  assert.equal(gridMeta.hasTodayMarker, true, `today (${week.today}) is marked in current month grid`);
  assert.ok(gridMeta.todaySrText.includes('Today'), 'today cell includes screen-reader Today label');
  assert.equal(gridMeta.gridAboveCards, true, 'calendar grid appears above "Add these to your own calendar"');
  assert.ok(gridMeta.legendText.includes('Weekly Market Briefing'), 'legend includes club webinar');
  assert.ok(gridMeta.legendText.includes('Boardroom Morning Call'), 'legend includes main webinar');

  // Verify month navigation: next -> next (disabled at +2) -> Today (back to current, prev disabled).
  await bobPage.click('[data-calendar-next="true"]');
  const monthPlus1 = await bobPage.$eval('[data-calendar-month-label="true"]', (el) => el.textContent?.trim());
  assert.notEqual(monthPlus1, gridMeta.monthLabel, 'next month button advances displayed month');
  assert.equal(
    await bobPage.$eval('[data-calendar-prev="true"]', (el) => el.hasAttribute('disabled')),
    false,
    'previous month button enables after advancing',
  );
  await bobPage.click('[data-calendar-next="true"]');
  assert.equal(
    await bobPage.$eval('[data-calendar-next="true"]', (el) => el.hasAttribute('disabled')),
    true,
    'next month button disables at +2 months',
  );
  await bobPage.click('[data-calendar-today-btn="true"]');
  assert.equal(
    await bobPage.$eval('[data-calendar-month-label="true"]', (el) => el.textContent?.trim()),
    gridMeta.monthLabel,
    'Today button returns to current month',
  );
  assert.equal(
    await bobPage.$eval('[data-calendar-prev="true"]', (el) => el.hasAttribute('disabled')),
    true,
    'previous month button disables again on current month',
  );

  // If the seeded week starts in next month (near month-end), step to next month to inspect those cells.
  if (week.mon.slice(0, 7) !== week.today.slice(0, 7)) {
    await bobPage.click('[data-calendar-next="true"]');
  }

  // Verify seeded occurrences on the right weekdays, cancelled Wednesday absent, one-off marker present.
  const weekCells = await bobPage.evaluate((w) => {
    const readCell = (dateStr) => {
      const cell = document.querySelector(`[data-calendar-date="${dateStr}"]`);
      const chips = [...(cell?.querySelectorAll('[data-calendar-chip="true"]') ?? [])].map((btn) => ({
        text: btn.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        kind: btn.getAttribute('data-occurrence-kind'),
        room: btn.getAttribute('data-room-slug'),
        hasOneTime: Boolean(btn.querySelector('[data-one-time="true"]')),
        ariaLabel: btn.getAttribute('aria-label') ?? '',
      }));
      return { found: Boolean(cell), chips };
    };
    return {
      mon: readCell(w.mon),
      tue: readCell(w.tue),
      wed: readCell(w.wed),
      fri: readCell(w.fri),
    };
  }, week);

  assert.equal(weekCells.mon.found, true, `Monday cell ${week.mon} rendered`);
  assert.ok(
    weekCells.mon.chips.some((c) => c.text.includes('7:15a') && c.text.includes('Weekly Market Briefing')),
    `Monday has Weekly Market Briefing chip: ${JSON.stringify(weekCells.mon.chips)}`,
  );
  assert.ok(
    !weekCells.mon.chips.some((c) => c.text.includes('Mastermind Live Trading')),
    'Bob sees no SS chips on Monday',
  );
  assert.ok(
    weekCells.tue.chips.some((c) => c.text.includes('8:30a') && c.text.includes('Boardroom Morning Call')),
    `Tuesday has Boardroom Morning Call chip: ${JSON.stringify(weekCells.tue.chips)}`,
  );
  assert.ok(
    weekCells.tue.chips.some(
      (c) => c.kind === 'extra' && c.hasOneTime && c.text.includes('2p') && c.text.includes('Special Market Q&A'),
    ),
    `Tuesday has one-off Special Market Q&A chip with marker: ${JSON.stringify(weekCells.tue.chips)}`,
  );
  assert.ok(
    !weekCells.wed.chips.some((c) => c.text.includes('Weekly Market Briefing')),
    `cancelled Wednesday (${week.wed}) has no Weekly Market Briefing chip: ${JSON.stringify(weekCells.wed.chips)}`,
  );
  assert.ok(
    weekCells.fri.chips.some((c) => c.text.includes('7:15a') && c.text.includes('Weekly Market Briefing')),
    `Friday has Weekly Market Briefing chip: ${JSON.stringify(weekCells.fri.chips)}`,
  );

  // Verify Bob sees ONLY rooms he can open with REAL webinar names on the in-chat page.
  const inChatRooms = await bobPage.$$eval('[data-webinar-calendar="ready"] [data-calendar-room]', (els) =>
    els.map((el) => ({
      slug: el.getAttribute('data-calendar-room'),
      heading: el.querySelector('h3')?.textContent?.trim(),
      openLink: el.querySelector('a[href^="/chat?room="]')?.textContent?.trim(),
    })),
  );
  assert.deepEqual(inChatRooms, [
    { slug: 'club', heading: 'Weekly Market Briefing', openLink: 'Open Booker Stock Club →' },
    { slug: 'main', heading: 'Boardroom Morning Call', openLink: 'Open LB →' },
  ]);
  const inChatText = await bobPage.$eval('[data-webinar-calendar="ready"]', (el) => el.innerText);
  assert.ok(!inChatText.includes('Mastermind Live Trading'), 'SS series is hidden from Bob in chat');
  assert.ok(!inChatText.includes('shortscout.ics'), 'SS feed link is not hinted at for Bob in chat');

  // Verify in-chat Booker Stock Club card: schedule, next 3 dates, 3 buttons (>=44px), target/rel, subscription note.
  const inChatClub = await bobPage.$eval('[data-webinar-calendar="ready"] [data-calendar-room="club"]', (el) => ({
    text: el.innerText.replace(/\s+/g, ' '),
    dates: [...el.querySelectorAll('li')].map((li) => li.innerText.replace(/\s+/g, ' ').trim()),
    links: [...el.querySelectorAll('a')].map((a) => ({
      text: a.textContent?.trim(),
      href: a.getAttribute('href'),
      target: a.getAttribute('target'),
      rel: a.getAttribute('rel'),
      height: Math.round(a.getBoundingClientRect().height),
    })),
  }));
  assert.ok(
    inChatClub.text.includes('Mondays, Wednesdays and Fridays at 7:15 AM Central'),
    `expected plain-English schedule in in-chat club card: ${inChatClub.text}`,
  );
  assert.ok(
    inChatClub.text.includes(
      'Subscribe once. If a webinar moves or is cancelled, your calendar updates by itself (it can take up to a day).',
    ),
    'expected subscription note in in-chat club card',
  );
  assert.equal(inChatClub.dates.length, 3, `expected 3 next dates in chat, got ${JSON.stringify(inChatClub.dates)}`);
  const inChatApple = inChatClub.links.find((l) => l.text === 'Apple Calendar / Outlook');
  const inChatGoogle = inChatClub.links.find((l) => l.text === 'Google Calendar');
  const inChatDownload = inChatClub.links.find((l) => l.text === 'Download file');
  assert.equal(inChatApple?.href, 'webcal://chat.robbooker.com/calendar/club.ics');
  assert.equal(inChatApple?.target, null, 'webcal:// link uses plain href without target=_blank');
  assert.equal(
    inChatGoogle?.href,
    'https://calendar.google.com/calendar/r?cid=webcal%3A%2F%2Fchat.robbooker.com%2Fcalendar%2Fclub.ics',
  );
  assert.equal(inChatGoogle?.target, '_blank', 'Google Calendar opens in new tab');
  assert.equal(inChatGoogle?.rel, 'noopener noreferrer');
  assert.equal(inChatDownload?.href, 'https://chat.robbooker.com/calendar/club.ics');
  assert.equal(inChatDownload?.target, '_blank');
  assert.equal(inChatDownload?.rel, 'noopener noreferrer');
  for (const btn of [inChatApple, inChatGoogle, inChatDownload]) {
    assert.ok(btn.height >= 44, `button "${btn.text}" must be >= 44px tall, got ${btn.height}`);
  }

  if (shots) {
    await bobPage.$eval('[data-webinar-calendar="ready"]', (el) => { el.scrollTop = 0; });
    await sleep(300);
    await bobPage.screenshot({ path: `${shots}/in-chat-calendar-desktop-light.png` });
    await bobPage.screenshot({ path: `${shots}/in-chat-desktop-light.png` });
  }

  // Click the one-off chip -> verify anchored popover details + Escape closes and returns focus to chip.
  const oneOffSelector = `[data-calendar-date="${week.tue}"] [data-calendar-chip="true"][data-occurrence-kind="extra"]`;
  await bobPage.click(oneOffSelector);
  await bobPage.waitForSelector('[data-calendar-popover="true"]', { timeout: 10000 });
  const popoverInfo = await bobPage.$eval('[data-calendar-popover="true"]', (el) => ({
    text: el.innerText.replace(/\s+/g, ' ').trim(),
    roomHref: el.querySelector('a[data-popover-open-room]')?.getAttribute('href'),
    roomLinkText: el.querySelector('a[data-popover-open-room]')?.textContent?.trim(),
  }));
  assert.ok(popoverInfo.text.includes('Special Market Q&A'), `popover shows title: ${popoverInfo.text}`);
  assert.ok(popoverInfo.text.includes('2:00 to 2:45 PM Central time'), `popover shows Central time range: ${popoverInfo.text}`);
  assert.ok(popoverInfo.text.includes('Open Q&A session'), `popover shows one-off note: ${popoverInfo.text}`);
  assert.equal(popoverInfo.roomLinkText, 'Open Booker Stock Club →');
  assert.equal(popoverInfo.roomHref, '/chat?room=club');

  if (shots) {
    await sleep(250);
    await bobPage.screenshot({ path: `${shots}/popover-open.png` });
  }

  await bobPage.keyboard.press('Escape');
  await bobPage.waitForFunction(() => !document.querySelector('[data-calendar-popover="true"]'), { timeout: 10000 });
  const focusReturned = await bobPage.evaluate(
    (sel) => document.activeElement === document.querySelector(sel),
    oneOffSelector,
  );
  assert.equal(focusReturned, true, 'pressing Escape closes popover and returns focus to the chip');

  // Click Boardroom Morning Call chip -> click its "Open LB →" link -> switches room inside chat!
  const mainChipSelector = `[data-calendar-date="${week.tue}"] [data-calendar-chip="true"][data-room-slug="main"]`;
  await bobPage.click(mainChipSelector);
  await bobPage.waitForSelector('[data-calendar-popover="true"] a[data-popover-open-room="main"]', { timeout: 10000 });
  await bobPage.click('[data-calendar-popover="true"] a[data-popover-open-room="main"]');
  await bobPage.waitForFunction(() => !document.querySelector('[data-webinar-calendar]'), { timeout: 15000 });
  assert.equal(new URL(bobPage.url()).pathname, '/chat', 'popover room link stays inside /chat');
  assert.equal(new URL(bobPage.url()).searchParams.get('room'), 'main', 'popover room link switches to LB room');

  // Return via Pages sidebar entry.
  await bobPage.click('nav[aria-label="Chat rooms"] a[data-chat-page="calendar-of-events"]');
  await bobPage.waitForSelector('[data-webinar-calendar="ready"] [data-calendar-room="club"]', { timeout: 20000 });

  // Dark theme check & screenshot on desktop.
  await bobCtx.setCookie({ name: 'longboard-chat-theme', value: 'dark', domain: 'localhost', path: '/' });
  await bobPage.evaluate(() => {
    try { localStorage.setItem('longboard-public-chat-theme-v1', 'dark'); } catch {}
  });
  await bobPage.goto(`${base}/chat?page=calendar-of-events`, { waitUntil: 'domcontentloaded' });
  await bobPage.waitForSelector('[data-webinar-calendar="ready"] [data-calendar-room="club"]', { timeout: 30000 });
  const darkCheck = await bobPage.evaluate(() => {
    const el = document.querySelector('[data-webinar-calendar]');
    const scope = el?.closest('[data-theme]');
    const s = el ? getComputedStyle(el) : null;
    return {
      theme: scope?.getAttribute('data-theme'),
      bg: s?.backgroundColor ?? null,
      ink: s?.color ?? null,
    };
  });
  assert.equal(darkCheck.theme, 'dark', 'in-chat calendar respects dark chat theme');
  const rgbSum = (c) => (c?.match(/\d+/g) ?? []).slice(0, 3).map(Number).reduce((a, b) => a + b, 0);
  assert.ok(rgbSum(darkCheck.bg) < 200 && rgbSum(darkCheck.ink) > 500, `expected dark bg and light ink, got ${JSON.stringify(darkCheck)}`);
  if (shots) {
    await sleep(350);
    await bobPage.screenshot({ path: `${shots}/in-chat-calendar-desktop-dark.png` });
    await bobPage.screenshot({ path: `${shots}/in-chat-desktop-dark.png` });
  }

  // Phone viewport (390px) check & screenshot for in-chat Calendar of Events page (light theme).
  await bobCtx.setCookie({ name: 'longboard-chat-theme', value: 'light', domain: 'localhost', path: '/' });
  await bobPage.evaluate(() => {
    try { localStorage.setItem('longboard-public-chat-theme-v1', 'light'); } catch {}
  });
  await bobPage.setViewport(phone);
  await bobPage.goto(`${base}/chat?page=calendar-of-events`, { waitUntil: 'domcontentloaded' });
  await bobPage.waitForSelector('[data-webinar-calendar="ready"] [data-calendar-room="club"]', { timeout: 30000 });
  await sleep(300);
  const inChatPhoneCheck = await bobPage.evaluate(() => {
    const el = document.querySelector('[data-webinar-calendar]');
    const gridVisible = Boolean(document.querySelector('[data-calendar-layout="grid"]')?.checkVisibility());
    const agendaWrap = document.querySelector('[data-calendar-layout="agenda"]');
    const agendaVisible = Boolean(agendaWrap?.checkVisibility());
    const agendaHeadings = [...(agendaWrap?.querySelectorAll('[data-agenda-date] h4') ?? [])].map((h) =>
      h.textContent?.trim(),
    );
    const agendaRows = [...(agendaWrap?.querySelectorAll('[data-agenda-row="true"]') ?? [])].map((a) => ({
      text: a.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      height: Math.round(a.getBoundingClientRect().height),
      room: a.getAttribute('data-room-slug'),
    }));
    const extendBtn = agendaWrap?.querySelector('[data-agenda-extend="true"]');
    const btnHeights = [...el.querySelectorAll('[data-calendar-room="club"] a')]
      .filter((a) => !a.getAttribute('href')?.startsWith('/chat?room='))
      .map((a) => Math.round(a.getBoundingClientRect().height));
    return {
      docOverflow: document.documentElement.scrollWidth > window.innerWidth,
      paneOverflow: el.scrollWidth > el.clientWidth,
      gridVisible,
      agendaVisible,
      agendaHeadings,
      agendaRows,
      extendHeight: extendBtn ? Math.round(extendBtn.getBoundingClientRect().height) : 0,
      btnHeights,
    };
  });
  assert.equal(inChatPhoneCheck.docOverflow, false, 'in-chat calendar has no document sideways scroll at 390px');
  assert.equal(inChatPhoneCheck.paneOverflow, false, 'in-chat calendar pane has no sideways scroll at 390px');
  assert.equal(inChatPhoneCheck.gridVisible, false, 'month grid is hidden on phone width');
  assert.equal(inChatPhoneCheck.agendaVisible, true, 'agenda is visible on phone width');
  assert.ok(inChatPhoneCheck.agendaHeadings.length > 0, 'phone agenda shows day headings');
  assert.ok(inChatPhoneCheck.agendaRows.length > 0, 'phone agenda shows webinar rows');
  for (const row of inChatPhoneCheck.agendaRows) {
    assert.ok(row.height >= 44, `agenda row "${row.text}" must be >= 44px tall, got ${row.height}`);
    assert.ok(['club', 'main'].includes(row.room), `agenda row room ${row.room} must be allowed for Bob`);
  }
  assert.ok(inChatPhoneCheck.extendHeight >= 44, 'Show two more weeks button is >= 44px tall');
  for (const h of inChatPhoneCheck.btnHeights) {
    assert.ok(h >= 44, `phone button height must be >= 44px, got ${h}`);
  }
  if (shots) {
    await bobPage.$eval('[data-webinar-calendar="ready"]', (el) => { el.scrollTop = 0; });
    await sleep(250);
    await bobPage.screenshot({ path: `${shots}/in-chat-calendar-phone.png` });
    await bobPage.screenshot({ path: `${shots}/phone-agenda.png` });
  }
  // Clicking "Show two more weeks" extends agenda to 28 days and hides the button.
  const beforeExtendCount = inChatPhoneCheck.agendaRows.length;
  await bobPage.click('[data-agenda-extend="true"]');
  const afterExtend = await bobPage.evaluate(() => ({
    rows: document.querySelectorAll('[data-calendar-layout="agenda"] [data-agenda-row="true"]').length,
    btnPresent: Boolean(document.querySelector('[data-agenda-extend="true"]')),
  }));
  assert.ok(afterExtend.rows > beforeExtendCount, 'extending agenda adds webinars from weeks 3-4');
  assert.equal(afterExtend.btnPresent, false, 'Show two more weeks button hides after extending once');

  // Now check standalone /chat/calendar directly with the new real webinar headings.
  await bobPage.setViewport(desktop);
  await bobPage.goto(`${base}/chat/calendar`, { waitUntil: 'networkidle0' });
  await bobPage.waitForSelector('[data-calendar-room="club"]', { timeout: 30000 });
  assert.ok(bobPage.url().endsWith('/chat/calendar'), 'standalone /chat/calendar loads');

  // Verify Bob sees ONLY rooms he can open: Booker Stock Club & LB (NOT SS), with real webinar names.
  const bobRooms = await bobPage.$$eval('[data-calendar-room]', (els) =>
    els.map((el) => el.getAttribute('data-calendar-room')),
  );
  assert.deepEqual(bobRooms, ['club', 'main'], `Bob should see only club and main, got ${JSON.stringify(bobRooms)}`);
  const bobHeadings = await bobPage.$$eval('[data-calendar-room]', (els) =>
    els.map((el) => ({
      slug: el.getAttribute('data-calendar-room'),
      heading: el.querySelector('h2')?.textContent?.trim(),
      openLink: el.querySelector('a[href^="/chat?room="]')?.textContent?.trim(),
    })),
  );
  assert.deepEqual(bobHeadings, [
    { slug: 'club', heading: 'Weekly Market Briefing', openLink: 'Open Booker Stock Club →' },
    { slug: 'main', heading: 'Boardroom Morning Call', openLink: 'Open LB →' },
  ]);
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

  // Verify standalone /chat/calendar also renders the shared month grid at the top.
  const standaloneGridOk = await bobPage.evaluate(() => {
    const gridWrap = document.querySelector('[data-calendar-layout="grid"]');
    const table = document.querySelector('[data-calendar-grid="true"]');
    const heading = [...document.querySelectorAll('h2')].find(
      (h) => h.textContent?.trim() === 'Add these to your own calendar',
    );
    return Boolean(gridWrap?.checkVisibility() && table && heading);
  });
  assert.equal(standaloneGridOk, true, 'standalone /chat/calendar renders the shared month grid above cards');

  if (shots) {
    await bobPage.evaluate(() => window.scrollTo(0, 0));
    await sleep(250);
    await bobPage.screenshot({ path: `${shots}/member-calendar-desktop.png`, fullPage: true });
    await bobPage.screenshot({ path: `${shots}/chat-calendar-desktop.png` });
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
  // 4b. Calendar of Events as an app: Bob puts it on a Six card and sees the same calendar inside it.
  await bobPage.setViewport({ width: 1920, height: 1080 });
  await bobPage.goto(`${base}/chat/six`, { waitUntil: 'domcontentloaded' });
  const sixCard = 'section[data-card="1"]';
  await bobPage.waitForSelector(`${sixCard} button[aria-label$="card 1"][aria-expanded]`, { timeout: 60000 });
  await bobPage.click(`${sixCard} button[aria-label$="card 1"][aria-expanded]`);
  await bobPage.waitForSelector(`${sixCard} [data-card-picker] input[value="app"]`, { timeout: 30000 });
  await bobPage.click(`${sixCard} [data-card-picker] input[value="app"]`);
  const appChoices = await bobPage.$$eval(`${sixCard} [data-card-picker] select option`, (o) =>
    o.filter((e) => e.value).map((e) => [e.value, e.textContent?.trim()]),
  );
  assert.ok(
    appChoices.some(([value, label]) => value === 'calendar' && label === 'Calendar of Events'),
    `Apps on a Six card offers Calendar of Events: ${JSON.stringify(appChoices)}`,
  );
  if (shots) {
    await sleep(250);
    await bobPage.screenshot({ path: `${shots}/six-card-picker.png` });
  }
  await bobPage.select(`${sixCard} [data-card-picker] select`, 'calendar');
  await bobPage.click(`${sixCard} [data-card-picker] button[type=submit]`);
  await bobPage.waitForSelector(`${sixCard} [data-card-picker]`, { hidden: true, timeout: 15000 });
  await bobPage.waitForSelector(`${sixCard}[data-card-type="app"] [data-card-calendar] [data-webinar-calendar="ready"] [data-calendar-room="club"]`, { timeout: 30000 });
  const sixCalendar = await bobPage.$eval(sixCard, (card) => {
    const cal = card.querySelector('[data-webinar-calendar]');
    const body = card.querySelector('[data-card-calendar]');
    return {
      title: card.querySelector('h2')?.textContent?.replace(/^Card \d+: /, '').trim(),
      rooms: [...card.querySelectorAll('[data-calendar-room]')].map((el) => el.getAttribute('data-calendar-room')),
      heading: cal?.querySelector('h2')?.textContent?.trim(),
      compact: cal?.getAttribute('data-webinar-calendar-compact'),
      text: cal?.textContent ?? '',
      // Fits the card: no sideways scroll, and it scrolls inside the card rather than growing it.
      sideways: cal ? cal.scrollWidth > cal.clientWidth + 1 : true,
      inside: body && cal ? cal.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom + 1 : false,
    };
  });
  assert.equal(sixCalendar.title, 'Calendar of Events', 'the card is titled Calendar of Events');
  assert.equal(sixCalendar.heading, 'Calendar of Events', 'the card shows the calendar page');
  assert.equal(sixCalendar.compact, 'true', 'the card uses the compact layout');
  assert.deepEqual(sixCalendar.rooms, ['club', 'main'], `the card shows only Bob's rooms: ${JSON.stringify(sixCalendar.rooms)}`);
  assert.ok(sixCalendar.text.includes('Weekly Market Briefing'), 'the card shows the real webinar names');
  assert.ok(!sixCalendar.text.includes('Mastermind Live Trading'), 'the card hides rooms Bob cannot open');
  assert.equal(sixCalendar.sideways, false, 'the calendar has no sideways scroll on the card');
  assert.equal(sixCalendar.inside, true, 'the calendar stays inside its card');
  if (shots) {
    await sleep(300);
    await bobPage.screenshot({ path: `${shots}/six-card-calendar.png` });
  }
  // A reload keeps the card (this fixture has no card layout table, so it comes back from the browser copy).
  await bobPage.reload({ waitUntil: 'domcontentloaded' });
  await bobPage.waitForSelector(`${sixCard}[data-card-type="app"] [data-card-calendar] [data-webinar-calendar="ready"] [data-calendar-room="club"]`, { timeout: 60000 });
  await bobCtx.close();

  // 5. Mallory (no Boardroom, no ShortScout) sees ONLY Booker Stock Club on both in-chat Calendar of Events and /chat/calendar.
  const malloryCtx = await browser.createBrowserContext();
  const malloryPage = await malloryCtx.newPage();
  watchErrors(malloryPage);
  await malloryPage.setViewport(desktop);
  await signIn(malloryPage, base, 'mallory@example.test', { composer: 'textarea[aria-label="Message Social"]' });

  // In-chat Calendar of Events page for Mallory.
  await malloryPage.goto(`${base}/chat?page=calendar-of-events`, { waitUntil: 'domcontentloaded' });
  await malloryPage.waitForSelector('[data-webinar-calendar="ready"] [data-calendar-room="club"]', { timeout: 30000 });
  const malloryInChatRooms = await malloryPage.$$eval('[data-webinar-calendar="ready"] [data-calendar-room]', (els) =>
    els.map((el) => el.getAttribute('data-calendar-room')),
  );
  assert.deepEqual(malloryInChatRooms, ['club'], `Mallory should see only club in chat, got ${JSON.stringify(malloryInChatRooms)}`);
  const malloryInChatText = await malloryPage.$eval('[data-webinar-calendar="ready"]', (el) => el.innerText);
  assert.ok(malloryInChatText.includes('Weekly Market Briefing'), 'Mallory sees club real webinar name in chat');
  assert.ok(!malloryInChatText.includes('Boardroom Morning Call'), 'LB series hidden from Mallory in chat');
  assert.ok(!malloryInChatText.includes('Mastermind Live Trading'), 'SS series hidden from Mallory in chat');
  // Near a month's end the seeded week is on the next month's page (as for Bob above).
  if (week.mon.slice(0, 7) !== week.today.slice(0, 7)) {
    await malloryPage.click('[data-calendar-next="true"]');
    await malloryPage.waitForSelector(`[data-calendar-layout="grid"] [data-calendar-date="${week.mon}"] [data-calendar-chip="true"]`, { timeout: 15000 });
  }
  const malloryChipRooms = await malloryPage.$$eval(
    '[data-calendar-layout="grid"] [data-calendar-chip="true"]',
    (els) => [...new Set(els.map((el) => el.getAttribute('data-room-slug')))],
  );
  assert.deepEqual(malloryChipRooms, ['club'], `Mallory calendar chips must be club only, got ${JSON.stringify(malloryChipRooms)}`);

  // Standalone /chat/calendar for Mallory.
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
  assert.ok(unfolded.includes('X-WR-CALNAME:Weekly Market Briefing'), 'feed X-WR-CALNAME uses real series title');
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
