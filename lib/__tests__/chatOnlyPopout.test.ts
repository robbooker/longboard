import { afterEach, describe, expect, it, vi } from "vitest";
import { allowedChatRooms } from "@/lib/chatAccess";
import { CHAT_ROOMS } from "@/lib/publicChat";
import {
  CHAT_ONLY_PATH,
  chatOnlyPopoutDecision,
  chatOnlyPopoutPath,
  chatOnlyWindowName,
  chatOnlyWindowTitle,
  openChatOnlyPopout,
  type ChatOnlyViewer,
} from "@/lib/chatOnlyPopout";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// With the "mgmt-team" grant: the private Mgmt chat room is the one room the admin role alone does not open.
const adminRooms = allowedChatRooms({ longboard: true, boardroom: true, shortscout: false, admin: true, member: ["mgmt-team"] });
const memberRooms = allowedChatRooms({ longboard: true, boardroom: true, shortscout: false, admin: false });
const admin: ChatOnlyViewer = { state: "signed-in", admin: true, rooms: adminRooms };
const member: ChatOnlyViewer = { state: "signed-in", admin: false, rooms: memberRooms };

describe("#542: who is shown the chat-only window", () => {
  it("an admin asking for a room they can open is shown it, whatever the room", () => {
    // Every room the app has, by its slug: nothing here names a room.
    for (const { slug } of CHAT_ROOMS) expect(chatOnlyPopoutDecision(slug, admin)).toEqual({ show: slug });
    expect(adminRooms.length).toBe(CHAT_ROOMS.length);
  });

  it("a member is sent to the normal room, never shown the window", () => {
    expect(chatOnlyPopoutDecision("webinars", member)).toEqual({ redirect: "/chat?room=webinars" });
    expect(chatOnlyPopoutDecision("social", member)).toEqual({ redirect: "/chat?room=social" });
    // A room the member cannot open: the normal chat page applies its own rules to that address.
    expect(memberRooms).not.toContain("admins");
    expect(chatOnlyPopoutDecision("admins", member)).toEqual({ redirect: "/chat?room=admins" });
    expect(chatOnlyPopoutDecision("no-such-room", member)).toEqual({ redirect: "/chat" });
    expect(chatOnlyPopoutDecision(undefined, member)).toEqual({ redirect: "/chat" });
  });

  it("the admin role alone is not enough: the room must be one the account can open", () => {
    // An admin whose access does not include this room (the server's list is what counts).
    const limited: ChatOnlyViewer = { state: "signed-in", admin: true, rooms: ["social", "webinars"] };
    expect(chatOnlyPopoutDecision("webinars", limited)).toEqual({ show: "webinars" });
    expect(chatOnlyPopoutDecision("admins", limited)).toEqual({ redirect: "/chat" });
    expect(chatOnlyPopoutDecision("main", { state: "signed-in", admin: true, rooms: [] })).toEqual({ redirect: "/chat" });
  });

  it("an admin asking for an unknown room, no room or several goes to the normal chat", () => {
    for (const requested of ["no-such-room", "", "WEBINARS", "webinars ", "../admin", undefined, null, 7, ["webinars", "social"], ["webinars"]])
      expect(chatOnlyPopoutDecision(requested, admin)).toEqual({ redirect: "/chat" });
  });

  it("a signed-out visitor goes to the chat sign-in, which goes on to the normal room", () => {
    expect(chatOnlyPopoutDecision("webinars", { state: "signed-out" })).toEqual({ redirect: "/chat/login?room=webinars" });
    expect(chatOnlyPopoutDecision("no-such-room", { state: "signed-out" })).toEqual({ redirect: "/chat/login" });
    expect(chatOnlyPopoutDecision(undefined, { state: "signed-out" })).toEqual({ redirect: "/chat/login" });
  });

  it("an account that could not be checked goes to the normal room", () => {
    expect(chatOnlyPopoutDecision("webinars", { state: "unavailable" })).toEqual({ redirect: "/chat?room=webinars" });
    expect(chatOnlyPopoutDecision("nope", { state: "unavailable" })).toEqual({ redirect: "/chat" });
  });

  it("no answer ever sends anyone anywhere but the chat's own pages", () => {
    const viewers: ChatOnlyViewer[] = [admin, member, { state: "signed-out" }, { state: "unavailable" }];
    for (const viewer of viewers)
      for (const requested of ["webinars", "//evil.example", "https://evil.example", "a&b=c", undefined]) {
        const decision = chatOnlyPopoutDecision(requested, viewer);
        if ("redirect" in decision) expect(decision.redirect).toMatch(/^\/chat(\/login)?(\?room=[a-z-]+)?$/);
      }
  });
});

