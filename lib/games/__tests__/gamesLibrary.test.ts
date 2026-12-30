import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { auth, redirect } = vi.hoisted(() => ({
  auth: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
}));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("next/navigation", () => ({ redirect }));

import { CHAT_APPS, GAMES_ROW, appSite, chatAppsIn, isChatAppId, isGamesApp, sidebarAppsIn, sidebarRowsIn } from "@/lib/chatApps";
import { chatAppsFor } from "@/lib/chatApps.server";
import { CHAT_LOGIN_PAGES, GAMES_LOGIN_PAGE, GAMES_PATH, chatLoginPageQuery, chatPageReturnPath } from "@/lib/chatLoginPage";
import { canUseCrossword } from "@/lib/crosswordAccess";
import { canUseGames } from "@/lib/games/access";
import { requireGamesMember } from "@/lib/games/gate.server";
import { GAMES, gameById } from "@/lib/games/registry";

const root = process.cwd();
const access = (patch: Record<string, unknown> = {}) => ({ longboard: false, shortscout: false, admin: false, ...patch }) as never;

describe("the games registry", () => {
  it("lists the Crossword, Blocks and Backgammon, in that order", () => {
    expect(GAMES.map((g) => [g.id, g.name, g.href])).toEqual([
      ["crossword", "Crossword", "/chat?page=crossword"],
      ["blocks", "Blocks", "/chat/games/blocks"],
      ["backgammon", "Backgammon", "/chat/games/backgammon"],
    ]);
  });

  it("every game has its own id, a name, one plain line and a link inside the chat", () => {
    expect(new Set(GAMES.map((g) => g.id)).size).toBe(GAMES.length);
    for (const game of GAMES) {
      expect(game.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(game.name.trim()).toBe(game.name);
      expect(game.description.length).toBeGreaterThan(10);
      expect(game.description.length).toBeLessThan(90);
      expect(`${game.name} ${game.description}`).not.toMatch(/[\u2014\u2013]/);
      expect(game.description).not.toMatch(/\.$/);
      expect(game.href).toMatch(/^\/chat(\/games\/[a-z0-9-]+|\?page=[a-z0-9-]+)$/);
      expect(gameById(game.id)).toBe(game);
    }
    expect(gameById("nope")).toBeNull();
  });

  it("a game with a page of its own has that page, behind the Games door", () => {
    for (const game of GAMES) {
      const own = /^\/chat\/games\/([a-z0-9-]+)$/.exec(game.href);
      if (!own) continue;
      const page = join(root, "app/chat/games", own[1], "page.tsx");
      expect(existsSync(page), game.id).toBe(true);
      expect(readFileSync(page, "utf8")).toContain("await requireGamesMember()");
    }
    expect(readFileSync(join(root, "app/chat/games/page.tsx"), "utf8")).toContain("await requireGamesMember()");
  });

  it("a game that opens inside the chat is a chat app marked as a game", () => {
    for (const game of GAMES) {
      const inChat = /^\/chat\?page=([a-z0-9-]+)$/.exec(game.href);
      if (!inChat) continue;
      expect(isChatAppId(inChat[1]), game.id).toBe(true);
      expect(chatAppsIn([inChat[1]]).every(isGamesApp)).toBe(true);
    }
    // And the other way round: every chat app marked as a game is on a card.
    for (const app of CHAT_APPS.filter(isGamesApp)) expect(GAMES.some((g) => g.href === `/chat?page=${app.id}`), app.id).toBe(true);
  });

  it("every game has a drawing for its card", () => {
    const art = readFileSync(join(root, "components/chat/games/GameArt.tsx"), "utf8");
    expect(art).toContain("const ART: Record<GameId, () => ReactNode>");
    for (const game of GAMES) expect(art).toMatch(new RegExp(`\\n  ${game.id}: \\w+Art,`));
  });

  it("Blocks is its own game: no other game's name anywhere in the games' files", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (!path.endsWith("gamesLibrary.test.ts")) files.push(path);
      }
    };
    for (const dir of ["lib/games", "components/chat/games", "app/chat/games"]) walk(dir);
    expect(files.length).toBeGreaterThan(8);
    const banned = new RegExp(["tet", "ris"].join("") + "|" + ["tet", "romino"].join(""), "i");
    for (const file of files) expect(banned.test(readFileSync(join(root, file), "utf8")) || banned.test(file), file).toBe(false);
  });
});

