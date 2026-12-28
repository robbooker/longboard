import { watchTourAvailability } from "@/components/chat/tour/useTour";
import { tourPlacement } from "@/components/chat/tour/placement";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { stepScreen, tourSteps, type StepId } from "@/content/chatTour";
import { firstWebinarRow, sidebarGroupsFor } from "@/lib/chatSidebarGroups";
import { localResult, tourStatus } from "@/lib/chatTour";
import { POST } from "@/app/api/chat/tour/route";
import { GET } from "@/app/api/chat/theme/route";

const { auth, admin, origin } = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn(), origin: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: admin, requestOriginAllowed: origin }));

describe("tour stops", () => {
  const plan = (missing: StepId[] = [], phone = false) => tourSteps(id => !missing.includes(id), phone);
  it("uses the controls this member has", () => {
    expect(plan().map(s => s.id)).toEqual(["welcome","find","rooms","conversation","writing","bell","live","bot","settings","more","done"]);
    const limited = plan(["writing","live","bot","more"]);
    expect(limited.map(s => s.id)).toEqual(["welcome","find","rooms","conversation","bell","settings","done"]);
    expect(limited[1].text).not.toContain("Bot");
    expect(plan(["conversation","writing","rooms"]).map(s => s.id)).toEqual(["welcome","find","bell","live","bot","settings","more","done"]);
  });
  it("uses the first unlocked webinar row and its displayed label", () => {
    for (const [slug, label] of [["club", "Alerts + Webinars"], ["ic-webinar", "Webinar"], ["main", "Chat + Webinars"]] as const) {
      const row = firstWebinarRow(sidebarGroupsFor([slug]));
      expect(row).toMatchObject({ slug, label });
      const stops = tourSteps(() => true, false, true, row?.label);
      expect(stops.find(s => s.id === "live")?.text).toBe(
        `Open ${label} in this group. When a webinar is live, the video appears at the top.`,
      );
    }
    expect(firstWebinarRow(sidebarGroupsFor(["social"]))).toBeNull();
    expect(firstWebinarRow(sidebarGroupsFor(["main", "club"]).reverse())?.slug).toBe("club");
  });
  it("keeps phone list controls together before opening the room", () => {
    const stops = plan([], true);
    expect(stops.map(s => s.id)).toEqual(["welcome","find","rooms","live","more","bell","settings","conversation","writing","bot","done"]);
    expect(stops.map(s => stepScreen(s, true))).toEqual(["any","list","list","list","list","list","list","room","room","room","any"]);
  });
});

