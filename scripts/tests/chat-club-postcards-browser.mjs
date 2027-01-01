import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import puppeteer from "puppeteer";

const base = process.env.CHAT_TEST_URL || "http://localhost:3631";
const fixture = process.env.CHAT_FIXTURE_URL || "http://127.0.0.1:54831";
for (const u of [base, fixture]) assert(["localhost", "127.0.0.1"].includes(new URL(u).hostname));
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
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
await sql(
  "insert into chat_toast_preferences(account_id,club,superstar) values('00000000-0000-4000-8000-000000076401',true,false)",
);
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const ticker = "QZZQ";
const pick = {
  day,
  ticker,
  price: 4,
  volume: 320000,
  changePct: 45,
  name: "Cloud Oaks",
  source: "auto",
  at: new Date().toISOString(),
  country: null,
  instOwnPct: null,
  borrow: null,
  levels: [],
  chart: null,
};
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  const context = await browser.createBrowserContext();
  await context.setCookie({ name: "lb-chat-session", value: clubToken, url: base, httpOnly: true });
  const page = await context.newPage();
  page.setDefaultTimeout(90000 * scale);
  await page.setViewport({ width: 1280, height: 900 });
  // Seed a real club message near the end of its five minutes. The saved pick clock differs.
  const id = randomUUID();
  await sql("insert into chat_club_days(day) values($1)", [day]);
  await sql(
    "insert into chat_club_picks(message_id,day,ticker,source,data,created_at) values($1,$2,$3,'auto',$4,now()-interval '4 minutes')",
    [id, day, ticker, JSON.stringify(pick)],
  );
  await sql(
    "insert into longboard_chat_messages(id,room_slug,author_label,body,bot_slug,created_at) values($1,'club','Booker Stock Club','#1 stock of the day: QZZQ','club',now()-interval '4 minutes')",
    [id],
  );
  const feed = () =>
    page.waitForResponse((r) => new URL(r.url()).pathname === "/api/chat/superstar" && r.ok());
  const first = feed();
  await page.goto(base + "/chat?room=club", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-club-card][data-club-fresh]", { visible: true });
  assert.notEqual(await page.$eval("[data-club-fresh]", (e) => getComputedStyle(e).animationName), "none");
  const initial = await (await first).json();
  assert.equal(initial.isToday, true);
  assert.deepEqual(
    initial.cards.map((c) => c.ticker),
    [ticker],
  );
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  assert.deepEqual(
    await page.$eval("[data-club-fresh]", (e) => [
      getComputedStyle(e).animationName,
      getComputedStyle(e).boxShadow !== "none",
    ]),
    ["none", true],
  );
  await page.waitForFunction(
    () => document.querySelector("[data-club-card]") && !document.querySelector("[data-club-fresh]"),
  );
  await page.evaluate(() => {
    window.sawPopup = false;
    new MutationObserver(() => {
      if (document.querySelector('[data-chat-toast="club"],[data-chat-toast="superstar"]'))
        window.sawPopup = true;
    }).observe(document.body, { subtree: true, childList: true });
  });
  const card = {
    kind: "today",
    title: "Today’s alerts so far",
    stamp: "BSC",
    sub: "Alert price to now",
    rows: [{ label: ticker, detail: "$4.00 to $3.00", value: "−25.0%" }],
  };
  const [{ r }] = await sql(
    "select post_chat_club_postcard($1,'today',null,'QZZQ moved down 25%',$2,300) r",
    [day, JSON.stringify(card)],
  );
  assert.ok(r.posted);
  const next = feed();
  await page.evaluate(() => window.dispatchEvent(new Event("chat-superstar-refresh")));
  assert.deepEqual(
    (await (await next).json()).cards.map((c) => c.ticker),
    [ticker],
  );
  await page.waitForSelector("[data-club-postcard]", { visible: true });
  assert.equal(await page.evaluate(() => window.sawPopup), false);
  assert.equal(
    await page.$("[data-club-postcard] [data-club-card], [data-club-postcard] button, [data-club-fresh]"),
    null,
  );
  for (const width of [1280, 390, 360]) {
    await page.setViewport({ width, height: 844, isMobile: width < 500 });
    if (width !== 1280) await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-club-postcard]", { visible: true });
    const fits = await page.evaluate(() => {
      const e = [...document.querySelectorAll("[data-club-postcard]")].find((x) => x.checkVisibility());
      const rect = e.getBoundingClientRect();
      return (
        e.innerText.includes("−25.0%") &&
        rect.left >= 0 &&
        rect.right <= innerWidth + 1 &&
        e.scrollWidth <= e.clientWidth + 1 &&
        document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
      );
    });
    assert.ok(fits, "postcard fits " + width);
  }
  for (const query of ["messages", "message"]) {
    const res = await fetch(base + "/api/chat/club/pick?" + query + "=" + r.messageId, {
      headers: { cookie: "lb-chat-session=" + icToken },
    });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: "room_access_required" });
  }
  console.log(
    "PASS chat-club-postcards: glow, expiry, reduced motion, quiet postcard, desktop, phone, room gate",
  );
} finally {
  await browser.close();
}