describe("#542: the window", () => {
  it("has its own address and one window name per room", () => {
    expect(CHAT_ONLY_PATH).toBe("/chat/popout");
    expect(chatOnlyPopoutPath("webinars")).toBe("/chat/popout?room=webinars");
    expect(chatOnlyPopoutPath("a b&c")).toBe("/chat/popout?room=a+b%26c");
    expect(chatOnlyWindowName("webinars")).toBe("rb-chat-only-webinars");
    expect(chatOnlyWindowName("lb-review")).not.toBe(chatOnlyWindowName("webinars"));
    // Never the member pop-out's window (#438), which is named rb-chat-<room>.
    expect(chatOnlyWindowName("webinars")).not.toBe("rb-chat-webinars");
    expect(chatOnlyWindowTitle("Webinars")).toBe("BOOKER · Webinars chat");
  });

  type Fake = { closed: boolean; focus: ReturnType<typeof vi.fn>; opener: unknown; location: { pathname: string; search: string; replace: ReturnType<typeof vi.fn> } };
  const fakeWindow = (): Fake => ({
    closed: false,
    focus: vi.fn(),
    opener: {},
    location: {
      pathname: "blank",
      search: "",
      replace: vi.fn(function (this: Fake["location"], href: string) {
        const url = new URL(href);
        this.pathname = url.pathname;
        this.search = url.search;
      }),
    },
  });
  const stub = (open: ReturnType<typeof vi.fn>) =>
    vi.stubGlobal("window", { open, screen: { availWidth: 1920, availHeight: 1080 }, screenX: 0, screenY: 0, outerWidth: 1440, location: { origin: "https://chat.example" } });

  it("opens a small window of its own, cut off from the page that opened it", () => {
    const view = fakeWindow();
    const open = vi.fn(() => view);
    stub(open);
    expect(openChatOnlyPopout("room-a")).toBe("window");
    expect(open).toHaveBeenCalledTimes(1);
    const [address, name, features] = open.mock.calls[0] as unknown as [string, string, string];
    expect(address).toBe("");
    expect(name).toBe("rb-chat-only-room-a");
    expect(features).toContain("popup=yes");
    expect(features).toContain("width=420");
    expect(features).toContain("height=800");
    // "noopener" would hide whether the window opened; the handle is cleared afterwards instead.
    expect(features).not.toContain("noopener");
    expect(view.location.replace).toHaveBeenCalledWith("https://chat.example/chat/popout?room=room-a");
    expect(view.opener).toBeNull();
    expect(view.focus).toHaveBeenCalledTimes(1);
    // Pressed again: the same window comes forward and is not loaded again.
    expect(openChatOnlyPopout("room-a")).toBe("window");
    expect(open).toHaveBeenCalledTimes(1);
    expect(view.location.replace).toHaveBeenCalledTimes(1);
    expect(view.focus).toHaveBeenCalledTimes(2);
    // Closed by the admin: the next press opens a new one.
    view.closed = true;
    expect(openChatOnlyPopout("room-a")).toBe("window");
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("a window of that name already showing the room is only brought forward", () => {
    const view = fakeWindow();
    view.location.pathname = "/chat/popout";
    view.location.search = "?room=room-b";
    stub(vi.fn(() => view));
    expect(openChatOnlyPopout("room-b")).toBe("window");
    expect(view.location.replace).not.toHaveBeenCalled();
    expect(view.focus).toHaveBeenCalledTimes(1);
  });

  it("fits a small screen", () => {
    const view = fakeWindow();
    const open = vi.fn(() => view);
    vi.stubGlobal("window", { open, screen: { availWidth: 390, availHeight: 700 }, screenX: 0, screenY: 0, outerWidth: 390, location: { origin: "https://chat.example" } });
    expect(openChatOnlyPopout("room-c")).toBe("window");
    const features = (open.mock.calls[0] as unknown as [string, string, string])[2];
    expect(features).toContain("width=358");
    expect(features).toContain("height=652");
  });

  it("falls back to a new tab when the browser will not open a window, and says so when it opens nothing", () => {
    const tab = fakeWindow();
    const open = vi.fn((_address: string, name: string) => (name === "_blank" ? tab : null));
    stub(open);
    expect(openChatOnlyPopout("room-d")).toBe("tab");
    expect(open).toHaveBeenCalledTimes(2);
    expect(tab.location.replace).toHaveBeenCalledWith("https://chat.example/chat/popout?room=room-d");
    expect(tab.opener).toBeNull();
    // A tab is not remembered as the room's window: the next press tries a window again.
    expect(openChatOnlyPopout("room-d")).toBe("tab");
    expect(open).toHaveBeenCalledTimes(4);
    stub(vi.fn(() => null));
    expect(openChatOnlyPopout("room-e")).toBe("blocked");
    stub(vi.fn(() => {
      throw new Error("blocked");
    }));
    expect(openChatOnlyPopout("room-f")).toBe("blocked");
  });
});
