// Pinning apps to the sidebar: the pinnable set comes from the one apps registry, a pin never
// grants access (the route saves and shows a pinned app only for a member who may open it now),
// and an app that is a site of its own (Tasks) is a new-tab link as a row and as a pin.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mock = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mock.auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => ({ rpc: mock.rpc }), requestOriginAllowed: () => true }));
// The Apps section's rule, with the real Tasks rule inside it (the other apps' rules read the database).
vi.mock("@/lib/chatApps.server", async () => {
  const { canUseTasks } = await import("@/lib/chatTasksAccess");
  return { chatAppsFor: vi.fn(async (auth: Parameters<typeof canUseTasks>[0]) => (canUseTasks(auth) ? ["reader", "tasks"] : ["reader"])) };
});

import { GET, POST } from "@/app/api/chat/pins/route";
import { CHAT_APPS, appSite, sidebarAppsIn, sidebarRowsIn } from "@/lib/chatApps";
import { chatAppsFor } from "@/lib/chatApps.server";
import { PINNABLE_CHAT_PAGES, parsePinnableChatPage, pinAllowed, pinLabel, pinSiteHref, pinnedAppId, samePin } from "@/lib/chatFavorite";
import { headerMenuSurface } from "@/lib/chatHeaderMenu";
import { TASKS_OWNER_ONLY } from "@/lib/chatTasksAccess";

const OWNER = "00000000-0000-4000-8000-0000000000a1";
const MEMBER = "00000000-0000-4000-8000-0000000000b2";
const signedIn = (id: string, extra: Record<string, unknown> = {}) => ({ ok: true, user: { id, email: "", role: "admin" }, access: { longboard: true, shortscout: false, admin: true }, ...extra });
const req = (body?: unknown) => new NextRequest("https://example.test/api/chat/pins", body === undefined ? {} : { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const all = CHAT_APPS.map((app) => app.id);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CHAT_OWNER_ACCOUNT_ID", OWNER);
  mock.rpc.mockResolvedValue({ data: [] });
});

describe("the pinnable pages", () => {
  it("are the Gainers Table and every app with an Apps row, from the one registry", () => {
    expect(PINNABLE_CHAT_PAGES[0]).toEqual({ slug: "gainers-table", label: "Gainers Table" });
    expect(PINNABLE_CHAT_PAGES.slice(1)).toEqual(sidebarAppsIn(all).map((app) => ({ slug: app.id, label: app.label })));
    expect(PINNABLE_CHAT_PAGES.map((page) => page.slug)).toEqual(expect.arrayContaining(["tasks", "reader", "trading-desk", "balloons", "superstar", "free-willy", "project-5k", "big-trades"]));
    expect(new Set(PINNABLE_CHAT_PAGES.map((page) => page.slug)).size).toBe(PINNABLE_CHAT_PAGES.length);
  });

  it("leave out what has no Apps row of its own: the Crossword (in Games), the Calendar (a page) and the link rows", () => {
    for (const slug of ["crossword", "calendar", "games", "inner-circle-upgrade", "faq", "news-feed", "gainers", "", "Tasks", " tasks", null, undefined, 7, {}]) expect(parsePinnableChatPage(slug)).toBeNull();
  });

  it("parse to themselves and carry the app's own name", () => {
    for (const page of PINNABLE_CHAT_PAGES) {
      expect(parsePinnableChatPage(page.slug)).toBe(page.slug);
      expect(pinLabel({ kind: "page", page: page.slug })).toBe(page.label);
    }
    expect(pinLabel({ kind: "page", page: "tasks" })).toBe("Tasks");
    expect(samePin({ kind: "page", page: "tasks" }, { kind: "page", page: "tasks" })).toBe(true);
    expect(samePin({ kind: "page", page: "tasks" }, { kind: "page", page: "reader" })).toBe(false);
  });

  it("every slug has the shape the database accepts", () => {
    for (const page of PINNABLE_CHAT_PAGES) expect(page.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/), expect(page.slug.length).toBeLessThanOrEqual(40);
  });

  it("the header menu and the phone sheet offer the open app's pin (Pin Tasks), never a favorite", () => {
    expect(headerMenuSurface({ inlineDm: false, openPageId: "tasks", room: "main", roomLabel: "LB" })).toEqual({ sectionLabel: "This page", pinTarget: { kind: "page", page: "tasks" }, pinLabel: "Tasks", favoriteTarget: null });
    expect(headerMenuSurface({ inlineDm: false, openPageId: "reader", room: "main", roomLabel: "LB" }).pinLabel).toBe("Reader");
    expect(headerMenuSurface({ inlineDm: true, openPageId: "tasks", room: "main", roomLabel: "Bob" }).pinTarget).toBeNull();
  });
});

