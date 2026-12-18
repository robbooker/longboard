import { describe, expect, it } from "vitest";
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
  it("signed out: sign in, and a Rob Booker account comes back to the page with its source", () => {
    expect(upgradeView({ signedIn: false, keys: [], personId: null, source: "email" })).toEqual({ state: "sign_in", signInUrl: "/login?next=%2Fchat%2Fupgrade%3Fsrc%3Demail" });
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