describe("tour eligibility", () => {
  const row = { created_at: "2027-01-05T00:00:00Z" };
  const day = "2027-01-05";
  it("starts only for unseen members from launch onward", () => {
    expect(tourStatus(true, row, day).auto).toBe(true);
    expect(tourStatus(true, row, null).auto).toBe(false);
    expect(tourStatus(true, row, "2027-01-06").auto).toBe(false);
    expect(tourStatus(false, row, day).auto).toBe(false);
    expect(tourStatus(true, null, day).auto).toBe(false);
    expect(tourStatus(true, { ...row, tour_seen_at: day }, day).auto).toBe(false);
    for (const result of ["done", "skipped"])
      expect(tourStatus(true, { ...row, tour_result: result }, day)).toEqual({ auto: false, result });
  });
  it("ignores even a configured production launch day in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("CHAT_TOUR_FIXTURE_DAY", undefined);
    try {
      expect(tourStatus(true, row).auto).toBe(false);
      expect(tourStatus(true, row, "2000-01-01").auto).toBe(false);
      vi.stubEnv("CHAT_TOUR_FIXTURE_DAY", day);
      expect(tourStatus(true, row, null).auto).toBe(true);
    } finally { vi.unstubAllEnvs(); }
  });
  it("keeps the device fallback separate for each account", () => {
    const values = new Map();
    vi.stubGlobal("localStorage", { getItem: values.get.bind(values), setItem: values.set.bind(values) });
    try {
      localResult("one", "skipped");
      localResult("two", "done");
      expect(localResult("one")).toBe("skipped");
      expect(localResult("two")).toBe("done");
      expect(localResult("two", "skipped")).toBe("done");
      expect(localResult("three")).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("tour preferences", () => {
  const user = { ok: true, user: { id: "member" }, access: { longboard: true } };
  const post = (result: string) => POST(new NextRequest("https://chat.test/api/chat/tour", {
    method: "POST", body: JSON.stringify({ result, account_id: "other" }),
  }));
  const get = () => GET(new NextRequest("https://chat.test/api/chat/theme", { headers: { "x-chat-tour": "1" } }));
  beforeEach(() => {
    vi.resetAllMocks();
    auth.mockResolvedValue(user);
    origin.mockReturnValue(true);
  });
  it("saves just the verified account's result and time and restores it with the theme", async () => {
    const rpc = vi.fn().mockResolvedValueOnce({ data: { result: "done" } })
      .mockResolvedValueOnce({ data: { tour_result: "done", tour_seen_at: "2027-01-05" } });
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { theme: "dark", text_size: "l" } }) };
    const from = vi.fn().mockReturnValue(query);
    admin.mockReturnValue({ from, rpc });
    expect((await post("done")).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("save_chat_tour", { p_account: "member", p_result: "done" });
    expect(await (await get()).json()).toEqual({ theme: "dark", palette: null, textSize: "l", tour: { result: "done", auto: false } });
    expect(from.mock.calls).toEqual([["chat_activity_preferences"]]);
    expect(rpc).toHaveBeenCalledWith("read_chat_tour", { p_account: "member" });
    expect(query.eq).toHaveBeenCalledWith("account_id", "member");
  });
  it("returns the database claim only for the signed-in account", async () => {
    const rpc = vi.fn().mockResolvedValueOnce({ data: { first: true } }).mockResolvedValueOnce({ data: { first: false } });
    admin.mockReturnValue({ rpc });
    for (const first of [true, false]) expect(await (await post("shown")).json()).toEqual({ first });
    expect(rpc).toHaveBeenCalledWith("save_chat_tour", { p_account: "member", p_result: "shown" });
  });
  it("falls back before migration", async () => {
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { theme: "light", text_size: "xl" } }) };
    const rpc = vi.fn().mockResolvedValue({ error: {} });
    admin.mockReturnValue({ from: () => query, rpc });
    expect((await post("skipped")).status).toBe(503);
    expect((await post("shown")).status).toBe(503);
    expect(await (await get()).json()).toEqual({ theme: "light", palette: null, textSize: "xl", tour: { auto: false, result: null } });
  });
  it("refuses unknown results, bots, guests and cross-site writes", async () => {
    expect((await post("maybe")).status).toBe(400);
    auth.mockResolvedValue({ ...user, access: { botRooms: ["main"] } });
    expect((await post("done")).status).toBe(403);
    auth.mockResolvedValue({ ...user, access: {} });
    expect((await post("done")).status).toBe(403);
    origin.mockReturnValue(false);
    expect((await post("done")).status).toBe(403);
    expect(admin).not.toHaveBeenCalled();
  });
});

describe("tooltip placement", () => {
  it("flips across the desktop and stays inside a shifted phone viewport", () => {
    const desktop = { left: 0, top: 0, width: 1280, height: 800 };
    const phone = { left: 20, top: 85, width: 390, height: 425 };
    for (const view of [desktop, phone]) {
      for (const horizontal of [0, 0.5, 1]) for (const vertical of [0, 0.5, 1]) {
        const box = { left: view.left + horizontal * (view.width - 80), top: view.top + vertical * (view.height - 44), width: 80, height: 44 };
        const { left, top, height } = tourPlacement(view, 344, 290, box);
        expect(left).toBeGreaterThanOrEqual(view.left);
        expect(top).toBeGreaterThanOrEqual(view.top);
        expect(left + 344).toBeLessThanOrEqual(view.left + view.width);
        expect(top + height).toBeLessThanOrEqual(view.top + view.height);
        expect(height).toBeGreaterThan(44);
        expect(left >= box.left + 80 || left + 344 <= box.left || top >= box.top + 44 || top + height <= box.top).toBe(true);
      }
    }
  });
});

describe("automatic opening", () => {
  it("starts immediately when free, then waits three uninterrupted seconds after a blocker", () => {
    vi.useFakeTimers();
    const drawing = { busy: false };
    const events = new EventTarget();
    vi.stubGlobal("document", Object.assign(events, {
      querySelector: () => drawing.busy ? null : {},
      querySelectorAll: () => [],
    }));
    vi.stubGlobal("window", globalThis);
    try {
      // The watcher looks twice a second, so a blocker counts from the last look that saw it.
      const watcher = watchTourAvailability();
      const claim = vi.fn(), show = vi.fn();
      watcher.whenFree(claim);
      expect(claim).toHaveBeenCalledOnce();
      drawing.busy = true;
      vi.advanceTimersByTime(500);
      drawing.busy = false;
      vi.advanceTimersByTime(2000);
      watcher.whenFree(show);
      expect(show).not.toHaveBeenCalled();
      drawing.busy = true;
      vi.advanceTimersByTime(4000);
      expect(show).not.toHaveBeenCalled();
      drawing.busy = false;
      vi.advanceTimersByTime(2999);
      expect(show).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(show).toHaveBeenCalledOnce();
      drawing.busy = true;
      watcher.whenFree(show);
      drawing.busy = false;
      watcher.stop();
      vi.advanceTimersByTime(4000);
      expect(show).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
