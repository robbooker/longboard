// Pinning apps to the sidebar: the pinnable set comes from the one apps registry, a pin never
// grants access (the route saves and shows a pinned app only for a member who may open it now),
// and an app that is a site of its own (Tasks) is a new-tab link as a row and as a pin.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mock = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mock.auth }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => ({ rpc: mock.rpc }), requestOriginAllowed: () => true }));
// The Apps section's rule, with the real Tasks rule inside it (the other apps' rules read the database).
vi.mock("@/lib/chatApps.server", async () => {
  const { canUseTasks } = await import("@/lib/chatTasksAccess");
  return { chatAppsFor: vi.fn(async (auth: Parameters<typeof canUseTasks>[0]) => (canUseTasks(auth) ? ["reader", "tasks"] : ["reader"])) };
});

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { GET, POST } from "@/app/api/chat/pins/route";
import { GET as openSite } from "@/app/api/chat/app-site/[app]/route";
import { appSiteAddressFor } from "@/lib/chatAppSites.server";
import { CHAT_APPS, appSite, sidebarAppsIn, sidebarRowsIn } from "@/lib/chatApps";
import { chatAppsFor } from "@/lib/chatApps.server";
import { PINNABLE_CHAT_PAGES, hiddenPinPages, parsePinnableChatPage, pinAllowed, pinLabel, pinSiteHref, pinnedAppId, samePin } from "@/lib/chatFavorite";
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
    expect(mock.rpc).toHaveBeenCalledWith("chat_pins", { p_user_id: OWNER, p_action: "pin", p_room: null, p_conversation: null, p_page: "tasks", p_hidden_pages: hiddenPinPages(["reader", "tasks"]) });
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

  it("the member's apps are not worked out for a read or an unpin with no pinned app in play", async () => {
    mock.auth.mockResolvedValue(signedIn(MEMBER));
    mock.rpc.mockResolvedValue({ data: [{ kind: "room", room: "social" }, { kind: "page", page: "gainers-table" }] });
    await GET(req());
    await POST(req({ action: "unpin", target: { kind: "page", page: "gainers-table" } }));
    expect(chatAppsFor).not.toHaveBeenCalled();
  });

  it("a hidden pin does not use up one of the member's 50: every pin tells the database which pinned apps are hidden", async () => {
    expect(hiddenPinPages(["reader", "tasks"])).not.toContain("tasks");
    expect(hiddenPinPages(["reader"])).toContain("tasks");
    expect(hiddenPinPages(["reader"])).not.toContain("reader");
    expect(hiddenPinPages([])).toEqual(PINNABLE_CHAT_PAGES.slice(1).map((page) => page.slug));
    expect(hiddenPinPages(PINNABLE_CHAT_PAGES.map((page) => page.slug))).toEqual([]);
    mock.auth.mockResolvedValue(signedIn(MEMBER));
    await POST(req({ action: "pin", target: { kind: "room", room: "social" } }));
    expect(mock.rpc).toHaveBeenLastCalledWith("chat_pins", { p_user_id: MEMBER, p_action: "pin", p_room: "social", p_conversation: null, p_hidden_pages: hiddenPinPages(["reader"]) });
    // A read and an unpin name none: nothing is counted there.
    await GET(req());
    expect(mock.rpc).toHaveBeenLastCalledWith("chat_pins", { p_user_id: MEMBER, p_action: "get", p_room: null, p_conversation: null });
  });

  it("a database that does not know the hidden list yet is asked as before", async () => {
    mock.auth.mockResolvedValue(signedIn(MEMBER));
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }).mockResolvedValueOnce({ data: [{ kind: "room", room: "social" }] });
    const response = await POST(req({ action: "pin", target: { kind: "room", room: "social" } }));
    expect(await response.json()).toEqual({ pins: [{ kind: "room", room: "social", label: "Social" }] });
    expect(mock.rpc).toHaveBeenLastCalledWith("chat_pins", { p_user_id: MEMBER, p_action: "pin", p_room: "social", p_conversation: null });
    // Any other failure is not retried.
    mock.rpc.mockReset().mockResolvedValue({ data: null, error: { message: "pin_limit" } });
    expect((await POST(req({ action: "pin", target: { kind: "room", room: "social" } }))).status).toBe(403);
    expect(mock.rpc).toHaveBeenCalledTimes(1);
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
  // Spelled in pieces so this file is not itself a place the address is written whole.
  const SITE = `https://${["do", "robbooker", "com"].join(".")}`;
  const open = (app: string) => openSite(new NextRequest(`https://example.test/api/chat/app-site/${app}`), { params: Promise.resolve({ app }) });

  it("its Apps row is a new-tab link to the chat's own address for it; every other app's row opens in the chat", () => {
    expect(appSite("tasks")).toEqual({ href: "/api/chat/app-site/tasks", title: "Rob's Week" });
    const rows = sidebarRowsIn(all);
    expect(rows.find((row) => row.id === "tasks")).toMatchObject({ label: "Tasks", href: "/api/chat/app-site/tasks", newTab: true });
    for (const row of rows.filter((item) => item.app && item.id !== "tasks")) expect([row.href, row.newTab, appSite(row.id)]).toEqual([`/chat?page=${row.id}`, undefined, null]);
    for (const id of ["reader", "games", "gainers-table", null, undefined]) expect(appSite(id)).toBeNull();
  });

  it("its pin is the same link; other pins open in the chat", () => {
    expect(pinSiteHref({ kind: "page", page: "tasks" })).toBe("/api/chat/app-site/tasks");
    expect(pinSiteHref({ kind: "page", page: "reader" })).toBeNull();
    expect(pinSiteHref({ kind: "page", page: "gainers-table" })).toBeNull();
    expect(pinSiteHref({ kind: "room", room: "main" })).toBeNull();
  });

  it("that address sends the owner on to the site, and tells nobody else anything", async () => {
    mock.auth.mockResolvedValue(signedIn(OWNER));
    const sent = await open("tasks");
    expect([sent.status, sent.headers.get("location"), sent.headers.get("cache-control"), sent.headers.get("referrer-policy")]).toEqual([302, SITE, "private, no-store", "no-referrer"]);
    expect(await appSiteAddressFor(signedIn(OWNER) as never, "tasks")).toBe(SITE);
    const refusals: [string, unknown, string][] = [
      ["a member", signedIn(MEMBER), "tasks"],
      ["the owner's API token", signedIn(OWNER, { apiToken: true }), "tasks"],
      ["signed out", { ok: false, status: 401, error: "unauthenticated" }, "tasks"],
      ["an app that is not a site", signedIn(OWNER), "reader"],
      ["no such app", signedIn(OWNER), "no-such-app"],
    ];
    const answers = [];
    for (const [, who, app] of refusals) {
      mock.auth.mockResolvedValue(who);
      const response = await open(app);
      answers.push([response.status, response.headers.get("location"), await response.text()]);
    }
    for (const answer of answers) expect(answer).toEqual([404, null, JSON.stringify({ error: "not_found" })]);
    expect(await appSiteAddressFor(signedIn(MEMBER) as never, "tasks")).toBeNull();
    expect(await appSiteAddressFor(signedIn(OWNER) as never, "reader")).toBeNull();
    vi.mocked(chatAppsFor).mockRejectedValueOnce(new Error("secret"));
    mock.auth.mockResolvedValue(signedIn(OWNER));
    expect((await open("tasks")).status).toBe(404);
  });

  it("the site's address is in one server-only file and nowhere the browser downloads", () => {
    const root = process.cwd();
    const host = ["do", "robbooker", "com"].join(".");
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) { if (entry.name !== "__tests__" && entry.name !== "node_modules") walk(path); }
        else if (/\.(tsx?|mjs|js|jsx|json|css|mdx?)$/.test(entry.name) && !/\.test\./.test(entry.name) && readFileSync(join(root, path), "utf8").includes(host)) found.push(path);
      }
    };
    for (const dir of ["app", "components", "content", "lib", "types", "public"]) walk(dir);
    expect(found).toEqual(["lib/chatAppSites.server.ts"]);
    const server = readFileSync(join(root, "lib/chatAppSites.server.ts"), "utf8");
    expect(server.startsWith('import "server-only";')).toBe(true);
    // Only server code reads it: the route that sends the member on.
    const importers: string[] = [];
    const scan = (dir: string) => {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) { if (entry.name !== "__tests__" && entry.name !== "node_modules") scan(path); }
        else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) && readFileSync(join(root, path), "utf8").includes('from "@/lib/chatAppSites.server"')) importers.push(path);
      }
    };
    for (const dir of ["app", "components", "lib"]) scan(dir);
    expect(importers).toEqual(["app/api/chat/app-site/[app]/route.ts"]);
  });
});
