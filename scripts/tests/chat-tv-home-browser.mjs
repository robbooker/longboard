// Rob Booker TV browser test against the synthetic fixture on this test's own ports
// (localhost:3688, database 127.0.0.1:54888). Synthetic data only; no sign-in (TV_AUDIENCE is public).
//
// Cloudflare Stream is never reached: its pictures are answered with a small stand-in picture and
// its video addresses are held open (never answered), so a started player stays "playing" while it
// waits. TV_TEST_REAL_STREAM=1 lets the real pictures and video through (for screenshots by hand).
//
// Checks, on a computer (1280x800): /tv features the series in the hero (title, tagline, Episode 1's
// still) with "Play Episode 1" for a new viewer, the season row and a chapter row per episode; the
// series trailer loops behind the title (its 3 s still underneath), muted, and the sound button (labelled "Sound", aria-pressed)
// turns it on and off; a returning viewer gets "Resume Episode N" for the episode
// they left part-way, else "Play Episode N" for the first one they have not finished, else "Watch
// again from Episode 1", with a "Next up" line, and no hydration warnings; with reduced motion the
// hero is the still alone (no preview, no sound button); real view counts from the database ("1,234 views"), none invented;
// clicking an episode card opens its details box WITHOUT playing (video paused, nothing loaded) and
// moves the address to /tv/e/<slug>; Like sets aria-pressed and the like count, Dislike switches,
// tapping again clears (all saved in the database for this browser's viewer cookie, which is httpOnly
// and only sent to /api/tv); the box's Play starts the video; Escape closes it and the address goes
// back to /tv; the header's Series, the hero's "Series info" and the details box's "Series info" are
// plain links to the Series page (/tv/series): the series, the season and every episode with its real
// views, Series marked as the current page, the short RBTV logo; an episode there goes to its own
// page, which opens its details without playing; a chapter card plays; a deep link opens the details box without playing, with the
// content note; an unknown episode is a 404; the view API counts once per 6 hours and checks slugs;
// on the tv.robbooker.com host "/", "/series" and "/e/<slug>" are the TV (with short links between
// them), other paths go to the chat's domain.
// The viewer cookie comes only from the stats (on page load); a view or like without a known
// cookie is refused (401) and writes nothing; views count once per 6 hours per viewer AND per
// address; at most 3 likes per address per episode count; a double Play makes one player; on the
// tv.robbooker.com host in the browser the TV works and neither Pedro nor OneSignal loads.
// Nothing scrolls sideways at 1280 or 390 wide (the Series page: 1440 and 390).
// Subscribe (the sign-up API is mocked in the browser; no email, no database): the header's Subscribe
// button (also on phones, where the nav is hidden) jumps to the band and puts the cursor in the
// field; the band is on the home and Series pages with its one line; a refused try shows the
// server's message; a good one posts { email, source, tv_hp: "" } and shows "Check your inbox to
// confirm."; ?subscribe=confirmed shows the "You're subscribed" note and is tidied from the address;
// the confirm and unsubscribe pages each show one button, a plain form post (or "didn't work"
// without a good link), also at /confirm and /unsubscribe on the TV's domain, and are not indexed.
//
// "Up next" (the held video's clock is stood in for): no card before an episode's last 15 seconds
// (no credits times yet); then a card over the player names the next episode (number, title,
// picture) with a countdown ring and a polite live region (told once, then again at 5 seconds);
// Play now is a focusable button; Cancel hides the card for that viewing (the end then stays put)
// and going back before the credits brings it back; at the end the next episode opens and plays by
// itself; Play now plays it at once; the last episode shows no card and stays put; with reduced
// motion the number shows without the ring; on a phone the card fits the player.
//
// CHAT_SHOT_DIR=<dir> also saves pictures: tv-up-next-1280.png, tv-up-next-390.png, tv-1280.png, tv-returning-1280.png, tv-390.png, tv-returning-390.png, tv-player-1280.png, tv-player-390.png,
// tv-series-1440.png, tv-series-1440-full.png, tv-series-390.png, tv-series-390-full.png,
// tv-subscribe-1440.png, tv-subscribe-done-1440.png, tv-subscribe-390.png, tv-subscribe-done-390.png,
// tv-subscribed-note-1440.png, tv-subscribed-note-390.png, tv-confirm-390.png, tv-unsubscribe-390.png,
// tv-training-1280.png, tv-training-390.png (the Training Library band: "Coming in January", no sign-in, above the email band).
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import puppeteer from 'puppeteer';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3688';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54888';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) await mkdir(shots, { recursive: true });
const realStream = process.env.TV_TEST_REAL_STREAM === '1';
const step = (name) => console.log(`STEP ${name}`);
const SLUGS = ['isaac-le-maire', 'jacob-little', 'jesse-livermore', 'enron', 'herbalife'];
const DIVE_PATH = '/deep-dives/power-solutions-vs-broadwind';
const BELL_PATH = '/closing-bell/2026-12-30';
const BELL_TITLE = 'Since when?';
const DIVE_TITLE = 'Who keeps the lights on?';
const DIVE_MANIFEST = '28c3b15ecf54a8a419f8f6c3792f5fd0/manifest/video.m3u8';
const SERIES_TITLE = 'A Brief History of Financial Tomfoolery';

const control = async (path, body = {}) => {
  const r = await fetch(fixture + '/test/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  return text ? JSON.parse(text) : null;
};
const sql = (text, args = []) => control('sql', { sql: text, args });

// ---- Seed: 1,234 views of Episode 1 (one synthetic viewer), 2 of Episode 2, no likes. ----
step('seed');
await sql('delete from tv_reactions');
await sql('delete from tv_views');
await sql('delete from tv_viewers');
await sql('delete from tv_episode_counts');
const SEED_VIEWER = '36880000-0000-4000-8000-000000000001';
await sql('insert into tv_viewers(id) values($1)', [SEED_VIEWER]);
const SEED_IP = 'c'.repeat(64);
await sql("insert into tv_views(episode_slug, viewer_id, ip_hash, created_at) select 'isaac-le-maire', $1, $2, now() - interval '7 hours' from generate_series(1, 1234)", [SEED_VIEWER, SEED_IP]);
await sql("insert into tv_views(episode_slug, viewer_id, ip_hash, created_at) select 'jacob-little', $1, $2, now() - interval '7 hours' from generate_series(1, 2)", [SEED_VIEWER, SEED_IP]);

// ---- The tv.robbooker.com host, straight to the app (no browser) ----
step('tv host');
const hostGet = (path) =>
  new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const req = httpRequest({ hostname: url.hostname, port: url.port, path, headers: { host: 'tv.robbooker.com' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, type: res.headers['content-type'], body }));
    });
    req.on('error', reject);
    req.setTimeout(180000, () => req.destroy(new Error(`timeout ${path}`)));
    req.end();
  });
{
  const home = await hostGet('/');
  assert.equal(home.status, 200, 'tv host: / is the TV');
  assert.match(home.body, /aria-label="RBTV, Rob Booker TV home"[^>]*>RB<span[^>]*>TV<\/span>/, 'tv host: / shows the TV header (RBTV logo)');
  assert.match(home.body, /property="og:image" content="https:\/\/customer-sviw2kuatq9gzfo3\.cloudflarestream\.com\/3ae277936540ac10be4281b3c950742f\/thumbnails\/thumbnail\.jpg\?time=3s&amp;width=1280"/, 'tv host: home share picture is the trailer still (3 s)');
  const ep = await hostGet('/e/jacob-little');
  assert.equal(ep.status, 200, 'tv host: /e/<slug> is the episode page');
  assert.match(ep.body, /Jacob Little and the Erie Railroad Short Squeeze \| Rob Booker/, 'tv host: episode title tag');
  assert.match(ep.body, /<link rel="canonical" href="https:\/\/tv\.robbooker\.com\/e\/jacob-little"/, 'tv host: canonical address');
  assert.match(ep.body, /property="og:image" content="https:\/\/customer-sviw2kuatq9gzfo3\.cloudflarestream\.com\/f2c15746a89053935b7f384e3ea50e99\/thumbnails\/thumbnail\.jpg\?time=3s&amp;width=1280"/, 'tv host: Open Graph picture is the Stream still');
  assert.doesNotMatch(ep.body, /noindex/, 'tv host: search engines allowed');
  const series = await hostGet('/series');
  assert.equal(series.status, 200, 'tv host: /series is the Series page');
  assert.match(series.body, /<title>A Brief History of Financial Tomfoolery: Season 1, Short Selling \| Rob Booker TV<\/title>/, 'tv host: series title tag');
  assert.match(series.body, /<link rel="canonical" href="https:\/\/tv\.robbooker\.com\/series"/, 'tv host: series canonical address');
  assert.match(series.body, /property="og:image" content="https:\/\/customer-sviw2kuatq9gzfo3\.cloudflarestream\.com\/f2c15746a89053935b7f384e3ea50e99\/thumbnails\/thumbnail\.jpg\?time=281s&amp;width=1280"/, 'tv host: series share picture is the series picture (Episode 2, 281 s)');
  for (const path of ['/deep-dives', DIVE_PATH, '/closing-bell', BELL_PATH]) {
    const dive = await hostGet(path);
    assert.equal(dive.status, 200, path);
    assert(dive.body.includes(`<link rel="canonical" href="https://tv.robbooker.com${path}"`), path);
    assert.equal((await hostGet('/tv' + path)).location, path);
  }
  assert.equal((await hostGet('/deep-dives/no-such-video')).status, 404);
  assert.equal((await hostGet('/closing-bell/2026-12-27')).status, 404);
  const longSeries = await hostGet('/tv/series');
  assert.equal(longSeries.location, '/series', 'tv host: the long series address moves to the short one');
  const chat = await hostGet('/chat?room=main');
  assert.equal(chat.status, 307, 'tv host: /chat is not served here');
  assert.equal(chat.location, 'https://chat.robbooker.com/chat?room=main', 'tv host: /chat goes to the chat domain');
  const admin = await hostGet('/admin/members');
  assert.equal(admin.location, 'https://chat.robbooker.com/admin/members', 'tv host: admin pages go to the chat domain');
  const api = await hostGet('/api/chat/opening');
  assert.equal(api.status, 404, 'tv host: other APIs are not there');
  const robots = await hostGet('/robots.txt');
  assert.equal(robots.status, 200);
  assert.equal(robots.body, 'User-agent: *\nAllow: /\n', 'tv host: robots allow everything');
  const long = await hostGet('/tv/e/jesse-livermore');
  assert.equal(long.location, '/e/jesse-livermore', 'tv host: the long address moves to the short one');
  const unsub = await hostGet(`/unsubscribe?t=${'u'.repeat(43)}`);
  assert.equal(unsub.status, 200, 'tv host: /unsubscribe is the unsubscribe page');
  assert.match(unsub.body, /data-tv-unsubscribe="ready"/, 'tv host: unsubscribe page shows its button');
  assert.match(unsub.body, /noindex/, 'tv host: unsubscribe page is not indexed');
  const confirmPage = await hostGet(`/confirm?t=${'c'.repeat(43)}`);
  assert.equal(confirmPage.status, 200, 'tv host: /confirm is the confirm page');
  assert.match(confirmPage.body, /data-tv-confirm="ready"/, 'tv host: confirm page shows its button');
  assert.match(confirmPage.body, /noindex/, 'tv host: confirm page is not indexed');
  const longUnsub = await hostGet('/tv/unsubscribe?t=x');
  assert.equal(longUnsub.location, '/unsubscribe?t=x', 'tv host: the long unsubscribe address moves to the short one');
  const unknownApi = await hostGet('/api/tv/subscribers');
  assert.equal(unknownApi.status, 404, 'tv host: only the named TV API addresses are served');
}

