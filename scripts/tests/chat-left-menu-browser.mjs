import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { layoutFixture } from './chat-layout-fixture.mjs';

const shots = process.env.CHAT_SHOT_DIR || process.env.SCREENS;
if (shots) await mkdir(shots, {recursive:true});
await layoutFixture(async ({open, base, visible, errors, setLive, resetCards}) => {
  setLive('rockwell');
  for (const view of ['dual', 'quad', 'six']) {
    for (const theme of ['rowan', 'juniper', 'alder']) {
      for (const width of [1440, 1920]) {
        resetCards();
        const page = await open(width, theme);
        await page.evaluateOnNewDocument(view => localStorage.setItem('rb-chat-'+view+'-v1:test-account',
          JSON.stringify(['room:main','room:social','room:club','room:gainers'])), view);
        await page.goto(base + '/chat/' + view);
        const narrow = theme !== 'rowan' || view !== 'dual';
        const trigger = '[popovertarget="multi-room-list"]';
        const list = '#multi-room-list';
        const first = '[data-menu-pane="1"]', second = '[data-menu-pane="2"]';
        const draft = first + ' textarea[aria-label^="Message "]';
        const show = async () => {
          if (narrow) {
            await page.focus(trigger);
            await page.keyboard.press('Enter');
          }
          await visible(page, list);
        };
        await visible(page, '[data-multi-nav="'+(narrow?'narrow':'full')+'"]');
        await visible(page, draft);
        await page.type(draft, 'keep this draft');
        await page.click(second + ' textarea[aria-label^="Message "]');
        await visible(page, '[data-multi-nav][aria-label*="Open in pane 2"]');
        await show();
        await visible(page, '[data-menu-room="lb-review"][data-unread="3"]');
        await visible(page, '[data-menu-room="rockwell"] strong');
        if (narrow) {
          await page.keyboard.press('Escape');
          await page.waitForSelector(list, {hidden:true});
          await show();
          await page.mouse.click(width - 300, 500);
          await page.waitForSelector(list, {hidden:true});
          await page.click(second + ' textarea[aria-label^="Message "]');
          await show();
        }
        await page.focus('[data-menu-room="rockwell"]');
        await page.keyboard.press('Enter');
        if (narrow) await page.waitForSelector(list,{hidden:true});
        await visible(page, second+' main[data-room="rockwell"]');
        assert.equal(await page.$eval(draft, e=>e.value),'keep this draft');
        const cards = () => page.$$eval('[data-stack-card]', els=>els.map(e=>e.dataset.stackCard));
        const before = await cards();
        await show();
        await page.click('[data-menu-room="main"][data-shown]');
        await page.waitForFunction(q=>document.activeElement.closest(q),{},first);
        assert.deepEqual(await cards(),before);
        assert.equal(await page.$eval(draft, e=>e.value),'keep this draft');
        assert.ok(await page.$$eval('[data-menu-pane]',els=>els.every(e=>e.getBoundingClientRect().width>=320)));
        if (shots) await page.screenshot({path:join(shots,theme+'-'+view+'-'+width+'.png')});
        await page.setViewport({width:1099,height:900});
        await page.waitForSelector('[data-multi-nav]',{hidden:true});
        assert.equal(await page.$('[data-multi-nav]'),null);
        await page.close();
      }
    }
    const clean = await open(1440,'clean');
    await clean.goto(base+'/chat/'+view);
    await visible(clean,'[data-stack-card]');
    assert.equal(await clean.$('[data-multi-nav]'),null);
    await clean.close();
  }
  assert.deepEqual(errors,[]);
});
