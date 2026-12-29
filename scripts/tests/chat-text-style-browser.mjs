// Run against the local chat fixture. SCREENS saves the desktop and touch toolbars.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3697';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54897';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const screens = process.env.SCREENS;
if (screens) await mkdir(screens, { recursive: true });
async function control(path, body = {}) {
  const r = await fetch(fixture + '/test/' + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await r.text();
  assert.equal(r.status, 200, result);
  return JSON.parse(result);
}
const sql = (sql, args = []) => control('sql', { sql, args });
const { people: [alice, bob] } = await control('identity');
assert.equal(alice.email, 'alice@example.test');
assert.equal(bob.email, 'bob@example.test');
const ids = [bob.member.id, alice.member.id];
const [parent] = await sql("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) values($1,$1,'Alice','Style edit','main') returning id", [alice.member.id]);
await sql("insert into longboard_chat_conversations(requester_id,recipient_id,status) values($1,$2,'accepted') on conflict do nothing", ids);
const [dm] = await sql("update longboard_chat_conversations set status='accepted' where least(requester_id,recipient_id)=least($1::uuid,$2::uuid) and greatest(requester_id,recipient_id)=greatest($1::uuid,$2::uuid) returning id", ids);
await sql("insert into longboard_chat_direct_messages(conversation_id,sender_id,client_id,body) values($1,$2,gen_random_uuid(),'**Style preview**')", [dm.id, bob.member.id]);

const room = 'textarea[aria-label="Message LB"]';
const bar = '[role="toolbar"][aria-label="Text style"]';
const panel = 'aside[aria-label="Comment replies"]';
const errors = [];
const hover = '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4';
// The computer part needs Ctrl+A to select, which a Mac does not do: there only the phones run.
for (const width of process.platform === 'darwin' ? [390, 320] : [1280, 390, 320]) {
  const mobile = width < 600;
  const browser = await puppeteer.launch({ headless: true, executablePath: '/usr/bin/chromium',
    args: ['--no-sandbox', ...(mobile ? [] : [hover])] });
  try {
    const p = await browser.newPage();
    p.on('pageerror', e => errors.push(e.message));
    // The dev server's own badge sits on top of the phone's + button; members never have it.
    await p.evaluateOnNewDocument(() => addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = 'nextjs-portal{display:none}';
      document.documentElement.append(style);
    }));
    await p.setViewport({ width, height: 900, isMobile: mobile, hasTouch: mobile });
    await signIn(p, base, alice.email, { composer: room });
    const visible = selector => p.waitForSelector(selector, { visible: true });
    // Words typed before React has the box are lost when it takes over.
    const go = async (url, box) => {
      await p.goto(url);
      await p.waitForFunction(s => {
        const el = document.querySelector(s);
        return el && Object.keys(el).some(k => k.startsWith('__reactProps$'));
      }, {}, box);
      // The box is React's before its saved draft has been looked up: give that one moment too.
      await new Promise(done => setTimeout(done, 600 * Number(process.env.CHAT_TIMING_SCALE || 1)));
    };
    const hidden = selector => p.waitForSelector(selector, { hidden: true });
    const key = async (letter, shift = false) => {
      await p.keyboard.down('Control');
      if (shift) await p.keyboard.down('Shift');
      await p.keyboard.press(letter);
      if (shift) await p.keyboard.up('Shift');
      await p.keyboard.up('Control');
    };
    const select = async (selector, word) => {
      await visible(selector);
      await p.focus(selector);
      await key('a');
      await p.keyboard.type(word);
      await key('a');
      await visible(bar);
    };
    const button = async (selector, label) => {
      const handle = await p.waitForFunction((s, text) => [...document.querySelectorAll(s)]
        .find(e => e.textContent.trim() === text && e.checkVisibility()), {}, selector, label);
      return handle.asElement();
    };
    const value = () => p.$eval(room, e => e.value);
    const layout = () => p.$eval(room, e => [e, e.form, document.querySelector('[id^="chat-message-"]')].map(el => {
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height];
    }));
    const styled = (selector, word) => p.waitForFunction((s, w) =>
      [...document.querySelectorAll(s)].some(e => e.textContent === w && e.checkVisibility()), {}, selector, word);
    for (const theme of ['juniper', 'dark']) {
      await p.evaluate(async theme => {
        const result = await fetch('/api/chat/theme', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme }) });
        if (!result.ok) throw Error('theme ' + result.status);
        localStorage.setItem('longboard-public-chat-theme-v1', theme);
        document.cookie = 'longboard-chat-theme=' + theme + '; Path=/chat; Max-Age=600; SameSite=Lax';
      }, theme);
      await go(base + '/chat?room=main', room);
      await visible(`main[data-theme="${theme}"] ${room}`);
      await visible('#chat-message-' + parent.id);
      if (mobile) {
        await p.tap('form:has(' + room + ') [aria-label="Add to message"]');
        const menu = await button('button', 'Bold, italic, strikethrough');
        await menu.tap();
        await visible(bar);
        assert(await p.$eval(bar, (el, room) => {
          const rect = el.getBoundingClientRect();
          return rect.top >= document.querySelector(room).getBoundingClientRect().bottom &&
            document.documentElement.scrollWidth <= innerWidth &&
            [...el.querySelectorAll('button')].length === 4 && [...el.querySelectorAll('button')].every(b => {
              const r = b.getBoundingClientRect();
              return r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= innerWidth;
            });
        }, room));
      } else {
        await p.focus(room);
        await key('a');
        await p.keyboard.type('Styled');
        await hidden(bar);
        const before = await layout();
        await key('a');
        await visible(bar);
        assert.deepEqual(await layout(), before);
        await p.keyboard.press('Tab');
        assert(await p.$eval(bar, el => el.contains(document.activeElement)));
        await p.keyboard.press('Enter');
        assert.equal(await value(), '**Styled**');
        await p.click(bar + ' [aria-label="Italic"]');
        assert.equal(await value(), '***Styled***');
        assert.equal(await p.$$eval(bar + ' [aria-pressed="true"]', els => els.length), 2);
      }
      if (screens) await p.screenshot({ path: `${screens}/styles-${theme}-${width}.png` });
      if (mobile) {
        const word = 'Phone' + width + theme;
        await p.tap(bar + ' [aria-label="Bold"]');
        // Phone keyboards put a space after a word they suggest: turning bold off still ends it at the word.
        await p.keyboard.type(word + ' ');
        await visible(bar + ' [aria-label="Bold"][aria-pressed="true"]');
        await p.tap(bar + ' [aria-label="Bold"]');
        await p.keyboard.type('more');
        assert.equal(await value(), '**' + word + '** more');
        await p.tap('form:has(' + room + ') button[type="submit"][title="Send"]');
        await styled('article[id^="chat-message-"] strong', word);
        await hidden(bar);
      } else if (theme === 'juniper') {
        await key('a');
        await p.keyboard.press('Backspace');
      }
    }
    if (mobile) continue;
    await p.keyboard.press('Enter');
    await styled('[id^="chat-message-"] strong em', 'Styled');
    await select(room, 'Keys');
    await key('b');
    assert.equal(await value(), '**Keys**');
    await key('z');
    assert.equal(await value(), 'Keys');
    await key('a');
    await key('i');
    assert.equal(await value(), '*Keys*');
    await key('x', true);
    assert.equal(await value(), '*~~Keys~~*');
    await key('a');
    await p.keyboard.press('Backspace');
    await key('b');
    await p.keyboard.type('@Bu');
    await visible('[role="listbox"]');
    await hidden(bar);
    await p.keyboard.press('Enter');
    assert.equal(await value(), '**@Buddy**');
    await key('a');
    await p.keyboard.press('Backspace');

    const row = '#chat-message-' + parent.id;
    await p.hover(row);
    await p.click(row + ' summary[aria-label^="Actions for message"]');
    await (await button(row + ' details[open] button', 'Edit')).click();
    await select('dialog[open] textarea', 'Edited');
    await key('b');
    await p.keyboard.press('Enter');
    await styled(row + ' strong', 'Edited');
    const reply = panel + ' textarea[data-chat-composer]';
    await go(base + '/chat?room=main&thread=' + parent.id, reply);
    await select(reply, 'Response');
    await p.keyboard.press('Escape');
    await hidden(bar);
    await visible(reply);
    await key('i');
    await p.keyboard.press('Enter');
    await styled(panel + ' [data-thread-message-id] em', 'Response');

    await go(base + '/chat?room=main', room);
    const preview = await p.waitForFunction(() => [...document.querySelectorAll('aside[aria-label="Private conversations"] button')]
      .find(e => e.textContent.includes('Bob') && e.textContent.includes('Style preview') && e.checkVisibility()));
    assert(!(await preview.evaluate(e => e.textContent)).includes('**'));
    await preview.asElement().click();
    // The conversation has to be there before it takes a message.
    await visible('article[data-message-id]');
    await select('textarea[placeholder="Write a private message…"]', 'Private');
    await key('x', true);
    await p.keyboard.press('Enter');
    await styled('article[data-message-id] s', 'Private');
  } finally {
    await browser.close();
  }
}
assert.deepEqual(errors, []);