// ---- The browser ----
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  // tv.robbooker.com reaches this test's app, so the TV's own domain can be opened in the browser.
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--host-resolver-rules=MAP tv.robbooker.com 127.0.0.1'],
});
const errors = [];
const requested = [];
/** True while the Deep Dive's video cannot be reached. */
let diveDown = false;
const subscribePosts = [];
let subscribeReply = { status: 200, body: { ok: true } };
const STAND_IN = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#2b302b"/><circle cx="320" cy="180" r="60" fill="#c9a961" opacity=".4"/></svg>`;
const open = async (width, height) => {
  const page = await browser.newPage();
  await page.setViewport({ width, height, isMobile: width < 600, hasTouch: width < 600 });
  page.setDefaultTimeout(60000);
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|favicon/.test(m.text())) errors.push(`console: ${m.text()}`);
  });
  page.on('request', (r) => requested.push(r.url()));
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    // The sign-up API is answered here (no email, no database): subscribeReply says how.
    if (new URL(url).pathname === '/api/tv/subscribe' && req.method() === 'POST') {
      subscribePosts.push(JSON.parse(req.postData() || 'null'));
      return req.respond({ status: subscribeReply.status, contentType: 'application/json', body: JSON.stringify(subscribeReply.body) });
    }
    if (realStream || !url.includes('cloudflarestream.com')) return req.continue();
      // Stream sends CORS headers on stills too (the hero video's poster is fetched in CORS mode).
      if (url.includes('/thumbnails/')) return req.respond({ status: 200, contentType: 'image/svg+xml', headers: { 'Access-Control-Allow-Origin': '*' }, body: STAND_IN });
    // Let hls.js create the English text track from a real master playlist. Hold the media itself.
    if (url.includes(DIVE_MANIFEST) && diveDown) return req.respond({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
    if (url.includes(DIVE_MANIFEST)) {
      return req.respond({
        status: 200,
        contentType: 'application/vnd.apple.mpegurl',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: `#EXTM3U
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,URI="en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,SUBTITLES="subs"
media.m3u8
`,
      });
    }
    // Video: held open, never answered (the page must not depend on Cloudflare here).
  });
  return page;
};
const shot = async (page, name, { still = false } = {}) => {
  if (!shots) return;
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  // still: show the hero picture (what loads first) rather than whichever preview frame is playing.
  const hide = still ? await page.addStyleTag({ content: 'video[data-tv-preview]{visibility:hidden!important}' }) : null;
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Let the pictures on screen finish loading (real Stream stills can take a moment).
    const imgs = [...document.images].filter((i) => i.getBoundingClientRect().top < window.innerHeight);
    await Promise.race([Promise.all(imgs.map((i) => i.decode().catch(() => {}))), new Promise((r) => setTimeout(r, 8000))]);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.screenshot({ path: `${shots}/${name}.png` });
  if (hide) await hide.evaluate((el) => el.remove());
};
const noSideways = async (page, where) => {
  const { scroll, inner } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
  assert(scroll <= inner, `${where}: page is ${scroll}px wide in a ${inner}px window`);
};
// React has attached its handlers to the page's buttons.
const hydrated = (page) =>
  page.waitForFunction(() => {
    const el = document.querySelector('[data-tv-hero-play]');
    return !!el && Object.keys(el).some((k) => k.startsWith('__reactProps$'));
  });
const detailsOpen = (page, slug) =>
  page.waitForFunction(
    (s) => {
      const d = document.querySelector('dialog[data-tv-details]');
      return !!d?.open && d.querySelector('#tv-episode-title') && location.pathname.endsWith(`/e/${s}`);
    },
    {},
    slug,
  );
const videoState = (page) =>
  page.$eval('video[data-tv-video]', (v) => ({ paused: v.paused, src: v.getAttribute('src') || '', empty: v.networkState === v.NETWORK_EMPTY }));
const waitPlaying = (page) => page.waitForFunction(() => {
  const v = document.querySelector('video[data-tv-video]');
  return v && !v.paused && document.querySelector('dialog[data-tv-details]')?.dataset.playing === '1';
});
// The video is held (never plays): stand in its clock, and its end, for the "Up next" checks. The
// end restores the real clock right after the event, before the next episode's player seeks.
const fakeClock = (p, t, ended = false) =>
  p.$eval(
    'video[data-tv-video]',
    (v, at, end) => {
      Object.defineProperty(v, 'currentTime', { configurable: true, get: () => at, set: () => {} });
      Object.defineProperty(v, 'ended', { configurable: true, get: () => end });
      v.dispatchEvent(new Event(end ? 'ended' : 'timeupdate'));
      if (end) {
        delete v.currentTime;
        delete v.ended;
      }
    },
    t,
    ended,
  );
const realClock = (p) => p.$eval('video[data-tv-video]', (v) => { delete v.currentTime; delete v.ended; });
const upNextCards = (p) => p.$$eval('[data-tv-up-next]', (c) => c.map((x) => x.dataset.tvUpNext));
const upNextCount = (p) => p.$eval('[data-tv-up-next-count]', (s) => s.textContent);
const upNextLive = (p) => p.$eval('[data-tv-up-next-live]', (s) => s.textContent);
const pressed = (page, sel) => page.$eval(sel, (b) => b.getAttribute('aria-pressed'));
const waitPressed = (page, sel, value) =>
  page.waitForFunction((s, v) => document.querySelector(s)?.getAttribute('aria-pressed') === v && !document.querySelector(s)?.disabled, {}, sel, value);
const waitLikes = (page, n) => page.waitForFunction((v) => document.querySelector('[data-tv-likes]')?.textContent === v, {}, n);

// ---- Computer ----
step('home 1280');
const page = await open(1280, 800);
const res = await page.goto(`${base}/tv`, { waitUntil: 'domcontentloaded' });
assert.equal(res.status(), 200);
await hydrated(page);
assert.equal(await page.$eval('h1', (h) => h.textContent), SERIES_TITLE, 'hero: the series, not the newest episode');
const heroText = await page.$eval('section[aria-label="Featured series"]', (s) => s.innerText);
for (const text of ['A series by Rob Booker', 'The stock market has always been like this.', 'Season 1: Short Selling', `${SLUGS.length} episodes`, 'Start with Episode 1 · The Man Who Sold Something He Didn’t Have'])
  assert(heroText.includes(text), `hero: ${text}`);
for (const later of ['The Man Who Was Asked to Stop', 'The Company Has No Clothes', 'The Death Blow'])
  assert(!heroText.includes(later), `hero: a later episode (${later}) is not featured`);
