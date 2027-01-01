import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import puppeteer from "puppeteer";

const base = process.env.CHAT_TEST_URL || "http://localhost:3992";
const fixture = process.env.CHAT_FIXTURE_URL || "http://127.0.0.1:54992";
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
const icToken = await seedMemberSession(
  "00000000-0000-4000-8000-000000076402",
  "ic-only@example.test",
  "IC Member",
  ["ic"],
);

const scout = await fetch(fixture + "/test/scout", { redirect: "manual" });
const token = scout.headers.get("set-cookie")?.match(/lb-chat-session=([^;]+)/)?.[1];
assert.ok(token);
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  const context = await browser.createBrowserContext();
  await context.setCookie({ name: "lb-chat-session", value: token, url: base, httpOnly: true });
  const page = await context.newPage();
  page.setDefaultTimeout(90000 * scale);
  await page.setViewport({ width: 1280, height: 900 });

  await page.goto(base + "/chat?room=shortscout", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('textarea[aria-label="Message SS"]', { visible: true });
  await page.evaluate(() => {
    window.sawPopup = false;
    new MutationObserver(() => {
      if (document.querySelector("[data-chat-toast]")) window.sawPopup = true;
    }).observe(document.body, { subtree: true, childList: true });
  });
  const card = {
    kind: "fade",
    stamp: "SS",
    title: "Three biggest falls",
    sub: "Since the first alert for each stock · 5 stocks",
    rows: [
      { label: "QZZQ", value: "−25.0%" },
      { label: "QXZX", value: "−15.0%" },
      { label: "QYYQ", value: "−5.0%" },
    ],
  };
  const [{ r }] = await sql("select post_chat_short_seller_postcard($1,'fade','Three biggest falls',$2) r", [
    day,
    JSON.stringify(card),
  ]);
  assert.ok(r.posted);
  await page.waitForSelector("[data-ss-postcard]", { visible: true });
  assert.ok(await page.evaluate(() => document.body.innerText.includes("Booker Bot")));
  assert.equal(await page.evaluate(() => window.sawPopup), false);
  for (const width of [1280, 390, 360]) {
    await page.setViewport({ width, height: 844, isMobile: width < 500 });
    if (width !== 1280) await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-ss-postcard]", { visible: true });
    const fits = await page.evaluate(() => {
      const e = [...document.querySelectorAll("[data-ss-postcard]")].find((x) => x.checkVisibility());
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
    const res = await fetch(base + "/api/chat/short-seller-postcards?" + query + "=" + r.messageId, {
      headers: { cookie: "lb-chat-session=" + icToken },
    });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: "room_access_required" });
  }
  console.log("PASS short seller postcards, quiet delivery, desktop, phone and room gate");
} finally {
  await browser.close();
}
