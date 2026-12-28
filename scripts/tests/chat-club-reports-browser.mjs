import { signIn } from "./browser-login.mjs";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CLUB_REPORTS } from "../../lib/club/reports.ts";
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
const seedMemberSession = async (acctId, email, name, entitlements, named = true) => {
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
  if (named) await sql(`select longboard_chat_link_member($1, $2, null)`, [acctId, name]);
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
const newToken = await seedMemberSession(
  "00000000-0000-4000-8000-000000076403",
  "new-buyer@example.test",
  "New Buyer",
  ["gainers", "club-room", "reader"],
  false,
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
const slug = "tiny-vs-bending-spoons";
const others = CLUB_REPORTS.filter((report) => report.slug !== slug);
const path = "/chat/club-reports/" + slug;
const inApp = "/chat?page=research-" + slug;
const journal = "/chat/club-journal";
const reportPage = "[data-research=" + slug + "]";
// The journal links to the newest report: for an admin, one held back too.
const newest = CLUB_REPORTS[0];
const newestLink = 'a[href="/chat?page=research-' + newest.slug + '"]';
// Pictures without the dev badge; the sidebar scrolls itself to the row, never the app around it.
const picture = async (page, name) => {
  await page.evaluate(() => {
    document.querySelector("nextjs-portal")?.remove();
    const row = document.querySelector("[data-chat-research]");
    const nav = row?.closest("nav");
    if (nav) nav.scrollTop += row.getBoundingClientRect().top - nav.getBoundingClientRect().top - 400;
  });
  await page.screenshot({ path: join(shots, name + ".png") });
};
const click = (page, selector) => page.$eval(selector, (el) => el.click());
const near = (page, selector) =>
  page.waitForFunction(
    (box, target) => {
      const [a, b] = [box, target].map((q) => document.querySelector(q)?.getBoundingClientRect().top);
      return Math.abs(b - a - 20) < 40;
    },
    {},
    reportPage,
    selector,
  );
const fit = async (page, box = reportPage) => {
  assert(
    await page.evaluate((box) => {
      const el = document.querySelector(box);
      return document.documentElement.scrollWidth <= innerWidth && el.scrollWidth <= el.clientWidth;
    }, box),
    "page fits",
  );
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
    await signIn(page, base, "alice@example.test", { next: journal, landed: newestLink });
    assert.equal(
      await page.$eval(newestLink, (a) => a.textContent),
      "The Booker Report: " + newest.title + (newest.released ? "" : " (Not released)"),
    );
    // Research is a row under Booker Stock Club; the report opens beside the same sidebar.
    await page.goto(base + "/chat?room=club", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => {
      const row = document.querySelector("[data-chat-research]");
      if (!row) document.querySelector('[data-sidebar-group=club] button[aria-expanded=false]')?.click();
      return row;
    }, { polling: 300 });
    await click(page, "[data-chat-research]");
    await page.waitForSelector("[data-research=list]");
    assert.equal(new URL(page.url()).searchParams.get("page"), "research");
    if (shots) await picture(page, width + "-list");
    if (width === 1280) {
      await page.setViewport({ width: 1700, height: 960 });
      const edges = await page.$$eval("[data-research] h1, [data-research] li", (els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
      assert.equal(new Set(edges).size, 1, "the heading and the reports line up on a wide screen: " + edges);
      await page.setViewport({ width: 1280, height: 960 });
    }
    // With the keyboard, the report takes over the keys from the link that opened it.
    await page.focus("[data-research-report=" + slug + "]");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#calculator");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-research")), slug);
    assert.equal(page.url(), base + inApp);
    if (width === 1280) {
      assert.equal(await page.$eval("[data-chat-research]", (a) => a.getAttribute("aria-current")), "page");
      assert(await page.$eval("[data-chat-research]", (a) => a.checkVisibility()), "the sidebar stays");
    }
    const charts = await page.$$("[data-chart]");
    assert.equal(charts.length, 9);
    if (shots) {
      const file = (name) => join(shots, width + "-" + name + ".png");
      await picture(page, width + "-top");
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
    const nav = reportPage + " nav" + (width === 390 ? "" : "[aria-label='In this report']");
    if (width === 390 || !(await page.$eval(nav, (el) => el.checkVisibility())))
      await click(page, reportPage + " details summary");
    await click(page, nav + ' a[href="#section-2"]');
    await near(page, "#section-2");
    // A source number jumps to its source and back; the address stays the report's own.
    const place = () => page.$eval(reportPage, (el) => el.scrollTop);
    await page.$eval(reportPage + " sup a", (a) => a.scrollIntoView({ block: "center" }));
    const before = await place();
    const source = await page.$eval(reportPage + " sup a", (a) => (a.click(), a.hash));
    await near(page, source);
    assert.equal(page.url(), base + inApp);
    if (shots) await picture(page, width + "-source");
    await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Back to where you were").click());
    assert(Math.abs((await place()) - before) < 60, "back at the same place");
    await page.focus("#cash button[aria-expanded]");
    await page.keyboard.press("Tab");
    await page.waitForSelector("#quarters [role=tooltip]", { visible: true });
    await page.click("#quarters button[aria-expanded]");
    await page.waitForSelector("#quarters table");
    await page.focus("#calculator input");
    await page.keyboard.press("Home");
    await page.waitForFunction(() => document.querySelector("#calculator dd").textContent === "C$110.1M");
    await page.$eval(reportPage, (el) => el.style.setProperty("--chat-text-scale", "1.4"));
    await fit(page);
    if (shots)
      for (const theme of ["juniper", "dark"]) {
        await page.evaluate(
          (t) => (localStorage.setItem("longboard-public-chat-theme-v1", t), fetch("/api/chat/theme", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: t, palette: null }) })),
          theme,
        );
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector("#calculator");
        await picture(page, width + "-" + theme);
        await page.$eval("#quarters", (el) => {
          const box = el.closest("[data-research]");
          box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 40;
        });
        await picture(page, width + "-" + theme + "-chart");
      }
    await click(page, "[data-research-back]");
    await page.waitForSelector("[data-research=list]");
    // Every other report opens from the list, draws its charts and fits.
    for (const other of others) {
      await click(page, "[data-research-report=" + other.slug + "]");
      const box = "[data-research=" + other.slug + "]";
      await page.waitForSelector(box + " [data-chart]");
      assert.equal(await page.$eval(box + " h1", (el) => el.textContent), other.title);
      await fit(page, box);
      // A report with a video plays it from our own address, with its captions.
      if (await page.$(box + " video")) {
        assert.match(await page.$eval(box + " video", (el) => el.src), /^https:\/\/customer-\w+\.cloudflarestream\.com\//);
        await page.$eval(box + " video", (el) => { el.textTracks[0].mode = "hidden"; });
        await page.waitForFunction((q) => document.querySelector(q).textTracks[0].cues?.length > 20, {}, box + " video");
      }
      if (shots) {
        await picture(page, width + "-" + other.slug);
        for (const el of await page.$$(box + " [data-chart]"))
          await el.screenshot({ path: join(shots, width + "-" + other.slug + "-" + (await el.evaluate((e) => e.id)) + ".png") });
      }
      await click(page, "[data-research-back]");
      await page.waitForSelector("[data-research=list]");
    }
    await context.close();
  }
  // A club member, nothing else: the journal's link and the address first shared both open it in the app.
  {
    const { context, page } = await open({ width: 390, height: 844 }, clubToken);
    await page.goto(base + journal, { waitUntil: "domcontentloaded" });
    const readable = CLUB_REPORTS.find((report) => report.released);
    const openLink = 'a[href="/chat?page=research-' + readable.slug + '"]';
    await page.waitForSelector(openLink);
    await click(page, openLink);
    await page.waitForSelector("[data-research=" + readable.slug + "] [data-chart]");
    await page.goto(base + path, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#calculator");
    assert.equal(new URL(page.url()).searchParams.get("page"), "research-" + slug);
    assert.equal(await page.$eval(reportPage + " h1", (el) => el.textContent), "Tiny vs. Bending Spoons");
    await context.close();
  }
  // A club member sees the released reports only, and cannot read one held back for admins.
  {
    const { context, page } = await open({ width: 1280, height: 960 }, clubToken);
    await page.goto(base + "/chat?page=research", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-research=list]");
    assert.deepEqual(
      await page.$$eval("[data-research-report]", (rows) => rows.map((row) => row.dataset.researchReport)),
      CLUB_REPORTS.filter((report) => report.released).map((report) => report.slug),
    );
    for (const { slug: held } of CLUB_REPORTS.filter((report) => !report.released)) {
      const answer = await fetch(base + "/api/chat/club/reports/" + held, { headers: { cookie: "lb-chat-session=" + clubToken } });
      assert.equal(answer.status, 404);
    }
    await context.close();
  }
  // A new club member with no chat name yet: the report they came for opens once they have chosen one.
  {
    const { context, page } = await open({ width: 1280, height: 960 }, newToken);
    await page.goto(base + inApp, { waitUntil: "networkidle2" });
    const name = await page.waitForSelector('[class*="nameInput"]', { visible: true });
    assert.equal(await page.$("[data-research]"), null);
    await name.type("New Buyer");
    await page.keyboard.press("Enter");
    await page.waitForSelector(reportPage + " #calculator");
    await context.close();
  }
  // A member without the club, and a visitor who is not signed in: sent on, with none of the report.
  for (const [token, to] of [[icToken, "/chat/access?product=club"], [null, "/chat/login?room=club&page=research-" + slug]]) {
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
    const data = await fetch(base + "/api/chat/club/reports/" + slug, { headers: token ? { cookie: "lb-chat-session=" + token } : {} });
    assert.equal(data.status, token ? 403 : 401);
    if (token) {
      await page.goto(base + inApp, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("[data-sidebar-group]");
      await new Promise((done) => setTimeout(done, 1500));
      assert.equal(await page.$("[data-research], [data-chat-research]"), null);
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log("PASS chat-club-reports");
} finally {
  await browser.close();
}
