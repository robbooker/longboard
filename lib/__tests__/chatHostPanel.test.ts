import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { allowedChatRooms } from "@/lib/chatAccess";
import {
  HOST_PANEL_PATH,
  HOST_PANEL_WINDOW,
  hostPanelDecision,
  hostPanelPath,
  hostPanelWindowName,
  hostPanelWindowTitle,
  openHostPanelPopout,
} from "@/lib/chatHostPanel";
import type { ChatOnlyViewer } from "@/lib/chatOnlyPopout";
import { STAGE_ROOMS } from "@/lib/chatStageLive";
import {
  filterStageAttendees,
  readWatchingOpen,
  stageAttendeeWindow,
  WATCHING_FILTER_THRESHOLD,
  WATCHING_LIST_MAX_HEIGHT,
  WATCHING_ROW_HEIGHT,
  writeWatchingOpen,
  type StageAttendee,
} from "@/lib/chatStageAttendees";
import { shapeHostPoll, type RawPoll } from "@/lib/chatPolls";
import { StageWatchingDisclosure } from "@/components/chat/stage/StageAttendeesPanel";

const routeMocks = vi.hoisted(() => ({
  requireChatUser: vi.fn(),
  createChatAdminClient: vi.fn(),
  stageVideoConfig: vi.fn(),
  stageHandApi: vi.fn(),
  publishRoomEventAfterResponse: vi.fn(),
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: routeMocks.requireChatUser }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: routeMocks.createChatAdminClient }));
vi.mock("@/lib/chatStageVideo", async (orig) => ({
  ...(await orig<typeof import("@/lib/chatStageVideo")>()),
  stageVideoConfig: routeMocks.stageVideoConfig,
}));
vi.mock("@/lib/chatStageLiveKit", () => ({
  stageHandApi: routeMocks.stageHandApi,
  stageVideoApi: vi.fn(),
}));
vi.mock("@/lib/chatRealtimePublish", () => ({
  publishRoomEventAfterResponse: routeMocks.publishRoomEventAfterResponse,
}));

import { GET as getStageHands } from "@/app/api/chat/stage/hand/route";
import { GET as getHostPolls } from "@/app/api/chat/stage/polls/route";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const makeAttendees = (count: number): StageAttendee[] =>
  Array.from({ length: count }, (_, i) => ({
    key: `k${String(i).padStart(4, "0")}`,
    name: `Viewer ${String(i + 1).padStart(3, "0")}`,
    isAdmin: i === 0,
    watching: true,
    firstJoinedAt: "2026-11-30T15:00:00.000Z",
    secondsWatched: 120,
  }));

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
}