// The hero still is Episode 1's 30 s frame.
assert.match(await page.$eval('section[aria-label="Featured series"] > img', (i) => i.getAttribute('src')), /3ae277936540ac10be4281b3c950742f\/thumbnails\/thumbnail\.jpg\?time=3s&width=1280$/, 'hero: the trailer still');
assert.match(await page.$eval('video[data-tv-preview]', (v) => v.getAttribute('poster')), /3ae277936540ac10be4281b3c950742f\/thumbnails\/thumbnail\.jpg\?time=3s&width=1280$/, 'hero video poster: the trailer still');
assert.equal(await page.$eval('video[data-tv-preview]', (v) => v.loop), true, 'the trailer loops');
assert.equal(
  await page.$eval('video[data-tv-preview]', (v) => {
    v.currentTime = 26.2;
    v.dispatchEvent(new Event('timeupdate'));
    return v.currentTime < 1;
  }),
  true,
  'the trailer starts over at 26 s, before its own title card',
);
const heroButton = (p) => p.$eval('[data-tv-hero-play]', (b) => [b.textContent.trim(), b.dataset.tvHeroAction, b.dataset.tvHeroEpisode].join('|'));
assert.equal(await heroButton(page), 'Play Episode 1|start|isaac-le-maire', 'new viewer: Play Episode 1');
// The series trailer behind the title: loading, muted.
const TRAILER_MANIFEST = '3ae277936540ac10be4281b3c950742f/manifest/video.m3u8';
for (let i = 0; i < 100 && !requested.some((u) => u.includes(TRAILER_MANIFEST)); i++) await new Promise((r) => setTimeout(r, 100));
assert(requested.some((u) => u.includes(TRAILER_MANIFEST)), 'preview: the trailer is loading');
assert.deepEqual(await page.$$eval('video[data-tv-preview]', (v) => v.map((x) => x.muted)), [true], 'preview: muted');
const sound = (p) => p.$eval('[data-tv-sound]', (b) => [b.getAttribute('aria-pressed'), b.getAttribute('aria-label')].join('|'));
assert.equal(await sound(page), 'false|Sound', 'sound button: off by default');
assert.equal(await page.$eval('[data-tv-preview-toggle]', (b) => b.getAttribute('aria-label')), 'Pause preview');
await page.click('[data-tv-sound]');
await page.waitForFunction(() => document.querySelector('[data-tv-sound]')?.getAttribute('aria-pressed') === 'true');
assert.equal(await sound(page), 'true|Sound', 'sound button: on');
assert.deepEqual(await page.$$eval('video[data-tv-preview]', (v) => v.map((x) => x.muted)), [false], 'preview: sound on');
assert.equal(await page.$eval('section[aria-label="Featured series"]', (s) => s.dataset.sound), '1');
await page.click('[data-tv-sound]');
await page.waitForFunction(() => document.querySelector('[data-tv-sound]')?.getAttribute('aria-pressed') === 'false');
assert.equal(await sound(page), 'false|Sound', 'sound button: off again');
assert.deepEqual(await page.$$eval('video[data-tv-preview]', (v) => v.map((x) => x.muted)), [true], 'preview: muted again');
assert.match(await page.$eval('a[data-episode="jesse-livermore"] img', (i) => i.getAttribute('src')), /\?time=704s&width=640$/, 'Episode 3 card keeps the 704 s picture');
await page.waitForFunction(() => document.querySelector('[data-tv-views="isaac-le-maire"]')?.textContent === '1,234 views');
// The page's first request (the stats) gave this browser its viewer, before any view or like.
assert((await page.cookies(`${base}/api/tv/stats`)).some((c) => c.name === 'rbtv_viewer'), 'stats set the viewer cookie');
assert.equal((await sql('select count(*)::int as n from tv_viewers'))[0].n, 2, 'one new viewer row (plus the seed)');
assert.equal(await page.$eval('[data-tv-views="jacob-little"]', (p) => p.textContent), '2 views');
assert.equal(await page.$eval('[data-tv-views="jesse-livermore"]', (p) => p.textContent), '0 views');
assert.equal(await page.$$eval('[data-tv-chapter]', (b) => b.length), 5 + 7 + 8 + 9 + 9, 'a chapter card for every chapter');
assert.equal(await page.$$eval('section[aria-label="Continue watching"]', (s) => s.length), 0, 'nothing to continue yet');
assert.equal(await page.$eval('footer', (f) => f.textContent.includes('For education only, not investment advice.')), true);
assert.equal(await page.evaluate(() => /More rows we could add|Member/.test(document.body.innerText)), false, 'mock-up extras are gone');
await noSideways(page, '1280 home');
await shot(page, 'tv-1280', { still: true });

step('card opens details without playing');
await page.click('section[aria-label="Episodes"] a[data-episode="jacob-little"]');
await detailsOpen(page, 'jacob-little');
assert.equal(new URL(page.url()).pathname, '/tv/e/jacob-little');
let state = await videoState(page);
assert.equal(state.paused, true, 'card: video paused');
assert.equal(state.src, '', 'card: nothing loaded');
assert.equal(await page.$eval('[data-tv-player-views]', (s) => s.textContent), '2 views');
assert.deepEqual(await page.$eval('dialog[data-tv-details] [data-tv-series]', (a) => [a.tagName, a.getAttribute('href')]), ['A', '/tv/series'], 'details box: Series info is a link to the Series page');
assert.equal(await page.$$eval('dialog[data-tv-details] .chs button, dialog[data-tv-details] ol button', (b) => b.length) >= 7, true);
await page.waitForSelector('[data-tv-like]:not([disabled])');
assert.equal(await pressed(page, '[data-tv-like]'), 'false');
assert.equal(await pressed(page, '[data-tv-dislike]'), 'false');
await waitLikes(page, '0');

step('like, switch, clear');
await page.click('[data-tv-like]');
await waitPressed(page, '[data-tv-like]', 'true');
await waitLikes(page, '1');
const cookie = (await page.cookies(`${base}/api/tv/view`)).find((c) => c.name === 'rbtv_viewer');
assert(cookie, 'viewer cookie set');
assert.equal(cookie.httpOnly, true, 'viewer cookie is httpOnly');
assert.equal(cookie.path, '/api/tv', 'viewer cookie only goes to /api/tv');
assert.equal(cookie.sameSite, 'Lax');
let rows = await sql('select reaction from tv_reactions where viewer_id=$1 and episode_slug=$2', [cookie.value, 'jacob-little']);
assert.deepEqual(rows.map((r) => r.reaction), [1], 'like saved');
await page.click('[data-tv-dislike]');
await waitPressed(page, '[data-tv-dislike]', 'true');
assert.equal(await pressed(page, '[data-tv-like]'), 'false');
await waitLikes(page, '0');
rows = await sql('select reaction from tv_reactions where viewer_id=$1', [cookie.value]);
assert.deepEqual(rows.map((r) => r.reaction), [-1], 'switched to dislike');
await page.click('[data-tv-dislike]');
await waitPressed(page, '[data-tv-dislike]', 'false');
rows = await sql('select reaction from tv_reactions where viewer_id=$1', [cookie.value]);
assert.deepEqual(rows, [], 'tapping again clears');
await page.click('[data-tv-like]');
await waitPressed(page, '[data-tv-like]', 'true');
await waitLikes(page, '1');
await shot(page, 'tv-player-1280');

step('Play plays');
await page.click('[data-tv-play]');
await waitPlaying(page);
state = await videoState(page);
assert.match(state.src, /^(blob:|https:\/\/customer-sviw2kuatq9gzfo3\.cloudflarestream\.com\/)/, 'Play: the Stream video is attached');
await noSideways(page, '1280 player');

step('close');
await page.keyboard.press('Escape');
await page.waitForFunction(() => !document.querySelector('dialog[data-tv-details]')?.open && location.pathname === '/tv');
await page.waitForFunction(() => !document.querySelector('video[data-tv-video]').getAttribute('src'));
assert.equal((await videoState(page)).paused, true, 'closing stops the video');

step('Series is a page');
assert.equal(await page.$$eval('dialog[data-tv-series-box]', (d) => d.length), 0, 'no series box');
assert.deepEqual(await page.$eval('[data-tv-hero-series]', (a) => [a.tagName, a.getAttribute('href')]), ['A', '/tv/series'], 'hero: Series info is a link');
assert.deepEqual(await page.$eval('header nav [data-tv-nav-series]', (a) => [a.tagName, a.getAttribute('href'), a.getAttribute('aria-current')]), ['A', '/tv/series', null], 'nav: Series is a link');
assert.equal(await page.$eval('header nav a[aria-current="page"]', (a) => a.textContent), 'Home', 'nav: Home is the current page');
assert.equal(await page.$eval('header [data-tv-logo]', (a) => [a.textContent, a.getAttribute('aria-label')].join('|')), 'RBTV|RBTV, Rob Booker TV home', 'logo: RBTV');

