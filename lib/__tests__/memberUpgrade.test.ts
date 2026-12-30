import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ChatUpgrade from "@/components/members/ChatUpgrade";
import { parseJoinNext } from "@/lib/members/doors";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatEntitlements } from "@/lib/chatAccess";
import { CHAT_APPS, INNER_CIRCLE_UPGRADE_ROW } from "@/lib/chatApps";
import { BOTH_YEARLY_PRICES_LINE, INNER_CIRCLE_ON_TOP_LINE, clubPricing } from "@/lib/members/clubPricing";
import { UPGRADE_LINK_FROM_APP } from "@/lib/members/welcome";
import { CLUB_PAYMENT_LINK, UPGRADE_PAYMENT_LINK, canSeeUpgradeRow, parseUpgradeRef, parseUpgradeSource, upgradeReference, upgradeView, upgradeViewForChatUser, memberPersonIdForChatUser } from "@/lib/members/upgrade";

// The Inner Circle upgrade page's decision and its Stripe reference (Liz, 12-18).
const PERSON = "3f2b6c1e-8a4d-4c7e-9b1a-2d5e6f7a8b9c";
const CLUB = ["club-room", "gainers", "reader"];
// Before the yearly prices: what the page sold until midnight Central going into January 1.
const ONCE = { price: "$99", yearly: false };
const JOIN_ONCE = { state: "join_first", joinUrl: CLUB_PAYMENT_LINK, price: "$1", yearly: false };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-12-30T12:00:00Z");
});
afterEach(() => void vi.useRealTimers());

describe("the upgrade page's decision", () => {
  it("an Inner Circle holder sees no buy button", () => {
    expect(upgradeView({ signedIn: true, keys: [...CLUB, "bsc-inner-circle"], personId: PERSON, source: "app" })).toEqual({ state: "already" });
    expect(upgradeView({ signedIn: true, keys: ["bsc-inner-circle"], personId: null, source: "email" })).toEqual({ state: "already" });
  });
  it("a club member gets the Inner Circle-only link carrying only their record id and the source", () => {
    const view = upgradeView({ signedIn: true, keys: CLUB, personId: PERSON, source: "email" });
    expect(view).toEqual({ state: "buy", buyUrl: `${UPGRADE_PAYMENT_LINK}?client_reference_id=icup_${PERSON}_email`, ...ONCE });
  });
  it("not a club member, or no member record: join the club first ($1 link)", () => {
    expect(upgradeView({ signedIn: true, keys: ["gainers"], personId: PERSON, source: "app" })).toEqual(JOIN_ONCE);
    expect(upgradeView({ signedIn: true, keys: CLUB, personId: null, source: "app" })).toEqual(JOIN_ONCE);
  });
  it("from midnight Central into January 1 the one-time links are gone from the page, and without yearly links nobody is asked to pay", () => {
    const at = (iso: string, keys = CLUB) => upgradeView({ signedIn: true, keys, personId: PERSON, source: "app", now: new Date(iso) });
    expect(at("2027-01-01T05:59:59.999Z")).toMatchObject({ state: "buy", ...ONCE });
    const now = new Date("2027-01-01T06:00:00Z");
    const { clubLink, upgradeLink } = clubPricing(now);
    expect([clubLink, upgradeLink]).not.toContain(CLUB_PAYMENT_LINK);
    expect([clubLink, upgradeLink]).not.toContain(UPGRADE_PAYMENT_LINK);
    expect(at(now.toISOString())).toEqual(upgradeLink ? { state: "buy", buyUrl: `${upgradeLink}?client_reference_id=icup_${PERSON}_app`, price: "$299 a year", yearly: true } : { state: "soon" });
    expect(at(now.toISOString(), ["gainers"])).toEqual(clubLink ? { state: "join_first", joinUrl: clubLink, price: "$99 a year", yearly: true } : { state: "soon" });
    expect(at(now.toISOString(), [...CLUB, "bsc-inner-circle"])).toEqual({ state: "already" });
  });
  it("says beside the yearly price that the Inner Circle comes on top of the club, and says nothing of it before", () => {
    const page = (view: ReturnType<typeof upgradeView>) => renderToStaticMarkup(createElement(ChatUpgrade, { view, initialTheme: null, accountId: PERSON, items: [] }));
    const buy = { state: "buy", buyUrl: "https://example.test/upgrade" } as const, join = { state: "join_first", joinUrl: "https://example.test/club" } as const;
    expect(page({ ...buy, price: "$299 a year", yearly: true })).toContain(INNER_CIRCLE_ON_TOP_LINE);
    expect(page({ ...join, price: "$99 a year", yearly: true })).toContain(BOTH_YEARLY_PRICES_LINE);
    for (const html of [page({ ...buy, ...ONCE }), page({ ...join, price: "$1", yearly: false })]) expect(html).not.toMatch(/a year|in addition|active club membership/);
  });
  it("signed out: sign in, and both an email-code sign-in and a Rob Booker account come back to the page with its source", () => {
    expect(upgradeView({ signedIn: false, keys: [], personId: null, source: "email" })).toEqual({
      state: "sign_in",
      signInUrl: "/login?next=%2Fchat%2Fupgrade%3Fsrc%3Demail",
      emailSignInUrl: "/join/club?next=%2Fchat%2Fupgrade%3Fsrc%3Demail",
    });
    expect(upgradeView({ signedIn: false, keys: [], personId: null, source: "app" })).toMatchObject({ emailSignInUrl: "/join/club?next=%2Fchat%2Fupgrade%3Fsrc%3Dapp" });
    // What the club door reads back from those links is exactly the allow-listed page.
    for (const source of ["app", "email"] as const) {
      const view = upgradeView({ signedIn: false, keys: [], personId: null, source });
      if (view.state !== "sign_in") throw new Error("sign_in expected");
      expect(parseJoinNext(new URL(view.emailSignInUrl, "https://chat.robbooker.com").searchParams.get("next"))).toBe(`/chat/upgrade?src=${source}`);
    }
  });
  it("?src= takes only 'email'; anything else is 'app'", () => {
    expect(parseUpgradeSource("email")).toBe("email");
    for (const value of [undefined, "app", "checkout", "EMAIL", ["email"], "x"]) expect(parseUpgradeSource(value)).toBe("app");
  });
});

