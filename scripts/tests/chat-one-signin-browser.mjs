import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import puppeteer from "puppeteer";

const base = "http://localhost:3781",
  fixture = "http://127.0.0.1:54981";
const outbox = join(tmpdir(), `chat-members-outbox-${new URL(base).port}.jsonl`);
rmSync(outbox, { force: true });
async function control(name, body = {}) {
  const r = await fetch(fixture + "/test/" + name, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(r.status, 200);
  return r.json();
}
const sql = (sql, args = []) => control("sql", { sql, args });
const { people, scoutId } = await control("identity");
const other = randomUUID();
const club = "club@example.test",
  scout = "scout@example.test",
  unknown = "missing@example.test";
const lb = people[1].email,
  both = people[2].email;
await sql("insert into chat_accounts(id) values($1)", [other]);
await sql(
  "insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$1,'monthly')",
  [other],
);
await sql("insert into member_people(email,shortscout_id) values($1,null),($2,null),($3,$4),($5,$6)", [
  lb,
  club,
  scout,
  scoutId,
  both,
  other,
]);
await sql(
  "insert into member_entitlements(person_id,entitlement_key,granted_by) select id,'club-room','admin' from member_people where email=$1",
  [club],
);
function mail(email) {
  try {
    return readFileSync(outbox, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((m) => m.to.includes(email));
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
}
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  for (const width of [1280, 360]) {
    for (const email of [unknown, lb, club, scout, both]) {
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage();
      await page.setViewport({ width, height: 800 });
      await page.goto(base + "/chat/login", { waitUntil: "networkidle2", timeout: 90000 });
      const submit = () => page.click('button[type="submit"]');
      const fits = async () =>
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await fits();
      const count = mail(email).length;
      await page.type("#one-email", email);
      await submit();
      await page.waitForSelector("#one-code");
      assert.equal(await page.$eval("#one-code", (e) => e.autocomplete), "one-time-code");
      await fits();
      if (email === unknown) {
        await page.type("#one-code", "11111111");
        await submit();
        await page.waitForFunction(() => document.body.innerText.includes("didn’t work"));
        assert.equal(mail(email).length, 0);
        await ctx.close();
        continue;
      }
      for (let i = 0; i < 100 && mail(email).length === count; i++)
        await new Promise((r) => setTimeout(r, 100));
      const messages = mail(email);
      assert.equal(messages.length, count + 1);
      const code = messages.at(-1).text.match(/\b\d{8}\b/)[0];
      if (email === club) {
        await page.type("#one-code", code === "00000000" ? "11111111" : "00000000");
        await submit();
        await page.waitForFunction(() => document.body.innerText.includes("didn’t work"));
        await page.click("#one-code", { clickCount: 3 });
        await page.keyboard.press("Backspace");
      }
      await page.focus("#one-code");
      await page.keyboard.insertText(code.slice(0, 4) + " " + code.slice(4));
      await submit();
      if (email === both) {
        await page.waitForSelector('[data-profile="shortscout"]');
        assert(await page.$('[data-profile="longboard"]'));
        await fits();
        await page.click(width === 360 ? '[data-profile="longboard"]' : '[data-profile="shortscout"]');
      }
      await page.waitForFunction(() => location.pathname === "/chat", { timeout: 90000 });
      const cookies = await page.cookies();
      if (email === lb || (email === both && width === 360)) {
        assert(cookies.some((c) => c.name.includes("auth-token") && c.value));
      } else {
        const token = cookies.find((c) => c.name === "lb-chat-session")?.value;
        assert(token);
        const [session] = await sql(
          "select account_id,shortscout_only from chat_sessions where token_hash=$1",
          [createHash("sha256").update(token).digest("hex")],
        );
        const expected =
          email === scout
            ? scoutId
            : email === both
              ? other
              : (await sql("select chat_account_id from member_people where email=$1", [club]))[0]
                  .chat_account_id;
        assert.equal(session.account_id, expected);
        assert.equal(session.shortscout_only, email !== club);
      }
      await ctx.close();
    }
  }
  assert.equal(mail(unknown).length, 0);
  console.log("PASS one sign-in at both widths");
} finally {
  await browser.close();
}
