import { describe, expect, it } from "vitest";

// The Calendar of Events as an app: offered on Quad panes and Six cards to exactly the members who
// see its page in the sidebar today, while the sidebar keeps the page's own row (no Apps row).
import { canAccessChatRoom, type ChatEntitlements } from "@/lib/chatAccess";
import { CHAT_APPS, chatAppsIn, isChatAppId, isPageApp, sidebarAppsIn } from "@/lib/chatApps";
import { chatAppsFor } from "@/lib/chatApps.server";
import { CARD_DEFINITIONS, availableCardTypes, quadKeyToCard, validateCardLayout, type CardOptions } from "@/lib/chatCards";
import { canUseChatPages } from "@/lib/chatPages";
import { quadChoices, validateQuadLayout } from "@/lib/chatQuad";

const access = (extra: Partial<ChatEntitlements>): ChatEntitlements => ({ longboard: false, shortscout: false, admin: false, ...extra });
const hasCalendar = async (a: ChatEntitlements, role: "user" | "admin" = "user") =>
  (await chatAppsFor({ user: { id: "acct-cal", role }, access: a })).includes("calendar");

const MEMBERS: Array<[string, ChatEntitlements]> = [
  ["Longboard Boardroom", access({ longboard: true, boardroom: true })],
  ["Longboard basic", access({ longboard: true })],
  ["Longboard admin", access({ longboard: true, boardroom: true, admin: true })],
  ["ShortScout Mastermind", access({ shortscout: true })],
  ["ShortScout other tier", access({ shortscoutMember: true })],
  ["Longboard with entitlements", access({ longboard: true, member: ["gainers", "reader"] })],
];
const NOT_MEMBERS: Array<[string, ChatEntitlements]> = [
  ["club-only buyer", access({ member: ["club-room"] })],
  ["Gainers-only buyer", access({ member: ["gainers"] })],
  ["Reader-only buyer", access({ member: ["reader"] })],
  ["public webinar guest", access({ member: ["public-webinar"] })],
  ["no access", access({})],
  ["bot in Social", access({ botRooms: ["social"] })],
  ["bot with Longboard flags", access({ longboard: true, botRooms: ["social", "main"] })],
];

describe("Calendar of Events app", () => {
  it("is an app named Calendar of Events that opens as its chat page, not as an Apps row", () => {
    expect(isChatAppId("calendar")).toBe(true);
    const [app] = chatAppsIn(["calendar"]);
    expect(app).toEqual(expect.objectContaining({ id: "calendar", label: "Calendar of Events", initials: "CE", chatPageKind: "webinar-calendar" }));
    expect(app.description).toBe("Upcoming webinars and live sessions");
    expect(`${app.label} ${app.description}`).not.toMatch(/—/);
    expect(isPageApp(app)).toBe(true);
    // Every other app keeps its Apps row (the Crossword's is inside Games); the calendar never gets one.
    const all = CHAT_APPS.map((a) => a.id);
    expect(sidebarAppsIn(all).map((a) => a.id)).toEqual(all.filter((id) => id !== "calendar" && id !== "crossword"));
    expect(CHAT_APPS.filter(isPageApp).map((a) => a.id)).toEqual(["calendar"]);
  });

  it("goes to every member who sees the Calendar of Events page today", async () => {
    for (const [label, a] of MEMBERS) expect(await hasCalendar(a, a.admin ? "admin" : "user"), label).toBe(true);
  });

  it("goes to no one who can't see the page (buyers without Social, guests, bots)", async () => {
    for (const [label, a] of NOT_MEMBERS) expect(await hasCalendar(a), label).toBe(false);
  });

  it("follows the page's own rule: the Pages read (canUseChatPages) and the Social room the sidebar checks", async () => {
    for (const [label, a] of [...MEMBERS, ...NOT_MEMBERS]) {
      const seesPage = !a.botRooms && canUseChatPages(a) && canAccessChatRoom(a, "social");
      expect(await hasCalendar(a, a.admin ? "admin" : "user"), label).toBe(seesPage);
    }
  });

  it("can be put on a Six card and a Quad pane by a member who has it, on more than one if they like", () => {
    const options: CardOptions = { rooms: ["social"], conversations: [], gainersTable: false, apps: ["reader", "calendar"] };
    expect(availableCardTypes(options).map((d) => d.type)).toContain("app");
    expect(CARD_DEFINITIONS.app.sources(options)).toEqual([
      { source: "reader", label: "Reader" },
      { source: "calendar", label: "Calendar of Events" },
    ]);
    const card = { type: "app" as const, source: "calendar" };
    expect(validateCardLayout([card, card, null, null, null, null], options)).toEqual([card, card, null, null, null, null]);
    expect(quadKeyToCard("app:calendar")).toEqual(card);

    const choices = quadChoices(["social"], [], ["calendar"]);
    expect(choices.map((c) => c.key)).toEqual(["room:social", "app:calendar"]);
    expect(validateQuadLayout(["room:social", "app:calendar"], choices, 2)).toEqual(["room:social", "app:calendar"]);
  });

  it("is not offered to, and a saved card is emptied for, someone without it", async () => {
    const buyer = access({ member: ["club-room"] });
    const apps = await chatAppsFor({ user: { id: "acct-buyer", role: "user" }, access: buyer });
    const options: CardOptions = { rooms: ["club"], conversations: [], gainersTable: false, apps };
    expect(CARD_DEFINITIONS.app.sources(options).map((s) => s.source)).not.toContain("calendar");
    expect(validateCardLayout([{ type: "app", source: "calendar" }], options)[0]).toBeNull();
    expect(validateQuadLayout(["app:calendar", ""], quadChoices(["club"], [], apps), 2)).toEqual(["", ""]);
  });
});
