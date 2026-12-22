import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ClubWelcome from "@/components/members/ClubWelcome";
import {
  FREE_WILLY_UPDATE_KEY as KEY,
  buildMemberUpdateAudience,
  memberUpdateClickTarget,
  memberUpdateClickUrl,
  memberUpdateEmail,
  memberUpdateEmailHash,
  memberUpdateIdempotencyKey,
  memberUpdatePath,
  parseMemberUpdateArgs,
  runMemberUpdate,
  sendMemberUpdateTests,
  type MemberUpdateCandidate,
  type MemberUpdateLinkMaker,
  type MemberUpdateSendRow,
  type MemberUpdateStore,
} from "@/lib/members/memberUpdates";
import { RISK_DISCLOSURE, longboardSignInLinkTo, parseWelcomeNext, validWelcomeToken, welcomeEmail, welcomeLinkTo, type Mail } from "@/lib/members/welcome";

const LINK = "https://chat.robbooker.com/api/members/updates/click?u=free-willy-2026-12&c=11111111-1111-4111-8111-111111111111&t=tok";
const UNSUB = { url: "https://chat.robbooker.com/members/unsubscribe?t=x.y", oneClickUrl: "https://chat.robbooker.com/api/members/unsubscribe?t=x.y" };
const email = (version: "club" | "inner-circle", oneTap = true) => memberUpdateEmail(KEY, version, { link: LINK, oneTap, unsubscribe: UNSUB });
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const person = (n: number, address: string, extra: Partial<MemberUpdateCandidate> = {}): MemberUpdateCandidate => ({ person_id: id(n), email: address, name: `Member ${n}`, inner_circle: false, opted_out: false, ...extra });

