import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import puppeteer from "puppeteer";
import { signIn } from "./browser-login.mjs";
import { PRESETS } from "./browser-manifest.mjs";

const base = process.env.CHAT_TEST_URL || "http://localhost:3987";
const fixture = process.env.CHAT_FIXTURE_URL || "http://127.0.0.1:54987";
for (const url of [base, fixture]) assert(["localhost", "127.0.0.1"].includes(new URL(url).hostname));
const timeout = 60000 * Number(process.env.CHAT_TIMING_SCALE || 1);
const settings = PRESETS.solAlerts;
const ingest = async (ticker, kind) => {
  const now = new Date();
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      month: "short",
      day: "numeric",
      year: "2-digit",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const time = `${parts.hour}:${parts.minute}:${parts.second} ${parts.dayPeriod} ET`;
  const subject = `SOL Alert. ${ticker} has ${kind === "NEW" ? "a" : "an"} ${kind} signal. ${parts.month} ${parts.day}, ${parts.year} ${time}`;
  const body = JSON.stringify({
    type: "email.received",
    data: {
      from: settings.CHAT_SOL_SENDER,
      to: [settings.CHAT_SOL_INBOX_ADDRESS],
      email_id: randomUUID(),
      subject,
    },
  });
  const stamp = String(Math.floor(now.getTime() / 1000));
  const id = randomUUID();
  const mac = createHmac("sha256", Buffer.from(settings.CHAT_SOL_WEBHOOK_SECRET.slice(6), "base64"))
    .update(`${id}.${stamp}.${body}`)
    .digest("base64");
  const response = await fetch(base + "/api/chat/sol/ingest", {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      "svix-id": id,
      "svix-timestamp": stamp,
      "svix-signature": "v1," + mac,
    },
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).posted, true);
  return `SOL Alert: ${ticker}, ${kind} signal at ${time}`;
};
const identity = await (
  await fetch(fixture + "/test/identity", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  })
).json();
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const errors = [];
async function openPage(context) {
  const page = await context.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(() => {
    if (!navigator.onLine) Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return page;
}
const row = '#chat-room-navigation a[href*="room=sol-alerts"]';
// With CHAT_SHOT_DIR set, saves pictures of the feed and of the copies, in several looks.
const shots = process.env.CHAT_SHOT_DIR || "";
const shot = async (page, name) => {
  if (!shots) return;
  await page.evaluate(() => document.querySelectorAll("nextjs-portal").forEach((e) => e.remove()));
  await new Promise((resolve) => setTimeout(resolve, 600));
  await page.screenshot({ path: `${shots}/sol-alerts-${name}.png` });
};
try {
  if (shots) await mkdir(shots, { recursive: true });
  const first = await ingest("ABCD", "OPEN");
  const member = await browser.createBrowserContext();
  await member.setCookie({ name: "lb-chat-session", value: identity.scoutToken, url: base, httpOnly: true });
  const page = await openPage(member);
  const card = async (ticker, label) => {
    const selector = `article [data-sol-alert="${ticker}"]`;
    await page.waitForSelector(selector, { visible: true, timeout });
    assert.equal(await page.$eval(selector, (e) => e.querySelector(":scope > span").textContent), label);
    assert.equal(await page.$eval(selector, (e) => e.scrollWidth <= e.clientWidth), true);
  };
  await page.goto(base + "/chat?room=sol-alerts", { waitUntil: "domcontentloaded" });
  await card("ABCD", first);
  await page.waitForSelector(row, { visible: true, timeout });
  assert.match(await page.$eval(row, (e) => e.textContent), /SOL Alerts/);
  assert.equal(
    await page.evaluate(() => [...document.querySelectorAll("textarea")].some((e) => e.checkVisibility())),
    false,
  );
  const start = await page.evaluate(() => performance.timeOrigin);
  const second = await ingest("EFGH", "NEW");
  await card("EFGH", second);
  assert.equal(await page.evaluate(() => performance.timeOrigin), start);
  await shot(page, "feed-desktop");
  // Paper is a palette on the light theme. Match the enclosing theme of the actual card.
  for (const look of [
    "dark",
    "light",
    "terminal",
    "paper",
    "paper-terminal",
    "paper-mono",
    "clean",
    "blade-runner",
    "juniper",
    "linden",
    "rowan",
    "alder",
  ]) {
    const theme = look === "paper" ? "light" : look;
    const palette = look === "paper" ? "paper" : null;
    await page.evaluate(
      ({ theme, palette }) => {
        localStorage.setItem("longboard-public-chat-theme-v1", theme);
        if (palette) localStorage.setItem("longboard-chat-palette-v1", palette);
        else localStorage.removeItem("longboard-chat-palette-v1");
      },
      { theme, palette },
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await card("ABCD", first);
    await card("EFGH", second);
    await page.waitForFunction(
      ({ theme, palette }) => {
        const root = document.querySelector('[data-sol-alert="EFGH"]')?.closest("[data-theme]");
        return root?.dataset.theme === theme && root.getAttribute("data-palette") === palette;
      },
      { timeout },
      { theme, palette },
    );
    const colors = await page.evaluate(() =>
      ["NEW", "OPEN"].map((kind) => {
        const tag = document.querySelector(`[data-sol-alert] [data-kind="${kind}"]`);
        const rect = tag.getBoundingClientRect();
        if (!tag.checkVisibility() || rect.top < 0 || rect.bottom > innerHeight)
          throw Error(kind + " tag outside the viewport");
        return getComputedStyle(tag).backgroundColor;
      }),
    );
    assert.notEqual(colors[0], colors[1], look + " tag tints");
    await shot(page, "feed-" + look);
  }
  await page.evaluate(() => localStorage.removeItem("longboard-public-chat-theme-v1"));
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  for (const room of ["ic-chat", "shortscout"]) {
    await page.goto(base + "/chat?room=" + room, { waitUntil: "domcontentloaded" });
    await card("ABCD", first);
    await card("EFGH", second);
    await shot(page, "copy-phone-" + room);
  }
  // Keep ShortScout mounted in a separate session while an admin deletes the feed card.
  const copyOrigin = await page.evaluate(() => performance.timeOrigin);
  const promote = await fetch(fixture + "/test/sql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sql: "update profiles set role='admin' where email='alice@example.test'" }),
  });
  assert.equal(promote.status, 200);
  const admin = await browser.createBrowserContext();
  const feed = await openPage(admin);
  await signIn(feed, base, "alice@example.test");
  await feed.goto(base + "/chat?room=sol-alerts", { waitUntil: "domcontentloaded" });
  const removed = 'article [data-sol-alert="EFGH"]';
  const retained = 'article [data-sol-alert="ABCD"]';
  await feed.waitForSelector(removed, { visible: true, timeout });
  const article = 'article:has([data-sol-alert="EFGH"])';
  // The page draws the admin's item inside the closed menu when it was served to an admin. GitHub's
  // runners twice never showed it after a pointer click on ••• (it shows on a Mac and on Linux here),
  // so the menu is opened as the other admin tests open it, and a failure says what the page held.
  const adminItem = (shown) =>
    feed.waitForFunction(
      (selector, shown) =>
        [...document.querySelectorAll(selector + (shown ? " details[open] button" : " details button"))].some(
          (b) => b.textContent.trim() === "Delete as admin" && (!shown || b.checkVisibility()),
        ),
      { timeout },
      article,
      shown,
    );
  try {
    await adminItem(false);
    // Messages show before the app answers clicks: wait for this card's own buttons.
    await feed.waitForFunction(
      (selector) =>
        [...document.querySelectorAll(selector + " details button")].some((b) =>
          Object.keys(b).some((key) => key.startsWith("__reactProps$")),
        ),
      { timeout },
      article,
    );
    await feed.$eval(article + ' summary[aria-label^="Actions for message by"]', (e) => e.click());
    await adminItem(true);
  } catch (error) {
    const held = await feed
      .evaluate((selector) => {
        const el = document.querySelector(selector);
        const shown = (nodes) => [...nodes].filter((n) => n.checkVisibility());
        return {
          url: location.pathname + location.search,
          menuOpen: !!el?.querySelector("details[open]"),
          menu: [...(el?.querySelectorAll("details button") ?? [])].map((b) => b.textContent.trim()),
          header: shown(document.querySelectorAll("header button, header a")).map((b) => (b.getAttribute("aria-label") || b.textContent.trim()).slice(0, 30)),
          dialogs: shown(document.querySelectorAll('dialog[open], [role="dialog"], [aria-label="Big news"]')).map((d) => (d.getAttribute("aria-label") || d.textContent.trim()).slice(0, 40)),
          inert: !!el?.closest("[inert]"),
        };
      }, article)
      .catch((e) => String(e));
    const role = await fetch(fixture + "/test/sql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sql: "select role from profiles where email='alice@example.test'" }),
    })
      .then((r) => r.text())
      .catch((e) => String(e));
    throw Error("Delete as admin never showed. Page: " + JSON.stringify(held) + " Profile: " + role.slice(0, 80), { cause: error });
  }
  await feed.$eval(article, (el) => {
    const buttons = [...el.querySelectorAll("details[open] button")];
    if (buttons.some((b) => b.textContent.trim() === "Edit")) throw Error("Unexpected SOL edit");
    buttons.find((b) => b.textContent.trim() === "Delete as admin").click();
  });
  await feed.waitForFunction(
    () =>
      [...document.querySelectorAll("dialog[open] footer button")].some(
        (b) => b.checkVisibility() && b.textContent.trim() === "Delete message",
      ),
    { timeout },
  );
  await feed.$eval("dialog[open] footer", (el) =>
    [...el.querySelectorAll("button")].find((b) => b.textContent.trim() === "Delete message").click(),
  );
  await feed.waitForSelector(removed, { hidden: true, timeout });
  await feed.waitForSelector(retained, { visible: true, timeout });
  await page.bringToFront();
  await page.waitForSelector(removed, { hidden: true, timeout });
  await card("ABCD", first);
  assert.equal(await page.evaluate(() => performance.timeOrigin), copyOrigin);
  await admin.close();
  await member.close();
  const outsider = await browser.createBrowserContext();
  const denied = await openPage(outsider);
  await signIn(denied, base, "mallory@example.test");
  await denied.goto(base + "/chat?room=social", { waitUntil: "domcontentloaded" });
  await denied.waitForSelector('#chat-room-navigation a[href*="room=social"]', { visible: true, timeout });
  assert.equal(await denied.$(row), null);
  assert.equal(await denied.evaluate(async () => (await fetch("/api/chat/history?room=sol-alerts")).status), 403);
  assert.deepEqual(errors, []);
  console.log("PASS SOL cards, live webhook and access");
} finally {
  await browser.close();
}
