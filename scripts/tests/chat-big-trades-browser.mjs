// Big Trades: members see released issues and open one; an issue not released is for admins only;
// someone without the Inner Circle gets nothing. Computer and phone.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import puppeteer from "puppeteer";
import { signIn } from "./browser-login.mjs";

const base = process.env.CHAT_TEST_URL || "http://localhost:3789";
const fixture = process.env.CHAT_FIXTURE_URL || "http://127.0.0.1:54989";
for (const u of [base, fixture]) assert(["localhost", "127.0.0.1"].includes(new URL(u).hostname));
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const shots = process.env.CHAT_SHOT_DIR || "";
if (shots) mkdirSync(shots, { recursive: true });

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
const seedMember = async (id, email, name, entitlements) => {
  await sql("insert into chat_accounts(id) values($1) on conflict (id) do nothing", [id]);
  const [{ id: person }] = await sql(
    "insert into member_people(email, name, chat_account_id) values($1, $2, $3) returning id",
    [email, name, id],
  );
  for (const key of entitlements)
    await sql("insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin')", [person, key]);
  await sql("select longboard_chat_link_member($1, $2, null)", [id, name]);
  const token = randomBytes(32).toString("base64url");
  await sql("insert into chat_sessions(token_hash, account_id, expires_at) values($1, $2, now() + interval '1 day')", [
    createHash("sha256").update(token).digest("hex"),
    id,
  ]);
  return token;
};
const inner = await seedMember("00000000-0000-4000-8000-000000098701", "inner@example.test", "Inner Member", ["gainers", "club-room", "bsc-inner-circle"]);
const club = await seedMember("00000000-0000-4000-8000-000000098702", "clubonly@example.test", "Club Member", ["gainers", "club-room"]);

const TEXT = `# Example Air Company
## A made-up company for this test

**Big Trades** · January 1, 2027

## The idea

This company does not exist. It is **only** here for a test.

- One point
- Another point

## What could go wrong

| What | How bad |
|---|---:|
| Nobody buys | Very |
`;
const add = (slug, title, date, released) =>
  sql(
    "insert into big_trades_issues(slug, title, line, issue_date, markdown, charts, released_at) values($1, $2, 'A made-up company', $3, $4, $5, $6)",
    [slug, title, date, TEXT, JSON.stringify({ tiles: [["$10", "Price"], ["$100", "Ten times"]] }), released],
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
const computer = { width: 1280, height: 800 };
const phone = { width: 390, height: 844, isMobile: true, hasTouch: true };
const ready = '[data-big-trades="ready"]';
const issues = (page) => page.$$eval("[data-big-trades-issue]", (els) => els.map((el) => el.dataset.bigTradesIssue));
const picture = async (page, name) => {
  if (!shots) return;
  await page.evaluate(() => document.querySelector("nextjs-portal")?.remove());
  await page.screenshot({ path: join(shots, name + ".png") });
};

try {
  // Before the first issue: the page still says when it comes.
  const member = await open(computer, inner);
  await member.page.goto(`${base}/chat?page=big-trades`);
  await member.page.waitForSelector(ready);
  assert.equal(await member.page.$eval("[data-club-app-kicker]", (el) => el.textContent), "Coming in January");
  assert.deepEqual(await issues(member.page), []);

  await add("january-example", "January: Example Air Company", "2027-01-01", new Date(Date.now() - 60_000).toISOString());
  await add("february-draft", "February: not ready", "2027-02-01", null);

  await member.page.reload();
  await member.page.waitForSelector("[data-big-trades-issue]");
  assert.deepEqual(await issues(member.page), ["january-example"], "a member sees released issues only");
  assert.equal(await member.page.$eval("[data-club-app-kicker]", (el) => el.textContent), "For Inner Circle members");
  assert.equal(await member.page.$("[data-club-app-when]"), null, "the start date is gone once an issue is out");
  assert.equal(await member.page.$eval("[data-big-trades-issue] small", (el) => el.textContent), "January 1, 2027");
  await picture(member.page, "list-computer");
  await member.page.click("[data-big-trades-issue]");
  await member.page.waitForSelector('[data-research="big-trades-january-example"] article table');
  await picture(member.page, "issue-computer");
  assert.equal(
    await member.page.evaluate(async () => (await fetch("/api/chat/big-trades/february-draft")).status),
    404,
    "a member cannot read an issue that is not out",
  );
  await member.page.click("[data-big-trades-back]");
  await member.page.waitForSelector("[data-big-trades-issue]");
  await member.context.close();

  const mobile = await open(phone, inner);
  await mobile.page.goto(`${base}/chat?page=big-trades`);
  await mobile.page.waitForSelector("[data-big-trades-issue]");
  await picture(mobile.page, "list-phone");
  await mobile.page.$eval("[data-big-trades-issue]", (el) => el.click());
  await mobile.page.waitForSelector('[data-research="big-trades-january-example"] article table');
  await picture(mobile.page, "issue-phone");
  assert(
    await mobile.page.evaluate(() => {
      const box = document.querySelector("[data-research]");
      return document.documentElement.scrollWidth <= innerWidth && box.scrollWidth <= box.clientWidth;
    }),
    "nothing scrolls sideways on a phone",
  );
  await mobile.context.close();

  const admin = await open(computer);
  await signIn(admin.page, base, "alice@example.test");
  await admin.page.goto(`${base}/chat?page=big-trades`);
  await admin.page.waitForSelector("[data-big-trades-issue]");
  assert.deepEqual(await issues(admin.page), ["february-draft", "january-example"], "an admin sees both, newest first");
  assert.match(await admin.page.$eval('[data-big-trades-issue="february-draft"]', (el) => el.textContent), /Not released: admins only/);
  await admin.context.close();

  const without = await open(computer, club);
  await without.page.goto(`${base}/chat?room=club`);
  await without.page.waitForSelector("#chat-room-navigation");
  assert.equal(await without.page.$('a[data-chat-app="big-trades"]'), null, "no row without the Inner Circle");
  assert.deepEqual(
    await without.page.evaluate(async () => [
      (await fetch("/api/chat/big-trades")).status,
      (await fetch("/api/chat/big-trades/january-example")).status,
    ]),
    [403, 403],
  );
  await without.context.close();
  assert.deepEqual(errors, []);
  console.log("Big Trades browser checks passed.");
} finally {
  await browser.close();
}
