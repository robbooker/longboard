// The club's two web pages (the welcome-link page and the /join/club door) show the same list of
// what the membership opens as the welcome email (clubMembershipItems, worked out on the server).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ClubWelcome from "@/components/members/ClubWelcome";
import JoinClub from "@/components/members/JoinClub";
import { JOIN_DOORS } from "@/lib/members/doors";
import { clubMembershipItems } from "@/lib/members/welcome";

const items = clubMembershipItems({ TRADING_DESK_AUDIENCE: "members" });
const OLD = "the Gainers room, the Gainers Table, the News Feed, the Reader and the Booker Stock Club room";
const escape = (value: string) => value.replace(/'/g, "&#x27;");

describe("the club welcome-link page", () => {
  it("lists everything the membership opens, then the one-tap line", () => {
    const html = renderToStaticMarkup(createElement(ClubWelcome, { token: "abc", initialState: "ready", fontClass: "f", items }));
    expect(html).toContain("Your membership comes with:</p>");
    expect(html).toContain("<li>The Booker Stock Club room, with the stock alerts posted each trading morning</li>");
    for (const item of items) expect(html).toContain(`<li>${escape(item)}</li>`);
    expect(html).toContain("The Trading Desk, where you can connect your TradeZero account and trade directly from the chat");
    expect(html.indexOf("Our weekly Crossword")).toBeLessThan(html.indexOf("One tap and you"));
    expect(html).not.toContain(OLD);
  });
});

describe("the /join/club door", () => {
  it("has a lead, the list from the server, then the sign-in line", () => {
    expect(JOIN_DOORS.club.lead).toBe("Your membership comes with:");
    expect(JOIN_DOORS.club.leadAfter).toBe("Sign in once with the email you bought with.");
    const html = renderToStaticMarkup(createElement(JoinClub, { sessionId: null, initialEmail: null, fontClass: "f", leadItems: items }));
    for (const item of items) expect(html).toContain(`<li>${escape(item)}</li>`);
    expect(html.indexOf("Your membership comes with:")).toBeLessThan(html.indexOf("The Booker Stock Club room, with the stock alerts"));
    expect(html.indexOf("Our weekly Crossword")).toBeLessThan(html.indexOf("Sign in once with the email you bought with."));
    expect(html).not.toContain(OLD);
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
