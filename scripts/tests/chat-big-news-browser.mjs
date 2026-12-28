import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer";
import { signIn } from "./browser-login.mjs";

const base = "http://localhost:3908",
  shots = process.env.CHAT_SHOT_DIR;
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const card = '[role="region"][aria-label="Big news"]',
  composer = 'textarea[aria-label="Message LB"]';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  const login = async (name) => {
    const context = await browser.createBrowserContext();
    const p = await context.newPage();
    await p.setViewport({ width: 1280, height: 850 });
    await signIn(p, base, name + "@example.test", { composer });
    return p;
  };
  const admin = await login("alice");
  const page = await login("bob");
  const show = async (audience) => {
    const result = await admin.evaluate(async (audience) => {
      const fields = {
        title: "A new guide",
        line: "Find answers to common questions.",
        button: "Read the guide",
        href: "/chat?page=faq",
        media: null,
        audience,
        last_day: "2099-01-01",
      };
      const response = await fetch("/api/admin/big-news", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "show", id: null, fields }),
      });
      return response.json();
    }, audience);
    assert.ok(result.id, JSON.stringify(result));
    return result.id;
  };
  // Each document keeps the answers it was given itself, so one can never be read for another page.
  await page.evaluateOnNewDocument(() => {
    window.newsAnswers = [];
    const real = window.fetch;
    window.fetch = async (...args) => {
      const answer = await real(...args);
      if (args[0] === "/api/chat/big-news" && !args[1]?.method)
        window.newsAnswers.push(await answer.clone().json());
      return answer;
    };
  });
  const news = async (at = 0) => {
    await page.waitForFunction((n) => window.newsAnswers?.length > n, { timeout: 60000 }, at);
    return page.evaluate((n) => window.newsAnswers[n], at);
  };
  const posted = () =>
    page.waitForResponse((r) => r.url() === base + "/api/chat/big-news" && r.request().method() === "POST", {
      timeout: 60000,
    });
  const room = base + "/chat?room=main";
  await show("admins");
  await page.goto(room);
  assert.deepEqual(await news(), { item: null });
  for (const width of [390, 1280])
    for (const theme of ["light", "dark"]) {
      const id = await show("everyone");
      await page.setViewport({ width, height: 844 });
      await page.evaluate((t) => {
        localStorage.setItem("longboard-public-chat-theme-v1", t);
        document.cookie = "longboard-chat-theme=" + t + "; Path=/chat";
      }, theme);
      await page.goto(room, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('main[data-theme="' + theme + '"] ' + composer, {
        visible: true,
        timeout: 60000,
      });
      assert.equal(await page.$(card), null);
      await page.type(composer, "writing");
      assert.equal((await news()).item.id, id);
      await pause(550);
      assert.equal(await page.$(card), null);
      const message = await page.waitForSelector('article[id^="chat-message-"]', { visible: true });
      const before = (await message.boundingBox()).y;
      await page.keyboard.press("Tab");
      await page.waitForSelector(card, { visible: true });
      await pause(350);
      assert.ok(Math.abs((await message.boundingBox()).y - before) < 1);
      const rect = await (await page.$(card)).boundingBox();
      assert.ok(rect.width <= 640 && rect.x >= 0 && rect.x + rect.width <= width + 1);
      if (shots) {
        await mkdir(shots, { recursive: true });
        await page.screenshot({ path: join(shots, "big-news-" + width + "-" + theme + ".png") });
      }
      const post = posted();
      if (theme === "light") {
        await page.evaluate(() => {
          window.originalDocument = document;
        });
        await page.click(card + " button:first-of-type");
        await page.waitForSelector('a[data-chat-faq][aria-current="page"]');
        assert.equal(
          await page.evaluate(() => window.originalDocument === document && location.search === "?page=faq"),
          true,
        );
      } else {
        await page.click(card + ' button[aria-label="Close big news"]');
        assert.equal(await page.$(card), null);
      }
      const sent = await post;
      assert.deepEqual(JSON.parse(sent.request().postData()), {
        id,
        action: theme === "light" ? "open" : "close",
      });
      // A keepalive request's body cannot be read here; the reload below proves the answer was kept.
      assert.equal(sent.status(), 200);
      await page.reload({ waitUntil: "domcontentloaded" });
      assert.deepEqual(await news(), { item: null });
      assert.equal(await page.$(card), null);
    }

  // The card keeps to the header it hangs from, and out of the way of what is opened over it.
  const box = async () => (await page.$(card))?.boundingBox();
  const under = async (what) => {
    await page.waitForSelector(card, { visible: true, timeout: 10000 });
    await pause(600);
    const [place, header] = await page.evaluate((selector) => {
      const size = (el) => el && (({ x, width, y, bottom }) => ({ x, width, y, bottom }))(el.getBoundingClientRect());
      const headers = [...document.querySelectorAll("[data-news-header], [data-news-conversation] header")];
      return [size(document.querySelector(selector).parentElement), size(headers.find((h) => h.getClientRects().length))];
    }, card);
    assert.ok(place.width > 300 && Math.abs(place.width - header.width) < 1, what + ": as wide as the header " + JSON.stringify([place, header]));
    assert.ok(Math.abs(place.x - header.x) < 1 && Math.abs(place.y - header.bottom) < 1, what + ": right under the header " + JSON.stringify([place, header]));
  };
  const gone = (what) =>
    page.waitForFunction((selector) => !document.querySelector(selector), { timeout: 5000 }, card).catch(() => {
      throw new Error(what + ": the card should be out of the way");
    });
  const press = (selector) =>
    page.waitForSelector(selector, { visible: true }).then(() =>
      page.evaluate((s) => [...document.querySelectorAll(s)].find((el) => el.getClientRects().length).click(), selector),
    );

  await show("everyone");
  await page.setViewport({ width: 1280, height: 844 });
  await page.goto(room, { waitUntil: "domcontentloaded" });
  await under("on a computer");
  await press('a[href="/chat?room=social"]');
  await page.waitForFunction(() => location.search === "?room=social");
  await under("after changing rooms");
  await press('button[aria-label^="Chat notifications,"]');
  await gone("the bell's list is open");
  await press('button[aria-label="Close chat notifications"]');
  await under("after the bell's list is closed");

  // A touch screen gets the phone's own layout: a list, and conversations that slide in over it.
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.goto(room, { waitUntil: "domcontentloaded" });
  await under("on a phone");
  if (shots) await page.screenshot({ path: join(shots, "big-news-phone-layout.png") });
  await press('button[aria-label="Back to all chats"]');
  await gone("the phone's list is open");
  await press('a[href="/chat?room=main"]');
  await under("back from the phone's list");
  const { x, width } = await box();
  assert.ok(x >= 0 && x + width <= 391, "on the screen, not beside it");

  // From Dual, Quad and Six the button leaves for the page itself.
  await page.setViewport({ width: 1280, height: 844 });
  await page.goto(base + "/chat/quad", { waitUntil: "domcontentloaded" });
  await under("in Quad");
  assert.equal((await page.$$(card)).length, 1, "one card for the whole view");
  await page.click(card + " button:first-of-type");
  await page.waitForSelector('a[data-chat-faq][aria-current="page"]', { timeout: 60000 });
  assert.equal(await page.evaluate(() => location.pathname + location.search), "/chat?page=faq");

  // Closed in another tab while this one waits: it does not come back here.
  await show("everyone");
  await page.goto(room, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(composer, { visible: true });
  await page.type(composer, "still writing");
  const { item } = await news();
  assert.ok(item, "the tab has the news and waits");
  const status = await page.evaluate(
    (id) =>
      fetch("/api/chat/big-news", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action: "close" }),
      }).then((r) => r.status),
    item.id,
  );
  assert.equal(status, 200);
  await pause(11000);
  assert.equal(await page.$(card), null, "waits while a message is being written");
  await page.keyboard.press("Tab");
  assert.deepEqual(await news(1), { item: null });
  await pause(800);
  assert.equal(await page.$(card), null, "it was closed in the other tab");

  // Closed in another tab while this one shows it: gone when the member comes back to this one.
  const shownId = await show("everyone");
  await page.goto(room, { waitUntil: "domcontentloaded" });
  await under("in this tab");
  await page.evaluate(async (id) => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    await fetch("/api/chat/big-news", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, action: "close" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 1300));
    delete document.hidden;
  }, shownId);
  assert.equal(await page.evaluate(() => document.hidden), false);
  await gone("closed in the other tab");

  // The page an admin writes it on: opens for an admin, not for a member.
  await admin.goto(base + "/admin/big-news", { waitUntil: "domcontentloaded" });
  await admin.waitForSelector(card, { visible: true, timeout: 60000 });
  if (shots) await admin.screenshot({ path: join(shots, "big-news-admin.png"), fullPage: true });
  await page.goto(base + "/admin/big-news", { waitUntil: "domcontentloaded" });
  await pause(1500);
  assert.equal(await page.$(card), null, "a member does not get the editor");
  console.log("PASS chat-big-news");
} finally {
  await browser.close();
}
