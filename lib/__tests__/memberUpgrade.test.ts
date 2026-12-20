import { describe, expect, it } from "vitest";
import { parseJoinNext } from "@/lib/members/doors";
import { CLUB_PAYMENT_LINK, UPGRADE_PAYMENT_LINK, parseUpgradeRef, parseUpgradeSource, upgradeBuyUrl, upgradeReference, upgradeView } from "@/lib/members/upgrade";

// The Inner Circle upgrade page's decision and its Stripe reference (Liz, 12-18).
const PERSON = "3f2b6c1e-8a4d-4c7e-9b1a-2d5e6f7a8b9c";
const CLUB = ["club-room", "gainers", "reader"];

describe("the upgrade page's decision", () => {
  it("an Inner Circle holder sees no buy button", () => {
    expect(upgradeView({ signedIn: true, keys: [...CLUB, "bsc-inner-circle"], personId: PERSON, source: "app" })).toEqual({ state: "already" });
    expect(upgradeView({ signedIn: true, keys: ["bsc-inner-circle"], personId: null, source: "email" })).toEqual({ state: "already" });
  });
  it("a club member gets the Inner Circle-only link carrying only their record id and the source", () => {
    const view = upgradeView({ signedIn: true, keys: CLUB, personId: PERSON, source: "email" });
    expect(view).toEqual({ state: "buy", buyUrl: `${UPGRADE_PAYMENT_LINK}?client_reference_id=icup_${PERSON}_email` });
    expect(upgradeBuyUrl(PERSON, "app")).toBe(`${UPGRADE_PAYMENT_LINK}?client_reference_id=icup_${PERSON}_app`);
  });
  it("not a club member, or no member record: join the club first ($1 link)", () => {
    expect(upgradeView({ signedIn: true, keys: ["gainers"], personId: PERSON, source: "app" })).toEqual({ state: "join_first", joinUrl: CLUB_PAYMENT_LINK });
    expect(upgradeView({ signedIn: true, keys: CLUB, personId: null, source: "app" })).toEqual({ state: "join_first", joinUrl: CLUB_PAYMENT_LINK });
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
