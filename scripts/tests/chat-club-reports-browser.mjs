import { signIn } from "./browser-login.mjs";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import puppeteer from "puppeteer";

const base = process.env.CHAT_TEST_URL || "http://localhost:3789";
const fixture = process.env.CHAT_FIXTURE_URL || "http://127.0.0.1:54989";
for (const u of [base, fixture]) assert(["localhost", "127.0.0.1"].includes(new URL(u).hostname));
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const shots = process.env.CHAT_SHOT_DIR || "";
if (shots) mkdirSync(shots, { recursive: true });
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

const sql = async (text, args = []) => {
  const r = await fetch(`${fixture}/test/sql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sql: text, args }),
  });
  const body = await r.text();
  assert.equal(r.status, 200, `SQL failed: ${body}`);
  return JSON.parse(body).rows;
};

// A chat sign-in for a made-up person whose only access is the entitlements listed.
const seedMemberSession = async (acctId, email, name, entitlements) => {
  await sql(`insert into chat_accounts(id) values($1) on conflict (id) do nothing`, [acctId]);
  const [{ id: personId }] = await sql(
    `insert into member_people(email, name, chat_account_id) values($1, $2, $3) returning id`,
    [email, name, acctId],
  );
  for (const key of entitlements)
    await sql(
      `insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin')`,
      [personId, key],
    );
  await sql(`select longboard_chat_link_member($1, $2, null)`, [acctId, name]);
  const token = randomBytes(32).toString("base64url");
  await sql(
    `insert into chat_sessions(token_hash, account_id, expires_at) values($1, $2, now() + interval '1 day')`,
    [sha256(token), acctId],
  );
  return token;
};
const clubToken = await seedMemberSession(
  "00000000-0000-4000-8000-000000076401",
  "club-buyer@example.test",
  "Club Buyer",
  ["gainers", "club-room", "reader"],
);
const icToken = await seedMemberSession(
  "00000000-0000-4000-8000-000000076402",
  "ic-only@example.test",
  "IC Member",
  ["ic"],
);
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const errors = [];
const open = async (viewport, token) => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.setDefaultTimeout(90000 * scale);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewport(viewport);
  if (token) await context.setCookie({ name: "lb-chat-session", value: token, url: base, httpOnly: true });
  return { context, page };
};
const path = "/chat/club-reports/tiny-vs-bending-spoons";
const journal = "/chat/club-journal";
const link = 'a[href="' + path + '"]';
const fit = async (page) => {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "page fits");
  assert.deepEqual(
    await page.$$eval("[data-wide=false], [data-chart], #calculator, #structure", (items) =>
      items
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.id || el.innerText.slice(0, 30)),
    ),
    [],
  );
  assert(
    await page.$$eval("#quarters button b", (labels) =>
      labels.every((a, i) => {
        const r = a.getBoundingClientRect();
        return (
          r.left >= 0 &&
          r.right <= innerWidth &&
          labels.slice(i + 1).every((b) => {
            const t = b.getBoundingClientRect();
            return r.right <= t.left || t.right <= r.left || r.bottom <= t.top || t.bottom <= r.top;
          })
        );
      }),
    ),
    "column labels fit",
  );
};
try {
  await sql("update profiles set role='admin' where email='alice@example.test'");
  for (const width of [1280, 390]) {
    const { context, page } = await open({ width, height: width === 390 ? 844 : 960 });
    await signIn(page, base, "alice@example.test", { next: journal, landed: link });
    assert.equal(await page.$eval(link, (a) => a.textContent), "The Booker Report: Tiny vs. Bending Spoons");
    const response = await page.goto(base + path, { waitUntil: "networkidle2" });
    assert.equal(response.status(), 200);
    await page.waitForSelector("#calculator");
    await fit(page);
    const charts = await page.$$("[data-chart]");
    assert.equal(charts.length, 9);
    if (shots) {
      const file = (name) => join(shots, width + "-" + name + ".png");
      await page.screenshot({ path: file("top") });
      for (const el of [
        ...charts,
        await page.$("#structure"),
        await page.$("#calculator"),
        await page.$("[data-wide=true]"),
      ]) {
        await el.evaluate((node) => node.scrollIntoView({ block: "center" }));
        await el.screenshot({ path: file(await el.evaluate((node) => node.id || "wide")) });
      }
    }
    if (width === 390) await page.click("details summary");
    await page.click((width === 390 ? "details nav" : "main > div > nav") + ' a[href="#section-2"]');
    await page.waitForFunction(
      () =>
        location.hash === "#section-2" &&
        Math.abs(document.querySelector(location.hash).getBoundingClientRect().top) < 50,
    );
    await page.click("sup a");
    await page.waitForFunction(
      () =>
        location.hash.startsWith("#source-") &&
        Math.abs(document.querySelector(location.hash).getBoundingClientRect().top) < 50,
    );
    await page.focus("#cash button[aria-expanded]");
    await page.keyboard.press("Tab");
    await page.waitForSelector("#quarters [role=tooltip]", { visible: true });
    await page.click("#quarters button[aria-expanded]");
    await page.waitForSelector("#quarters table");
    await page.focus("#calculator input");
    await page.keyboard.press("Home");
    await page.waitForFunction(() => document.querySelector("#calculator dd").textContent === "C$110.1M");
    await page.$eval("main", (el) => el.style.setProperty("--chat-text-scale", "1.4"));
    await fit(page);
    await context.close();
  }
  // A club member, nothing else: the journal's link opens the report.
  {
    const { context, page } = await open({ width: 390, height: 844 }, clubToken);
    await page.goto(base + journal, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(link);
    const response = await page.goto(base + path, { waitUntil: "domcontentloaded" });
    assert.equal(response.status(), 200);
    assert.equal(await page.$eval("h1", (el) => el.textContent), "Tiny vs. Bending Spoons");
    await context.close();
  }
  // A member without the club, and a visitor who is not signed in: sent on, with none of the report.
  for (const [token, to] of [[icToken, "/chat/access?product=club"], [null, "/chat/login?room=club"]]) {
    const { context, page } = await open({ width: 390, height: 844 }, token);
    const response = await page.goto(base + path, { waitUntil: "domcontentloaded" });
    assert.equal(page.url(), base + to);
    // Inspect the original response too, before a browser follows the redirect.
    const sent = await fetch(base + path, { redirect: "manual", headers: token ? { cookie: "lb-chat-session=" + token } : {} });
    for (const html of [await sent.text(), await response.text(), await page.content()]) {
      assert(
        !/Tiny vs\. Bending Spoons|disappointing roll-up|Letterboxd|Two companies started|42\.876109/.test(html),
        "restricted response contains report material",
      );
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log("PASS chat-club-reports");
} finally {
  await browser.close();
}