step('Training Library band');
{
  const band = await page.$eval('[data-tv-training]', (b) => ({ id: b.id, coming: b.querySelector('[data-tv-training-coming]')?.textContent, title: b.querySelector('h2')?.textContent, text: b.innerText, links: b.querySelectorAll('a').length, beforeSubscribe: !!(b.compareDocumentPosition(document.querySelector('[data-tv-subscribe-band]')) & Node.DOCUMENT_POSITION_FOLLOWING) }));
  assert.deepEqual([band.id, band.coming, band.title], ['training', 'Coming in January', 'Training Library'], 'training: coming in January');
  assert.match(band.text, /No sign-in needed/, 'training: no sign-in');
  assert(!band.text.includes('\u2014'), 'training: no em dashes');
  assert.equal(band.beforeSubscribe, true, 'training: above the email band');
  if (shots) {
    await page.$eval('[data-tv-training]', (b) => b.scrollIntoView({ block: 'center' }));
    await shot(page, 'tv-training-1280');
  }
}
{
  const sp = await open(1440, 900);
  await sp.goto(`${base}/tv`, { waitUntil: 'domcontentloaded' });
  await hydrated(sp);
  await Promise.all([sp.waitForNavigation({ waitUntil: 'domcontentloaded' }), sp.click('[data-tv-hero-series]')]);
  assert.equal(new URL(sp.url()).pathname, '/tv/series', 'hero Series info goes to the Series page');
  // The dev server can stream the <title> a moment after the first paint on a cold compile.
  await sp.waitForFunction(() => document.title.length > 0, { timeout: 15000 });
  assert.equal(await sp.title(), 'A Brief History of Financial Tomfoolery: Season 1, Short Selling | Rob Booker TV');
  const seriesText = await sp.$eval('main', (m) => m.innerText);
  for (const text of ['A series by Rob Booker', 'A Brief History of Financial Tomfoolery', 'The stock market has always been like this.', "Short seller Rob Booker digs through old newspapers", 'Season 1: Short Selling', 'What happens when you sell something you don’t own?'])
    assert(seriesText.includes(text), `series page: ${text}`);
  assert.equal(await sp.$eval('h1', (h) => h.textContent), SERIES_TITLE);
  assert.deepEqual(await sp.$eval('header nav a[aria-current="page"]', (a) => [a.textContent, a.getAttribute('href')]), ['Series', '/tv/series'], 'series page: Series is the current page');
  assert.equal(await sp.$eval('header [data-tv-logo]', (a) => a.getAttribute('href')), '/tv', 'series page: the logo goes home');
  assert.deepEqual(
    await sp.$$eval('[data-tv-series-episode]', (a) => a.map((x) => x.getAttribute('href'))),
    SLUGS.map((slug) => `/tv/e/${slug}`),
    'series page: every episode links to its own page',
  );
  for (const title of ['1. The Man Who Sold Something He Didn’t Have', '2. The Man They Couldn’t Squeeze', '3. The Man Who Was Asked to Stop'])
    assert(seriesText.includes(title), `series page lists ${title}`);
  await sp.waitForFunction(() => document.querySelector('[data-tv-series-views="isaac-le-maire"]')?.textContent === '1,234 views');
  assert.equal(await sp.$eval('[data-tv-series-views="jacob-little"]', (s) => s.textContent), '2 views');
  assert.equal(await sp.$$eval('dialog', (d) => d.length), 0, 'series page: no pop-up');
  assert.equal(await sp.evaluate(() => document.body.innerText.includes('\u2014')), false, 'series page: no em dashes');
  await noSideways(sp, '1440 series');
  if (shots) {
    await shot(sp, 'tv-series-1440');
    await sp.screenshot({ path: `${shots}/tv-series-1440-full.png`, fullPage: true });
  }
  await Promise.all([sp.waitForNavigation({ waitUntil: 'domcontentloaded' }), sp.click('[data-tv-series-episode="isaac-le-maire"]')]);
  await detailsOpen(sp, 'isaac-le-maire');
  assert.equal(new URL(sp.url()).pathname, '/tv/e/isaac-le-maire', 'series page episode: its own page');
  assert.equal((await videoState(sp)).paused, true, 'series page episode: no autoplay');
  await sp.waitForFunction(() => document.querySelector('[data-tv-player-views]')?.textContent === '1,234 views');
  // The details box's Series info goes back to the Series page.
  await Promise.all([sp.waitForNavigation({ waitUntil: 'domcontentloaded' }), sp.click('dialog[data-tv-details] [data-tv-series]')]);
  assert.equal(new URL(sp.url()).pathname, '/tv/series', 'details Series info goes to the Series page');
  await sp.close();
}

step('hero Play Episode 1 plays');
await page.click('[data-tv-hero-play]');
await detailsOpen(page, 'isaac-le-maire');
await waitPlaying(page);
assert.equal(await page.$$eval('video[data-tv-preview]', (v) => v.every((x) => x.paused)), true, 'the preview stops when an episode plays');
await page.keyboard.press('Escape');
await page.waitForFunction(() => !document.querySelector('dialog[data-tv-details]')?.open);
// The player never got past 0 s (the video is held): closing saves no spot and no finish.
assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => /^rbtv-(pos|done)-/.test(k))), [], 'a play that never got going saves nothing');

step('chapter card plays');
await page.click('[data-tv-chapter="jacob-little@234"]');
await detailsOpen(page, 'jacob-little');
await waitPlaying(page);
await page.keyboard.press('Escape');
await page.waitForFunction(() => !document.querySelector('dialog[data-tv-details]')?.open);

step('double Play makes one player');
const ISAAC_UID = 'a3a31fd2d742e9a5f1448753eef8c231';
await page.click('section[aria-label="Episodes"] a[data-episode="isaac-le-maire"]');
await detailsOpen(page, 'isaac-le-maire');
const manifestsBefore = requested.filter((u) => u.includes(`${ISAAC_UID}/manifest/video.m3u8`)).length;
await page.$eval('[data-tv-play]', (b) => { b.click(); b.click(); });
await waitPlaying(page);
await new Promise((r) => setTimeout(r, 1500));
assert.equal(requested.filter((u) => u.includes(`${ISAAC_UID}/manifest/video.m3u8`)).length - manifestsBefore, 1, 'two quick Plays: one player, one manifest request');
await page.keyboard.press('Escape');
await page.waitForFunction(() => !document.querySelector('dialog[data-tv-details]')?.open);

step('up next: the card in the end credits');
{
  const JACOB_UID = 'f2c15746a89053935b7f384e3ea50e99';
  await page.click('section[aria-label="Episodes"] a[data-episode="isaac-le-maire"]');
  await detailsOpen(page, 'isaac-le-maire');
  await page.click('[data-tv-play]');
  await waitPlaying(page);
  assert.deepEqual(await upNextCards(page), [], 'up next: no card at the start');
  assert.equal(await upNextLive(page), '', 'up next: nothing to hear yet');
  await fakeClock(page, 258);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(await upNextCards(page), [], 'up next: no card before the last 15 seconds (Episode 1 is 274 s)');
  await fakeClock(page, 260);
  await page.waitForSelector('[data-tv-up-next="jacob-little"]');
  const card = await page.$eval('[data-tv-up-next]', (c) => ({ text: c.innerText, img: c.querySelector('img')?.getAttribute('src') || '', label: c.getAttribute('aria-labelledby') }));
  for (const text of ['UP NEXT · EPISODE 2', 'The Man They Couldn’t Squeeze', 'Play now', 'Cancel']) assert(card.text.toUpperCase().includes(text.toUpperCase()), `up next card: ${text}`);
  assert.match(card.img, new RegExp(`${JACOB_UID}/thumbnails/thumbnail\\.jpg\\?time=3s`), 'up next card: Episode 2\'s picture');
  assert.equal(await upNextCount(page), '14', 'up next: the ring counts the seconds to the end');
  assert.equal(await upNextLive(page), 'Up next: Episode 2, The Man They Couldn’t Squeeze. Next episode starts in 14 seconds.', 'up next: the live region');
  assert.equal(await page.$eval('[data-tv-up-next-live]', (s) => [s.getAttribute('aria-live'), s.getAttribute('role')].join('|')), 'polite|status');
  await fakeClock(page, 266.5);
  await page.waitForFunction(() => document.querySelector('[data-tv-up-next-count]')?.textContent === '8');
  assert.equal(await upNextLive(page), 'Up next: Episode 2, The Man They Couldn’t Squeeze. Next episode starts in 14 seconds.', 'up next: not read out every second');
  await fakeClock(page, 270);
  await page.waitForFunction(() => document.querySelector('[data-tv-up-next-count]')?.textContent === '4');
  assert.match(await upNextLive(page), /starts in 4 seconds\.$/, 'up next: told again near the end');
  const ring = await page.$eval('[data-tv-up-next] svg', (s) => getComputedStyle(s).display);
  assert.notEqual(ring, 'none', 'up next: the ring shows');
  assert.equal(await page.$eval('[data-tv-up-next-play]', (b) => { b.focus(); return document.activeElement === b && b.tagName; }), 'BUTTON', 'up next: Play now takes the keyboard');
  const fits = await page.$eval('[data-tv-up-next]', (c) => {
    const r = c.getBoundingClientRect();
    const s = c.parentElement.getBoundingClientRect();
    return r.left >= s.left && r.right <= s.right && r.top >= s.top && r.bottom <= s.bottom;
  });
  assert(fits, 'up next: the card sits inside the player');
  await page.$eval('[data-tv-up-next-play]', (b) => b.blur());
  await page.$eval('dialog[data-tv-details]', (d) => d.scrollTo(0, 0));
  await shot(page, 'tv-up-next-1280');

  step('up next: Cancel');
  await page.click('[data-tv-up-next-cancel]');
  await page.waitForFunction(() => !document.querySelector('[data-tv-up-next]'));
  assert.equal(await page.evaluate(() => document.activeElement?.matches('video[data-tv-video]')), true, 'Cancel: the keyboard goes back to the video');
  await fakeClock(page, 272);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(await upNextCards(page), [], 'Cancel: the card stays away for this viewing');
  await fakeClock(page, 274, true);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(new URL(page.url()).pathname, '/tv/e/isaac-le-maire', 'Cancel: the end stays on this episode');
  assert.equal(await page.$eval('#tv-episode-title', (h) => h.textContent), 'The Man Who Sold Something He Didn’t Have');

  step('up next: the end plays the next episode');
  await fakeClock(page, 100);
  await fakeClock(page, 262);
  await page.waitForSelector('[data-tv-up-next="jacob-little"]');
  const manifests = () => requested.filter((u) => u.includes(`${JACOB_UID}/manifest/video.m3u8`)).length;
  const before = manifests();
  await fakeClock(page, 274, true);
  await detailsOpen(page, 'jacob-little');
  await page.waitForFunction(() => document.querySelector('#tv-episode-title')?.textContent === 'The Man They Couldn’t Squeeze');
  await waitPlaying(page);
  for (let i = 0; i < 50 && manifests() === before; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(manifests() - before, 1, 'the end: Episode 2\'s video loads');
  assert.deepEqual(await upNextCards(page), [], 'the end: no card on the new episode');

  step('up next: Play now');
  await fakeClock(page, 410);
  await page.waitForSelector('[data-tv-up-next="jesse-livermore"]');
  assert.equal(await upNextCount(page), '8', 'Episode 2 (418 s) at 410 s: 8 seconds');
  await page.$eval('[data-tv-up-next-play]', (b) => {
    b.click();
    const v = document.querySelector('video[data-tv-video]');
    delete v.currentTime;
    delete v.ended;
  });
  await detailsOpen(page, 'jesse-livermore');
  await waitPlaying(page);

  step('up next: none after the last episode');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[data-tv-details]')?.open);
  await page.click('section[aria-label="Episodes"] a[data-episode="herbalife"]');
  await detailsOpen(page, 'herbalife');
  await page.click('[data-tv-play]');
  await waitPlaying(page);
  await fakeClock(page, 453);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(await upNextCards(page), [], 'last episode: no card');
  await fakeClock(page, 458, true);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(new URL(page.url()).pathname, '/tv/e/herbalife', 'last episode: the end stays put');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[data-tv-details]')?.open);
  await page.evaluate(() => localStorage.clear());
}

step('view API');
const api = (path, body) =>
  page.evaluate(
    async (p, b) => {
      const r = await fetch(p, b ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) } : undefined);
      return { status: r.status, json: await r.json().catch(() => null) };
    },
    path,
    body,
  );
