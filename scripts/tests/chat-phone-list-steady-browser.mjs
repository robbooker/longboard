// The phone's room list holds still from the first time it is drawn.
//
// Plain /chat on a phone (390x844, touch) opens on the room list. The server cannot know the screen,
// so the list used to be drawn first as the wide layout's drawer and redrawn as the phone's list once
// the page's script had measured the screen: every row moved a moment after the page appeared (the LB
// row by 92 px), and a quick tap landed on the row's neighbour (a browser test opened Superstar Shorts
// for the Goal Grid). Now the stylesheet decides, with the same screen rule the script uses
// (lib/chatPhoneNav.ts), so the first drawing is already the phone's list.
//
// The check, with the processor slowed six times (so the script arrives seconds after the first drawing):
//  - every row of the list is measured on every frame, from the first frame it is drawn until 1.5 s
//    after the page's script has taken over, and none is ever seen in a second place;
//  - the browser's own layout-shift record names no row of the list;
//  - the first drawing already has the phone's top bar ("Chat") and its Find box, before any script;
//  - the row a finger would aim at the moment the list is drawn is still under it when the page answers
//    taps, and the tap opens that room;
//  - a link to a room opens the room, never the list first;
//  - a computer (1280x800) draws its sidebar as before: no phone bar, no row moves, and the room on
//    screen has its "you are here" mark from the first drawing;
//  - in every theme with a mark of its own, the first drawing has the look the page settles on: a
//    phone's list plain, a computer's sidebar marked;
//  - a narrow window without touch keeps the drawer.
// Runs against chat-mobile-fixture.mjs.
import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
import { signIn } from './browser-login.mjs';
const base = process.env.CHAT_TEST_URL || 'http://localhost:3815';
const SLOW = 6;
const NAV = 'nav[aria-label="Chat rooms"]';
const debug = !!process.env.STEADY_DEBUG;

// Runs in the page before any of its own script: on every frame, where each row of the list is.
// A row is known by its link (or its group); a place is its top, left, width and height in the list's
// own scrolled content, so scrolling the list is not a move.
function record(navSelector) {
  const seen = (window.__steady = { rows: {}, order: [], frames: 0, firstAt: null, first: null, scripted: null, shifts: [], stop: false });
  const key = (el) => el.getAttribute('href') || el.getAttribute('data-sidebar-group') || `${el.className.split('__')[0]}:${el.textContent.trim().slice(0, 24)}`;
  // How the room on screen is marked, and the size of the group headings: what a theme changes.
  window.__steadyLook = () => {
    const nav = document.querySelector(navSelector), here = nav?.querySelector(':scope > a[aria-current="page"]'), heading = nav?.querySelector(':scope > [data-sidebar-group]');
    const style = here && getComputedStyle(here), mark = here?.querySelector('[class*="roomMark"]');
    return { here: here?.getAttribute('href') ?? null, background: style?.backgroundColor, color: style?.color, weight: style?.fontWeight, shadow: style?.boxShadow, mark: mark && getComputedStyle(mark).backgroundColor, heading: heading && getComputedStyle(heading).fontSize };
  };
  // The page arrives in pieces, so on a slow machine the list can be on screen with only its first rows
  // in it. It is all there once something in the page follows it, or the page has finished arriving.
  const arrived = (nav) => {
    for (let el = nav; el; el = el.parentElement) if (el.nextSibling) return true;
    return document.readyState !== 'loading';
  };
  const shown = (el) => el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0;
  const frame = () => {
    if (seen.stop) return;
    const nav = document.querySelector(navSelector);
    if (nav && shown(nav)) {
      const box = nav.getBoundingClientRect();
      seen.firstAt ??= performance.now();
      if (!seen.first && arrived(nav)) {
        // What the first drawing of the whole list holds: the page's script has not run yet.
        const buttons = [...nav.querySelectorAll('button')].filter(shown).map((b) => b.textContent.trim());
        seen.first = { scripted: Object.keys(nav).some((k) => k.startsWith('__react')), title: [...nav.querySelectorAll('h1')].filter(shown).map((h) => h.textContent).join() || null, search: [...nav.querySelectorAll('input[role="combobox"]')].filter(shown).map(e => e.placeholder).concat(buttons.filter((t) => /^Search/.test(t))), back: buttons.some((t) => /Back to chat/.test(t)), left: box.left, width: box.width, look: window.__steadyLook() };
      }
      seen.frames++;
      // The DM list is filled in from the member's own conversations once they are read, at the foot
      // of the list: what stands under it (the Arrange button) is not a row of the room list.
      const dms = nav.querySelector(':scope > [class*="dmSidebarHost"]');
      for (const el of nav.querySelectorAll(':scope > a, :scope > [data-sidebar-group], :scope > button')) {
        if (!shown(el) || (dms && dms.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        const r = el.getBoundingClientRect(), k = key(el);
        const place = [r.top - box.top + nav.scrollTop, r.left - box.left, r.width, r.height].map((n) => Math.round(n * 2) / 2).join(',');
        const row = (seen.rows[k] ??= (seen.order.push(k), { places: [], at: [] }));
        if (row.places[row.places.length - 1] !== place) { row.places.push(place); row.at.push(Math.round(performance.now())); }
      }
    }
    // The page's script has taken over: the start state is gone (the screen check has run) and the
    // unread counts are in (the bell and the menu are drawn, the rows have their numbers).
    if (seen.scripted === null && nav && Object.keys(nav).some((k) => k.startsWith('__reactProps$')) && !document.querySelector('[data-phone-start]') && document.querySelector('[data-unread-known]')) seen.scripted = performance.now();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const nav = document.querySelector(navSelector);
      const nodes = (entry.sources ?? []).map((s) => s.node).filter(Boolean);
      // The bar's right corner is where the bell and the menu are put once the page's script runs, and
      // where the bell's number arrives: that corner grows to the left and is not a row. Everything
      // else in the list counts, the bar and its title included.
      const corner = (n) => !!(n.nodeType === 1 ? n : n.parentElement)?.closest('[class*="phoneListActions"]');
      seen.shifts.push({ value: entry.value, t: Math.round(entry.startTime), input: entry.hadRecentInput, inList: nodes.some((n) => (nav?.contains(n) && !corner(n)) || n.contains?.(nav)), corner: nodes.some(corner), nodes: nodes.map((n) => `${n.nodeName}.${String(n.className ?? '').slice(0, 30)}:${(n.textContent ?? '').slice(0, 24)}`) });
    }
  }).observe({ type: 'layout-shift', buffered: true });
}

