import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { newChatLoginSecret } from "@/lib/chatLoginProof";
import { CHAT_LOGIN_COOKIE, CHAT_LOGIN_PAGE_COOKIE } from "@/lib/chatLoginConfig";
import { RESEARCH_PAGES } from "@/lib/club/reports";
import { CHAT_LOGIN_PAGES, chatLoginPageParam, chatLoginPageQuery, chatPageReturnPath, parseChatLoginPage } from "@/lib/chatLoginPage";
import { CHAT_APPS, isPageApp } from "@/lib/chatApps";
import { parseJoinNext } from "@/lib/members/doors";
import { FAQ_CHAT_PAGE, GAINERS_TABLE_PAGE, NEWS_FEED_PAGE } from "@/components/chat/hooks/useChatPages";
import { GROK_BOT_GUIDE_PAGE } from "@/lib/bringAi/yourAiState";

const mock = vi.hoisted(() => ({ auth: vi.fn(), chatAuth: vi.fn(), insert: vi.fn(), lookup: vi.fn(), rpc: vi.fn(), from: vi.fn(), proof: vi.fn(), shortScoutProfile: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getCurrentUser: mock.auth }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mock.chatAuth }));
vi.mock("@/components/chat/PublicChat", () => ({ default: () => null }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => ({ from: mock.from, rpc: mock.rpc }), requestOriginAllowed: () => true }));
vi.mock("@/lib/chatShortScoutAuthorization", () => ({ verifyCurrentShortScoutAuthorization: mock.proof }));
vi.mock("@/lib/chatShortScoutProfile", () => ({ shortScoutProfileState: mock.shortScoutProfile }));
vi.mock("@/lib/fonts/chatBladeFont", () => ({ michroma: { variable: "m" } }));
vi.mock("@/lib/fonts/chatTerminalFont", () => ({ jetbrainsMono: { variable: "j" } }));
vi.mock("@/components/login/chatLoginFonts", () => ({ chatLoginFonts: "login-fonts" }));
vi.mock("@/components/login/LoginForm", () => ({
  default: ({ chatBackHref }: { chatBackHref: string }) => createElement("a", { "data-back": chatBackHref, href: chatBackHref }),
}));
vi.mock("@/components/chat/ShortScoutProfileSwitch", () => ({ default: () => null }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next/headers", () => ({ cookies: async () => new Map<string, string>(), headers: async () => new Headers() }));

import { GET as start } from "@/app/api/chat/login/start/route";
import { GET as callback } from "@/app/api/chat/login/callback/route";
import ChatPage from "@/app/chat/page";
import ChatLogin from "@/app/chat/login/page";
import Connected from "@/app/chat/login/connected/page";
import LoginPage from "@/app/login/page";

const BAD: unknown[] = [
  "https://evil.example",
  "//evil.example",
  "/chat",
  "/\\evil.example",
  "javascript:alert(1)",
  "free-willy&next=https://evil.example",
  "free-willy/",
  "free-willy#x",
  " free-willy",
  "Free-Willy",
  "free%2Dwilly",
  "no-such-page",
  // Pages a signed-out link has no use for, and a page app (its link is its page's own slug).
  "new",
  "waiting",
  "calendar",
  "",
  null,
  undefined,
  42,
  ["free-willy"],
  ["free-willy", "faq"],
];

function setCookie(response: Response, name: string): string {
  const found = response.headers.getSetCookie().find((line) => line.startsWith(`${name}=`));
  if (!found) throw new Error(`missing ${name} Set-Cookie header`);
  return found;
}
const cookieValue = (response: Response, name: string) => setCookie(response, name).slice(name.length + 1).split(";")[0];

beforeEach(() => {
  vi.clearAllMocks();
  const builder: Record<string, unknown> = { insert: mock.insert };
  for (const method of ["select", "eq", "is", "gt", "update"]) builder[method] = () => builder;
  builder.maybeSingle = mock.lookup;
  mock.from.mockReturnValue(builder);
  mock.insert.mockResolvedValue({ error: null });
  mock.lookup.mockResolvedValue({ data: { link_user_id: null }, error: null });
  mock.auth.mockResolvedValue({ ok: false, status: 401 });
  mock.chatAuth.mockResolvedValue({ ok: false, status: 401 });
  mock.proof.mockResolvedValue({ state: "allow", level: "mastermind" });
  mock.shortScoutProfile.mockResolvedValue("none");
  mock.rpc.mockImplementation((name: string) =>
    Promise.resolve({
      data: name === "begin_chat_login_authorization" ? { subject: "10000000-0000-4000-8000-000000000001", generation: 1 } : { room: "shortscout", popout: false, sessionMaxAge: 2592000 },
      error: null,
    }),
  );
});

describe("which page a sign-in may carry", () => {
  it("is the chat's built-in pages and the apps with a link of their own, nothing else", () => {
    expect([...CHAT_LOGIN_PAGES].sort()).toEqual(
      [FAQ_CHAT_PAGE, GAINERS_TABLE_PAGE, NEWS_FEED_PAGE, GROK_BOT_GUIDE_PAGE, "rockwell-journal", "security-checks", ...RESEARCH_PAGES, "games", ...CHAT_APPS.filter((app) => !isPageApp(app)).map((app) => app.id)].sort(),
    );
    for (const id of ["free-willy", "project-5k", "big-trades"]) expect(CHAT_LOGIN_PAGES).toContain(id);
    // Plain words only: nothing in the list could change an address's meaning.
    for (const page of CHAT_LOGIN_PAGES) expect(page).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it("keeps a known page exactly as written", () => {
    for (const page of CHAT_LOGIN_PAGES) {
      expect(parseChatLoginPage(page)).toBe(page);
      expect(chatLoginPageQuery(page)).toBe(`&page=${page}`);
      expect(chatPageReturnPath(page)).toBe(`/chat?page=${page}`);
      expect(chatLoginPageParam(new URLSearchParams({ page }))).toBe(page);
    }
  });

  it("drops everything else: web addresses, other paths, made-up names, repeats", () => {
    for (const bad of BAD) {
      expect(parseChatLoginPage(bad)).toBeNull();
      expect(chatLoginPageQuery(bad)).toBe("");
      expect(chatPageReturnPath(bad)).toBeNull();
    }
    expect(chatLoginPageParam(new URLSearchParams("page=free-willy&page=faq"))).toBeNull();
    expect(chatLoginPageParam(new URLSearchParams("page=https%3A%2F%2Fevil.example"))).toBeNull();
    expect(chatLoginPageParam(new URLSearchParams("room=main"))).toBeNull();
  });

  it("carries the link to one live chart whole, and only an exact one", () => {
    for (const page of ["live-chart:DFLI:240", "live-chart:BRK.B:2"]) {
      expect(parseChatLoginPage(page)).toBe(page);
      expect(chatLoginPageParam(new URLSearchParams({ page }))).toBe(page);
      expect(parseJoinNext(`/chat?page=${page}`)).toBe(`/chat?page=${page}`);
    }
    for (const bad of ["live-chart:dfli:240", "live-chart:DFLI:3", "live-chart:DFLI", "live-chart:DFLI:240:2", "live-chart::240", "live-chart:DFLI:240&next=//evil.example", "live-chart:DFLI:0240", "live-chart:TOOLONGNAME:2", "other:DFLI:240", "live-chart:DFLI:240 ", "live-chart://evil.example:2"]) {
      expect(parseChatLoginPage(bad), bad).toBeNull();
      expect(parseJoinNext(`/chat?page=${bad}`), bad).toBeNull();
    }
    expect(parseJoinNext("live-chart:DFLI:240")).toBeNull();
    expect(parseJoinNext("https://evil.example/chat?page=live-chart:DFLI:240")).toBeNull();
  });

  it("the club's email sign-in returns to a known page only as the whole exact address", () => {
    expect(parseJoinNext("/chat?page=free-willy")).toBe("/chat?page=free-willy");
    expect(parseJoinNext("/chat?page=project-5k")).toBe("/chat?page=project-5k");
    for (const bad of ["/chat?page=no-such-page", "/chat?page=free-willy&next=https://evil.example", "/chat?page=https://evil.example", "//evil.example/chat?page=free-willy", "https://evil.example/chat?page=free-willy", "/chat?page=free-willy#x", "/chat?page=", "/chat"]) {
      expect(parseJoinNext(bad)).toBeNull();
    }
  });
});

describe("a signed-out visitor to /chat?page=<name>", () => {
  it("goes to the sign-in page with a known page, and without anything else", async () => {
    await expect(ChatPage({ searchParams: Promise.resolve({ page: "free-willy" }) })).rejects.toThrow(/^redirect:\/chat\/login\?room=main&page=free-willy$/);
    await expect(ChatPage({ searchParams: Promise.resolve({ room: "club", popout: "1", page: "project-5k" }) })).rejects.toThrow(/^redirect:\/chat\/login\?room=club&popout=1&page=project-5k$/);
    // No page: exactly as before.
    await expect(ChatPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(/^redirect:\/chat\/login\?room=main$/);
    for (const bad of ["https://evil.example", "//evil.example", "no-such-page", ["free-willy", "faq"]]) {
      await expect(ChatPage({ searchParams: Promise.resolve({ page: bad }) })).rejects.toThrow(/^redirect:\/chat\/login\?room=main$/);
    }
  });

  it("the sign-in page hands the page to each sign-in that can return to it", async () => {
    const html = renderToStaticMarkup(await ChatLogin({ searchParams: Promise.resolve({ room: "main", page: "free-willy" }) }));
    expect(html).toContain(`href="/login?next=${encodeURIComponent("/chat?room=main&page=free-willy")}"`);
    expect(html).toContain('href="/api/chat/login/start?room=main&amp;page=free-willy"');
    expect(html).toContain(`href="/join/club?next=${encodeURIComponent("/chat?page=free-willy")}"`);

    const plain = renderToStaticMarkup(await ChatLogin({ searchParams: Promise.resolve({ room: "main" }) }));
    expect(plain).toContain(`href="/login?next=${encodeURIComponent("/chat?room=main")}"`);
    expect(plain).toContain('href="/api/chat/login/start?room=main"');
    expect(plain).toContain('href="/join/club"');

    for (const bad of ["https://evil.example", "no-such-page", ["free-willy", "faq"]]) {
      const dropped = renderToStaticMarkup(await ChatLogin({ searchParams: Promise.resolve({ room: "main", page: bad }) }));
      expect(dropped).toContain(`href="/login?next=${encodeURIComponent("/chat?room=main")}"`);
      expect(dropped).toContain('href="/join/club"');
      expect(dropped).not.toContain("evil");
      expect(dropped).not.toContain("page=");
    }
  });

  it("the Rob Booker sign-in's back link keeps a known page", async () => {
    const kept = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ next: "/chat?room=main&page=free-willy" }) }));
    expect(kept).toContain('data-back="/chat/login?room=main&amp;page=free-willy"');
    for (const bad of ["/chat?room=main&page=https://evil.example", "/chat?room=main&page=no-such-page", "/chat?room=main&page=free-willy&page=faq"]) {
      expect(renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ next: bad }) }))).toContain('data-back="/chat/login?room=main"');
    }
  });

  it("the ShortScout sign-in remembers a known page for five minutes and returns to it", async () => {
    const startRes = await start(new NextRequest("https://www.longboardai.com/api/chat/login/start?room=shortscout&page=free-willy"));
    const pageHeader = setCookie(startRes, CHAT_LOGIN_PAGE_COOKIE);
    expect(pageHeader).toContain(`${CHAT_LOGIN_PAGE_COOKIE}=free-willy;`);
    expect(pageHeader).toContain("Max-Age=300");
    expect(pageHeader).toContain("HttpOnly");
    const state = new URL(startRes.headers.get("location")!).searchParams.get("state")!;
    // ShortScout is never told the page.
    expect(startRes.headers.get("location")).not.toContain("free-willy");
    const login = cookieValue(startRes, CHAT_LOGIN_COOKIE);
    const request = (page?: string) =>
      new NextRequest(`https://www.longboardai.com/api/chat/login/callback?state=${state}&code=${newChatLoginSecret()}`, {
        headers: { cookie: [`${CHAT_LOGIN_COOKIE}=${login}`, ...(page === undefined ? [] : [`${CHAT_LOGIN_PAGE_COOKIE}=${page}`])].join("; ") },
      });

    const back = await callback(request("free-willy"));
    expect(back.headers.get("location")).toBe("https://www.longboardai.com/chat?room=shortscout&page=free-willy");
    expect(setCookie(back, CHAT_LOGIN_PAGE_COOKIE)).toContain("Max-Age=0");

    // No cookie, or one that isn't a known page (it is checked again on the way back): the room only.
    expect((await callback(request())).headers.get("location")).toBe("https://www.longboardai.com/chat?room=shortscout");
    for (const bad of ["https%3A%2F%2Fevil.example", "no-such-page", "1"]) {
      expect((await callback(request(bad))).headers.get("location")).toBe("https://www.longboardai.com/chat?room=shortscout");
    }
  });

  it("the ShortScout sign-in clears an old page when there is none this time", async () => {
    for (const url of ["https://www.longboardai.com/api/chat/login/start?room=shortscout", "https://www.longboardai.com/api/chat/login/start?room=shortscout&page=https%3A%2F%2Fevil.example"]) {
      const header = setCookie(await start(new NextRequest(url)), CHAT_LOGIN_PAGE_COOKIE);
      expect(header).toContain(`${CHAT_LOGIN_PAGE_COOKIE}=;`);
      expect(header).toContain("Max-Age=0");
    }
  });

  it("the ShortScout connected page's Continue link keeps a known page", async () => {
    mock.chatAuth.mockResolvedValue({ ok: true, user: { id: "u1" }, access: { longboard: true, shortscout: true, shortscoutMember: true } });
    const html = renderToStaticMarkup(await Connected({ searchParams: Promise.resolve({ room: "social", page: "free-willy" }) }));
    expect(html).toContain('href="/chat?room=social&amp;page=free-willy"');
    const dropped = renderToStaticMarkup(await Connected({ searchParams: Promise.resolve({ room: "social", page: "https://evil.example" }) }));
    expect(dropped).toContain('href="/chat?room=social"');
  });
});