describe("the upgrade reference", () => {
  it("round-trips and refuses anything else (webinar UUIDs stay webinar links)", () => {
    expect(parseUpgradeRef(upgradeReference(PERSON, "app"))).toEqual({ personId: PERSON, source: "app" });
    expect(parseUpgradeRef(` ICUP_${PERSON.toUpperCase()}_EMAIL `)).toEqual({ personId: PERSON, source: "email" });
    for (const value of [PERSON, `icup_${PERSON}_checkout`, `icup_${PERSON}`, `icup_not-a-uuid_app`, `icup_${PERSON}_app_x`, null, 42]) expect(parseUpgradeRef(value)).toBeNull();
    expect(upgradeReference(PERSON, "email").length).toBeLessThanOrEqual(200); // Stripe's limit
  });
});

describe("the club door's return page (?next=)", () => {
  it("takes only the upgrade page with src=app or src=email, as exact strings", () => {
    expect(parseJoinNext("/chat/upgrade?src=email")).toBe("/chat/upgrade?src=email");
    expect(parseJoinNext("/chat/upgrade?src=app")).toBe("/chat/upgrade?src=app");
  });
  it("refuses off-site, absolute, scheme, protocol-relative, encoded and look-alike values", () => {
    for (const bad of [
      "https://evil.example/chat/upgrade?src=email",
      "http://chat.robbooker.com/chat/upgrade?src=email",
      "//evil.example/chat/upgrade?src=email",
      "/\\evil.example/chat/upgrade?src=email",
      "\\\\evil.example",
      "javascript:alert(1)",
      "/chat/upgrade",
      "/chat/upgrade?src=checkout",
      "/chat/upgrade?src=email&next=https://evil.example",
      "/chat/upgrade?src=email#x",
      "/chat/upgrade/?src=email",
      "/chat/upgrade?src=EMAIL",
      " /chat/upgrade?src=email",
      "%2Fchat%2Fupgrade%3Fsrc%3Demail",
      "/chat?room=club",
      "/admin/members",
      "",
      null,
      undefined,
      ["/chat/upgrade?src=email"],
      42,
    ]) {
      expect(parseJoinNext(bad)).toBeNull();
    }
  });
});