describe("the Free Willy member update email", () => {
  it("has Liz's subject, preview, sender and button in both versions", () => {
    for (const version of ["club", "inner-circle"] as const) {
      const mail = email(version);
      expect(mail.subject).toBe("My trading indicator is ready for you.");
      expect(mail.fromName).toBe("Booker Stock Club");
      expect(mail.html).toContain("And a few updates on what I&rsquo;ve got planned for January.");
      expect(mail.html).toContain("Get the Free Willy Indicator &rarr;</a>");
      expect(mail.html).toContain("I call it Free Willy.");
      expect(mail.text).toContain("I’ve got something for you today.");
      expect(mail.text).toContain("You’ll find the indicator, step-by-step instructions for adding it to your TradingView chart, and an explanation of what each of the signals means.");
      expect(mail.text).toContain("January 1: The Training Library. I’ll start sharing training videos on Rob Booker TV (https://tv.robbooker.com) covering how I find stocks, plan my trades, manage risk and decide when to get out.");
      expect(mail.text).toContain("January 10: The $5,000 Project. I’m going to trade a real $5,000 account, and you get to follow along. The wins, the losses, the mistakes. All of it.");
      expect(mail.text).toContain("January 30–31: Live Trading Workshop. Spend two days with me online as I teach you my trading systems and give you a first look at some new ones I’m working on. If you can’t make it live, you’ll get the recording. I’ll share more details in January.");
      expect(mail.html).toContain("<strong>January 30&ndash;31: Live Trading Workshop.</strong>");
      // The last calendar item in both versions.
      for (const lead of ["The Training Library.", "Big Trades.", "The $5,000 Project.", "Inner Circle Q&A."]) expect(mail.text.indexOf(lead)).toBeLessThan(mail.text.indexOf("Live Trading Workshop."));
      expect(mail.text.indexOf("Live Trading Workshop.")).toBeLessThan(mail.text.indexOf("I’m excited to get these things"));
      expect(mail.text).toContain("I’m excited to get these things into your hands and spend some more time trading together in 2027.");
      expect(mail.text).toContain("I love the heck out of you,\nRob");
      expect(mail.html).toContain('<a href="https://tv.robbooker.com" style="color:#9b2c26">Rob Booker TV</a>');
    }
  });

  it("links the button and the fallback line to the member's link, then the support line and the risk disclosure", () => {
    const mail = email("club");
    const href = LINK.replace(/&/g, "&amp;");
    expect(mail.html.split(`href="${href}"`).length - 1).toBe(2);
    expect(mail.html).toContain(`word-break:break-all">${href}</a>`);
    expect(mail.text).toContain(`Get the Free Willy Indicator: ${LINK}`);
    expect(mail.text).toContain(`If the button doesn’t work, copy this address into your browser: ${LINK}`);
    expect(mail.text).toContain("Need help? Contact support@robbooker.com.");
    expect(mail.html).toContain('<a href="mailto:support@robbooker.com"');
    expect(mail.text.trimEnd().endsWith(RISK_DISCLOSURE)).toBe(true);
    expect(mail.text).toContain("Your personal sign-in link is valid for seven days and can be used once.");
    expect(email("club", false).text).not.toContain("valid for seven days");
    expect(mail.text).not.toContain("If you did not make this purchase");
  });

  it("keeps the two Inner Circle dates and the gold label for the Inner Circle version only", () => {
    const club = email("club");
    const ic = email("inner-circle");
    for (const line of ["January 1: Big Trades.", "January 16: Inner Circle Q&A.", "monthly research newsletter", "Saturday at 10 AM Eastern"]) {
      expect(ic.text).toContain(line);
      expect(club.text).not.toContain(line);
    }
    expect(ic.text).toContain("January 16: Inner Circle Q&A. Join me live on Saturday at 10 AM Eastern for our first monthly members-only Q&A. Bring your trading questions, and we’ll work through them together. We’ll send you the link a week before.");
    expect(ic.html).toContain("Inner Circle Q&amp;A.");
    expect(ic.html).toContain("letter-spacing:3px;text-transform:uppercase;color:#8a6a24\">Inner Circle</p>");
    expect(club.html).not.toContain("#8a6a24");
    expect(club.html).not.toContain("Inner Circle");
    // The order Liz gave: Jan 1, Jan 1 (Big Trades), Jan 10, Jan 16.
    const at = (s: string) => ic.text.indexOf(s);
    expect(at("The Training Library.")).toBeLessThan(at("Big Trades."));
    expect(at("Big Trades.")).toBeLessThan(at("The $5,000 Project."));
    expect(at("The $5,000 Project.")).toBeLessThan(at("Inner Circle Q&A."));
    expect(club.tag).toBe("member-update-free-willy-2026-12-club");
    expect(ic.tag).toBe("member-update-free-willy-2026-12-inner-circle");
  });

  it("has no long dashes anywhere, in either version (the only en dash is the January 30–31 date range)", () => {
    for (const version of ["club", "inner-circle"] as const) {
      const mail = email(version);
      for (const part of [mail.subject, mail.text, mail.html]) expect(part).not.toMatch(/\u2014|&mdash;|&#8212;/);
      expect(mail.text.match(/\u2013/g)).toEqual(["\u2013"]);
      expect(mail.html.match(/&ndash;|\u2013/g)).toEqual(["&ndash;"]);
    }
  });

  it("carries the promotional opt-out: the footer line and the one-click header", () => {
    const mail = email("club");
    expect(mail.headers).toEqual({ "List-Unsubscribe": `<${UNSUB.oneClickUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    expect(mail.text).toContain(`Don’t want emails like this? Unsubscribe from promotional emails: ${UNSUB.url}`);
    expect(mail.html).toContain(`<a href="${UNSUB.url}" style="color:#53605a">Unsubscribe from promotional emails</a>.`);
  });

  it("leaves the welcome emails as they were (no opt-out footer line, the purchase line still there)", () => {
    const welcome = welcomeEmail("club", "https://chat.robbooker.com/join/club/welcome?t=x", "Pat");
    expect(welcome.text).toContain("If you did not make this purchase, you can disregard this email.");
    expect(welcome.html).toContain("If you did not make this purchase, you can disregard this email.<br><br>\n<em");
    expect(welcome.text).not.toContain("Don’t want emails like this?");
  });
});

describe("where the button goes", () => {
  it("opens the Free Willy page, through the one-tap page or the Rob Booker sign-in", () => {
    expect(memberUpdatePath(KEY)).toBe("/chat?page=free-willy");
    const token = "a".repeat(43);
    expect(memberUpdateClickUrl("https://chat.robbooker.com/", KEY, id(1), token)).toBe(`https://chat.robbooker.com/api/members/updates/click?u=free-willy-2026-12&c=${id(1)}&t=${token}`);
    expect(memberUpdateClickUrl("https://chat.robbooker.com", KEY, id(1), null)).toBe(`https://chat.robbooker.com/api/members/updates/click?u=free-willy-2026-12&c=${id(1)}`);
    expect(memberUpdateClickTarget(KEY, token, validWelcomeToken)).toBe(`https://chat.robbooker.com/join/club/welcome?t=${token}&next=%2Fchat%3Fpage%3Dfree-willy`);
    expect(memberUpdateClickTarget(KEY, null, validWelcomeToken)).toBe("https://chat.robbooker.com/login?next=%2Fchat%3Fpage%3Dfree-willy");
    expect(memberUpdateClickTarget(KEY, "not-a-token", validWelcomeToken)).toBe("https://chat.robbooker.com/chat?page=free-willy");
    expect(memberUpdateClickTarget("something-else", token, validWelcomeToken)).toBe("https://chat.robbooker.com/chat?room=club");
  });

  it("only lets an allow-listed page ride on a one-tap link", () => {
    expect(parseWelcomeNext("/chat?page=free-willy")).toBe("/chat?page=free-willy");
    for (const bad of ["https://evil.example/", "//evil.example", "/chat?page=free-willy&x=1", "/chat", "", null, undefined, ["/chat?page=free-willy"]]) expect(parseWelcomeNext(bad)).toBeNull();
    expect(welcomeLinkTo("tok", "https://evil.example/")).toBe("https://chat.robbooker.com/join/club/welcome?t=tok");
    expect(longboardSignInLinkTo("//evil.example")).toBe("https://chat.robbooker.com/login?next=%2Fchat%3Froom%3Dclub");
  });

  it("the one-tap page offers the Rob Booker sign-in back to the same page", () => {
    const html = renderToStaticMarkup(createElement(ClubWelcome, { token: "abc", initialState: "longboard", fontClass: "f", items: [], next: "/chat?page=free-willy" }));
    expect(html).toContain('href="/login?next=%2Fchat%3Fpage%3Dfree-willy"');
    const plain = renderToStaticMarkup(createElement(ClubWelcome, { token: "abc", initialState: "longboard", fontClass: "f", items: [] }));
    expect(plain).toContain('href="/login?next=%2Fchat%3Froom%3Dclub"');
  });
});

describe("who gets it", () => {
  it("sends one email per address, case ignored, and the Inner Circle version wins", () => {
    const audience = buildMemberUpdateAudience([
      person(1, "a@example.com"),
      person(2, "A@Example.com ", { inner_circle: true }),
      person(3, "b@example.com"),
      person(3, "b@example.com"),
      person(4, "c@example.com", { inner_circle: true }),
    ]);
    expect(audience.recipients).toEqual([
      { person_id: id(2), email: "A@Example.com", version: "inner-circle" },
      { person_id: id(3), email: "b@example.com", version: "club" },
      { person_id: id(4), email: "c@example.com", version: "inner-circle" },
    ]);
    expect(audience).toMatchObject({ candidates: 5, duplicates: 2, optedOut: 0, noEmail: 0 });
  });

  it("leaves out an address that opted out of promotional email on any of its rows", () => {
    const audience = buildMemberUpdateAudience([
      person(1, "out@example.com", { opted_out: true }),
      person(2, "both@example.com", { inner_circle: true }),
      person(3, "BOTH@example.com", { opted_out: true }),
      person(4, "in@example.com"),
      person(5, ""),
    ]);
    expect(audience.recipients.map((r) => r.person_id)).toEqual([id(4)]);
    expect(audience).toMatchObject({ candidates: 5, optedOut: 2, duplicates: 1, noEmail: 1 });
  });

  it("the audience function reads only active, live, paid club purchases and both opt-outs", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20270126120000_member_update_sends.sql"), "utf8");
    for (const rule of ["e.revoked_at is null", "e.starts_at <= now()", "e.ends_at is null or e.ends_at > now()", "pu.livemode = true", "pu.status in ('paid', 'active')", "pu.refunded = false", "pu.canceled = false", "'booker-stock-club'", "'bsc-inner-circle'", "p.promo_opted_out_at is not null", "w.unsubscribed_at is not null", "primary key (update_key, person_id)", "unique (update_key, email_hash)"])
      expect(sql).toContain(rule);
    const down = readFileSync(join(process.cwd(), "supabase/rollbacks/20270126120000_member_update_sends.down.sql"), "utf8");
    expect(down).toContain("drop function if exists public.member_update_club_candidates()");
    expect(down).toContain("drop table if exists public.member_update_sends");
  });
});

// ---------- an in-memory store with the table's rules (one row per person and per address for an update) ----------

function memoryStore(people: MemberUpdateCandidate[]) {
  const rows: (MemberUpdateSendRow & { update_key: string; version: string; click_id: string; error: string | null; attempts: number; clicked_at: string | null })[] = [];
  let n = 0;
  const store: MemberUpdateStore & { rows: typeof rows; people: MemberUpdateCandidate[] } = {
    rows,
    people,
    async candidates() {
      return structuredClone(store.people);
    },
    async sends(key) {
      return rows.filter((r) => r.update_key === key).map(({ person_id, email_hash, status }) => ({ person_id, email_hash, status }));
    },
    async claim(row) {
      const mine = rows.find((r) => r.update_key === row.update_key && r.person_id === row.person_id);
      if (mine) {
        if (mine.status !== "failed") return null;
        mine.status = "pending";
        mine.error = null;
        mine.attempts += 1;
        return { clickId: mine.click_id };
      }
      if (rows.some((r) => r.update_key === row.update_key && r.email_hash === row.email_hash)) return null;
      const click_id = `22222222-2222-4222-8222-${String(++n).padStart(12, "0")}`;
      rows.push({ ...row, status: "pending", click_id, error: null, attempts: 1, clicked_at: null });
      return { clickId: click_id };
    },
    async finish(key, personId, status, error) {
      const row = rows.find((r) => r.update_key === key && r.person_id === personId)!;
      row.status = status;
      row.error = error;
    },
    async release(key, personId) {
      const at = rows.findIndex((r) => r.update_key === key && r.person_id === personId && r.status === "pending");
      if (at >= 0) rows.splice(at, 1);
    },
    async recordClick(clickId, atIso) {
      const row = rows.find((r) => r.click_id === clickId);
      if (row && !row.clicked_at) row.clicked_at = atIso;
      return Boolean(row);
    },
  };
  return store;
}

const linkFor: MemberUpdateLinkMaker = async (key, who, clickId) => ({ link: memberUpdateClickUrl("https://chat.robbooker.com", key, clickId, null), oneTap: false, unsubscribe: { url: `https://chat.robbooker.com/members/unsubscribe?t=${who.person_id}`, oneClickUrl: `https://chat.robbooker.com/api/members/unsubscribe?t=${who.person_id}` } });
function outbox(failFor: (mail: Mail) => string | null = () => null) {
  const sent: Mail[] = [];
  const mailer = async (mail: Mail) => {
    const error = failFor(mail);
    if (error) return { ok: false, error };
    sent.push(mail);
    return { ok: true };
  };
  return { sent, mailer };
}
const PEOPLE = [person(1, "one@example.com"), person(2, "two@example.com", { inner_circle: true }), person(3, "TWO@example.com"), person(4, "three@example.com", { opted_out: true }), person(5, "four@example.com")];
const run = (store: MemberUpdateStore, mailer: ReturnType<typeof outbox>["mailer"], extra: Partial<Parameters<typeof runMemberUpdate>[0]> = {}) => runMemberUpdate({ key: KEY, store, mailer, linkFor, pauseMs: 0, confirm: KEY, ...extra });

describe("sending a member update", () => {
  it("a dry run counts and sends nothing, writes nothing, and needs no confirmation", async () => {
    const store = memoryStore(PEOPLE);
    const box = outbox();
    const result = await run(store, box.mailer, { dry: true, confirm: null });
    expect(result).toMatchObject({ dry: true, club: 2, innerCircle: 1, total: 3, due: 3, sent: 0, excluded: { optedOut: 1, duplicates: 1, noEmail: 0 } });
    expect(box.sent).toHaveLength(0);
    expect(store.rows).toHaveLength(0);
    expect(JSON.stringify(result)).not.toMatch(/@|Member/);
  });

  it("refuses a real send without the exact confirmation, before reading anything", async () => {
    const box = outbox();
    for (const confirm of [undefined, null, "", "yes", "free-willy", `${KEY} `]) {
      const store = memoryStore(PEOPLE);
      let read = false;
      store.candidates = async () => ((read = true), []);
      await expect(runMemberUpdate({ key: KEY, store, mailer: box.mailer, linkFor, confirm })).rejects.toThrow("send_not_confirmed");
      expect(read).toBe(false);
    }
    expect(box.sent).toHaveLength(0);
    await expect(runMemberUpdate({ key: "other-update", store: memoryStore([]), mailer: box.mailer, linkFor, confirm: "other-update" })).rejects.toThrow("unknown_member_update");
  });

  it("sends each person their version once, and a second run sends nothing", async () => {
    const store = memoryStore(PEOPLE);
    const box = outbox();
    const first = await run(store, box.mailer);
    expect(first).toMatchObject({ sent: 3, failed: 0, skipped: 0, stopped: null });
    expect(box.sent.map((m) => m.to).sort()).toEqual(["four@example.com", "one@example.com", "two@example.com"]);
    const ic = box.sent.find((m) => m.to === "two@example.com")!;
    expect(ic.text).toContain("January 1: Big Trades.");
    expect(box.sent.find((m) => m.to === "one@example.com")!.text).not.toContain("Big Trades");
    expect(ic.idempotencyKey).toBe(memberUpdateIdempotencyKey(KEY, id(2)));
    expect(ic.headers?.["List-Unsubscribe"]).toBe(`<https://chat.robbooker.com/api/members/unsubscribe?t=${id(2)}>`);
    expect(store.rows.map((r) => r.status)).toEqual(["sent", "sent", "sent"]);

    const second = await run(store, box.mailer);
    expect(second).toMatchObject({ alreadySent: 3, due: 0, sent: 0 });
    expect(box.sent).toHaveLength(3);
  });

  it("does not send again to an address already sent under another people row, or to a row in flight", async () => {
    const store = memoryStore(PEOPLE);
    const box = outbox();
    await run(store, box.mailer);
    // The Inner Circle row goes away; the same address is now only on its other row.
    store.people = PEOPLE.filter((p) => p.person_id !== id(2));
    store.people.push(person(6, "new@example.com"));
    const again = await run(store, box.mailer);
    expect(again).toMatchObject({ due: 1, sent: 1 });
    expect(box.sent.filter((m) => m.to.toLowerCase() === "two@example.com")).toHaveLength(1);

    const stuck = memoryStore([person(1, "one@example.com")]);
    stuck.rows.push({ update_key: KEY, person_id: id(1), email_hash: memberUpdateEmailHash("one@example.com"), version: "club", status: "pending", click_id: id(99), error: null, attempts: 1, clicked_at: null });
    const other = outbox();
    expect(await run(stuck, other.mailer)).toMatchObject({ pending: 1, due: 0, sent: 0 });
    expect(other.sent).toHaveLength(0);
  });

  it("records a failed send with its error (no address in it) and retries it on the next run only", async () => {
    const store = memoryStore(PEOPLE);
    const failing = outbox((mail) => (mail.to === "one@example.com" ? "resend_500 for one@example.com" : null));
    const first = await run(store, failing.mailer);
    expect(first).toMatchObject({ sent: 2, failed: 1 });
    const row = store.rows.find((r) => r.person_id === id(1))!;
    expect(row).toMatchObject({ status: "failed", error: "resend_500 for [email]" });

    const box = outbox();
    const second = await run(store, box.mailer);
    expect(second).toMatchObject({ alreadySent: 2, due: 1, sent: 1, failed: 0 });
    expect(box.sent.map((m) => m.to)).toEqual(["one@example.com"]);
    expect(row).toMatchObject({ status: "sent", attempts: 2, error: null });
  });

  it("stops when rate limited (the claim is released) and after five failures in a row", async () => {
    const store = memoryStore(PEOPLE);
    const limited = await run(store, outbox(() => "resend_429").mailer);
    expect(limited).toMatchObject({ sent: 0, failed: 0, stopped: "rate_limited" });
    expect(store.rows).toHaveLength(0);

    const many = memoryStore(Array.from({ length: 8 }, (_, i) => person(i + 1, `m${i}@example.com`)));
    const down = await run(many, outbox(() => "resend_500").mailer);
    expect(down).toMatchObject({ failed: 5, stopped: "failures" });
    expect(many.rows).toHaveLength(5);
  });

  it("never sends without the member's opt-out link", async () => {
    const store = memoryStore([person(1, "one@example.com")]);
    const box = outbox();
    const result = await run(store, box.mailer, { linkFor: async (key, who, clickId) => ({ ...(await linkFor(key, who, clickId)), unsubscribe: null }) });
    expect(result).toMatchObject({ sent: 0, failed: 1 });
    expect(box.sent).toHaveLength(0);
    expect(store.rows[0]).toMatchObject({ status: "failed", error: "unsubscribe_link_not_configured" });
  });
});

describe("the command line", () => {
  it("defaults to a dry run", () => {
    expect(parseMemberUpdateArgs([KEY])).toEqual({ ok: true, key: KEY, mode: "dry-run" });
    expect(parseMemberUpdateArgs([KEY, "--dry-run"])).toEqual({ ok: true, key: KEY, mode: "dry-run" });
    expect(parseMemberUpdateArgs([KEY, "--test-to-liz"])).toEqual({ ok: true, key: KEY, mode: "test-to-liz", label: null });
    expect(parseMemberUpdateArgs([KEY, "--test-to-liz", "--test-label", "v2"])).toEqual({ ok: true, key: KEY, mode: "test-to-liz", label: "v2" });
    for (const argv of [[KEY, "--test-label", "v2"], [KEY, "--test-to-liz", "--test-label"], [KEY, "--test-to-liz", "--test-label", "a b"], [KEY, "--send", "--confirm-send", KEY, "--test-label", "v2"]]) expect(parseMemberUpdateArgs(argv).ok).toBe(false);
  });

  it("refuses --send unless --confirm-send names the same update", () => {
    expect(parseMemberUpdateArgs([KEY, "--send", "--confirm-send", KEY])).toEqual({ ok: true, key: KEY, mode: "send", confirm: KEY });
    expect(parseMemberUpdateArgs(["--confirm-send", KEY, "--send", KEY])).toEqual({ ok: true, key: KEY, mode: "send", confirm: KEY });
    for (const argv of [[KEY, "--send"], [KEY, "--send", "--confirm-send"], [KEY, "--send", "--confirm-send", "yes"], [KEY, "--send", "--confirm-send", "free-willy"], ["--send", "--confirm-send", KEY]]) {
      const parsed = parseMemberUpdateArgs(argv);
      expect(parsed.ok).toBe(false);
    }
    expect(parseMemberUpdateArgs([KEY, "--confirm-send", KEY]).ok).toBe(false);
    expect(parseMemberUpdateArgs([KEY, "--send", "--dry-run", "--confirm-send", KEY]).ok).toBe(false);
    expect(parseMemberUpdateArgs([KEY, "--send", "--test-to-liz", "--confirm-send", KEY]).ok).toBe(false);
    expect(parseMemberUpdateArgs([KEY, "--force"]).ok).toBe(false);
    expect(parseMemberUpdateArgs(["nope"]).ok).toBe(false);
    expect(parseMemberUpdateArgs([]).ok).toBe(false);
  });

  it("the test copies: two emails to the one reviewer, prefixed, with nothing tracked", async () => {
    const box = outbox();
    const results = await sendMemberUpdateTests(KEY, "reviewer@example.com", box.mailer);
    expect(results).toEqual([{ version: "club", ok: true }, { version: "inner-circle", ok: true }]);
    expect(box.sent.map((m) => m.to)).toEqual(["reviewer@example.com", "reviewer@example.com"]);
    expect(box.sent.map((m) => m.subject)).toEqual(["[TEST 1 of 2: Booker Stock Club] My trading indicator is ready for you.", "[TEST 2 of 2: Inner Circle] My trading indicator is ready for you."]);
    expect(box.sent[0].text).not.toContain("Big Trades");
    expect(box.sent[1].text).toContain("January 16: Inner Circle Q&A.");
    for (const mail of box.sent) {
      expect(mail.text).toContain("Get the Free Willy Indicator: https://chat.robbooker.com/login?next=%2Fchat%3Fpage%3Dfree-willy");
      expect(mail.headers).toBeUndefined();
      expect(mail.idempotencyKey).toBeUndefined();
      expect(mail.tag.endsWith("-test")).toBe(true);
    }
    const round2 = outbox();
    await sendMemberUpdateTests(KEY, "reviewer@example.com", round2.mailer, "v2");
    expect(round2.sent.map((m) => m.subject)).toEqual(["[TEST 1 of 2, v2: Booker Stock Club] My trading indicator is ready for you.", "[TEST 2 of 2, v2: Inner Circle] My trading indicator is ready for you."]);
  });
});
