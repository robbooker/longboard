import assert from "node:assert/strict";
import puppeteer from "puppeteer";
import { signIn } from "./browser-login.mjs";
const base = process.env.CHAT_TEST_URL || "http://localhost:3998";
const fixture = process.env.CHAT_FIXTURE_URL || "http://127.0.0.1:55198";
for (const url of [base, fixture]) assert(["localhost", "127.0.0.1"].includes(new URL(url).hostname));
const update = await fetch(fixture + "/test/sql", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    sql: "update profiles set role=case when email='alice@example.test' then 'admin' else 'user' end where email in ('alice@example.test','bob@example.test')",
    args: [],
  }),
});
assert.equal(update.status, 200);
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  async function open(email) {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await signIn(page, base, email);
    return page;
  }
  const page = await open("alice@example.test");
  const click = async (selector) => {
    await page.waitForFunction(
      (sel) => {
        const el = document.querySelector(sel);
        return (
          el &&
          Object.keys(el).some((k) => k.startsWith("__reactProps$") && typeof el[k]?.onClick === "function")
        );
      },
      {},
      selector,
    );
    await page.click(selector);
  };
  const url = base + "/chat/pairs";
  assert.equal((await page.goto(url)).status(), 200);
  const row = "tbody tr[tabindex]";
  await page.waitForSelector(row);
  assert.equal(await page.$$eval(row, (els) => els.length), 20);
  assert.equal(await page.$$eval("tbody svg", (els) => els.length), 20);
  await click("thead th:first-child button");
  await page.waitForSelector('th[aria-sort="ascending"]');
  assert.equal(await page.$eval(row, (el) => el.id), "amd-nvda");
  await click("#amd-nvda");
  await page.waitForFunction(
    () =>
      location.search === "?pair=amd-nvda" && document.querySelectorAll('[role="img"] canvas').length >= 3,
  );
  assert.equal(await page.$$eval('[role="img"]', (els) => els.length), 3);
  assert.deepEqual(await page.$$eval("article h3", (els) => els.map((e) => e.textContent)), [
    "Today",
    "How closely they move together",
    "When they drifted apart before",
    "Each one on its own",
  ]);
  await click('article button[aria-pressed="false"]');
  await page.keyboard.press("Escape");
  await page.waitForSelector(row);
  await page.setViewport({ width: 375, height: 800 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.focus("#amd-nvda");
  await page.keyboard.press("Enter");
  await page.waitForSelector("article h3");
  await page.goBack();
  await page.waitForSelector(row);
  const member = await open("bob@example.test");
  assert.equal((await member.goto(url)).status(), 404);
  assert.equal(await member.evaluate(async () => (await fetch("/api/chat/pairs")).status), 404);
  console.log(
    "Pairs passed: 20 rows, sorting, detail charts, statistics, mobile, keyboard, member page and API refused",
  );
} finally {
  await browser.close();
}
