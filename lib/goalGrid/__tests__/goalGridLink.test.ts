import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CHAT_APPS, GAMES_ROW, GOAL_GRID_ROW, INNER_CIRCLE_UPGRADE_ROW, sidebarRowsIn } from "@/lib/chatApps";
import { CHAT_HELPER_PAGES, CHAT_HELPER_CATALOG, runHelperAction, validateHelperAction, type HelperActionContext } from "@/lib/chatHelperActions";

// The links to the Goal Grid: the row in the sidebar's Apps section, the quick switcher item and
// the Helper's page. All three are plain links to the page's own address, shown to whoever the
// page's own rule (canUseGoalGrid) lets in.

const source = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

function helperContext(overrides: Partial<HelperActionContext> = {}): HelperActionContext {
  return {
    allowedRooms: ["main", "social"],
    isPopout: false,
    hasAccount: true,
    hasMember: true,
    showFaq: true,
    showGoalGrid: true,
    canAccessSuperstar: false,
    openView: vi.fn(),
    setTheme: vi.fn(),
    getTextSize: vi.fn(() => "m" as const),
    setTextSize: vi.fn(),
    setPopupAlert: vi.fn(async () => true),
    openRoom: vi.fn(),
    openSettings: vi.fn(() => true),
    openSearch: vi.fn(() => true),
    openPopout: vi.fn(() => "opened" as const),
    openQuickSwitcher: vi.fn(() => true),
    openPage: vi.fn(() => true),
    jumpToLatest: vi.fn(() => true),
    ...overrides,
  };
}

describe("the Goal Grid row", () => {
  it("is a plain link to the page, named Goal Grid, and not an app", () => {
    expect(GOAL_GRID_ROW).toEqual({ id: "goal-grid", label: "Goal Grid", initials: "GG", href: "/chat/goal-grid" });
    expect(GOAL_GRID_ROW.label).not.toMatch(/\u2014/);
    expect(CHAT_APPS.some((app) => (app.id as string) === GOAL_GRID_ROW.id)).toBe(false);
    // It is not one of the rows built from a member's apps: the server answers for it on its own.
    expect(sidebarRowsIn(CHAT_APPS.map((app) => app.id)).some((row) => row.id === GOAL_GRID_ROW.id)).toBe(false);
    // No two link rows share an id or their initials.
    expect(new Set([GOAL_GRID_ROW.id, GAMES_ROW.id, INNER_CIRCLE_UPGRADE_ROW.id]).size).toBe(3);
    expect(new Set([GOAL_GRID_ROW.initials, GAMES_ROW.initials, INNER_CIRCLE_UPGRADE_ROW.initials]).size).toBe(3);
  });

  it("is shown by the page's own rule, asked on the server and passed on as yes or no", () => {
    const page = source("app/chat/page.tsx");
    expect(page).toContain('import { canUseGoalGrid } from "@/lib/goalGrid/access";');
    expect(page).toContain("goalGrid={canUseGoalGrid(auth)}");
    // The Goal Grid page itself still asks the same rule.
    expect(source("app/chat/goal-grid/page.tsx")).toContain('if (!canUseGoalGrid(auth)) redirect("/chat");');
    // The sidebar row, the quick switcher item and the Helper all hang off that one answer, and
    // only for a signed-in member with a chat name.
    const chat = source("components/chat/PublicChat.tsx");
    expect(chat).toContain("showGoalGrid={!pane && !!accountId && !!member && goalGrid}");
    expect(chat).toContain("showGoalGrid={!!accountId && !!member && goalGrid}");
    expect(chat).toContain("const showGoalGrid = !props.pane && !!props.accountId && !!member && !!props.goalGrid;");
    const nav = source("components/chat/room/RoomNav.tsx");
    expect(nav).toContain("showGoalGrid = false,");
    expect(nav).toContain("showGoalGrid && (");
    expect(nav).toContain("data-chat-app-link={GOAL_GRID_ROW.id}");
  });
});

describe("the Goal Grid in the quick switcher", () => {
  it("is one item that opens the page, and only when the server said yes", async () => {
    const { quickSwitcherGoalGrid } = await import("@/components/chat/room/RoomQuickSwitcher");
    const go = vi.fn();
    expect(quickSwitcherGoalGrid(false, go)).toEqual([]);
    const items = quickSwitcherGoalGrid(true, go);
    expect(items.map((item) => [item.key, item.label, item.hint])).toEqual([["page:goal-grid", "Goal Grid", "App"]]);
    expect(go).not.toHaveBeenCalled();
    items[0].onSelect();
    expect(go).toHaveBeenCalledWith("/chat/goal-grid");
    // Typing a few letters finds it: the switcher matches on the label and the hint.
    expect(`${items[0].label} ${items[0].hint}`.toLowerCase()).toContain("goal");
  });
});

describe("the Helper opens the Goal Grid", () => {
  it("lists it as a page it can open", () => {
    expect(CHAT_HELPER_PAGES.map((page) => page.id)).toEqual(["faq", "webinar-calendar", "goal-grid"]);
    expect(CHAT_HELPER_PAGES.find((page) => page.id === "goal-grid")?.label).toBe("Goal Grid");
    const action = CHAT_HELPER_CATALOG.find((known) => known.id === "open_page");
    expect(action?.description).toContain("goal-grid (Goal Grid");
    expect(action?.description).not.toMatch(/\u2014/);
    expect(validateHelperAction("open_page", { page: "goal-grid" })).toEqual({
      ok: true,
      proposal: { actionId: "open_page", params: { page: "goal-grid" }, label: "Open Goal Grid" },
    });
  });

  it("opens it for a member who has it", async () => {
    const ctx = helperContext();
    expect(await runHelperAction("open_page", { page: "goal-grid" }, ctx)).toEqual({ ok: true, message: "Done. Opened Goal Grid." });
    expect(ctx.openPage).toHaveBeenCalledWith("goal-grid");
  });

  it("refuses, and opens nothing, for an account without it", async () => {
    const ctx = helperContext({ showGoalGrid: false });
    expect(await runHelperAction("open_page", { page: "goal-grid" }, ctx)).toEqual({ ok: false, message: "The Goal Grid is not available for this account." });
    expect(ctx.openPage).not.toHaveBeenCalled();
    // The other pages are untouched by that answer.
    expect((await runHelperAction("open_page", { page: "faq" }, ctx)).ok).toBe(true);
  });
});
