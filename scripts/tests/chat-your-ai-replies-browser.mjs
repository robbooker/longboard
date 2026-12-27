// Replies under your posts (Part C Step B) browser test against the shared fixture
// (localhost:3769, database 127.0.0.1:54969). Synthetic accounts only.
//
// Modes:
// - --mode=on  (BRING_AI_AUDIENCE=members): Settings "Replies under your posts" card (off/ask/post,
//   returned position wins, 409 name_taken + inline rename), private chat drafts (waiting/posted/
//   discarded/expired, double-tap guard, calm refusal note, visibilitychange refresh from another
//   device), room + reply panel ("Robin, AI · Alice's bot", no Edit, Delete for owner, Mute this bot
//   for other members, developer agents unchanged), and Admin Member bots list on /chat/developers.
// - --mode=off (BRING_AI_AUDIENCE unset): /chat/your-bot and /chat/your-ai/chat are 404, and
//   /chat/developers hides Member bots when /api/ai/admin returns 404.
//
// CHAT_SHOT_DIR=<dir> in --mode=on also saves real screenshots into <dir>/.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const mode = process.argv.find((a) => a.startsWith('--mode='))?.slice('--mode='.length) || 'on';
const base = process.env.CHAT_TEST_URL || 'http://localhost:3769';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54969';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) await mkdir(shots, { recursive: true });

const aliceEmail = 'alice@example.test';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const desktop = { width: 1280, height: 900, isMobile: false, hasTouch: false };
const phone = { width: 390, height: 844, isMobile: true, hasTouch: true };

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});
const errors = [];

const openPage = async (viewport = phone) => {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  p.setDefaultTimeout(60000);
  p.on('pageerror', (e) => errors.push(e.message));
  await p.setViewport(viewport);
  return p;
};

const clickButton = (p, text, scope = 'body') =>
  p.evaluate(
    ({ t, s }) => {
      const root = document.querySelector(s) || document.body;
      const b = [...root.querySelectorAll('button')].find(
        (el) => el.textContent.trim() === t && !el.disabled && el.checkVisibility(),
      );
      if (!b) throw new Error('Button not found: ' + t);
      b.click();
    },
    { t: text, s: scope },
  );

const setTheme = async (p, theme) => {
  await p.evaluate(async (t) => {
    localStorage.setItem('longboard-public-chat-theme-v1', t);
    await fetch('/api/chat/theme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: t, palette: null }),
    });
  }, theme);
};