assert.equal((await api('/api/tv/view', { slug: 'not-a-show' })).status, 400, 'unknown slug refused');
assert.equal((await api('/api/tv/reaction', { slug: 'jacob-little', reaction: 2 })).status, 400, 'bad reaction refused');
assert.deepEqual((await api('/api/tv/view', { slug: 'jesse-livermore' })).json, { counted: true, views: 1 }, 'first view counts');
assert.deepEqual((await api('/api/tv/view', { slug: 'jesse-livermore' })).json, { counted: false, views: 1 }, 'second view in 6 hours does not');
const stats = (await api('/api/tv/stats')).json;
assert.deepEqual(stats, {
  episodes: { 'isaac-le-maire': { views: 1234, likes: 0 }, 'jacob-little': { views: 2, likes: 1 }, 'jesse-livermore': { views: 1, likes: 0 }, enron: { views: 0, likes: 0 }, herbalife: { views: 0, likes: 0 } },
  mine: { 'jacob-little': 1 },
}, 'stats: views, likes, my reaction; no dislike totals');
const cross = await fetch(`${base}/api/tv/view`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{"slug":"jacob-little"}' });
assert.equal(cross.status, 403, 'another site cannot post views');

step('no counts without a known viewer');
// Straight to the app (no browser), each "address" set by hand.
const call = async (path, { body, cookie, ip }) => {
  const headers = { 'x-forwarded-for': ip };
  if (cookie) headers.cookie = `rbtv_viewer=${cookie}`;
  if (body) headers['content-type'] = 'application/json';
  const r = await fetch(`${base}${path}`, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined });
  const set = /rbtv_viewer=([0-9a-f-]{36})/.exec(r.headers.get('set-cookie') ?? '')?.[1] ?? null;
  return { status: r.status, json: await r.json().catch(() => null), set };
};
const rowCount = async () => (await sql('select (select count(*) from tv_viewers) + (select count(*) from tv_views) + (select count(*) from tv_reactions) as n'))[0].n;
const before = await rowCount();
for (const cookie of [null, '36880000-0000-4000-8000-0000000000ff', 'nonsense']) {
  const v = await call('/api/tv/view', { body: { slug: 'jesse-livermore' }, cookie, ip: '198.51.100.1' });
  assert.equal(v.status, 401, `view without a known viewer (${cookie}) refused`);
  assert.equal(v.set, null, 'no cookie handed out by a view');
  const l = await call('/api/tv/reaction', { body: { slug: 'jesse-livermore', reaction: 1 }, cookie, ip: '198.51.100.1' });
  assert.equal(l.status, 401, `like without a known viewer (${cookie}) refused`);
}
assert.equal(await rowCount(), before, 'refused writes leave nothing behind');

step('one view per address per 6 hours');
const viewer = async (ip) => {
  const r = await call('/api/tv/stats', { ip });
  assert.equal(r.status, 200);
  assert(r.set, 'stats hands out a viewer');
  return r.set;
};
const v1 = await viewer('198.51.100.2');
assert.deepEqual((await call('/api/tv/view', { body: { slug: 'jesse-livermore' }, cookie: v1, ip: '198.51.100.2' })).json, { counted: true, views: 2 }, 'a new address counts');
const v2 = await viewer('198.51.100.2');
assert.deepEqual((await call('/api/tv/view', { body: { slug: 'jesse-livermore' }, cookie: v2, ip: '198.51.100.2' })).json, { counted: false, views: 2 }, 'a fresh cookie on the same address does not');
assert.equal((await call('/api/tv/stats', { cookie: v1, ip: '198.51.100.2' })).set, null, 'a known viewer gets no new cookie');

step('at most 3 likes per address');
const likesNow = async () => (await call('/api/tv/stats', { cookie: v1, ip: '198.51.100.3' })).json.episodes['isaac-le-maire'].likes;
const likesBefore = await likesNow();
for (let i = 0; i < 5; i++) {
  const id = await viewer('198.51.100.3');
  const r = await call('/api/tv/reaction', { body: { slug: 'isaac-le-maire', reaction: 1 }, cookie: id, ip: '198.51.100.3' });
  assert.equal(r.status, 200);
  assert.equal(r.json.likes, likesBefore + Math.min(i + 1, 3), `like ${i + 1} from one address`);
}
assert.equal(await likesNow(), likesBefore + 3, 'five likes from one address count as three');

step('deep link');
const deep = await open(1280, 800);
await deep.goto(`${base}/tv/e/jesse-livermore`, { waitUntil: 'domcontentloaded' });
await detailsOpen(deep, 'jesse-livermore');
assert.equal(await deep.$eval('#tv-episode-title', (h) => h.textContent), 'The Man Who Was Asked to Stop');
assert.equal(await deep.$eval('dialog[data-tv-details]', (d) => d.innerText.includes('Content note: Brief, non-graphic mention of suicide.')), true);
assert.equal((await videoState(deep)).paused, true, 'deep link: no autoplay');
assert.equal(await deep.title(), 'Jesse Livermore and the $100 Million Question | Rob Booker');
await deep.close();
const missing = await fetch(`${base}/tv/e/not-a-show`);
assert.equal(missing.status, 404, 'unknown episode is a 404');

step('returning viewer');
{
  const ret = await open(1280, 800);
  // This browser's progress (as the player saves it): set, then load the page fresh.
  const visit = async (store) => {
    await ret.evaluate((entries) => {
      localStorage.clear();
      for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);
    }, store);
    await ret.goto(`${base}/tv`, { waitUntil: 'domcontentloaded' });
    await hydrated(ret);
  };
  const waitAction = (kind) => ret.waitForFunction((k) => document.querySelector('[data-tv-hero-play]')?.dataset.tvHeroAction === k, {}, kind);
  const nextLine = () => ret.$eval('[data-tv-hero-next]', (p) => p.textContent);
  await ret.goto(`${base}/tv`, { waitUntil: 'domcontentloaded' });
  // Finished Episode 1, stopped Episode 2 at 2:00: resume Episode 2.
  await visit({ 'rbtv-done-isaac-le-maire': '1', 'rbtv-pos-jacob-little': '120', 'rbtv-last': 'jacob-little' });
  await waitAction('resume');
  assert.equal(await heroButton(ret), 'Resume Episode 2|resume|jacob-little', 'returning: resume the last episode');
  assert.equal(await nextLine(), 'Next up: Episode 2 · The Man They Couldn’t Squeeze · 4:58 left');
  assert.equal(await ret.$$eval('section[aria-label="Continue watching"] a[data-episode="jacob-little"]', (a) => a.length), 1, 'returning: Continue watching row stays');
  await noSideways(ret, '1280 returning');
  await shot(ret, 'tv-returning-1280', { still: true });
  await ret.click('[data-tv-hero-play]');
  await detailsOpen(ret, 'jacob-little');
  await waitPlaying(ret);
  await ret.keyboard.press('Escape');
  await ret.waitForFunction(() => !document.querySelector('dialog[data-tv-details]')?.open);
  // A saved 0 alone is not a finish (older visits saved 0 for plays that never got going).
  await visit({ 'rbtv-pos-isaac-le-maire': '0', 'rbtv-last': 'isaac-le-maire' });
  await waitAction('next');
  assert.equal(await heroButton(ret), 'Play Episode 1|next|isaac-le-maire', 'returning: a saved 0 is not a finish');
  // Finished Episodes 1 and 2: the first unfinished is Episode 3.
  await visit({ 'rbtv-done-isaac-le-maire': '1', 'rbtv-pos-isaac-le-maire': '0', 'rbtv-done-jacob-little': '1', 'rbtv-pos-jacob-little': '0', 'rbtv-last': 'jacob-little' });
  await waitAction('next');
  assert.equal(await heroButton(ret), 'Play Episode 3|next|jesse-livermore', 'returning: the first episode not finished');
  assert.equal(await nextLine(), 'Next up: Episode 3 · The Man Who Was Asked to Stop');
  // Watched only the newest: start at Episode 1.
  await visit({ 'rbtv-done-jesse-livermore': '1', 'rbtv-last': 'jesse-livermore' });
  await waitAction('next');
  assert.equal(await heroButton(ret), 'Play Episode 1|next|isaac-le-maire', 'returning: catch up from Episode 1');
  // Finished all: watch again from Episode 1 (which forgets the finished marks).
  await visit({ ...Object.fromEntries(SLUGS.map((slug) => [`rbtv-done-${slug}`, '1'])), 'rbtv-last': SLUGS.at(-1) });
  await waitAction('again');
  assert.equal(await heroButton(ret), 'Watch again from Episode 1|again|isaac-le-maire', 'returning: watched them all');
  assert.equal(await nextLine(), 'You’ve watched every episode.');
  await ret.click('[data-tv-hero-play]');
  await detailsOpen(ret, 'isaac-le-maire');
  assert.equal(await ret.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('rbtv-done-')).length), 0, 'Watch again forgets the finished marks');
  await ret.keyboard.press('Escape');
  await ret.evaluate(() => localStorage.clear());
  await ret.close();
}