describe("Games in the sidebar", () => {
  const all = CHAT_APPS.map((a) => a.id);

  it("is one Games row that links to the library, where the Crossword's row used to be", () => {
    expect(GAMES_ROW).toEqual({ id: "games", label: "Games", initials: "GM", href: "/chat/games" });
    expect(sidebarRowsIn(all).map((r) => r.id)).toEqual(["reader", "trading-desk", "tasks", "live-chart", "balloons", "superstar", "games", "free-willy", "project-5k", "big-trades"]);
    const games = sidebarRowsIn(all).find((r) => r.id === "games")!;
    expect(games).toEqual({ ...GAMES_ROW, app: null });
    // Games is a link, not an app: no pane, no card, no /chat?page= name inside the chat.
    expect(isChatAppId("games")).toBe(false);
  });

  it("the Crossword has no row of its own any more, but is still an app (its link, pane and card)", () => {
    expect(sidebarRowsIn(all).some((r) => r.id === "crossword")).toBe(false);
    expect(sidebarAppsIn(all).some((a) => a.id === "crossword")).toBe(false);
    expect(isChatAppId("crossword")).toBe(true);
    expect(CHAT_APPS.filter(isGamesApp).map((a) => a.id)).toEqual(["crossword"]);
    expect(CHAT_LOGIN_PAGES).toContain("crossword");
  });

  it("every other row is an app with its /chat?page= link", () => {
    for (const row of sidebarRowsIn(all)) {
      if (row.id === "games") continue;
      expect(row.app?.id).toBe(row.id);
      // An app that is a site of its own (Tasks) links to that site instead.
      expect(row.href).toBe(appSite(row.id)?.href ?? `/chat?page=${row.id}`);
    }
  });

  it("shows for exactly the members who have the Crossword", async () => {
    expect(sidebarRowsIn(["reader", "superstar", "crossword"]).map((r) => r.id)).toEqual(["reader", "superstar", "games"]);
    expect(sidebarRowsIn(["reader", "superstar"]).map((r) => r.id)).toEqual(["reader", "superstar"]);
    expect(sidebarRowsIn([])).toEqual([]);
    expect(sidebarRowsIn(null)).toEqual([]);
    const cases: Array<[string, ReturnType<typeof access>]> = [
      ["club member", access({ member: ["club-room"] })],
      ["Longboard member", access({ longboard: true })],
      ["ShortScout member", access({ shortscout: true })],
      ["admin", access({ admin: true })],
      ["public-webinar-only guest", access({ member: ["public-webinar"] })],
      ["no access at all", access()],
      ["bot", access({ botRooms: ["social"] })],
      ["bot with Longboard flags", access({ longboard: true, botRooms: ["social", "main"] })],
    ];
    for (const [who, a] of cases) {
      const apps = await chatAppsFor({ user: { id: "acct" }, access: a });
      expect(sidebarRowsIn(apps).some((r) => r.id === "games"), who).toBe(canUseCrossword({ access: a }));
      expect(canUseGames({ access: a }), who).toBe(canUseCrossword({ access: a }));
    }
    expect(canUseGames({ access: access({ member: ["club-room"] }) })).toBe(true);
    expect(canUseGames({ access: access({ member: ["public-webinar"] }) })).toBe(false);
    expect(canUseGames({ access: access({ longboard: true, botRooms: ["social"] }) })).toBe(false);
  });
});

describe("the door on the Games pages", () => {
  beforeEach(() => {
    auth.mockReset();
    redirect.mockClear();
  });

  it("lets a member in", async () => {
    auth.mockResolvedValue({ ok: true, user: { id: "acct-1" }, access: access({ member: ["club-room"] }) });
    expect(await requireGamesMember()).toEqual({ accountId: "acct-1" });
    expect(redirect).not.toHaveBeenCalled();
  });

  it("sends a signed-out visitor to sign in, to come back to Games", async () => {
    auth.mockResolvedValue({ ok: false, status: 401, error: "Sign in" });
    await expect(requireGamesMember()).rejects.toThrow("REDIRECT /chat/login?page=games");
    // The sign-in carries the name, and /chat?page=games is sent on to the library (app/chat/page.tsx).
    expect(GAMES_LOGIN_PAGE).toBe("games");
    expect(GAMES_PATH).toBe("/chat/games");
    expect(chatLoginPageQuery("games")).toBe("&page=games");
    expect(chatPageReturnPath("games")).toBe("/chat?page=games");
    expect(readFileSync(join(root, "app/chat/page.tsx"), "utf8")).toContain("if (params.page === GAMES_LOGIN_PAGE) redirect(GAMES_PATH);");
  });

  it("sends a bot, a public-only guest and an account that cannot be verified to the chat", async () => {
    for (const result of [
      { ok: true, user: { id: "bot" }, access: access({ botRooms: ["social"] }) },
      { ok: true, user: { id: "guest" }, access: access({ member: ["public-webinar"] }) },
      { ok: false, status: 403, error: "No access" },
      { ok: false, status: 503, error: "Unavailable" },
    ]) {
      auth.mockResolvedValue(result);
      await expect(requireGamesMember()).rejects.toThrow("REDIRECT /chat");
      expect(redirect).toHaveBeenLastCalledWith("/chat");
    }
  });
});