describe("a pin never grants access", () => {
  it("pinAllowed: an app pin needs the app in the member's list; rooms, DMs and the Gainers Table are the database's to check", () => {
    expect(pinnedAppId({ kind: "page", page: "tasks" })).toBe("tasks");
    expect(pinnedAppId({ kind: "page", page: "gainers-table" })).toBeNull();
    expect(pinnedAppId({ kind: "room", room: "main" })).toBeNull();
    expect(pinAllowed({ kind: "page", page: "tasks" }, ["reader", "tasks"])).toBe(true);
    expect(pinAllowed({ kind: "page", page: "tasks" }, ["reader"])).toBe(false);
    expect(pinAllowed({ kind: "page", page: "tasks" }, [])).toBe(false);
    expect(pinAllowed({ kind: "page", page: "gainers-table" }, [])).toBe(true);
    expect(pinAllowed({ kind: "room", room: "main" }, [])).toBe(true);
  });

  it("the owner pins Tasks and sees the pin", async () => {
    expect(TASKS_OWNER_ONLY).toBe(true);
    mock.auth.mockResolvedValue(signedIn(OWNER));
    mock.rpc.mockResolvedValue({ data: [{ kind: "page", page: "tasks", label: "forged" }] });
    const pinned = await POST(req({ action: "pin", target: { kind: "page", page: "tasks" } }));
    expect(pinned.status).toBe(200);
    expect(await pinned.json()).toEqual({ pins: [{ kind: "page", page: "tasks", label: "Tasks" }] });
    expect(mock.rpc).toHaveBeenCalledWith("chat_pins", { p_user_id: OWNER, p_action: "pin", p_room: null, p_conversation: null, p_page: "tasks" });
    expect(await (await GET(req())).json()).toEqual({ pins: [{ kind: "page", page: "tasks", label: "Tasks" }] });
  });

  it("a member cannot pin Tasks: refused exactly like a page that does not exist, and nothing is saved", async () => {
    mock.auth.mockResolvedValue(signedIn(MEMBER));
    const refused = await POST(req({ action: "pin", target: { kind: "page", page: "tasks" } }));
    const unknown = await POST(req({ action: "pin", target: { kind: "page", page: "no-such-app" } }));
    expect([refused.status, await refused.json()]).toEqual([400, { error: "invalid_pin" }]);
    expect([unknown.status, await unknown.json()]).toEqual([400, { error: "invalid_pin" }]);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("a member never sees a Tasks pin, even with a saved row; the rest of the list is unchanged", async () => {
    mock.auth.mockResolvedValue(signedIn(MEMBER));
    mock.rpc.mockResolvedValue({ data: [{ kind: "room", room: "social" }, { kind: "page", page: "tasks" }, { kind: "page", page: "reader" }, { kind: "page", page: "gainers-table" }] });
    const response = await GET(req());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ pins: [{ kind: "room", room: "social", label: "Social" }, { kind: "page", page: "reader", label: "Reader" }, { kind: "page", page: "gainers-table", label: "Gainers Table" }] });
  });

  it("the pin is hidden while access is gone and back when it returns (the row is kept)", async () => {
    mock.rpc.mockResolvedValue({ data: [{ kind: "page", page: "tasks" }] });
    // His personal API token is not his browser: no Tasks, so no pin.
    mock.auth.mockResolvedValue(signedIn(OWNER, { apiToken: true }));
    expect(await (await GET(req())).json()).toEqual({ pins: [] });
    mock.auth.mockResolvedValue(signedIn(OWNER));
    expect(await (await GET(req())).json()).toEqual({ pins: [{ kind: "page", page: "tasks", label: "Tasks" }] });
  });

  it("anyone may unpin an app (their own row only), and the answer still hides what they cannot open", async () => {
    mock.auth.mockResolvedValue(signedIn(MEMBER));
    mock.rpc.mockResolvedValue({ data: [{ kind: "page", page: "tasks" }] });
    const response = await POST(req({ action: "unpin", target: { kind: "page", page: "tasks" } }));
    expect(await response.json()).toEqual({ pins: [] });
    expect(mock.rpc).toHaveBeenCalledWith("chat_pins", { p_user_id: MEMBER, p_action: "unpin", p_room: null, p_conversation: null, p_page: "tasks" });
  });

  it("the member's apps are not worked out when no pinned app is in play", async () => {
    mock.auth.mockResolvedValue(signedIn(MEMBER));
    mock.rpc.mockResolvedValue({ data: [{ kind: "room", room: "social" }, { kind: "page", page: "gainers-table" }] });
    await GET(req());
    await POST(req({ action: "pin", target: { kind: "page", page: "gainers-table" } }));
    expect(chatAppsFor).not.toHaveBeenCalled();
  });

  it("fails closed when the member's apps cannot be worked out", async () => {
    mock.auth.mockResolvedValue(signedIn(OWNER));
    vi.mocked(chatAppsFor).mockRejectedValueOnce(new Error("secret"));
    const response = await POST(req({ action: "pin", target: { kind: "page", page: "tasks" } }));
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain("secret");
    expect(mock.rpc).not.toHaveBeenCalled();
  });
});

describe("Tasks is a site of its own", () => {
  it("its Apps row is a new-tab link to the site; every other app's row opens in the chat", () => {
    expect(appSite("tasks")).toEqual({ href: "https://do.robbooker.com", title: "Rob's Week" });
    const rows = sidebarRowsIn(all);
    expect(rows.find((row) => row.id === "tasks")).toMatchObject({ label: "Tasks", href: "https://do.robbooker.com", newTab: true });
    for (const row of rows.filter((item) => item.app && item.id !== "tasks")) expect([row.href, row.newTab, appSite(row.id)]).toEqual([`/chat?page=${row.id}`, undefined, null]);
    for (const id of ["reader", "games", "gainers-table", null, undefined]) expect(appSite(id)).toBeNull();
  });

  it("its pin is the same link; other pins open in the chat", () => {
    expect(pinSiteHref({ kind: "page", page: "tasks" })).toBe("https://do.robbooker.com");
    expect(pinSiteHref({ kind: "page", page: "reader" })).toBeNull();
    expect(pinSiteHref({ kind: "page", page: "gainers-table" })).toBeNull();
    expect(pinSiteHref({ kind: "room", room: "main" })).toBeNull();
  });
});