step('reduced motion: the still only');
{
  const calm = await open(1280, 800);
  await calm.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await calm.goto(`${base}/tv`, { waitUntil: 'domcontentloaded' });
  await hydrated(calm);
  await calm.waitForFunction(() => !document.querySelector('[data-tv-sound]'));
  assert.equal(await calm.$$eval('[data-tv-preview-toggle]', (b) => b.length), 0, 'reduced motion: no preview buttons');
  assert.deepEqual(await calm.$$eval('video[data-tv-preview]', (v) => v.map((x) => x.getAttribute('src') || (x.networkState === x.NETWORK_EMPTY ? '' : 'loading'))), [''], 'reduced motion: nothing loads');
  assert.match(await calm.$eval('section[aria-label="Featured series"] > img', (i) => i.getAttribute('src')), /time=3s&width=1280$/, 'reduced motion: the still');
  await calm.click('section[aria-label="Episodes"] a[data-episode="isaac-le-maire"]');
  await detailsOpen(calm, 'isaac-le-maire');
  await calm.click('[data-tv-play]');
  await waitPlaying(calm);
  await fakeClock(calm, 264);
  await calm.waitForSelector('[data-tv-up-next="jacob-little"]');
  assert.equal(await calm.$eval('[data-tv-up-next] svg', (s) => getComputedStyle(s).display), 'none', 'reduced motion: no ring');
  assert.equal(await upNextCount(calm), '10', 'reduced motion: the seconds still show');
  await realClock(calm);
  await calm.evaluate(() => localStorage.clear());
  await calm.close();
}

// ---- Phone ----
step('phone 390');
const phone = await open(390, 844);
await phone.goto(`${base}/tv`, { waitUntil: 'domcontentloaded' });
await hydrated(phone);
await phone.waitForFunction(() => document.querySelector('[data-tv-views="isaac-le-maire"]')?.textContent === '1,234 views');
await noSideways(phone, '390 home');
if (shots) {
  await phone.$eval('[data-tv-training]', (b) => b.scrollIntoView({ block: 'start' }));
  await shot(phone, 'tv-training-390');
  await phone.evaluate(() => window.scrollTo(0, 0));
}
await shot(phone, 'tv-390', { still: true });
assert.equal(await heroButton(phone), 'Play Episode 1|start|isaac-le-maire', 'phone: Play Episode 1');
if (shots) {
  await phone.evaluate(() => {
    localStorage.setItem('rbtv-done-isaac-le-maire', '1');
    localStorage.setItem('rbtv-pos-jacob-little', '120');
    localStorage.setItem('rbtv-last', 'jacob-little');
  });
  await phone.reload({ waitUntil: 'domcontentloaded' });
  await phone.waitForFunction(() => document.querySelector('[data-tv-hero-play]')?.dataset.tvHeroAction === 'resume');
  await noSideways(phone, '390 returning');
  await shot(phone, 'tv-returning-390', { still: true });
  await phone.evaluate(() => localStorage.clear());
  await phone.reload({ waitUntil: 'domcontentloaded' });
  await hydrated(phone);
}
await phone.click('section[aria-label="Episodes"] a[data-episode="jacob-little"]');
await detailsOpen(phone, 'jacob-little');
await phone.waitForFunction(() => document.querySelector('[data-tv-like]')?.getAttribute('aria-pressed') === 'true');
assert.equal((await videoState(phone)).paused, true);
await noSideways(phone, '390 player');
const box = await phone.$eval('dialog[data-tv-details]', (d) => { const r = d.getBoundingClientRect(); return { left: r.left, right: r.right, scroll: d.scrollWidth, client: d.clientWidth }; });
assert(box.left >= 0 && box.right <= 390, `390 player box fits (${box.left}-${box.right})`);
assert(box.scroll <= box.client, '390 player box does not scroll sideways');
await shot(phone, 'tv-player-390');
step('phone: up next');
await phone.click('[data-tv-play]');
await waitPlaying(phone);
await fakeClock(phone, 406);
await phone.waitForSelector('[data-tv-up-next="jesse-livermore"]');
{
  const fit = await phone.$eval('[data-tv-up-next]', (c) => {
    const r = c.getBoundingClientRect();
    const s = c.parentElement.getBoundingClientRect();
    const b = c.querySelector('[data-tv-up-next-play]').getBoundingClientRect();
    return { inside: r.left >= s.left && r.right <= s.right && r.top >= s.top && r.bottom <= s.bottom, button: b.height };
  });
  assert(fit.inside, 'phone: the up next card fits the player');
  assert(fit.button >= 40, `phone: Play now is big enough to tap (${fit.button}px)`);
}
await noSideways(phone, '390 up next');
await shot(phone, 'tv-up-next-390');
await realClock(phone);
await phone.$eval('video[data-tv-video]', (v) => v.pause());
await phone.evaluate(() => localStorage.clear());
await phone.goto(`${base}/tv/series`, { waitUntil: 'domcontentloaded' });
await phone.waitForFunction(() => document.querySelector('[data-tv-series-views="isaac-le-maire"]')?.textContent);
await noSideways(phone, '390 series');
const firstEpisode = await phone.$eval('[data-tv-series-episode]', (a) => { const r = a.getBoundingClientRect(); return { left: r.left, right: r.right }; });
assert(firstEpisode.left >= 0 && firstEpisode.right <= 390, `390 series: episode rows fit (${firstEpisode.left}-${firstEpisode.right})`);
if (shots) {
  await shot(phone, 'tv-series-390');
  await phone.screenshot({ path: `${shots}/tv-series-390-full.png`, fullPage: true });
}

