// The club's two web pages (the welcome-link page and the /join/club door) show Rob's eight club
// items in the welcome email's words (clubItems), and for a person the page knows: the Inner Circle
// items for a holder, or a small upgrade link for a club-only member (membershipExtras).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ClubWelcome from "@/components/members/ClubWelcome";
import JoinClub from "@/components/members/JoinClub";
import { JOIN_DOORS } from "@/lib/members/doors";
import { clubItems, innerCircleItems, membershipExtras } from "@/lib/members/welcome";

const items = clubItems();
const IC_LEAD = "And because you\u2019re in the Inner Circle, you also get:";
const UPGRADE = '<a href="/chat/upgrade?src=app" data-upgrade-link="true">Upgrade to the Inner Circle <span aria-hidden="true">→</span></a>';
const li = (item: { title: string; detail: string }) => `<li><strong>${item.title.replace(/&/g, "&amp;")}</strong> ${item.detail.replace(/&/g, "&amp;").replace(/'/g, "&#x27;").replace(/’/g, "’")}</li>`;

describe("the list", () => {
  it("is Rob's eight club items, bold name then sentence, as in Email 01", () => {
    expect(items).toHaveLength(8);
    expect(items[0]).toEqual({ title: "The #1 Stock of the Day.", detail: "My top stock to watch before the market opens, every trading day." });
    expect(items[7].title).toBe("January 30\u201331 Online Trading Workshop.");
    expect(items.map((item) => item.title)).not.toContain("Booker App Access.");
    expect(innerCircleItems()).toHaveLength(6); // Liz's final list (12-18): no brokerage item
  });
  it("extras: Inner Circle items for a holder, the upgrade link for a club-only member, nothing otherwise", () => {
    expect(membershipExtras(["bsc-inner-circle", "club-room"])).toEqual({ innerCircle: innerCircleItems(), upgradeHref: null });
    expect(membershipExtras(["club-room", "gainers", "reader"])).toEqual({ innerCircle: null, upgradeHref: "/chat/upgrade?src=app" });
    expect(membershipExtras(["gainers"])).toEqual({ innerCircle: null, upgradeHref: null });
    expect(membershipExtras(null)).toEqual({ innerCircle: null, upgradeHref: null });
  });
});

describe("the club welcome-link page", () => {
  it("lists the club items, then the one-tap line; nothing more for an unknown visitor", () => {
    const html = renderToStaticMarkup(createElement(ClubWelcome, { token: "abc", initialState: "ready", fontClass: "f", items }));
    expect(html).toContain("Your membership comes with:</p>");
    for (const item of items) expect(html).toContain(li(item));
    expect(html.indexOf("Online Trading Workshop.")).toBeGreaterThan(-1);
    expect(html.indexOf("Online Trading Workshop.")).toBeLessThan(html.indexOf("One tap and you"));
    expect(html).not.toContain("Inner Circle");
    expect(html).not.toContain("Trading Desk");
  });
  it("an Inner Circle member also sees the Inner Circle items; a club-only member the upgrade link", () => {
    const ic = renderToStaticMarkup(createElement(ClubWelcome, { token: "abc", initialState: "ready", fontClass: "f", items, ...membershipExtras(["club-room", "bsc-inner-circle"]) }));
    expect(ic).toContain(IC_LEAD);
    for (const item of innerCircleItems()) expect(ic).toContain(`<strong>${item.title.replace(/&/g, "&amp;")}</strong>`);
    expect(ic).not.toContain("Upgrade to the Inner Circle");
    const club = renderToStaticMarkup(createElement(ClubWelcome, { token: "abc", initialState: "ready", fontClass: "f", items, ...membershipExtras(["club-room"]) }));
    expect(club).toContain(UPGRADE);
    expect(club).not.toContain(IC_LEAD);
  });
});

describe("the /join/club door", () => {
  it("has a lead, the club items, then the sign-in line", () => {
    expect(JOIN_DOORS.club.lead).toBe("Your membership comes with:");
    expect(JOIN_DOORS.club.leadAfter).toBe("Sign in once with the email you bought with.");
    const html = renderToStaticMarkup(createElement(JoinClub, { sessionId: null, initialEmail: null, fontClass: "f", leadItems: items }));
    for (const item of items) expect(html).toContain(li(item));
    expect(html.indexOf("Your membership comes with:")).toBeLessThan(html.indexOf("The #1 Stock of the Day."));
    expect(html.indexOf("Online Trading Workshop.")).toBeGreaterThan(-1);
    expect(html.indexOf("Online Trading Workshop.")).toBeLessThan(html.indexOf("Sign in once with the email you bought with."));
    const ic = renderToStaticMarkup(createElement(JoinClub, { sessionId: null, initialEmail: null, fontClass: "f", leadItems: items, ...membershipExtras(["bsc-inner-circle"]) }));
    expect(ic).toContain(IC_LEAD);
  });
  it("leaves the other doors' leads alone (no list, no extra line)", () => {
    for (const door of ["rockwell", "ic", "public"] as const) {
      expect(JOIN_DOORS[door].leadAfter).toBeUndefined();
      const html = renderToStaticMarkup(createElement(JoinClub, { door, sessionId: null, initialEmail: null, fontClass: "f" }));
      expect(html).toContain(JOIN_DOORS[door].lead.replace(/'/g, "&#x27;"));
      expect(html).not.toContain("Your membership comes with:");
    }
  });
});