describe("#573: who gets the host panel (server decision + window opener)", () => {
  const adminRooms = allowedChatRooms({ longboard: true, boardroom: true, shortscout: false, admin: true });
  const memberRooms = allowedChatRooms({ longboard: true, boardroom: true, shortscout: false, admin: false });
  const admin: ChatOnlyViewer = { state: "signed-in", admin: true, rooms: adminRooms };
  const member: ChatOnlyViewer = { state: "signed-in", admin: false, rooms: memberRooms };

  it("shows the host panel only to chat admins for allowed stage rooms", () => {
    // The private Mgmt chat room is a stage room an admin does not have without its "mgmt-team" grant.
    for (const room of STAGE_ROOMS) {
      expect(hostPanelDecision(room, admin)).toEqual(room === "mgmt" ? { redirect: "/chat" } : { show: room });
    }
    const team: ChatOnlyViewer = { state: "signed-in", admin: true, rooms: allowedChatRooms({ longboard: true, boardroom: true, shortscout: false, admin: true, member: ["mgmt-team"] }) };
    expect(hostPanelDecision("mgmt", team)).toEqual({ show: "mgmt" });
    expect(hostPanelDecision("mgmt", member)).toEqual({ redirect: "/chat?popout=1&room=mgmt" });
    // Non-stage room an admin can open falls back to chat-only popout.
    expect(hostPanelDecision("gainers", admin)).toEqual({ redirect: "/chat/popout?room=gainers" });
    // Admin without access to a room goes to /chat.
    expect(hostPanelDecision("main", { state: "signed-in", admin: true, rooms: ["webinars"] })).toEqual({
      redirect: "/chat",
    });
  });

  it("sends members, guests, unavailable accounts to the ordinary pop-out chat and signed-out visitors to login", () => {
    expect(hostPanelDecision("main", member)).toEqual({ redirect: "/chat?popout=1&room=main" });
    expect(hostPanelDecision("webinars", member)).toEqual({ redirect: "/chat?popout=1&room=webinars" });
    expect(hostPanelDecision(undefined, member)).toEqual({ redirect: "/chat?popout=1" });
    expect(hostPanelDecision("main", { state: "unavailable" })).toEqual({ redirect: "/chat?popout=1&room=main" });
    expect(hostPanelDecision("main", { state: "signed-out" })).toEqual({ redirect: "/chat/login?room=main" });
    expect(hostPanelDecision("bad-room", { state: "signed-out" })).toEqual({ redirect: "/chat/login" });
  });

  it("uses its own 900x800 window per room and focuses an already-open window without reloading", () => {
    expect(HOST_PANEL_PATH).toBe("/chat/host-panel");
    expect(HOST_PANEL_WINDOW).toEqual({ width: 900, height: 800 });
    expect(hostPanelPath("main")).toBe("/chat/host-panel?room=main");
    expect(hostPanelWindowName("main")).toBe("rb-host-panel-main");
    expect(hostPanelWindowTitle("LB")).toBe("BOOKER · LB host panel");

    const view = {
      closed: false,
      focus: vi.fn(),
      opener: {} as unknown,
      location: {
        pathname: "blank",
        search: "",
        replace: vi.fn(function (this: { pathname: string; search: string }, href: string) {
          const url = new URL(href);
          this.pathname = url.pathname;
          this.search = url.search;
        }),
      },
    };
    const open = vi.fn(() => view);
    vi.stubGlobal("window", {
      open,
      screen: { availWidth: 1920, availHeight: 1080 },
      screenX: 0,
      screenY: 0,
      outerWidth: 1440,
      location: { origin: "https://chat.example" },
    });

    expect(openHostPanelPopout("main")).toBe("window");
    expect(open).toHaveBeenCalledTimes(1);
    const [address, name, features] = open.mock.calls[0] as unknown as [string, string, string];
    expect(address).toBe("");
    expect(name).toBe("rb-host-panel-main");
    expect(features).toContain("width=900");
    expect(features).toContain("height=800");
    expect(view.location.replace).toHaveBeenCalledWith("https://chat.example/chat/host-panel?room=main");
    expect(view.opener).toBeNull();
    expect(view.focus).toHaveBeenCalledTimes(1);

    // Second click focuses existing window without reloading.
    expect(openHostPanelPopout("main")).toBe("window");
    expect(open).toHaveBeenCalledTimes(1);
    expect(view.location.replace).toHaveBeenCalledTimes(1);
    expect(view.focus).toHaveBeenCalledTimes(2);
  });
});

describe("#573: collapsible, virtualized Watching list (700+ names)", () => {
  it("is closed by default and remembers open/closed state per admin safely in localStorage", () => {
    const ls = memoryStorage();
    vi.stubGlobal("window", { localStorage: ls });

    expect(readWatchingOpen("admin-1")).toBe(false);
    expect(readWatchingOpen("admin-2")).toBe(false);

    writeWatchingOpen(true, "admin-1");
    expect(readWatchingOpen("admin-1")).toBe(true);
    expect(readWatchingOpen("admin-2")).toBe(false);

    writeWatchingOpen(false, "admin-1");
    expect(readWatchingOpen("admin-1")).toBe(false);

    // Storage errors never throw.
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("quota");
        },
      },
    });
    expect(readWatchingOpen("admin-1")).toBe(false);
    expect(() => writeWatchingOpen(true, "admin-1")).not.toThrow();
  });

  it("renders closed by default with count only, and shows filter only above 12 names", () => {
    const ls = memoryStorage();
    vi.stubGlobal("window", { localStorage: ls });

    const twelve = makeAttendees(WATCHING_FILTER_THRESHOLD);
    const closedHtml = renderToStaticMarkup(
      createElement(StageWatchingDisclosure, { watching: twelve, accountId: "admin-a" }),
    );
    expect(closedHtml).toContain("Watching · 12");
    expect(closedHtml).toContain('aria-expanded="false"');
    expect(closedHtml).not.toContain("data-stage-watching-row");
    expect(closedHtml).not.toContain("data-stage-watching-filter");

    // Open with 12 names: rows mounted, no filter yet.
    writeWatchingOpen(true, "admin-a");
    const openTwelveHtml = renderToStaticMarkup(
      createElement(StageWatchingDisclosure, { watching: twelve, accountId: "admin-a" }),
    );
    expect(openTwelveHtml).toContain('aria-expanded="true"');
    expect(openTwelveHtml).not.toContain("data-stage-watching-filter");
    expect((openTwelveHtml.match(/data-stage-watching-row/g) ?? []).length).toBe(12);

    // Open with 13 names: filter input appears.
    const thirteen = makeAttendees(WATCHING_FILTER_THRESHOLD + 1);
    const openThirteenHtml = renderToStaticMarkup(
      createElement(StageWatchingDisclosure, { watching: thirteen, accountId: "admin-a" }),
    );
    expect(openThirteenHtml).toContain("data-stage-watching-filter");
    expect(openThirteenHtml).toContain('placeholder="Find a name"');
  });

  it("windows 700 names so only a small slice of rows is mounted", () => {
    const ls = memoryStorage();
    vi.stubGlobal("window", { localStorage: ls });
    writeWatchingOpen(true, "admin-700");

    const sevenHundred = makeAttendees(700);
    const html = renderToStaticMarkup(
      createElement(StageWatchingDisclosure, { watching: sevenHundred, accountId: "admin-700" }),
    );
    expect(html).toContain("Watching · 700");
    expect(html).toContain("data-stage-watching-filter");
    const mountedRows = (html.match(/data-stage-watching-row/g) ?? []).length;
    expect(mountedRows).toBeGreaterThan(10);
    expect(mountedRows).toBeLessThan(30);

    // Virtual window shifts cleanly when scrolled down.
    const mid = stageAttendeeWindow(700, 350 * WATCHING_ROW_HEIGHT, WATCHING_LIST_MAX_HEIGHT, WATCHING_ROW_HEIGHT);
    expect(mid.start).toBeGreaterThan(330);
    expect(mid.end - mid.start).toBeLessThan(30);
    expect(mid.topPad + (mid.end - mid.start) * WATCHING_ROW_HEIGHT + mid.bottomPad).toBe(700 * WATCHING_ROW_HEIGHT);

    // Name filter narrows 700 names case-insensitively.
    expect(filterStageAttendees(sevenHundred, "viewer 699").map((p) => p.name)).toEqual(["Viewer 699"]);
  });
});