step('Deep Dives at 360px');
{
  const dp = await open(360, 800);
  const follow = async (selector) => {
    await Promise.all([dp.waitForNavigation({ waitUntil: 'domcontentloaded' }), dp.click(selector)]);
  };
  const checkLayout = async (name) => {
    await dp.evaluate(() => document.fonts.ready);
    await noSideways(dp, name);
    assert.deepEqual(await dp.$$eval('header a, main a, main button', (items) => items
      .filter((el) => el.getClientRects().length && el.getBoundingClientRect().height < 44)
      .map((el) => el.textContent)), [], name + ': touch targets');
    assert.equal(await dp.$eval('header nav a[aria-current="page"]', (a) => a.textContent), 'Deep Dives');
  };
  await dp.goto(base + '/tv', { waitUntil: 'domcontentloaded' });
  await hydrated(dp);
  await noSideways(dp, '360 home');
  assert.equal(await dp.$eval('section[aria-label="Deep Dives"] + section', (s) => s.getAttribute('aria-label')), 'About the series');
  assert.equal(await dp.$eval(`section[aria-label="Deep Dives"] a[href="/tv${DIVE_PATH}"] h3`, (h) => h.textContent), DIVE_TITLE);
  const nav = '[data-tv-nav-series] + a[data-tv-nav-deep-dives]';
  assert.deepEqual(await dp.$eval(nav, (a) => [a.textContent, a.getAttribute('href'), a.offsetHeight >= 44]), ['Deep Dives', '/tv/deep-dives', true]);
  await follow(nav);
  await checkLayout('360 Deep Dives');
  assert.equal(await dp.$eval('h1', (h) => h.textContent), 'Deep Dives');
  assert((await dp.$eval('main', (m) => m.innerText)).includes('One stock question, followed all the way down.'));
  await follow(`ol a[href="/tv${DIVE_PATH}"]`);
  await checkLayout('360 video');
  assert.equal(await dp.$eval('h1', (h) => h.textContent), DIVE_TITLE);
  const playButton = `button[aria-label="Play ${DIVE_TITLE}"]`;
  const ready = () => dp.waitForFunction((q) => Object.keys(document.querySelector(q) ?? {}).some((k) => k.startsWith('__reactProps$')), {}, playButton);
  assert.equal(await dp.$eval('article video', (v) => v.controls), false);
  await ready();
  const captions = () => dp.waitForFunction(() => Array.from(document.querySelector('video')?.textTracks ?? [])
    .some((track) => track.language === 'en' && ['subtitles', 'captions'].includes(track.kind)));
  const words = await dp.$eval('article', (el) => el.innerText);
  for (const line of ['December 28, 2026', '3:26', 'Power Solutions International (PSIX)', 'Broadwind (BWEN)', 'For Booker Stock Club members',
    'For education only, not investment advice. Prices are from the December 24, 2026 close. Rob Booker did not own shares of either company on December 28, 2026.'])
    assert(words.includes(line), line);
  assert.equal(await dp.$eval('article a[href="https://chat.robbooker.com/chat?page=research-broadwind-vs-power-solutions"]', (a) => a.textContent), 'Read the full report');
  if (!realStream) {
    // Nothing of the video itself loads before Play; Play asks for it.
    const media = () => requested.filter((u) => u.includes(DIVE_MANIFEST.replace('video.m3u8', 'media.m3u8'))).length;
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(media(), 0, 'Deep Dive: no video before Play');
    assert.equal(requested.filter((u) => u.includes(DIVE_MANIFEST)).length, 0, 'Deep Dive: not even its list of qualities before Play');
    await dp.click(playButton);
    for (let i = 0; i < 50 && !media(); i++) await new Promise((r) => setTimeout(r, 100));
    assert(media() > 0, 'Deep Dive: Play loads the video');
    await captions();
    assert.equal(await dp.$eval('article video', (v) => v.controls), true);
    // A video that never opens says so, and Try again opens it.
    diveDown = true;
    await dp.reload({ waitUntil: 'domcontentloaded' });
    await ready();
    await dp.click(playButton);
    await dp.waitForSelector('article [role="alert"] button');
    diveDown = false;
    assert.equal(await dp.$eval('article button', (b) => b.textContent), 'Try again');
    await dp.click('article button');
    await captions();
    assert.equal(await dp.$('article [role="alert"]'), null);
  }
  await shot(dp, 'tv-deep-dive-360');
  await follow('article a[href="/tv/deep-dives"]');
  assert.equal(new URL(dp.url()).pathname, '/tv/deep-dives');
  await shot(dp, 'tv-deep-dives-360');
  await dp.setViewport({ width: 1280, height: 860 });
  await dp.goto(base + '/tv/deep-dives', { waitUntil: 'domcontentloaded' });
  await noSideways(dp, '1280 Deep Dives');
  await shot(dp, 'tv-deep-dives-1280');
  await dp.goto(base + '/tv' + DIVE_PATH, { waitUntil: 'domcontentloaded' });
  await noSideways(dp, '1280 Deep Dive');
  await shot(dp, 'tv-deep-dive-1280');
  await dp.goto(base + '/tv', { waitUntil: 'domcontentloaded' });
  await dp.$eval('section[aria-label="Deep Dives"]', (el) => el.scrollIntoView({ block: 'center' }));
  await shot(dp, 'tv-home-deep-dives-1280');

  // The Closing Bell: the daily show's row comes before Deep Dives, with its own list and a page per day.
  assert.equal(await dp.$eval('section[aria-label="The Closing Bell"] + section', (s) => s.getAttribute('aria-label')), 'Deep Dives');
  assert.deepEqual(await dp.$eval('[data-tv-nav-deep-dives] + a[data-tv-nav-closing-bell]', (a) => [a.textContent, a.getAttribute('href')]), ['The Closing Bell', '/tv/closing-bell']);
  for (const [width, height] of [[1280, 860], [360, 800]]) {
    await dp.setViewport({ width, height });
    await dp.goto(base + '/tv', { waitUntil: 'domcontentloaded' });
    await noSideways(dp, width + ' home with The Closing Bell');
    // The row holds the newest days only, so this reads its first card, whichever day that is by now.
    const [href, title, day, cards] = await dp.$eval('section[aria-label="The Closing Bell"]', (row) => {
      const card = row.querySelector('a[href*="/closing-bell/"]');
      return [card.getAttribute('href'), card.querySelector('h3').textContent, card.querySelector('p').textContent, row.querySelectorAll('a[href*="/closing-bell/"]').length];
    });
    assert.match(href, /^\/tv\/closing-bell\/\d{4}-\d\d-\d\d$/);
    assert(title && cards <= 12, `the row: ${cards} cards`);
    assert.equal(new Date(`${day} UTC`).toISOString().slice(0, 10), href.slice(-10));
    await dp.$eval('section[aria-label="The Closing Bell"]', (el) => el.scrollIntoView({ block: 'center' }));
    await shot(dp, `tv-home-closing-bell-${width}`);
    await follow('section[aria-label="The Closing Bell"] h2 a[href="/tv/closing-bell"]');
    await noSideways(dp, width + ' Closing Bell list');
    assert.equal(await dp.$eval('h1', (h) => h.textContent), 'The Closing Bell');
    await shot(dp, `tv-closing-bell-${width}`);
    await follow(`ol a[href="/tv${BELL_PATH}"]`);
    await noSideways(dp, width + ' Closing Bell video');
    assert.equal(await dp.$eval('h1', (h) => h.textContent), BELL_TITLE);
    assert.deepEqual(await dp.$eval('header nav a[aria-current="page"]', (a) => [a.textContent, a.offsetHeight > 0]), ['The Closing Bell', true]);
    const words = await dp.$eval('article', (el) => el.innerText);
    for (const line of ['Wednesday, December 30, 2026', '1:17', 'AKAN', 'For education only, not investment advice. Narrated by an AI version of Rob Booker’s voice.'])
      assert(words.includes(line), line);
    assert(await dp.$(`button[aria-label="Play ${BELL_TITLE}"]`));
    assert.equal(await dp.$eval('article a', (a) => [a.textContent, a.getAttribute('href')].join(' ')), '← All days /tv/closing-bell');
    await shot(dp, `tv-closing-bell-day-${width}`);
  }
  await dp.close();
}