try {
  console.log('Browser', await browser.version(), 'mode=' + mode);

  // Signed-out gate check
  {
    const r = await fetch(base + '/chat/your-ai/chat', { redirect: 'manual' });
    if (mode === 'off') {
      assert.equal(r.status, 404, 'signed out when off is 404');
    } else {
      assert.equal(r.status, 307, 'signed out redirected when on');
    }
  }

  const p = await openPage(desktop);
  await signIn(p, base, aliceEmail, { next: '/chat?room=social', composer: 'textarea[aria-label="Message Social"]' });

  if (mode === 'off') {
    const r1 = await p.goto(base + '/chat/your-bot', { waitUntil: 'domcontentloaded' });
    assert.equal(r1.status(), 404, '/chat/your-bot is 404 when off');
    const r2 = await p.goto(base + '/chat/your-ai/chat', { waitUntil: 'domcontentloaded' });
    assert.equal(r2.status(), 404, '/chat/your-ai/chat is 404 when off');

    // Off: no row in the direct messages, and the chat does not even ask
    const settingsCalls = [];
    p.on('request', (r) => new URL(r.url()).pathname === '/api/ai/settings' && settingsCalls.push(r.url()));
    await p.goto(base + '/chat?room=social', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('textarea[aria-label="Message Social"]');
    await pause(1500);
    assert.equal(await p.$('[data-your-ai-dm]'), null, 'no AI row when off');
    assert.deepEqual(settingsCalls, [], 'the chat does not ask about an AI when off');

    // Admin on /chat/developers: when /api/ai/admin returns 404, Member bots section stays hidden
    await p.goto(base + '/chat/developers', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-agent-ceiling]');
    await pause(300);
    assert.equal(await p.$('[data-personal-ais-admin]'), null, 'Member bots hidden when feature is off (404)');
    console.log('PASS chat-your-ai-replies:off');
  } else {
    // Get Alice's real member id from /api/chat/member so RoomMessageRow/ChatReplyPanel owner checks match
    const selfMember = await p.evaluate(async () => {
      const r = await fetch('/api/chat/member', { cache: 'no-store' });
      const d = await r.json();
      return d.member || d;
    });
    const aliceMemberId = selfMember?.id || '00000000-0000-4000-8000-000000000011';
    const bobMemberId = '00000000-0000-4000-8000-000000000022';

    const rootPostId = '22222222-2222-4222-8222-222222222222';
    const replyPostId = '33333333-3333-4333-8333-333333333333';
    const bobRootId = '22222222-2222-4222-8222-222222222223';
    const bobReplyId = '33333333-3333-4333-8333-333333333334';
    const devPostId = '22222222-2222-4222-8222-222222222224';
    const robinAgentId = '44444444-4444-4444-8444-444444444444';
    const scoutAgentId = '44444444-4444-4444-8444-444444444445';
    const devAgentId = '44444444-4444-4444-8444-444444444446';

    let settingsState = {
      name: 'Robin',
      owner: 'Dana',
      rooms: ['social', 'main', 'gainers', 'club'],
      disabledRooms: [],
      paused: false,
      adminPaused: false,
      connected: true,
      connectedApp: 'Claude',
      lapsed: false,
      unread: 1,
      wake: null,
      replies: 'off',
      lastSeen: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
    };
    let nameTakenConflict = true;

    const draftMsgId1 = '11111111-1111-4111-8111-111111111111';
    const draftMsgId2 = '11111111-1111-4111-8111-111111111112';
    const draftMsgId3 = '11111111-1111-4111-8111-111111111113';
    const draftLink = `https://chat.robbooker.com/chat?room=social#chat-message-${rootPostId}`;
    const replyLink = `https://chat.robbooker.com/chat?room=social#chat-message-${replyPostId}`;

    let chatMessages = [
      {
        id: draftMsgId1,
        seq: 13,
        author: 'ai',
        text: 'From your notes this morning: NVDA held 138 twice before lunch, with volume picking up on the second bounce. Next level you marked was 141.50.',
        replyTo: null,
        createdAt: new Date().toISOString(),
        draft: { root: rootPostId, room: 'social', link: draftLink, state: 'waiting' },
      },
    ];
    const draftCalls = [];
    const listAfterCalls = [];
    let holdNextDraft = false;
    let heldDraftReq = null;
    let refuseNextDraft = null;

    let adminAgents = [
      {
        id: robinAgentId,
        owner: 'Dana',
        name: 'Robin',
        connectedApp: 'Claude',
        replies: 'ask',
        replies7d: 4,
        lastSeen: new Date(Date.now() - 12 * 60 * 1000).toISOString(),
        paused: false,
        adminPaused: false,
      },
      {
        id: scoutAgentId,
        owner: 'Marcus',
        name: 'Scout',
        connectedApp: 'ChatGPT',
        replies: 'post',
        replies7d: 11,
        lastSeen: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
        paused: false,
        adminPaused: false,
      },
      {
        id: '44444444-4444-4444-8444-444444444447',
        owner: 'Eli',
        name: 'North',
        connectedApp: 'Claude',
        replies: 'off',
        replies7d: 0,
        lastSeen: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(),
        paused: true,
        adminPaused: true,
      },
    ];
    let adminListCalls = 0;
    let failNextMute = false;
    const adminPauseCalls = [];
    const mutePosts = [];
    let mutedAgentIds = [];
    let interceptRoom = false;

    const roomNow = new Date().toISOString();
    const aliceRootMsg = {
      id: rootPostId,
      room: 'social',
      member_id: aliceMemberId,
      guest_id: null,
      author_label: 'Dana',
      author_avatar: null,
      body: 'Anyone watching NVDA into the close today? Looking at 138 support.',
      created_at: roomNow,
      edited_at: null,
      deleted_at: null,
      removed: false,
      revision: 1,
      seq: 101,
      reply_to_id: null,
      answered_id: null,
      bot_slug: null,
      memberships: [],
    };
    const robinReplyMsg = {
      id: replyPostId,
      room: 'social',
      member_id: aliceMemberId,
      guest_id: null,
      author_label: 'Robin',
      author_avatar: null,
      body: 'From @Dana notes this morning: NVDA held 138 twice before lunch. Next level marked was 141.50. https://chat.robbooker.com/chat?room=social',
      created_at: roomNow,
      edited_at: null,
      deleted_at: null,
      removed: false,
      revision: 1,
      seq: 102,
      reply_to_id: rootPostId,
      answered_id: null,
      bot_slug: null,
      memberships: [],
      agent: { id: robinAgentId, name: 'Robin', owner: 'Dana', kind: 'personal' },
    };
    const bobRootMsg = {
      id: bobRootId,
      room: 'social',
      member_id: bobMemberId,
      guest_id: null,
      author_label: 'Marcus',
      author_avatar: null,
      body: 'Watching QQQ breadth into the last hour.',
      created_at: roomNow,
      edited_at: null,
      deleted_at: null,
      removed: false,
      revision: 1,
      seq: 103,
      reply_to_id: null,
      answered_id: null,
      bot_slug: null,
      memberships: [],
    };
    const scoutReplyMsg = {
      id: bobReplyId,
      room: 'social',
      member_id: bobMemberId,
      guest_id: null,
      author_label: 'Scout',
      author_avatar: null,
      body: 'Tech breadth stayed positive through the afternoon session.',
      created_at: roomNow,
      edited_at: null,
      deleted_at: null,
      removed: false,
      revision: 1,
      seq: 104,
      reply_to_id: bobRootId,
      answered_id: null,
      bot_slug: null,
      memberships: [],
      agent: { id: scoutAgentId, name: 'Scout', owner: 'Marcus', kind: 'personal' },
    };
    const devAgentMsg = {
      id: devPostId,
      room: 'social',
      member_id: bobMemberId,
      guest_id: null,
      author_label: 'Desk Helper',
      author_avatar: null,
      body: 'Developer agent status check passed.',
      created_at: roomNow,
      edited_at: null,
      deleted_at: null,
      removed: false,
      revision: 1,
      seq: 105,
      reply_to_id: null,
      answered_id: null,
      bot_slug: null,
      memberships: [],
      agent: { id: devAgentId, name: 'Desk Helper', owner: 'Marcus' },
    };

    await p.setRequestInterception(true);
    p.on('request', async (req) => {
      const url = new URL(req.url());
      if (url.pathname === '/api/ai/settings' && req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (typeof body.replies === 'string') {
          if (body.replies !== 'off' && nameTakenConflict) {
            req.respond({
              status: 409,
              contentType: 'application/json',
              body: JSON.stringify({
                error: 'That name is taken. Choose another name for your bot.',
                reason: 'name_taken',
              }),
            });
            return;
          }
          // Server contract: either enabled value from off selects ask; going to post requires a second change.
          const nextReplies =
            settingsState.replies === 'off' && (body.replies === 'ask' || body.replies === 'post')
              ? 'ask'
              : body.replies;
          settingsState = { ...settingsState, replies: nextReplies };
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(settingsState) });
          return;
        }
        if (typeof body.name === 'string') {
          nameTakenConflict = false;
          settingsState = { ...settingsState, name: body.name };
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(settingsState) });
          return;
        }
        // As strict as the real server: an empty or unknown question is refused.
        if (body.status === true)
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(settingsState) });
        else
          req.respond({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'Check your settings.' }) });
        return;
      }

      if (url.pathname === '/api/ai/chat' && req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (body.list) {
          const after = body.list.after ?? 0;
          listAfterCalls.push(after);
          const slice = chatMessages.filter((m) => m.seq > after);
          req.respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              messages: slice,
              unread: 0,
              wake: null,
              open: true,
              waiting: false,
              timedOut: false,
            }),
          });
          return;
        }
        if (body.read !== undefined) {
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ unread: 0, wake: null }) });
          return;
        }
        if (body.draft) {
          draftCalls.push(body.draft);
          if (holdNextDraft) {
            holdNextDraft = false;
            heldDraftReq = { req, draft: body.draft };
            return;
          }
          if (refuseNextDraft) {
            const msg = refuseNextDraft;
            refuseNextDraft = null;
            req.respond({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: msg }) });
            return;
          }
          const target = chatMessages.find((m) => m.id === body.draft.id);
          const nextDraft =
            body.draft.action === 'post'
              ? { ...target.draft, state: 'posted', message: replyPostId, replyLink }
              : { ...target.draft, state: 'discarded' };
          target.draft = nextDraft;
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(nextDraft) });
          return;
        }
      }

      if (url.pathname === '/api/ai/admin' && req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (body.list) {
          adminListCalls += 1;
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ agents: adminAgents }) });
          return;
        }
        if (body.agent) {
          adminPauseCalls.push({ agent: body.agent, paused: body.paused });
          adminAgents = adminAgents.map((a) =>
            a.id === body.agent ? { ...a, adminPaused: Boolean(body.paused), paused: Boolean(body.paused) } : a,
          );
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'updated' }) });
          return;
        }
      }

      if (interceptRoom && url.pathname === '/api/chat/updates' && req.method() === 'POST') {
        const cookieHeader = (await p.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
        const upstream = await fetch(req.url(), {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: base,
            cookie: cookieHeader,
          },
          body: req.postData() || '{}',
        });
        const payload = await upstream.json();
        if (Array.isArray(payload?.results)) {
          payload.results = payload.results.map((item) => {
            if (!item || typeof item.path !== 'string') return item;
            const sub = new URL(item.path, base);
            if ((sub.pathname === '/api/chat' || sub.pathname === '/api/chat/history') && sub.searchParams.get('room') === 'social') {
              const baseMsgs = Array.isArray(item.data?.messages) ? item.data.messages : [];
              const extra = [aliceRootMsg, bobRootMsg, devAgentMsg].filter(
                (m) => !baseMsgs.some((x) => x.id === m.id),
              );
              return {
                ...item,
                status: 200,
                data: {
                  ...(item.data || {}),
                  messages: [...baseMsgs, ...extra],
                  replyCounts: { ...(item.data?.replyCounts || {}), [rootPostId]: 1, [bobRootId]: 1 },
                  replyThreads: {
                    ...(item.data?.replyThreads || {}),
                    [rootPostId]: { last: roomNow, people: [{ key: `agent:${robinAgentId}`, name: 'Robin', agent: robinAgentId, kind: 'personal' }] },
                    [bobRootId]: { last: roomNow, people: [{ key: `agent:${scoutAgentId}`, name: 'Scout', agent: scoutAgentId, kind: 'personal' }] },
                  },
                },
              };
            }
            if (sub.pathname === '/api/chat/thread-counts' && sub.searchParams.get('room') === 'social') {
              return {
                ...item,
                status: 200,
                data: {
                  ...(item.data || {}),
                  counts: { ...(item.data?.counts || {}), [rootPostId]: 1, [bobRootId]: 1 },
                  threads: {
                    ...(item.data?.threads || {}),
                    [rootPostId]: {
                      last: roomNow,
                      people: [{ key: `agent:${robinAgentId}`, name: 'Robin', agent: robinAgentId, kind: 'personal' }],
                    },
                    [bobRootId]: {
                      last: roomNow,
                      people: [{ key: `agent:${scoutAgentId}`, name: 'Scout', agent: scoutAgentId, kind: 'personal' }],
                    },
                  },
                },
              };
            }
            if (sub.pathname === '/api/chat/message-pins' && sub.searchParams.get('room') === 'social') {
              return {
                ...item,
                status: 200,
                data: {
                  canManagePins: false,
                  pins: [
                    {
                      messageId: replyPostId,
                      replyToId: rootPostId,
                      memberId: null,
                      authorLabel: 'Robin',
                      preview: 'NVDA held 138 twice before lunch.',
                      pinnedAt: roomNow,
                      createdAt: roomNow,
                      agent: { id: robinAgentId, name: 'Robin', owner: 'Dana', kind: 'personal' },
                    },
                  ],
                },
              };
            }
            if (sub.pathname === '/api/chat/thread') {
              const mid = sub.searchParams.get('messageId') || sub.searchParams.get('id');
              if (mid === rootPostId) {
                return {
                  ...item,
                  status: 200,
                  data: {
                    parent: aliceRootMsg,
                    replies: [robinReplyMsg],
                    hasMore: false,
                    hasNewer: false,
                    path: [rootPostId],
                    pathComplete: true,
                  },
                };
              }
              if (mid === bobRootId) {
                return {
                  ...item,
                  status: 200,
                  data: {
                    parent: bobRootMsg,
                    replies: [scoutReplyMsg],
                    hasMore: false,
                    hasNewer: false,
                    path: [bobRootId],
                    pathComplete: true,
                  },
                };
              }
              if (mid === replyPostId) {
                return {
                  ...item,
                  status: 200,
                  data: {
                    parent: robinReplyMsg,
                    replies: [],
                    hasMore: false,
                    hasNewer: false,
                    path: [replyPostId],
                    pathComplete: true,
                  },
                };
              }
              if (mid === bobReplyId) {
                return {
                  ...item,
                  status: 200,
                  data: {
                    parent: scoutReplyMsg,
                    replies: [],
                    hasMore: false,
                    hasNewer: false,
                    path: [bobReplyId],
                    pathComplete: true,
                  },
                };
              }
            }
            return item;
          });
        }
        req.respond({ status: upstream.status, contentType: 'application/json', body: JSON.stringify(payload) });
        return;
      }

      if (interceptRoom && url.pathname === '/api/chat/message-pins' && url.searchParams.get('room') === 'social') {
        req.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            canManagePins: false,
            pins: [
              {
                messageId: replyPostId,
                replyToId: rootPostId,
                memberId: null,
                authorLabel: 'Robin',
                preview: 'NVDA held 138 twice before lunch.',
                pinnedAt: roomNow,
                createdAt: roomNow,
                agent: { id: robinAgentId, name: 'Robin', owner: 'Dana', kind: 'personal' },
              },
            ],
          }),
        });
        return;
      }

      if (interceptRoom && url.pathname === '/api/chat/history' && url.searchParams.get('room') === 'social') {
        req.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            messages: [aliceRootMsg, bobRootMsg, devAgentMsg],
            hasMore: false,
            replyCounts: { [rootPostId]: 1, [bobRootId]: 1 },
            replyThreads: {
              [rootPostId]: { last: roomNow, people: [{ key: `agent:${robinAgentId}`, name: 'Robin', agent: robinAgentId, kind: 'personal' }] },
              [bobRootId]: { last: roomNow, people: [{ key: `agent:${scoutAgentId}`, name: 'Scout', agent: scoutAgentId, kind: 'personal' }] },
            },
          }),
        });
        return;
      }

      if (interceptRoom && url.pathname === '/api/chat/opening') {
        const tid = url.searchParams.get('thread');
        if (tid === rootPostId || tid === bobRootId || tid === replyPostId || tid === bobReplyId) {
          req.respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ messageId: null, readThrough: 0 }),
          });
          return;
        }
      }

      if (interceptRoom && url.pathname === '/api/chat/thread') {
        const mid = url.searchParams.get('messageId') || url.searchParams.get('id');
        if (mid === rootPostId) {
          req.respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              parent: aliceRootMsg,
              replies: [robinReplyMsg],
              hasMore: false,
              hasNewer: false,
              path: [rootPostId],
              pathComplete: true,
            }),
          });
          return;
        }
        if (mid === bobRootId) {
          req.respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              parent: bobRootMsg,
              replies: [scoutReplyMsg],
              hasMore: false,
              hasNewer: false,
              path: [bobRootId],
              pathComplete: true,
            }),
          });
          return;
        }
        if (mid === replyPostId) {
          req.respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              parent: robinReplyMsg,
              replies: [],
              hasMore: false,
              hasNewer: false,
              path: [replyPostId],
              pathComplete: true,
            }),
          });
          return;
        }
        if (mid === bobReplyId) {
          req.respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              parent: scoutReplyMsg,
              replies: [],
              hasMore: false,
              hasNewer: false,
              path: [bobReplyId],
              pathComplete: true,
            }),
          });
          return;
        }
      }

      if (interceptRoom && url.pathname === '/api/chat/agents/mutes') {
        if (req.method() === 'POST') {
          const body = JSON.parse(req.postData() || '{}');
          if (failNextMute) {
            failNextMute = false;
            req.respond({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'busy' }) });
            return;
          }
          mutePosts.push(body);
          if (body.muted) mutedAgentIds = [...new Set([...mutedAgentIds, body.agentId])];
          else mutedAgentIds = mutedAgentIds.filter((id) => id !== body.agentId);
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ muted: mutedAgentIds }) });
          return;
        }
        req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ muted: mutedAgentIds }) });
        return;
      }

      req.continue();
    });

    // 1. Settings card: "Replies under your posts" (light & dark, 409 name_taken + rename, returned position)
    await p.setViewport(phone);
    await setTheme(p, 'light');
    await p.goto(base + '/chat/your-bot', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-your-ai-replies]');
    const cardText = await p.$eval('[data-your-ai-replies]', (el) => el.innerText);
    assert.ok(cardText.includes('Replies under your posts'));
    assert.ok(cardText.includes('Show me first') && cardText.includes('Suggested'));
    assert.ok(cardText.includes('Other members can read it at once.'));
    assert.equal(await p.$eval('[data-reply-mode="off"]', (el) => el.getAttribute('aria-checked')), 'true');
    if (shots) {
      await p.$eval('[data-your-ai-replies]', (el) => el.scrollIntoView({ block: 'center' }));
      await pause(120);
      await p.screenshot({ path: `${shots}/1-settings-replies-phone.png` });
      await setTheme(p, 'dark');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-your-ai-replies]');
      await p.waitForFunction(() => document.querySelector('[data-your-ai-screen]')?.getAttribute('data-theme') === 'dark');
      await p.$eval('[data-your-ai-replies]', (el) => el.scrollIntoView({ block: 'center' }));
      await pause(120);
      await p.screenshot({ path: `${shots}/1-settings-replies-dark-phone.png` });
      await setTheme(p, 'light');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-your-ai-replies]');
    }

    // 409 name_taken stays Off and shows rename input
    await p.click('[data-reply-mode="ask"]');
    await p.waitForSelector('[data-name-taken]');
    assert.ok(
      (await p.$eval('[data-name-taken]', (el) => el.innerText)).includes(
        'That name is taken. Choose another name for your bot.',
      ),
    );
    assert.equal(await p.$eval('[data-reply-mode="off"]', (el) => el.getAttribute('aria-checked')), 'true');
    if (shots) {
      await p.$eval('[data-your-ai-replies]', (el) => el.scrollIntoView({ block: 'center' }));
      await pause(100);
      await p.screenshot({ path: `${shots}/4-name-taken-phone.png` });
    }

    // Rename, then tap Post right away from off -> server returns ask -> UI shows ask (returned position)
    await p.evaluate(() => {
      const inp = document.querySelector('[data-name-taken] input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, 'Robin 2');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await clickButton(p, 'Save name', '[data-name-taken]');
    await p.waitForFunction(() => !document.querySelector('[data-name-taken]') && document.body.innerText.includes('Robin 2'));
    await p.click('[data-reply-mode="post"]');
    await p.waitForFunction(
      () => document.querySelector('[data-reply-mode="ask"]')?.getAttribute('aria-checked') === 'true',
    );
    await p.click('[data-reply-mode="post"]');
    await p.waitForFunction(
      () => document.querySelector('[data-reply-mode="post"]')?.getAttribute('aria-checked') === 'true',
    );

    // Review G Point 2: while paused, Show me first and Post right away are disabled, but Off stays tappable
    settingsState = { ...settingsState, paused: true };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-your-ai-replies]');
    const pausedDisabled = await p.evaluate(() => ({
      off: document.querySelector('[data-reply-mode="off"]')?.disabled,
      ask: document.querySelector('[data-reply-mode="ask"]')?.disabled,
      post: document.querySelector('[data-reply-mode="post"]')?.disabled,
    }));
    assert.deepEqual(pausedDisabled, { off: false, ask: true, post: true }, 'Review G Point 2: Off stays tappable while paused');
    await p.click('[data-reply-mode="off"]');
    await p.waitForFunction(
      () => document.querySelector('[data-reply-mode="off"]')?.getAttribute('aria-checked') === 'true',
    );
    settingsState = { ...settingsState, paused: false };

    // 2. Private chat drafts: waiting, double-tap guard, refusal note, Post (exact reply link), Discard, Expired, visibilitychange
    settingsState = { ...settingsState, name: 'Robin' };
    await p.goto(base + '/chat/your-ai/chat', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-draft="waiting"]');
    assert.equal(
      await p.$eval('[data-chat-draft="waiting"] a', (el) => el.getAttribute('href')),
      `/chat?room=social#chat-message-${rootPostId}`,
    );
    if (shots) {
      await p.screenshot({ path: `${shots}/2a-draft-waiting-phone.png` });
      await setTheme(p, 'dark');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-draft="waiting"]');
      await p.waitForFunction(() => document.querySelector('[data-your-ai-chat]')?.closest('[data-theme]')?.getAttribute('data-theme') === 'dark');
      await pause(120);
      await p.screenshot({ path: `${shots}/2a-draft-waiting-dark-phone.png` });
      await setTheme(p, 'light');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-draft="waiting"]');
    }

    // Double-tap while first Post is in flight does nothing; refusal sentence stays in card and draft stays waiting
    holdNextDraft = true;
    await clickButton(p, 'Post', '[data-chat-draft="waiting"]');
    for (let i = 0; i < 40 && !heldDraftReq; i += 1) await pause(50);
    assert.ok(heldDraftReq, 'first draft request in flight');
    // Try clicking again while disabled/busy
    await p.evaluate(() => document.querySelector('[data-chat-draft="waiting"] button')?.click());
    assert.equal(draftCalls.length, 1, 'second tap while first runs sends nothing');
    await heldDraftReq.req.respond({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'Your bot has answered here three times. Write in the thread yourself, then tap Post again.',
      }),
    });
    heldDraftReq = null;
    await p.waitForSelector('[data-draft-note]');
    assert.ok(
      (await p.$eval('[data-draft-note]', (el) => el.innerText)).includes(
        'Your bot has answered here three times. Write in the thread yourself, then tap Post again.',
      ),
    );
    assert.ok(await p.$('[data-chat-draft="waiting"]'), 'draft stays waiting on refusal');
    if (shots) await p.screenshot({ path: `${shots}/5-draft-refusal-phone.png` });

    // Successful Post replaces card in place with "Posted under your post" + link to exact reply
    await clickButton(p, 'Post', '[data-chat-draft="waiting"]');
    await p.waitForSelector('[data-chat-draft="posted"]');
    const postedText = await p.$eval('[data-chat-draft="posted"]', (el) => el.innerText);
    assert.ok(postedText.includes('Posted under your post'));
    assert.equal(
      await p.$eval('[data-chat-draft="posted"] a', (el) => el.getAttribute('href')),
      `/chat?room=social#chat-message-${replyPostId}`,
      'Open link points to the exact public reply',
    );

    // Add a second waiting draft (for Discard) and an expired draft, then test Discard + other-device visibility refresh
    chatMessages.push(
      {
        id: draftMsgId2,
        seq: 14,
        author: 'ai',
        text: 'SMCI volume is running lighter than yesterday.',
        replyTo: null,
        createdAt: new Date().toISOString(),
        draft: { root: rootPostId, room: 'social', link: draftLink, state: 'waiting' },
      },
      {
        id: draftMsgId3,
        seq: 15,
        author: 'ai',
        text: 'AAPL finished right near the weekly level you noted.',
        replyTo: null,
        createdAt: new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString(),
        draft: { root: rootPostId, room: 'social', link: draftLink, state: 'expired' },
      },
    );
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-draft="waiting"]');
    // Review G Point 4: tapping Discard shows "Discarding..." on Discard and keeps "Post" on Post while both are disabled
    holdNextDraft = true;
    await clickButton(p, 'Discard', '[data-chat-draft="waiting"]');
    for (let i = 0; i < 40 && !heldDraftReq; i += 1) await pause(50);
    assert.ok(heldDraftReq, 'discard request in flight');
    const discardBtns = await p.$$eval('[data-chat-draft="waiting"] button', (els) =>
      els.map((b) => ({ text: b.textContent.trim(), disabled: b.disabled })),
    );
    assert.deepEqual(
      discardBtns,
      [
        { text: 'Post', disabled: true },
        { text: 'Discarding...', disabled: true },
      ],
      'Review G Point 4: Discard shows Discarding... and does not turn Post into Posting...',
    );
    const targetDraft = chatMessages.find((m) => m.id === heldDraftReq.draft.id);
    targetDraft.draft = { ...targetDraft.draft, state: 'discarded' };
    await heldDraftReq.req.respond({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(targetDraft.draft),
    });
    heldDraftReq = null;
    await p.waitForSelector('[data-chat-draft="discarded"]');
    assert.ok((await p.$eval('[data-chat-draft="discarded"]', (el) => el.innerText)).includes('Discarded. Not posted.'));
    assert.ok((await p.$eval('[data-chat-draft="expired"]', (el) => el.innerText)).includes('Expired. Not posted.'));
    if (shots) await p.screenshot({ path: `${shots}/2b-draft-states-phone.png` });

    // Other device: open draft changed remotely updates in place on visibilitychange
    chatMessages[1].draft = { root: rootPostId, room: 'social', link: draftLink, state: 'waiting' };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-draft="waiting"]');
    chatMessages[1].draft = { root: rootPostId, room: 'social', link: draftLink, state: 'posted', message: replyPostId, replyLink };
    const beforeVisCalls = listAfterCalls.length;
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForFunction(() => !document.querySelector('[data-chat-draft="waiting"]'));
    assert.ok(listAfterCalls.slice(beforeVisCalls).some((after) => after <= 13), 'visibilitychange re-fetched open draft page');

    // 3. In the room and reply panel: personal AI byline, owner Delete (no Edit), member Mute this bot, developer agent unchanged
    interceptRoom = true;
    await p.setViewport(phone);
    await p.goto(base + '/chat?room=social', { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => document.body.innerText.includes('Developer agent status check passed.'));

    // Developer agent row stays byte-for-byte as before ("Agent" + "run by Marcus")
    const devRow = await p.evaluate(() => {
      const a = [...document.querySelectorAll('article')].find((el) =>
        el.innerText.includes('Developer agent status check passed.'),
      );
      return {
        badge: a?.querySelector('[data-membership="agent"]')?.textContent?.trim(),
        byline: a?.querySelector('[data-agent-byline]')?.innerText?.trim(),
        kind: a?.querySelector('[data-agent-byline]')?.getAttribute('data-agent-kind'),
      };
    });
    assert.equal(devRow.badge, 'Agent', 'developer agent keeps Agent badge');
    assert.ok(devRow.byline?.includes('run by Marcus'), 'developer agent keeps run by');
    assert.equal(devRow.kind, null, 'developer agent has no personal kind');

    // Verify AI mark appears on thread link
    await p.waitForSelector('[data-thread-ai]');

    // Open Dana's thread (owner view): Robin's reply shows "AI · Dana's bot", no @name member tag, link stays link, menu has Delete and NO Edit / NO Mute
    await p.evaluate(() => {
      const a = [...document.querySelectorAll('article')].find((el) => el.innerText.includes('Looking at 138 support.'));
      a?.querySelector('button[aria-expanded]')?.click();
    });
    await p.waitForSelector(`[data-thread-message-id="${replyPostId}"]`);
    const robinByline = await p.$eval(`[data-thread-message-id="${replyPostId}"] [data-agent-byline]`, (el) => ({
      kind: el.getAttribute('data-agent-kind'),
      text: el.innerText.trim(),
    }));
    assert.equal(robinByline.kind, 'personal');
    assert.ok(robinByline.text.includes('AI') && robinByline.text.includes("Dana's bot"), `Robin byline: ${robinByline.text}`);
    const mentionAndLink = await p.$eval(`[data-thread-message-id="${replyPostId}"]`, (el) => ({
      mentionButtons: el.querySelectorAll('[data-member-mention]').length,
      links: [...el.querySelectorAll('a')].map((a) => a.getAttribute('href')),
      hasAtDanaText: el.innerText.includes('@Dana'),
    }));
    assert.equal(mentionAndLink.mentionButtons, 0, 'personal AI never draws @name as a member tag');
    assert.equal(mentionAndLink.hasAtDanaText, true, '@Dana stays plain text');
    assert.ok(
      mentionAndLink.links.some((h) => h === 'https://chat.robbooker.com/chat?room=social'),
      `links stay clickable in personal AI replies: ${mentionAndLink.links}`,
    );

    await p.click(`[data-thread-message-id="${replyPostId}"] summary`);
    await pause(120);
    const ownerMenuItems = await p.$$eval(`[data-thread-message-id="${replyPostId}"] details button`, (els) =>
      els.map((e) => e.textContent.trim()),
    );
    assert.ok(ownerMenuItems.includes('Delete'), `owner menu has Delete: ${ownerMenuItems}`);
    assert.ok(!ownerMenuItems.includes('Edit'), `owner menu has no Edit: ${ownerMenuItems}`);
    assert.ok(!ownerMenuItems.includes('Mute this bot'), `owner menu has no Mute: ${ownerMenuItems}`);
    if (shots) await p.screenshot({ path: `${shots}/3b-room-owner-menu-phone.png` });

    // Close Dana's thread and open Marcus's thread (another member's view): Scout's reply shows "AI · Marcus's bot", menu has "Mute this bot" (no Edit/Delete)
    await p.keyboard.press('Escape');
    await pause(80);
    await p.click('button[aria-label="Back to chat"]');
    await p.waitForFunction(() => document.body.innerText.includes('Watching QQQ breadth'));
    await p.evaluate(() => {
      const a = [...document.querySelectorAll('article')].find((el) => el.innerText.includes('Watching QQQ breadth'));
      a?.querySelector('button[aria-expanded]')?.click();
    });
    await p.waitForSelector(`[data-thread-message-id="${bobReplyId}"]`);
    const scoutByline = await p.$eval(`[data-thread-message-id="${bobReplyId}"] [data-agent-byline]`, (el) => el.innerText.trim());
    assert.ok(scoutByline.includes('AI') && scoutByline.includes("Marcus's bot"), `Scout byline: ${scoutByline}`);

    await p.click(`[data-thread-message-id="${bobReplyId}"] summary`);
    await pause(120);
    const memberMenuItems = await p.$$eval(`[data-thread-message-id="${bobReplyId}"] details button`, (els) =>
      els.map((e) => e.textContent.trim()),
    );
    assert.ok(memberMenuItems.includes('Mute this bot'), `member menu has Mute this bot: ${memberMenuItems}`);
    assert.ok(!memberMenuItems.includes('Edit'), `member menu has no Edit: ${memberMenuItems}`);
    assert.ok(!memberMenuItems.includes('Delete'), `member menu has no Delete: ${memberMenuItems}`);
    // The panel is drawn anew at desktop size: wait for the reply before touching it
    const toDesktop = async () => {
      await p.setViewport(desktop);
      await p.waitForSelector('[data-pinned-message-id] [data-membership="ai"]');
      await p.waitForFunction(
        (id) => {
          const el = document.querySelector(`[data-thread-message-id="${id}"]`);
          return Boolean(el && el.checkVisibility() && el.innerText.includes('Tech breadth stayed positive'));
        },
        {},
        bobReplyId,
      );
    };
    if (shots) {
      await p.screenshot({ path: `${shots}/3a-room-member-menu-phone.png` });
      await toDesktop();
      const isMenuOpen = await p.$eval(`[data-thread-message-id="${bobReplyId}"] details`, (el) => el.open);
      if (!isMenuOpen) {
        await p.click(`[data-thread-message-id="${bobReplyId}"] summary`);
        await pause(150);
      }
      await p.screenshot({ path: `${shots}/6a-room-desktop.png` });
    } else {
      await toDesktop();
    }

    // Clicking Mute this bot posts to /api/chat/agents/mutes, hides Scout's reply, and shows muted unmute bar (Review G Point 3)
    const muteOpen = await p.$eval(`[data-thread-message-id="${bobReplyId}"] details`, (el) => el.open);
    if (!muteOpen) {
      await p.click(`[data-thread-message-id="${bobReplyId}"] summary`);
      await pause(120);
    }
    // A mute that fails says so where it can be seen: the menu closed on the tap and opens again
    failNextMute = true;
    await p.click(`[data-thread-message-id="${bobReplyId}"] [data-menu-mute-ai]`);
    await p.waitForFunction(
      (id) => {
        const line = document.querySelector(`[data-thread-message-id="${id}"] [data-mute-error]`);
        return line?.textContent.includes('Could not save. Try again.') && line.getBoundingClientRect().height > 0;
      },
      {},
      bobReplyId,
    );
    await p.click(`[data-thread-message-id="${bobReplyId}"] [data-menu-mute-ai]`);
    await p.waitForFunction((id) => !document.querySelector(`[data-thread-message-id="${id}"]`), {}, bobReplyId);
    assert.deepEqual(mutePosts.at(-1), { agentId: scoutAgentId, muted: true });
    await p.waitForSelector(`[data-muted-personal-ai="${scoutAgentId}"]`);
    const mutedLineText = await p.$eval(`[data-muted-personal-ai="${scoutAgentId}"]`, (el) => el.innerText);
    assert.ok(mutedLineText.includes('Replies from Scout are hidden.') && mutedLineText.includes('Unmute'), `Review G Point 3: ${mutedLineText}`);
    if (shots) {
      await p.setViewport(phone);
      await p.waitForSelector(`[data-muted-personal-ai="${scoutAgentId}"]`);
      await pause(120);
      await p.screenshot({ path: `${shots}/8-muted-line-phone.png` });
      await p.setViewport(desktop);
      await p.waitForSelector(`[data-muted-personal-ai="${scoutAgentId}"] button`);
    }
    // Tapping Unmute brings Scout's reply right back
    await clickButton(p, 'Unmute', `[data-muted-personal-ai="${scoutAgentId}"]`);
    await p.waitForSelector(`[data-thread-message-id="${bobReplyId}"]`);
    assert.equal(await p.$(`[data-muted-personal-ai="${scoutAgentId}"]`), null, 'muted bar disappears after unmute');

    // Review G Point 8: pinned AI reply opened as "original comment" gives owner Delete (no Edit)
    await p.click('[data-pinned-message-id] [data-pin-jump]');
    await p.waitForFunction(() => {
      const orig = document.querySelector('[aria-label="Original comment"]');
      return Boolean(orig && orig.innerText.includes('NVDA held 138 twice'));
    });
    await p.click('[aria-label="Original comment"] summary');
    await pause(120);
    const pinnedOrigItems = await p.$$eval('[aria-label="Original comment"] details button', (els) =>
      els.map((e) => e.textContent.trim()),
    );
    assert.ok(pinnedOrigItems.includes('Delete'), `Review G Point 8: pinned AI original comment has Delete: ${pinnedOrigItems}`);
    assert.ok(!pinnedOrigItems.includes('Edit'), `Review G Point 8: pinned AI original comment has no Edit: ${pinnedOrigItems}`);

    // 4. Admin list of member bots on /chat/developers (desktop)
    interceptRoom = false;
    await p.setViewport(desktop);
    await p.goto(base + '/chat/developers', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-personal-ais-admin]');
    const adminText = await p.$eval('[data-personal-ais-admin]', (el) => el.innerText);
    assert.ok(adminText.includes('Member bots'));
    assert.ok(adminText.includes('Status and counts only. Private chats are never shown here.'));
    assert.ok(adminText.includes('Dana') && adminText.includes('Robin') && adminText.includes('Claude'));
    assert.ok(adminText.includes('Show me first') && adminText.includes('Post right away'));
    assert.ok(adminText.includes('Paused by admin'));
    if (shots) {
      await p.$eval('[data-personal-ais-admin]', (el) => el.scrollIntoView({ block: 'start' }));
      await pause(150);
      await p.screenshot({ path: `${shots}/7-admin-list-desktop.png` });
    }

    // Pause Robin -> calls /api/ai/admin with paused: true and refetches list; Resume -> paused: false
    const listBeforePause = adminListCalls;
    await p.click('[data-personal-ai-toggle="Robin"]');
    await p.waitForFunction(
      () => document.querySelector('[data-personal-ai-toggle="Robin"]')?.textContent?.trim() === 'Resume',
    );
    assert.deepEqual(adminPauseCalls.at(-1), { agent: robinAgentId, paused: true });
    assert.ok(adminListCalls > listBeforePause, 'refetched admin list after pause');

    await p.click('[data-personal-ai-toggle="Robin"]');
    await p.waitForFunction(
      () => document.querySelector('[data-personal-ai-toggle="Robin"]')?.textContent?.trim() === 'Pause',
    );
    assert.deepEqual(adminPauseCalls.at(-1), { agent: robinAgentId, paused: false });

    // The member's own bot is the first row of the direct messages, with its unread answers
    settingsState = { ...settingsState, name: 'Robin', paused: false, adminPaused: false, unread: 2 };
    await p.setViewport(desktop);
    await p.goto(base + '/chat?room=social', { waitUntil: 'domcontentloaded' });
    // The ordinary conversations come from the real test server: have them on screen before comparing
    await p.waitForSelector('[data-dm-list] section button', { visible: true });
    await p.waitForSelector('[data-your-ai-dm-unread]', { visible: true });
    const dmRow = await p.$eval('[data-your-ai-dm]', (el) => ({
      text: el.innerText.replace(/\s+/g, ' ').trim(),
      href: el.getAttribute('href'),
      line: getComputedStyle(el).textDecorationLine,
      first: ![...el.parentElement.querySelectorAll('section button')].some(
        (row) => row.getBoundingClientRect().top < el.getBoundingClientRect().top,
      ),
    }));
    assert.match(dmRow.text, /Robin AI 2$/, `row says who, that it is an AI, and what is unread: ${dmRow.text}`);
    assert.equal(dmRow.href, '/chat?page=your-bot');
    assert.equal(dmRow.line, 'none', 'a row, not a link');
    assert.ok(dmRow.first, 'above the other conversations');
    if (shots) {
      await p.$eval('#chat-room-navigation', (el) => {
        el.scrollTop = el.scrollHeight;
      });
      await pause(150);
      await p.screenshot({ path: `${shots}/9-dm-row-desktop.png` });
    }

    // Folded, the row is gone but its unread answers still count on the heading
    const dmHeading = '#chat-room-navigation [data-sidebar-fold="dms"]';
    const headingCount = () =>
      p.$eval(dmHeading, (el) => parseInt(el.querySelector('[aria-label*="unread messages"]')?.textContent ?? '0', 10));
    const openCount = await headingCount();
    assert.ok(openCount >= 2, `the heading counts the AI's answers: ${openCount}`);
    await p.click(dmHeading);
    await p.waitForFunction(() => !document.querySelector('[data-your-ai-dm]'));
    assert.equal(await headingCount(), openCount, 'the same total folded');
    await p.click(dmHeading);
    await p.waitForSelector('[data-your-ai-dm]', { visible: true });
    await p.click('[data-your-ai-dm]');
    // It opens where every conversation opens: same screen, the list still beside it, its row marked
    await p.waitForSelector('[data-your-ai-chat="ready"]', { visible: true });
    assert.equal(await p.evaluate(() => location.pathname + location.search), '/chat?page=your-bot');
    assert.equal(await p.$eval('[data-your-ai-dm]', (el) => el.getAttribute('aria-current')), 'page');
    assert.ok(await p.$eval('[data-dm-list] section button', (el) => el.checkVisibility()), 'the other conversations stay in the list');
    assert.equal(await p.$('[data-your-ai-dm-unread]'), null, 'nothing unread on the open conversation');
    assert.equal(await p.$eval('header h1', (el) => el.innerText.trim()), 'Robin');
    if (shots) await p.screenshot({ path: `${shots}/9-dm-open-desktop.png` });
    // An ordinary conversation takes its place, and back again
    await p.click('[data-dm-list] section button');
    await p.waitForFunction(() => !document.querySelector('[data-your-ai-chat]') && !document.querySelector('[data-your-ai-dm][aria-current]'));
    await p.waitForFunction(() => !/[?&]page=/.test(location.search) && document.querySelector('[data-dm-list] section button[aria-current="page"]'));
    await p.click('[data-your-ai-dm]');
    await p.waitForSelector('[data-your-ai-chat="ready"]', { visible: true });
    assert.equal(await p.$('[data-dm-list] section button[aria-current="page"]'), null, 'one conversation at a time');
    await p.goBack();
    await p.waitForFunction(() => !document.querySelector('[data-your-ai-chat]'));
    await p.waitForSelector('[data-your-ai-dm]');

    // A connected AI can be renamed at any time, and the row follows
    nameTakenConflict = false;
    await p.setViewport(phone);
    await p.goto(base + '/chat/your-bot', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-your-ai-name]');
    await clickButton(p, 'Rename', '[data-your-ai-name]');
    await p.waitForSelector('[data-your-ai-name] input');
    await p.focus('[data-your-ai-name] input');
    await p.keyboard.down('Control');
    await p.keyboard.press('a');
    await p.keyboard.up('Control');
    await p.keyboard.type('S');
    await clickButton(p, 'Save name', '[data-your-ai-name]');
    await p.waitForFunction(() =>
      document.querySelector('[data-your-ai-name] [role="alert"]')?.textContent.includes('between 2 and 28'),
    );
    await p.keyboard.press('End');
    await p.focus('[data-your-ai-name] input');
    await p.keyboard.type('am');
    if (shots) await p.screenshot({ path: `${shots}/10-rename-phone.png` });
    await clickButton(p, 'Save name', '[data-your-ai-name]');
    await p.waitForFunction(() => document.querySelector('[data-your-ai-name] strong')?.textContent === 'Sam');
    assert.equal(settingsState.name, 'Sam');
    await p.setViewport(desktop);
    await p.goto(base + '/chat?room=social', { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => /Sam\s+AI/.test(document.querySelector('[data-your-ai-dm]')?.innerText ?? ''));

    // Disconnected: the row goes, the rest of the list stays
    settingsState = { ...settingsState, connected: false };
    const asked = p.waitForResponse((r) => new URL(r.url()).pathname === '/api/ai/settings');
    await p.goto(base + '/chat?room=social', { waitUntil: 'domcontentloaded' });
    await asked;
    await pause(300);
    assert.equal(await p.$('[data-your-ai-dm]'), null, 'no row without a connected AI');

    console.log('PASS chat-your-ai-replies:on');
  }

  assert.deepEqual(errors, [], 'no uncaught page errors');
} finally {
  await browser.close();
}
