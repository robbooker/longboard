import { describe, expect, it, vi } from "vitest";
import { CHAT_HELPER_ACTION_IDS, runHelperAction, type HelperActionContext } from "@/lib/chatHelperActions";
import { MULTI_VIEW_BUSY, MULTI_VIEW_ROOMS_FAILED, MULTI_VIEW_ROOMS_LOADING, multiViewHelperContext, type HelperPane, type MultiViewHelperBrowser, type MultiViewHelperHost } from "@/lib/chatHelperMultiView";

const pane = (label: string | null, room: HelperPane["room"] = null, chat = !!room): HelperPane => ({
  label,
  room,
  jumpToLatest: chat ? vi.fn() : null,
});

function setup(host: Partial<MultiViewHelperHost> = {}, browser: Partial<MultiViewHelperBrowser> = {}) {
  const fullHost: MultiViewHelperHost = {
    unit: "card",
    view: "six",
    rooms: "ready",
    allowedRooms: ["main", "social", "gainers"],
    hasMember: true,
    canAccessSuperstar: false,
    panes: [pane("Gainers Table"), pane("LB", "main"), pane("Bob", null, true), pane(null)],
    active: 0,
    guard: vi.fn(() => true),
    focus: vi.fn(),
    place: vi.fn(() => true),
    ...host,
  };
  const fullBrowser: MultiViewHelperBrowser = {
    go: vi.fn(),
    isSmallScreen: () => false,
    chooseDualView: vi.fn(),
    openPopout: vi.fn(() => true),
    dispatch: vi.fn(),
    setTheme: vi.fn(),
    getTextSize: vi.fn(() => "m" as const),
    setTextSize: vi.fn(),
    setPopupAlert: vi.fn(async () => true),
    ...browser,
  };
  return { host: fullHost, browser: fullBrowser, ctx: multiViewHelperContext(fullHost, fullBrowser) };
}