// ---- Subscribe (the sign-up API mocked) ----
step('subscribe');
const BAND_LINE = 'Get an email when a new episode comes out.';
const bandShot = async (page, name) => {
  await page.$eval('#tv-subscribe', (el) => el.scrollIntoView({ block: 'center' }));
  await shot(page, name);
};
const trySubscribe = async (page, width) => {
  await page.goto(`${base}/tv`, { waitUntil: 'domcontentloaded' });
  await hydrated(page);
  await page.waitForFunction(() => Object.keys(document.querySelector('[data-tv-subscribe-form]') ?? {}).some((k) => k.startsWith('__reactProps$')));
  // The header's Subscribe button is there on every width.
  const link = await page.$eval('header [data-tv-subscribe-link]', (a) => {
    const r = a.getBoundingClientRect();
    return { href: a.getAttribute('href'), text: a.textContent, visible: r.width > 0 && r.right <= window.innerWidth };
  });
  assert.deepEqual(link, { href: '#tv-subscribe', text: 'Subscribe', visible: true }, `${width}: header Subscribe button`);
  assert.equal(await page.$eval('[data-tv-subscribe-band]', (b, line) => [b.dataset.tvSubscribeBand, b.innerText.includes(line)].join(), BAND_LINE), 'home,true');
  await page.click('header [data-tv-subscribe-link]');
  await page.waitForFunction(() => document.activeElement?.getAttribute('name') === 'email');
  assert.equal(await page.$eval('[data-tv-subscribe-band]', (b) => { const r = b.getBoundingClientRect(); return r.top < window.innerHeight && r.bottom > 0; }), true, `${width}: Subscribe jumps to the band`);
  // The honeypot is off screen and out of the tab order.
  assert.equal(await page.$eval('input[name="tv_hp"]', (i) => i.getBoundingClientRect().right <= 0 && i.tabIndex === -1), true, `${width}: honeypot hidden`);
  await noSideways(page, `${width} subscribe band`);
  await bandShot(page, `tv-subscribe-${width}`);
  // A refused try shows the server's message and keeps the form.
  subscribeReply = { status: 429, body: { ok: false, error: 'rate_limited', message: 'Too many tries. Please wait a few minutes and try again.' } };
  await page.type('input[name="email"]', 'viewer@example.com');
  await page.click('[data-tv-subscribe-submit]');
  await page.waitForFunction(() => document.querySelector('[data-tv-subscribe-error]')?.textContent === 'Too many tries. Please wait a few minutes and try again.');
  subscribePosts.length = 0;
  subscribeReply = { status: 200, body: { ok: true } };
  await page.click('[data-tv-subscribe-submit]');
  await page.waitForFunction(() => document.querySelector('[data-tv-subscribe-done]')?.textContent === 'Check your inbox to confirm.');
  assert.deepEqual(subscribePosts, [{ email: 'viewer@example.com', source: 'home', tv_hp: '' }], `${width}: what the form sends`);
  assert.equal(await page.$('[data-tv-subscribe-form]'), null, `${width}: the form gives way to the note`);
  await noSideways(page, `${width} subscribe done`);
  await bandShot(page, `tv-subscribe-done-${width}`);
};
const wide = await open(1440, 900);
await trySubscribe(wide, 1440);
// The Series page has the band too.
await wide.goto(`${base}/tv/series`, { waitUntil: 'domcontentloaded' });
await wide.waitForSelector('[data-tv-subscribe-band="series"]');
assert.equal(await wide.$eval('[data-tv-subscribe-band="series"]', (b, line) => b.innerText.includes(line), BAND_LINE), true, 'series page: subscribe band');
assert.equal(await wide.$eval('header [data-tv-subscribe-link]', (a) => a.getAttribute('href')), '#tv-subscribe');
// After the confirm link: the note, and the address tidied.
await wide.goto(`${base}/tv?subscribe=confirmed`, { waitUntil: 'domcontentloaded' });
await wide.waitForFunction(() => document.querySelector('[data-tv-subscribe-notice="confirmed"]')?.textContent.includes('You’re subscribed. We’ll email you when a new episode comes out.'));
await wide.waitForFunction(() => !location.search.includes('subscribe'));
await shot(wide, 'tv-subscribed-note-1440', { still: true });
await wide.goto(`${base}/tv?subscribe=expired`, { waitUntil: 'domcontentloaded' });
await wide.waitForFunction(() => document.querySelector('[data-tv-subscribe-notice="expired"]')?.textContent.includes('expired'));
await wide.close();
const narrow = await open(390, 844);
await trySubscribe(narrow, 390);
await narrow.goto(`${base}/tv?subscribe=confirmed`, { waitUntil: 'domcontentloaded' });
await narrow.waitForSelector('[data-tv-subscribe-notice="confirmed"]');
await noSideways(narrow, '390 subscribed note');
await shot(narrow, 'tv-subscribed-note-390', { still: true });
// The confirm page: one button (a plain form post), or "didn't work" without a good link.
await narrow.goto(`${base}/tv/confirm?t=${'c'.repeat(43)}`, { waitUntil: 'domcontentloaded' });
assert.equal(await narrow.$eval('main', (m) => m.dataset.tvConfirm), 'ready');
assert.deepEqual(await narrow.$eval('[data-tv-confirm-button]', (b) => [b.form.getAttribute('method'), b.form.getAttribute('action'), b.form.querySelector('input[name="t"]').value.length]), ['post', '/api/tv/subscribe/confirm', 43]);
// tv-confirm-token-analytics: the token leaves the page address before anything can report it (the
// Google tag loads after the page is interactive), stays out once the page is fully loaded, and a
// reload still shows the button with the same token.
const confirmAddress = (page) => page.evaluate(() => location.pathname + location.search);
assert.equal(await confirmAddress(narrow), '/tv/confirm', 'confirm: the token is out of the address as soon as the page is read');
await narrow.waitForNetworkIdle({ idleTime: 500, timeout: 15000 }).catch(() => {});
assert.equal(await confirmAddress(narrow), '/tv/confirm', 'confirm: the token stays out of the address once the page is running');
await noSideways(narrow, '390 confirm');
await shot(narrow, 'tv-confirm-390');
await narrow.reload({ waitUntil: 'domcontentloaded' });
await narrow.waitForFunction(() => document.querySelector('main')?.dataset.tvConfirm === 'ready' && !location.search);
assert.equal(await narrow.$eval('[data-tv-confirm-button]', (b) => b.form.querySelector('input[name="t"]').value), 'c'.repeat(43), 'confirm: a reload keeps the button and its token');
assert.equal(await narrow.evaluate(() => getComputedStyle(document.documentElement).visibility), 'visible');
await narrow.goto(`${base}/tv/confirm?t=short`, { waitUntil: 'domcontentloaded' });
assert.equal(await narrow.$eval('main', (m) => m.dataset.tvConfirm), 'invalid');
assert.equal(await confirmAddress(narrow), '/tv/confirm', 'confirm: a bad token is taken out of the address too');
await narrow.reload({ waitUntil: 'domcontentloaded' });
await narrow.waitForNetworkIdle({ idleTime: 500, timeout: 15000 }).catch(() => {});
assert.equal(await narrow.$eval('main', (m) => m.dataset.tvConfirm), 'invalid', 'confirm: a bad link stays bad on reload');
// After a confirm that worked, the tab no longer keeps the token: the cleaned address has no button.
await narrow.goto(`${base}/tv/confirm?t=${'c'.repeat(43)}`, { waitUntil: 'domcontentloaded' });
assert.equal(await narrow.evaluate(() => sessionStorage.getItem('tv-confirm-token')), 'c'.repeat(43));
await narrow.goto(`${base}/tv?subscribe=confirmed`, { waitUntil: 'domcontentloaded' });
await narrow.waitForSelector('[data-tv-subscribe-notice="confirmed"]');
assert.equal(await narrow.evaluate(() => sessionStorage.getItem('tv-confirm-token')), null, 'confirm: the kept token is forgotten after a confirm that worked');
await narrow.goto(`${base}/tv/confirm`, { waitUntil: 'domcontentloaded' });
await narrow.waitForNetworkIdle({ idleTime: 500, timeout: 15000 }).catch(() => {});
assert.equal(await narrow.$eval('main', (m) => m.dataset.tvConfirm), 'invalid');
// The unsubscribe page: one button (a plain form post), or "didn't work" without a good link.
await narrow.goto(`${base}/tv/unsubscribe?t=${'u'.repeat(43)}`, { waitUntil: 'domcontentloaded' });
assert.equal(await narrow.$eval('main', (m) => m.dataset.tvUnsubscribe), 'ready');
assert.deepEqual(await narrow.$eval('[data-tv-unsubscribe-button]', (b) => [b.form.getAttribute('method'), b.form.getAttribute('action')]), ['post', '/api/tv/subscribe/unsubscribe']);
await noSideways(narrow, '390 unsubscribe');
await shot(narrow, 'tv-unsubscribe-390');
await narrow.goto(`${base}/tv/unsubscribe`, { waitUntil: 'domcontentloaded' });
assert.equal(await narrow.$eval('main', (m) => m.dataset.tvUnsubscribe), 'invalid');
await narrow.close();

// ---- tv.robbooker.com in the browser ----
step('tv host in the browser');
const tvBase = `http://tv.robbooker.com:${new URL(base).port}`;
const tv = await open(1280, 800);
requested.length = 0;
const tvRes = await tv.goto(`${tvBase}/`, { waitUntil: 'domcontentloaded' });
assert.equal(tvRes.status(), 200, 'tv host home');
await hydrated(tv);
await tv.waitForFunction(() => document.querySelector('[data-tv-views="isaac-le-maire"]')?.textContent === '1,234 views');
assert((await tv.cookies(`${tvBase}/api/tv/stats`)).some((c) => c.name === 'rbtv_viewer'), 'tv host: the stats set a viewer cookie');
assert.equal(await tv.$eval('[data-tv-hero-series]', (a) => a.getAttribute('href')), '/series', 'tv host: hero Series info is the short address');
assert.equal(await tv.$eval('header nav [data-tv-nav-series]', (a) => a.getAttribute('href')), '/series', 'tv host: nav Series is the short address');
await Promise.all([tv.waitForNavigation({ waitUntil: 'domcontentloaded' }), tv.click('header nav [data-tv-nav-series]')]);
assert.equal(new URL(tv.url()).pathname, '/series', 'tv host: Series page at /series');
await tv.waitForFunction(() => document.querySelector('[data-tv-series-episode]')?.getAttribute('href')?.startsWith('/e/'));
assert.deepEqual(
  await tv.$$eval('[data-tv-series-episode]', (a) => a.map((x) => x.getAttribute('href'))),
  SLUGS.map((slug) => `/e/${slug}`),
  'tv host: series episode links are the short addresses',
);
assert.deepEqual(await tv.$eval('header nav a[aria-current="page"]', (a) => [a.textContent, a.getAttribute('href')]), ['Series', '/series']);
assert.equal(await tv.$eval('header [data-tv-logo]', (a) => a.getAttribute('href')), '/', 'tv host: the logo goes home');
await Promise.all([tv.waitForNavigation({ waitUntil: 'domcontentloaded' }), tv.click('[data-tv-series-episode="jesse-livermore"]')]);
await detailsOpen(tv, 'jesse-livermore');
assert.equal(new URL(tv.url()).pathname, '/e/jesse-livermore', 'tv host: short episode address');
// A fresh page: wait for the counts, which move the Like button when they arrive.
await tv.waitForSelector('[data-tv-player-views]');
await tv.waitForSelector('[data-tv-like]:not([disabled])');
await tv.click('[data-tv-like]');
await waitPressed(tv, '[data-tv-like]', 'true');
await new Promise((r) => setTimeout(r, 2000));
const loaded = requested.filter((u) => /pedro|onesignal/i.test(u));
assert.deepEqual(loaded, [], 'tv host: neither Pedro nor OneSignal is loaded');
await tv.goto(tvBase + '/', { waitUntil: 'domcontentloaded' });
await tv.waitForSelector('header nav a[href="/deep-dives"]');
assert(await tv.$(`section[aria-label="Deep Dives"] a[href="${DIVE_PATH}"]`));
await Promise.all([tv.waitForNavigation({ waitUntil: 'domcontentloaded' }), tv.click('header nav a[href="/deep-dives"]')]);
await tv.waitForSelector(`ol a[href="${DIVE_PATH}"]`);
await Promise.all([tv.waitForNavigation({ waitUntil: 'domcontentloaded' }), tv.click(`ol a[href="${DIVE_PATH}"]`)]);
assert.equal(new URL(tv.url()).pathname, DIVE_PATH);
await tv.waitForSelector('article a[href="/deep-dives"]');
await tv.close();

await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log('PASS chat tv home: Deep Dives (360px, captions, report, routes), The Closing Bell (row, list, day page), up next card (countdown, cancel, auto-advance, play now, last episode, reduced motion, phone), series hero (new viewer, returning viewer, sound button, reduced motion), rows, subscribe button, band and states (mocked), confirm and unsubscribe pages, real view counts, details box without autoplay, Play plays, like/dislike/clear, Series page and links, chapters, deep links, tv host routing and browser, known viewers only, per-address caps, one player per double Play, no sideways scroll at 1280 and 390');