describe("#573: admin-only host panel APIs (hands GET and host polls GET)", () => {
  const adminAccess = { longboard: true, boardroom: true, shortscout: false, admin: true };
  const memberAccess = { longboard: true, boardroom: true, shortscout: false, admin: false };

  beforeEach(() => {
    vi.clearAllMocks();
    routeMocks.stageVideoConfig.mockReturnValue({ url: "wss://lk.test", apiKey: "k", apiSecret: "s" });
    routeMocks.stageHandApi.mockReturnValue({
      participants: vi.fn().mockResolvedValue([
        { identity: "m1#00000001", name: "Bob", hand: "1700000000000" },
      ]),
    });
  });

  it("refuses non-admins, guests, API tokens, agents, and bots on GET /api/chat/stage/hand and /api/chat/stage/polls", async () => {
    const callers = [
      { ok: true, user: { id: "u-mem", role: "user" }, access: memberAccess },
      { ok: true, user: { id: "u-guest", role: "guest" }, access: { ...memberAccess, longboard: false } },
      { ok: true, user: { id: "u-adm", role: "admin" }, access: adminAccess, apiToken: { id: "tok" } },
      { ok: true, user: { id: "u-adm", role: "admin" }, access: adminAccess, agent: { id: "ag" } },
      { ok: true, user: { id: "u-adm", role: "admin" }, access: { ...adminAccess, botRooms: ["main"] } },
    ];
    for (const auth of callers) {
      routeMocks.requireChatUser.mockResolvedValueOnce(auth);
      expect((await getStageHands(new NextRequest("https://chat.test/api/chat/stage/hand?room=main"))).status).toBe(403);
      routeMocks.requireChatUser.mockResolvedValueOnce(auth);
      expect((await getHostPolls(new NextRequest("https://chat.test/api/chat/stage/polls?room=main"))).status).toBe(403);
    }
  });

  it("returns live raised hands for a browser-signed-in chat admin", async () => {
    routeMocks.requireChatUser.mockResolvedValueOnce({
      ok: true,
      user: { id: "u-adm", role: "admin" },
      access: adminAccess,
    });
    const res = await getStageHands(new NextRequest("https://chat.test/api/chat/stage/hand?room=main"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.hands).toHaveLength(1);
    expect(body.hands[0]).toMatchObject({ member: "m1", name: "Bob", at: 1700000000000 });
  });

  it("shapeHostPoll shows live aggregate tallies before voting but never exposes voter identities on anonymous polls", () => {
    const anon: RawPoll = {
      message_id: "00000000-0000-4000-8000-000000000001",
      question: "Ready for Q&A?",
      anonymous: true,
      multi: false,
      closed_at: null,
      created_by_me: true,
      voters: 2,
      my_votes: [],
      options: [
        { id: "o1", label: "Yes", votes: 2, people: [{ id: "m1", name: "Secret Bob" }] },
        { id: "o2", label: "No", votes: 0, people: [] },
      ],
    };
    const shaped = shapeHostPoll(anon);
    expect(shaped.results).toBe(true);
    expect(shaped.total).toBe(2);
    expect(shaped.canClose).toBe(true);
    expect(shaped.options[0]).toEqual({ id: "o1", label: "Yes", votes: 2, percent: 100 });
    expect(JSON.stringify(shaped)).not.toContain("Secret Bob");
  });
});