describe("Booker Bot in the Dual, Quad and Six views", () => {
  it("changes the theme and pop-up alerts for the whole account, with no card involved", async () => {
    const { ctx, host, browser } = setup();
    expect(await runHelperAction("set_theme", { theme: "light" }, ctx)).toEqual({ ok: true, message: "Done. Your theme is now Light." });
    expect(browser.setTheme).toHaveBeenCalledWith("light");
    expect(await runHelperAction("set_popup_alert", { alert: "webinar", on: "off" }, ctx)).toEqual({
      ok: true,
      message: "Done. The pop-up alert for a webinar going live is now off.",
    });
    expect(browser.setPopupAlert).toHaveBeenCalledWith("webinar", false);
    expect(host.place).not.toHaveBeenCalled();
    expect(host.focus).not.toHaveBeenCalled();
    // Superstar alerts stay with the people who have Superstar Shorts.
    expect((await runHelperAction("set_popup_alert", { alert: "superstar", on: "on" }, ctx)).ok).toBe(false);
  });

  it("finds a room that is already on a card instead of opening it twice", async () => {
    const { ctx, host } = setup();
    expect(await runHelperAction("open_room", { room: "main" }, ctx)).toEqual({ ok: true, message: "Done. LB is on card 2." });
    expect(host.focus).toHaveBeenCalledWith(1);
    expect(host.place).not.toHaveBeenCalled();
  });

  it("puts a new room on an empty card first, and says which", async () => {
    const { ctx, host } = setup();
    expect(await runHelperAction("open_room", { room: "social" }, ctx)).toEqual({ ok: true, message: "Done. Social is now on card 4." });
    expect(host.place).toHaveBeenCalledWith(3, "social");
    expect(host.focus).toHaveBeenCalledWith(3);
  });

  it("with no empty card, adds the room to the stack of the one last touched and says how to get back", async () => {
    const { ctx, host } = setup({ unit: "pane", panes: [pane("LB", "main"), pane("Bob", null, true)], active: 1 });
    expect(ctx.describeAction!("open_room", { room: "social" })).toBe("Open Social as a new card on pane 2");
    expect(await runHelperAction("open_room", { room: "social" }, ctx)).toEqual({
      ok: true,
      message: "Done. Social is now on pane 2. Bob is still there: swipe the top of the pane, or use its arrows, to go back to it.",
    });
    expect(host.place).toHaveBeenCalledWith(1, "social");
  });

  it("shows a room that is further back in a stack instead of adding it again", async () => {
    const panes = [{ ...pane("LB", "main"), stacked: ["social" as const] }, { ...pane("Bob", null, true), stacked: ["gainers" as const, "social" as const] }];
    // The stack last used is looked at first; then the others.
    const second = setup({ unit: "pane", panes, active: 1 });
    expect(await runHelperAction("open_room", { room: "social" }, second.ctx)).toEqual({ ok: true, message: "Done. Social is now on pane 2." });
    expect(second.host.place).toHaveBeenCalledWith(1, "social");
    expect(second.host.focus).toHaveBeenCalledWith(1);
    const first = setup({ unit: "pane", panes, active: 0 });
    expect(await runHelperAction("open_room", { room: "gainers" }, first.ctx)).toEqual({ ok: true, message: "Done. Gainers is now on pane 2." });
    expect(first.host.place).toHaveBeenCalledWith(1, "gainers");
    // A room on screen still wins over one further back.
    expect(await runHelperAction("open_room", { room: "main" }, second.ctx)).toEqual({ ok: true, message: "Done. LB is on pane 1." });
  });

  it("with no empty card and a full stack, uses the one last touched and names what it replaced", async () => {
    const { ctx, host } = setup({ unit: "pane", panes: [pane("LB", "main"), { ...pane("Bob", null, true), full: true }], active: 1 });
    expect(await runHelperAction("open_room", { room: "social" }, ctx)).toEqual({
      ok: true,
      message: "Done. Social is now on pane 2, in place of Bob.",
    });
    expect(host.place).toHaveBeenCalledWith(1, "social");
  });

  it("does not claim a room opened when the view would not change (a message still sending)", async () => {
    const { ctx, host } = setup({ place: vi.fn(() => false) });
    expect(await runHelperAction("open_room", { room: "social" }, ctx)).toEqual({ ok: false, message: MULTI_VIEW_BUSY });
    expect(host.focus).not.toHaveBeenCalled();
    // A room the member cannot open never reaches the view.
    expect((await runHelperAction("open_room", { room: "shortscout" }, ctx)).ok).toBe(false);
    expect(host.place).toHaveBeenCalledTimes(1);
  });

  it("jumps to the latest only on the card last touched, and names it", async () => {
    const first = setup();
    // Card 1 is the Gainers Table: no chat. No other card is scrolled.
    expect(await runHelperAction("jump_to_latest", {}, first.ctx)).toEqual({
      ok: false,
      message: "There is no chat on card 1 to jump in. Click the card you mean, then ask again.",
    });
    for (const p of first.host.panes) if (p.jumpToLatest) expect(p.jumpToLatest).not.toHaveBeenCalled();

    const second = setup({ active: 2 });
    expect(await runHelperAction("jump_to_latest", {}, second.ctx)).toEqual({
      ok: true,
      message: "Done. Jumped to the latest messages in Bob (card 3).",
    });
    expect(second.host.panes[2].jumpToLatest).toHaveBeenCalledTimes(1);
    expect(second.host.panes[1].jumpToLatest).not.toHaveBeenCalled();
  });

  it("pops out the room on the card last touched, by name, and nothing when that card is not a room", async () => {
    const dm = setup({ active: 2 });
    expect(await runHelperAction("open_popout", {}, dm.ctx)).toEqual({
      ok: false,
      message: "Pop-out here works on a room. Click the card you mean, then ask again.",
    });
    expect(dm.browser.openPopout).not.toHaveBeenCalled();

    const room = setup({ active: 1 });
    expect(await runHelperAction("open_popout", {}, room.ctx)).toEqual({
      ok: true,
      message: "Done. Opened LB (card 2) in a pop-out window.",
    });
    expect(room.browser.openPopout).toHaveBeenCalledWith("main");

    const blocked = setup({ active: 1 }, { openPopout: vi.fn(() => false) });
    expect(await runHelperAction("open_popout", {}, blocked.ctx)).toEqual({
      ok: false,
      message: "Your browser blocked the pop-out window. Allow popups and try again.",
    });
  });

  it("says where search, the quick switcher and DM settings are instead of guessing a card", async () => {
    const { ctx, browser } = setup({ unit: "pane" });
    expect(await runHelperAction("open_search", {}, ctx)).toEqual({
      ok: false,
      message: "Search is part of Single chat. Use the Single chat link at the top left to get there.",
    });
    expect(await runHelperAction("open_quick_switcher", {}, ctx)).toEqual({
      ok: false,
      message:
        "The quick switcher is part of Single chat. Here, choose what each pane shows at the top of that pane. Each pane can hold several cards: swipe its top bar, or use the arrows under it, to move between them, and go one past the last to add a card.",
    });
    expect(await runHelperAction("open_settings", { panel: "dm" }, ctx)).toEqual({
      ok: false,
      message: "DM settings are part of Single chat. Use the Single chat link at the top left to get there.",
    });
    expect(browser.dispatch).not.toHaveBeenCalled();
    expect(browser.go).not.toHaveBeenCalled();
  });

  it("opens the account's settings panels", async () => {
    const { ctx, browser } = setup();
    const sent = () => vi.mocked(browser.dispatch).mock.calls.map(([event]) => [event.type, (event as CustomEvent).detail ?? null]);
    for (const panel of ["profile", "themes", "location", "notifications", "install"] as const) {
      expect((await runHelperAction("open_settings", { panel }, ctx)).ok).toBe(true);
    }
    expect(sent()).toEqual([
      ["chat-open-profile-settings", null],
      ["chat-open-profile-settings", "look"],
      ["chat-open-profile-settings", "location"],
      ["chat-open-push-settings", null],
      ["chat-open-install-guide", null],
    ]);
  });

  it("switches views, keeps the Dual view choice in step, and waits for a message still sending", async () => {
    const { ctx, browser } = setup();
    expect(await runHelperAction("open_view", { view: "six" }, ctx)).toEqual({ ok: true, message: "You are already in Six view." });
    expect(browser.go).not.toHaveBeenCalled();
    expect(await runHelperAction("open_view", { view: "dual" }, ctx)).toEqual({ ok: true, message: "Done. Opening Dual view." });
    expect(browser.chooseDualView).toHaveBeenLastCalledWith(true);
    expect(browser.go).toHaveBeenLastCalledWith("/chat/dual");
    expect(await runHelperAction("open_view", { view: "single" }, ctx)).toEqual({ ok: true, message: "Done. Opening Single chat." });
    expect(browser.chooseDualView).toHaveBeenLastCalledWith(false);
    expect(browser.go).toHaveBeenLastCalledWith("/chat");

    const busy = setup({ guard: () => false });
    expect(await runHelperAction("open_view", { view: "quad" }, busy.ctx)).toEqual({ ok: false, message: MULTI_VIEW_BUSY });
    expect(await runHelperAction("open_page", { page: "faq" }, busy.ctx)).toEqual({ ok: false, message: MULTI_VIEW_BUSY });
    expect(busy.browser.go).not.toHaveBeenCalled();

    // A phone has no room for the wider views (the same rule as the single chat).
    const phone = setup({ unit: "pane", view: "quad" }, { isSmallScreen: () => true });
    expect(await runHelperAction("open_view", { view: "six" }, phone.ctx)).toEqual({ ok: false, message: "That view needs a wider screen." });
    // The view already on screen is answered first, on a phone too.
    expect(await runHelperAction("open_view", { view: "quad" }, phone.ctx)).toEqual({ ok: true, message: "You are already in Quad view." });
    expect(phone.browser.go).not.toHaveBeenCalled();
  });

  it("names the card in the offer itself when something on it would be replaced", async () => {
    // Every stack here is full, so a new room has to take the place of the card showing.
    const full = [pane("LB", "main"), pane("Bob", null, true), pane("Gainers Table")].map((each) => ({ ...each, full: true }));
    const { ctx } = setup({ panes: full, active: 1 });
    expect(ctx.describeAction!("open_room", { room: "social" })).toBe("Open Social on card 2, in place of Bob");
    // The offer follows the card the member touches before agreeing, exactly as the action does.
    const moved = setup({ panes: full, active: 2 });
    expect(moved.ctx.describeAction!("open_room", { room: "social" })).toBe("Open Social on card 3, in place of Gainers Table");
    expect(await runHelperAction("open_room", { room: "social" }, moved.ctx)).toEqual({ ok: true, message: "Done. Social is now on card 3, in place of Gainers Table." });
    expect(moved.host.place).toHaveBeenCalledWith(2, "social");
    // Nothing is replaced: the plain offer stays (null means "use the usual wording").
    expect(ctx.describeAction!("open_room", { room: "main" })).toBeNull();
    // A full stack with its "full" page showing has no card on screen, yet it is not an empty card:
    // the room goes to the card last touched and takes the place of that stack's last card, and
    // both the offer and the answer say so.
    const onFullPage = [pane("LB", "main"), { label: null, room: null, jumpToLatest: null, full: true, replaces: "Gainers" }, pane("Bob", null, true)].map((each) => ({ ...each, full: true }));
    const page = setup({ panes: onFullPage, active: 1 });
    expect(page.ctx.describeAction!("open_room", { room: "social" })).toBe("Open Social on card 2, in place of Gainers");
    expect(await runHelperAction("open_room", { room: "social" }, page.ctx)).toEqual({ ok: true, message: "Done. Social is now on card 2, in place of Gainers." });
    expect(page.host.place).toHaveBeenCalledWith(1, "social");
    // Touching another card: that one, not the full page mistaken for an empty card.
    const elsewhere = setup({ panes: onFullPage, active: 0 });
    expect(elsewhere.ctx.describeAction!("open_room", { room: "social" })).toBe("Open Social on card 1, in place of LB");
    // The view could not place it (something unsent in the way): never "Done".
    const refused = setup({ panes: onFullPage, active: 1 });
    vi.mocked(refused.host.place).mockReturnValue(false);
    const answer = await runHelperAction("open_room", { room: "social" }, refused.ctx);
    expect(answer.ok).toBe(false);
    expect(answer.message).not.toMatch(/^Done/);
    // A stack with space: the room joins it as a new card, and the offer names the card it joins.
    const roomy = setup({ panes: [pane("LB", "main"), pane("Bob", null, true)], active: 1 });
    expect(roomy.ctx.describeAction!("open_room", { room: "social" })).toBe("Open Social as a new card on card 2");
    expect(setup().ctx.describeAction!("open_room", { room: "social" })).toBeNull();
    // Other actions, a room the member cannot open, and a room list not read yet keep the usual wording.
    expect(ctx.describeAction!("set_theme", { theme: "light" })).toBeNull();
    expect(ctx.describeAction!("open_room", { room: "shortscout" })).toBeNull();
    expect(setup({ panes: full, rooms: "loading" }).ctx.describeAction!("open_room", { room: "social" })).toBeNull();
    expect(ctx.describeAction!("open_room", null)).toBeNull();
  });

  it("while the room list is loading or failed to load, open_room says so and acts on nothing", async () => {
    const loading = setup({ rooms: "loading", allowedRooms: [], panes: [pane(null), pane(null)] });
    expect(await runHelperAction("open_room", { room: "social" }, loading.ctx)).toEqual({ ok: false, message: MULTI_VIEW_ROOMS_LOADING });
    const failed = setup({ rooms: "failed", allowedRooms: [], panes: [pane(null), pane(null)] });
    expect(await runHelperAction("open_room", { room: "social" }, failed.ctx)).toEqual({ ok: false, message: MULTI_VIEW_ROOMS_FAILED });
    for (const { host } of [loading, failed]) {
      expect(host.place).not.toHaveBeenCalled();
      expect(host.focus).not.toHaveBeenCalled();
    }
    expect(MULTI_VIEW_ROOMS_LOADING).toBe("Your room list is still loading. Try again in a moment.");
    expect(MULTI_VIEW_ROOMS_FAILED).toBe("Your room list could not be loaded. Try again in a moment.");
  });

  it("opens the FAQ in the single chat and the calendar at its own address", async () => {
    const { ctx, browser } = setup();
    expect(await runHelperAction("open_page", { page: "faq" }, ctx)).toEqual({ ok: true, message: "Done. Opening the FAQ in Single chat." });
    expect(browser.go).toHaveBeenLastCalledWith("/chat?page=faq");
    expect(await runHelperAction("open_page", { page: "webinar-calendar" }, ctx)).toEqual({ ok: true, message: "Done. Opening the Webinar calendar." });
    expect(browser.go).toHaveBeenLastCalledWith("/chat/calendar");
    // The FAQ is for members with the Social room, as in the single chat.
    const noFaq = setup({ allowedRooms: ["main"] });
    expect(await runHelperAction("open_page", { page: "faq" }, noFaq.ctx)).toEqual({ ok: false, message: "The FAQ page is not available for this account." });
    expect(noFaq.browser.go).not.toHaveBeenCalled();
  });

  it("opens the Goal Grid at its own address", async () => {
    const { ctx, browser } = setup();
    expect(await runHelperAction("open_page", { page: "goal-grid" }, ctx)).toEqual({ ok: true, message: "Done. Opening the Goal Grid." });
    expect(browser.go).toHaveBeenLastCalledWith("/chat/goal-grid");
  });

  it("has an answer for every action in the catalog, with no em dash in any line", async () => {
    const params: Record<string, unknown> = {
      open_view: { view: "quad" },
      set_theme: { theme: "dark" },
      set_popup_alert: { alert: "mentions", on: "on" },
      open_room: { room: "gainers" },
      open_settings: { panel: "dm" },
      open_page: { page: "faq" },
    };
    for (const id of CHAT_HELPER_ACTION_IDS) {
      const { ctx } = setup();
      const result = await runHelperAction(id, params[id] ?? {}, ctx);
      expect(result.message.length).toBeGreaterThan(0);
      expect(result.message).not.toContain("\u2014");
    }
  });

  it("the single chat's plain yes/no answers still read as before", async () => {
    const plain: HelperActionContext = { ...setup().ctx, currentView: undefined, roomsNotReady: undefined, describeAction: undefined, allowedRooms: ["social"], isSmallScreen: () => true, openView: () => undefined, openSearch: () => false, jumpToLatest: () => true, openRoom: () => undefined };
    // Without the multi-pane fields nothing new is said: the wider-screen and access answers are as they were.
    expect(await runHelperAction("open_view", { view: "quad" }, plain)).toEqual({ ok: false, message: "That view needs a wider screen." });
    expect(await runHelperAction("open_view", { view: "single" }, plain)).toEqual({ ok: true, message: "Done. You are now in Single chat." });
    expect(await runHelperAction("open_room", { room: "main" }, plain)).toEqual({ ok: false, message: "You do not have access to LB." });
    expect(await runHelperAction("open_search", {}, plain)).toEqual({ ok: false, message: "Search is not available in this view." });
    expect(await runHelperAction("jump_to_latest", {}, plain)).toEqual({ ok: true, message: "Done. Jumped to the latest messages." });
    expect(await runHelperAction("open_room", { room: "social" }, plain)).toEqual({ ok: true, message: "Done. You are now in Social." });
  });
});