// The "Upgrade to Inner Circle" row in the sidebar's Apps: shown exactly when the page would show its buy button.
describe("who sees the upgrade row in Apps", () => {
  /** A stand-in member_people table: `linked` answers the chat-account lookup, `byEmail` the email one. */
  function fakeDb(rows: { linked?: string | null; byEmail?: string | null; fail?: boolean }) {
    const calls: string[] = [];
    const db = {
      from: () => ({
        select: () => ({
          eq: (column: string) => ({
            maybeSingle: async () => {
              calls.push(column);
              if (rows.fail) return { data: null, error: { message: "down" } };
              const id = column === "chat_account_id" ? rows.linked : rows.byEmail;
              return { data: id ? { id } : null, error: null };
            },
          }),
        }),
      }),
    } as unknown as SupabaseClient;
    return { open: () => db, calls };
  }
  const user = { id: "acct-1", email: "member@example.test" };
  const auth = (member: string[] | undefined, extra: Partial<ChatEntitlements> = {}) => ({ user, access: { longboard: false, shortscout: false, admin: false, member, ...extra } as ChatEntitlements });

  it("a club member without the Inner Circle sees it", async () => {
    expect(await canSeeUpgradeRow(auth(CLUB), fakeDb({ linked: PERSON }).open)).toBe(true);
    // Found by email: only when the sign-in confirms that email is its own.
    expect(await canSeeUpgradeRow(auth(CLUB), fakeDb({ byEmail: PERSON }).open, async () => true)).toBe(true);
    expect(await canSeeUpgradeRow(auth(CLUB), fakeDb({ byEmail: PERSON }).open, async () => false)).toBe(false);
    expect(await canSeeUpgradeRow(auth(CLUB), fakeDb({ byEmail: PERSON }).open)).toBe(false);
  });
  it("an Inner Circle holder does not, and their member record is never read", async () => {
    const db = fakeDb({ linked: PERSON });
    expect(await canSeeUpgradeRow(auth([...CLUB, "bsc-inner-circle"]), db.open)).toBe(false);
    expect(await canSeeUpgradeRow(auth(["bsc-inner-circle"]), db.open)).toBe(false);
    expect(db.calls).toEqual([]);
  });
  it("someone who is not a club member does not, whatever else they hold", async () => {
    const db = fakeDb({ linked: PERSON });
    for (const member of [undefined, [], ["gainers"], ["ic"], ["rockwell"], ["public-webinar"]]) expect(await canSeeUpgradeRow(auth(member), db.open)).toBe(false);
    // Longboard, Mastermind and admin flags alone are not a club membership, as on the page.
    expect(await canSeeUpgradeRow(auth(undefined, { longboard: true, shortscout: true, admin: true }), db.open)).toBe(false);
    expect(db.calls).toEqual([]);
  });
  it("someone who already gets the Inner Circle another way does not, even as a club member without it (the page itself is unchanged)", async () => {
    const db = fakeDb({ linked: PERSON });
    // A Longboard member holding club-room without bsc-inner-circle: no row.
    expect(await canSeeUpgradeRow(auth(CLUB, { longboard: true }), db.open)).toBe(false);
    expect(await canSeeUpgradeRow(auth(CLUB, { shortscout: true }), db.open)).toBe(false);
    expect(await canSeeUpgradeRow(auth(CLUB, { admin: true }), db.open)).toBe(false);
    expect(db.calls).toEqual([]);
    // The lower paid ShortScout tier does not have the Inner Circle apps, so a club member there still sees it.
    expect(await canSeeUpgradeRow(auth(CLUB, { shortscoutMember: true }), db.open)).toBe(true);
    // The page keeps its own rule for them.
    expect(await upgradeViewForChatUser(auth(CLUB, { longboard: true }), db.open, "app")).toMatchObject({ state: "buy" });
  });
  it("a bot never does, and a club member with no member record (or no database) does not: the page would not sell to them", async () => {
    expect(await canSeeUpgradeRow(auth(CLUB, { botRooms: ["club"] }), fakeDb({ linked: PERSON }).open)).toBe(false);
    expect(await canSeeUpgradeRow(auth(CLUB), fakeDb({}).open)).toBe(false);
    expect(await canSeeUpgradeRow(auth(CLUB), fakeDb({ fail: true }).open)).toBe(false);
    expect(await canSeeUpgradeRow(auth(CLUB), () => null)).toBe(false);
  });
  it("is the page's own decision: the same sign-in gets the buy button there", async () => {
    expect(await upgradeViewForChatUser(auth(CLUB), fakeDb({ linked: PERSON }).open, "email")).toEqual({ state: "buy", buyUrl: `${UPGRADE_PAYMENT_LINK}?client_reference_id=icup_${PERSON}_email`, ...ONCE });
    expect(await upgradeViewForChatUser(auth([...CLUB, "bsc-inner-circle"]), fakeDb({}).open, "app")).toEqual({ state: "already" });
    expect(await upgradeViewForChatUser(auth(["gainers"]), fakeDb({}).open, "app")).toEqual(JOIN_ONCE);
    expect(await upgradeViewForChatUser(null, fakeDb({}).open, "app")).toMatchObject({ state: "sign_in" });
  });
  describe("matching a Rob Booker account to its member record by email", () => {
    const lb = () => auth(CLUB, { longboard: true });
    it("the record linked to the chat account is used as before, and the sign-in is not asked", async () => {
      const same = vi.fn(async () => false);
      const db = fakeDb({ linked: PERSON, byEmail: "9a9a9a9a-0000-4000-8000-000000000000" });
      expect(await memberPersonIdForChatUser(db.open(), user, same)).toBe(PERSON);
      expect(same).not.toHaveBeenCalled();
      expect(db.calls).toEqual(["chat_account_id"]);
    });
    it("the email is matched when it is the one the account signs in with, and the page sells to that record", async () => {
      const same = vi.fn(async () => true);
      const db = fakeDb({ byEmail: PERSON });
      expect(await memberPersonIdForChatUser(db.open(), user, same)).toBe(PERSON);
      expect(same).toHaveBeenCalledWith(user);
      expect(db.calls).toEqual(["chat_account_id", "email"]);
      expect(await upgradeViewForChatUser(lb(), fakeDb({ byEmail: PERSON }).open, "app", same)).toEqual({ state: "buy", buyUrl: `${UPGRADE_PAYMENT_LINK}?client_reference_id=icup_${PERSON}_app`, ...ONCE });
    });
    it("an email the sign-in does not vouch for is never matched, and the record under it is never read", async () => {
      for (const same of [async () => false, async () => Promise.reject(new Error("sign-in service down")), undefined]) {
        const db = fakeDb({ byEmail: PERSON });
        expect(await memberPersonIdForChatUser(db.open(), user, same)).toBeNull();
        expect(db.calls).toEqual(["chat_account_id"]);
        // No buy link is made for another record: the page falls back to its no-record answer.
        expect(await upgradeViewForChatUser(lb(), fakeDb({ byEmail: PERSON }).open, "app", same)).toEqual(JOIN_ONCE);
      }
    });
    it("a sign-in with no email (an email-code or ShortScout sign-in) is never matched by email, whatever the check says", async () => {
      const same = vi.fn(async () => true);
      const db = fakeDb({ byEmail: PERSON });
      expect(await memberPersonIdForChatUser(db.open(), { id: "acct-1", email: "" }, same)).toBeNull();
      expect(same).not.toHaveBeenCalled();
      expect(db.calls).toEqual(["chat_account_id"]);
    });
    it("the upgrade page passes the real check", async () => {
      const { readFileSync } = await import("node:fs");
      const page = readFileSync("app/chat/upgrade/page.tsx", "utf8");
      expect(page).toMatch(/upgradeViewForChatUser\([^;]*,\s*profileEmailIsSignInEmail\)/);
      expect(page).toContain('import { profileEmailIsSignInEmail } from "@/lib/auth";');
    });
  });
  it("the row links to the upgrade page, names no price, and is not an app with a pane", () => {
    expect(INNER_CIRCLE_UPGRADE_ROW.href).toBe(UPGRADE_LINK_FROM_APP);
    expect(INNER_CIRCLE_UPGRADE_ROW.label).toBe("Upgrade to Inner Circle");
    expect(INNER_CIRCLE_UPGRADE_ROW.label).not.toMatch(/[$\d\u2014]/);
    expect(CHAT_APPS.some((app) => (app.id as string) === INNER_CIRCLE_UPGRADE_ROW.id)).toBe(false);
  });
});