const moved = (seen) => seen.order.filter((k) => seen.rows[k].places.length > 1).map((k) => `${k}: ${seen.rows[k].places.join(' -> ')} (at ${seen.rows[k].at.join(', ')} ms)`);
const worst = (seen) => Math.max(0, ...seen.order.map((k) => { const tops = seen.rows[k].places.map((p) => Number(p.split(',')[0])); return Math.max(...tops) - Math.min(...tops); }));
const sum = (shifts) => shifts.reduce((a, s) => a + s.value, 0).toFixed(4);
const top = (seen) => seen.first && { title: seen.first.title, search: seen.first.search, back: seen.first.back };

const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
// Opens a page and measures it from its first frame until 1.5 s after its script has taken over.
async function measure(viewport, { slow = SLOW, path = '/chat' } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /hydrat|did not match|didn't match/i.test(m.text())) errors.push(m.text().slice(0, 400)); });
  await page.setViewport(viewport);
  const cdp = await page.createCDPSession();
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow });
  await page.evaluateOnNewDocument(record, NAV);
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__steady?.scripted !== null && performance.now() - window.__steady.scripted >= 1500, { timeout: 150000, polling: 250 });
  const seen = await page.evaluate(() => { window.__steady.stop = true; return { ...window.__steady, settled: window.__steadyLook() }; });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  if (debug) console.log(JSON.stringify({ path, viewport, first: seen.first, settled: seen.settled, rows: Object.fromEntries(seen.order.map((k) => [k, seen.rows[k].places])), shifts: seen.shifts }, null, 1));
  return { page, seen, errors };
}