it.each(["on", "off", "yes", undefined])("one sign-in, setting %s", async (value) => {
  vi.stubEnv("CHAT_ONE_SIGNIN", value);
  try {
    const page = await ChatLogin({
      searchParams: Promise.resolve({ room: "public-webinar", stage: "1", popout: "1", page: "faq" }),
    });
    const html = renderToStaticMarkup(page);
    if (value !== "on") {
      expect(html).toContain("Choose your membership");
      expect(html).not.toContain("one-email");
      return;
    }
    expect(html).not.toContain("Choose your membership");
    expect(html).toContain("Email me a code");
    expect(html.indexOf("/join/webinar?stage=1")).toBeLessThan(html.indexOf("one-email"));
    expect(html).toContain("/api/chat/login/start?room=public-webinar&amp;popout=1&amp;stage=1&amp;page=faq");
    expect(page.props.children.props.destination).toBe("/chat?room=public-webinar&popout=1&stage=1&page=faq");
    const market = await ChatLogin({ searchParams: Promise.resolve({ from: "/scanner?view=all" }) });
    expect(market.props.children.props.destination).toBe("/scanner?view=all");
    const bad = await ChatLogin({
      searchParams: Promise.resolve({
        from: "//outside.test",
        page: ["faq", "faq"],
        room: "club",
        stage: "yes",
      }),
    });
    expect(bad.props.children.props.destination).toBe("/chat?room=club");
  } finally {
    vi.unstubAllEnvs();
  }
});