try {
  // Sign in once, on a computer; every page below carries the same sign-in.
  const first = await browser.newPage();
  await first.setViewport({ width: 1280, height: 800 });
  await signIn(first, base, 'alice@example.test');
  // A theme is kept in three places, as the app keeps it: on the account, on the device, and in the
  // cookie the server draws the first screen from.
  const setTheme = async (theme) => assert.equal(await first.evaluate(async (theme) => { localStorage.setItem('longboard-public-chat-theme-v1', theme); document.cookie = `longboard-chat-theme=${theme}; Path=/chat; Max-Age=31536000; SameSite=Lax`; return (await fetch('/api/chat/theme', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ theme }) })).status; }, theme), 200, `save the ${theme} theme`);
  const started = await first.evaluate(async () => (await (await fetch('/api/chat/theme', { cache: 'no-store' })).json()).theme);

  // ---------- a phone ----------
  const phoneView = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const phone = await measure(phoneView);
  const p = phone.seen, rowShifts = p.shifts.filter((s) => s.inList && !s.input), cornerShifts = p.shifts.filter((s) => s.corner && !s.inList);
  console.log(`phone: ${p.frames} frames; the list was first drawn at ${Math.round(p.firstAt)} ms and the script took over at ${Math.round(p.scripted)} ms; ${p.order.length} rows, largest move ${worst(p)} px; layout shift in the rows ${sum(rowShifts)} (${rowShifts.length}), in the bar's bell corner ${sum(cornerShifts)} (${cornerShifts.length})`);
  assert.equal(p.first.scripted, false, 'the first drawing measured is the one the server sent: no script had touched the list');
  assert.ok(p.scripted - p.firstAt > 300, `and the script took over well after it (${Math.round(p.firstAt)} ms, then ${Math.round(p.scripted)} ms)`);
  assert.ok(p.order.length >= 8, `the list has its rows: ${p.order.join(' | ')}`);
  assert.deepEqual({ ...top(p), left: p.first.left, width: p.first.width }, { title: 'Chat', search: ['Find a room or ask a question'], back: false, left: 0, width: 390 }, 'the first drawing is the phone list: its "Chat" bar and Find box, full width, no drawer button');
  assert.deepEqual(moved(p), [], 'no row of the phone list moves after it is first drawn');
  assert.deepEqual(rowShifts, [], 'the browser recorded no layout shift in the rows of the list');
  assert.deepEqual(p.first.look, p.settled, 'the first drawing has the look the list settles on');
  assert.equal(await phone.page.$eval('[data-phone="true"]', (el) => el.getAttribute('data-nav-open')), 'true', 'and the script agrees: a phone, on its list');
  const heights = await phone.page.$$eval(`${NAV} > a`, (rows) => rows.filter((a) => a.checkVisibility()).map((a) => a.getBoundingClientRect().height));
  assert.ok(heights.length > 0 && heights.every((h) => h >= 56), `phone rows are 56 px or taller: ${heights.join(', ')}`);
  assert.ok(await phone.page.$(`${NAV} button[aria-label^="Chat notifications"]`) && await phone.page.$(`${NAV} button[aria-label="Chat settings"]`), 'the bell and the menu are in the bar');
  assert.equal(await phone.page.$$eval(`${NAV} h1`, (h) => h.length), 1, 'one top bar once the page knows it is a phone');
  assert.deepEqual(phone.errors, [], 'no page error and no hydration warning on the phone');
  await phone.page.close();

  // The row a finger aims at the moment the list is drawn is still under it when the page answers.
  const quick = await browser.newPage();
  await quick.setViewport(phoneView);
  const slowed = await quick.createCDPSession();
  await slowed.send('Emulation.setCPUThrottlingRate', { rate: SLOW });
  await quick.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
  const target = `${NAV} a[href="/chat?room=main"]`;
  const aimed = await (await quick.waitForFunction((sel) => {
    const el = document.querySelector(sel);
    if (!el?.checkVisibility({ visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && { x: r.left + r.width / 2, y: r.top + r.height / 2, scripted: Object.keys(el).some((k) => k.startsWith('__react')) };
  }, { polling: 'raf', timeout: 60000 }, target)).jsonValue();
  assert.equal(aimed.scripted, false, 'the finger aimed at the server\'s drawing');
  await quick.waitForFunction((sel) => Object.keys(document.querySelector(sel) ?? {}).some((k) => k.startsWith('__reactProps$')) && !!document.querySelector('[data-phone="true"]'), { timeout: 150000, polling: 'raf' }, target);
  assert.equal(await quick.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('a')?.getAttribute('href') ?? null, aimed), '/chat?room=main', 'the row first drawn under the finger is the row under it when the page answers');
  await slowed.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await quick.touchscreen.tap(aimed.x, aimed.y);
  await quick.waitForFunction(() => { const room = document.querySelector('section[aria-label="Rob Booker Chat"]'); return room && !room.inert && getComputedStyle(room).visibility === 'visible' && !!room.querySelector('textarea[aria-label="Message LB"]'); }, { timeout: 30000 });
  await quick.close();

  // A room named in the link opens as a conversation at once: the list is not drawn over it first.
  const deep = await measure(phoneView, { path: '/chat?room=main', slow: 1 });
  assert.equal(deep.seen.firstAt, null, 'a link to a room never draws the list');
  assert.equal(await deep.page.$eval('[data-phone="true"]', (el) => el.getAttribute('data-nav-open')), 'false');
  assert.deepEqual(deep.errors, [], 'no page error and no hydration warning on a phone room link');
  await deep.page.close();

  // ---------- a computer: as before ----------
  const wide = { width: 1280, height: 800 };
  const desktop = await measure(wide);
  const d = desktop.seen;
  console.log(`computer: ${d.frames} frames; ${d.order.length} rows, largest move ${worst(d)} px; layout shift in the list ${sum(d.shifts.filter((s) => s.inList))}`);
  assert.equal(d.first.scripted, false, 'computer: the first drawing measured is the one the server sent');
  assert.deepEqual(top(d), { title: null, search: ['Find a room or ask a question'], back: false }, 'a computer draws the sidebar: no phone bar, its own Find box');
  assert.deepEqual(moved(d), [], 'no row of the sidebar moves on a computer');
  assert.deepEqual(d.shifts.filter((s) => s.inList && !s.input), [], 'the browser recorded no layout shift in the sidebar');
  assert.deepEqual(d.first.look, d.settled, 'a computer\'s first drawing has the look it settles on');
  assert.equal(d.settled.weight, '600', 'and the room on screen has its "you are here" mark');
  assert.equal(await desktop.page.$('[data-phone="true"], [data-phone-start]'), null, 'a computer is not a phone, and the start state is gone');
  assert.equal(await desktop.page.$(`${NAV} h1`), null, 'the phone bar is not left in a computer\'s page');
  const side = await desktop.page.$eval(NAV, (nav) => { const row = nav.querySelector(':scope > a').getBoundingClientRect(); return { position: getComputedStyle(nav).position, width: nav.getBoundingClientRect().width, row: row.height, mark: getComputedStyle(nav.querySelector('[class*="roomMark"]')).width }; });
  assert.ok(side.position !== 'fixed' && side.width < 400 && side.row < 56 && side.mark !== '36px', `the sidebar keeps its own rows and marks: ${JSON.stringify(side)}`);
  assert.deepEqual(desktop.errors, [], 'no page error and no hydration warning on a computer');
  await desktop.page.close();

  // ---------- each theme with a mark of its own ----------
  const looks = [];
  for (const theme of ['clean', 'juniper', 'linden', 'rowan', 'alder']) {
    await setTheme(theme);
    const onPhone = await measure(phoneView, { slow: 1 }), onComputer = await measure(wide, { slow: 1 });
    for (const [where, run] of [['phone', onPhone], ['computer', onComputer]]) {
      assert.equal(await run.page.$eval(NAV, (nav) => nav.closest('[data-theme]').dataset.theme), theme, `${where}: the ${theme} theme is on`);
      if (theme === 'linden') {
        const logo = where === 'phone' ? 'h1 a[href="/chat"]' : 'a[href="/chat"]';
        assert.equal(await run.page.$eval(`${NAV} ${logo}`, a => a.textContent.trim()), 'Booker App');
        if (where === 'phone') assert.equal(run.seen.first.title, 'Booker App');
      }
      assert.equal(run.seen.first.scripted, false, `${theme}, ${where}: the first drawing measured is the server's`);
      assert.deepEqual(run.seen.first.look, run.seen.settled, `${theme}, ${where}: the first drawing has the look the page settles on`);
      assert.deepEqual(moved(run.seen), [], `${theme}, ${where}: no row moves`);
      assert.deepEqual(run.errors, [], `${theme}, ${where}: no page error and no hydration warning`);
      await run.page.close();
    }
    assert.notDeepEqual(onPhone.seen.settled, onComputer.seen.settled, `${theme}: a computer marks the room on screen, a phone's list does not`);
    looks.push(theme);
  }
  await setTheme(started ?? 'dark');

  // A narrow window without touch keeps the drawer, shut, as before.
  const narrow = await measure({ width: 390, height: 844 }, { slow: 1 });
  assert.equal(narrow.seen.firstAt, null, 'a narrow window without touch does not open on the list');
  assert.equal(await narrow.page.$('[data-phone="true"]'), null, 'and is not a phone');
  assert.deepEqual(narrow.errors, [], 'no page error and no hydration warning in a narrow window');
  await narrow.page.close();
  await first.close();

  console.log(`PASS phone list steady: at 390x844 with the processor slowed ${SLOW} times the list is the phone's list from its first drawing (${Math.round(p.scripted - p.firstAt)} ms before the script), no row moves (largest move ${worst(p)} px, layout shift ${sum(rowShifts)}), the row aimed at once is the row tapped, a room link opens the room; a computer's sidebar does not move and keeps its mark; ${looks.join(', ')}: first drawing as settled on both; a narrow window keeps its drawer`);
} finally {
  await browser.close();
}
