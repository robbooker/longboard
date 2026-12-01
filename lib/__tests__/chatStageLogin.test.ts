import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { chatLoginChallenge, newChatLoginSecret } from "@/lib/chatLoginProof";
import { CHAT_LOGIN_COOKIE, CHAT_LOGIN_STAGE_COOKIE } from "@/lib/chatLoginConfig";

const mock = vi.hoisted(() => ({
  auth: vi.fn(),
  chatAuth: vi.fn(),
  insert: vi.fn(),
  lookup: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  proof: vi.fn(),
  shortScoutProfile: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getCurrentUser: mock.auth }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mock.chatAuth }));
vi.mock("@/components/chat/PublicChat", () => ({ default: () => null }));
vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => ({ from: mock.from, rpc: mock.rpc }),
  requestOriginAllowed: () => true,
}));
vi.mock("@/lib/chatShortScoutAuthorization", () => ({
  verifyCurrentShortScoutAuthorization: mock.proof,
}));
vi.mock("@/lib/chatShortScoutProfile", () => ({
  shortScoutProfileState: mock.shortScoutProfile,
}));
vi.mock("@/lib/fonts/chatBladeFont", () => ({ michroma: { variable: "m" } }));
vi.mock("@/lib/fonts/chatTerminalFont", () => ({ jetbrainsMono: { variable: "j" } }));
vi.mock("@/components/login/chatLoginFonts", () => ({ chatLoginFonts: "login-fonts" }));
vi.mock("@/components/login/LoginForm", () => ({
  default: ({ chatBackHref }: { chatBackHref: string }) =>
    createElement("a", { "data-back": chatBackHref, href: chatBackHref }),
}));
vi.mock("@/components/chat/ShortScoutProfileSwitch", () => ({ default: () => null }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => new Map<string, string>(),
  headers: async () => new Headers(),
}));

import { GET as start } from "@/app/api/chat/login/start/route";
import { GET as callback } from "@/app/api/chat/login/callback/route";
import { POST as switchLogin } from "@/app/api/chat/login/switch/route";
import ChatPage from "@/app/chat/page";
import ChatLogin from "@/app/chat/login/page";
import Connected from "@/app/chat/login/connected/page";
import LoginPage from "@/app/login/page";

function setCookieHeaders(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const raw = response.headers.get("set-cookie");
  return raw ? [raw] : [];
}

function findSetCookie(response: Response, name: string): string {
  const found = setCookieHeaders(response).find((line) => line.startsWith(`${name}=`));
  if (!found) throw new Error(`missing ${name} Set-Cookie header`);
  return found;
}

function extractCookieValue(response: Response, name: string): string {
  const header = findSetCookie(response, name);
  return header.slice(name.length + 1).split(";")[0];
}

function makeCallbackRequest(
  state: string,
  code: string,
  loginCookie: string,
  stageCookie?: string,
): NextRequest {
  const cookies = [`${CHAT_LOGIN_COOKIE}=${loginCookie}`];
  if (stageCookie !== undefined) cookies.push(`${CHAT_LOGIN_STAGE_COOKIE}=${stageCookie}`);
  return new NextRequest(
    `https://www.longboardai.com/api/chat/login/callback?state=${state}&code=${code}`,
    { headers: { cookie: cookies.join("; ") } },
  );
}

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
      data:
        name === "begin_chat_login_authorization"
          ? { subject: "10000000-0000-4000-8000-000000000001", generation: 1 }
          : { room: "webinars", popout: false, sessionMaxAge: 2592000 },
      error: null,
    }),
  );
});

describe("chat stage sign-in start -> callback", () => {
  it("sets dedicated stage cookie for stage=1 while keeping proof cookie and challenge unchanged", async () => {
    const startRes = await start(
      new NextRequest("https://www.longboardai.com/api/chat/login/start?room=webinars&stage=1"),
    );
    const state = new URL(startRes.headers.get("location")!).searchParams.get("state")!;
    const loginCookie = extractCookieValue(startRes, CHAT_LOGIN_COOKIE);
    const [cookieState, verifier] = loginCookie.split(".");
    const stageHeader = findSetCookie(startRes, CHAT_LOGIN_STAGE_COOKIE);
    const inserted = mock.insert.mock.calls[0][0] as { return_room: string; popout: boolean; challenge: string };

    expect(inserted.return_room).toBe("webinars");
    expect(inserted.popout).toBe(false);
    expect(loginCookie).toBe(`${state}.${verifier}`);
    expect(cookieState).toBe(state);
    expect(inserted.challenge).toBe(chatLoginChallenge(verifier));
    expect(stageHeader).toContain(`${CHAT_LOGIN_STAGE_COOKIE}=1;`);
    expect(stageHeader).toContain("Max-Age=300");
    expect(stageHeader).toContain("HttpOnly");
    expect(stageHeader).toContain("Path=/");

    const cbRes = await callback(makeCallbackRequest(state, newChatLoginSecret(), loginCookie, "1"));
    expect(cbRes.status).toBe(307);
    expect(cbRes.headers.get("location")).toBe("https://www.longboardai.com/chat?room=webinars&stage=1");
    expect(mock.rpc).toHaveBeenCalledWith(
      "begin_chat_login_authorization",
      expect.objectContaining({ p_challenge: chatLoginChallenge(verifier) }),
    );
    expect(mock.rpc).toHaveBeenCalledWith(
      "finish_chat_login_authorization",
      expect.objectContaining({ p_challenge: chatLoginChallenge(verifier) }),
    );
    expect(findSetCookie(cbRes, CHAT_LOGIN_STAGE_COOKIE)).toContain(`${CHAT_LOGIN_STAGE_COOKIE}=;`);
    expect(findSetCookie(cbRes, CHAT_LOGIN_STAGE_COOKIE)).toContain("Max-Age=0");
  });

  it.each([
    "room=webinars&popout=1&stage=1",
    "room=webinars&stage=1&popout=1",
  ])("keeps popout=1 and stage=1 together in stable order (%s)", async (qs) => {
    mock.rpc.mockImplementation((name: string) =>
      Promise.resolve({
        data:
          name === "begin_chat_login_authorization"
            ? { subject: "10000000-0000-4000-8000-000000000001", generation: 1 }
            : { room: "webinars", popout: true, sessionMaxAge: 2592000 },
        error: null,
      }),
    );
    const startRes = await start(new NextRequest(`https://www.longboardai.com/api/chat/login/start?${qs}`));
    const state = new URL(startRes.headers.get("location")!).searchParams.get("state")!;
    const loginCookie = extractCookieValue(startRes, CHAT_LOGIN_COOKIE);
    const stageCookie = extractCookieValue(startRes, CHAT_LOGIN_STAGE_COOKIE);

    expect(stageCookie).toBe("1");
    const cbRes = await callback(makeCallbackRequest(state, newChatLoginSecret(), loginCookie, stageCookie));
    expect(cbRes.headers.get("location")).toBe(
      "https://www.longboardai.com/chat?room=webinars&popout=1&stage=1",
    );
  });

  it("keeps popout=1 and stage=1 on membershipBridge redirect to connected page", async () => {
    mock.rpc.mockImplementation((name: string) =>
      Promise.resolve({
        data:
          name === "begin_chat_login_authorization"
            ? { subject: "10000000-0000-4000-8000-000000000001", generation: 1 }
            : { room: "webinars", popout: true, membershipBridge: true, sessionMaxAge: 2592000 },
        error: null,
      }),
    );
    const startRes = await start(
      new NextRequest("https://www.longboardai.com/api/chat/login/start?room=webinars&popout=1&stage=1"),
    );
    const state = new URL(startRes.headers.get("location")!).searchParams.get("state")!;
    const loginCookie = extractCookieValue(startRes, CHAT_LOGIN_COOKIE);
    const stageCookie = extractCookieValue(startRes, CHAT_LOGIN_STAGE_COOKIE);

    const cbRes = await callback(makeCallbackRequest(state, newChatLoginSecret(), loginCookie, stageCookie));
    expect(cbRes.headers.get("location")).toBe(
      "https://www.longboardai.com/chat/login/connected?room=webinars&popout=1&stage=1",
    );
  });

  it.each([
    "room=webinars&stage=2",
    "room=webinars&stage=true",
    "room=webinars&stage=1&stage=1",
    "room=webinars&stage=1&stage=2",
    "room=webinars&stage=",
    "room=webinars&stage",
    "room=webinars",
  ])("clears stage cookie and drops non-exact, repeated, or missing stage values (%s)", async (qs) => {
    const startRes = await start(new NextRequest(`https://www.longboardai.com/api/chat/login/start?${qs}`));
    const state = new URL(startRes.headers.get("location")!).searchParams.get("state")!;
    const loginCookie = extractCookieValue(startRes, CHAT_LOGIN_COOKIE);
    const [cookieState, verifier] = loginCookie.split(".");
    const stageHeader = findSetCookie(startRes, CHAT_LOGIN_STAGE_COOKIE);
    const inserted = mock.insert.mock.calls[0][0] as { challenge: string };

    expect(loginCookie).toBe(`${state}.${verifier}`);
    expect(cookieState).toBe(state);
    expect(inserted.challenge).toBe(chatLoginChallenge(verifier));
    expect(stageHeader).toContain(`${CHAT_LOGIN_STAGE_COOKIE}=;`);
    expect(stageHeader).toContain("Max-Age=0");

    const cbRes = await callback(makeCallbackRequest(state, newChatLoginSecret(), loginCookie));
    expect(cbRes.headers.get("location")).toBe("https://www.longboardai.com/chat?room=webinars");
    expect(findSetCookie(cbRes, CHAT_LOGIN_STAGE_COOKIE)).toContain("Max-Age=0");
  });

  it.each(["2", "true", ""])("callback ignores non-1 stage cookie (%s) and clears it", async (badStage) => {
    const state = newChatLoginSecret();
    const verifier = newChatLoginSecret();
    const cbRes = await callback(
      makeCallbackRequest(state, newChatLoginSecret(), `${state}.${verifier}`, badStage),
    );
    expect(cbRes.status).toBe(307);
    expect(cbRes.headers.get("location")).toBe("https://www.longboardai.com/chat?room=webinars");
    expect(findSetCookie(cbRes, CHAT_LOGIN_STAGE_COOKIE)).toContain(`${CHAT_LOGIN_STAGE_COOKIE}=;`);
    expect(findSetCookie(cbRes, CHAT_LOGIN_STAGE_COOKIE)).toContain("Max-Age=0");
  });

  it("callback clears stage cookie on failure before and after DB access", async () => {
    const state = newChatLoginSecret();
    const verifier = newChatLoginSecret();

    const badHandoff = await callback(makeCallbackRequest(state, newChatLoginSecret(), "", "1"));
    expect(badHandoff.headers.get("location")).toBe(
      "https://www.longboardai.com/chat/login/recovery?reason=invalid_login_handoff",
    );
    expect(findSetCookie(badHandoff, CHAT_LOGIN_STAGE_COOKIE)).toContain(`${CHAT_LOGIN_STAGE_COOKIE}=;`);
    expect(findSetCookie(badHandoff, CHAT_LOGIN_STAGE_COOKIE)).toContain("Max-Age=0");

    mock.rpc.mockResolvedValue({ data: null, error: { message: "invalid_login_handoff" } });
    const failedRpc = await callback(
      makeCallbackRequest(state, newChatLoginSecret(), `${state}.${verifier}`, "1"),
    );
    expect(failedRpc.headers.get("location")).toBe(
      "https://www.longboardai.com/chat/login/recovery?reason=invalid_login_handoff",
    );
    expect(findSetCookie(failedRpc, CHAT_LOGIN_STAGE_COOKIE)).toContain(`${CHAT_LOGIN_STAGE_COOKIE}=;`);
    expect(findSetCookie(failedRpc, CHAT_LOGIN_STAGE_COOKIE)).toContain("Max-Age=0");
  });

  it("switch clears any stale stage cookie while keeping proof cookie unchanged", async () => {
    mock.chatAuth.mockResolvedValue({ ok: true, user: { id: "00000000-0000-4000-8000-000000000001" } });
    mock.lookup.mockResolvedValue({ data: null, error: null });

    const res = await switchLogin(
      new NextRequest("https://www.longboardai.com/api/chat/login/switch", { method: "POST" }),
    );
    expect(res.status).toBe(200);
    const loginCookie = extractCookieValue(res, CHAT_LOGIN_COOKIE);
    const [cookieState, verifier] = loginCookie.split(".");
    const inserted = mock.insert.mock.calls[0][0] as { challenge: string };
    expect(loginCookie).toBe(`${cookieState}.${verifier}`);
    expect(inserted.challenge).toBe(chatLoginChallenge(verifier));
    const stageHeader = findSetCookie(res, CHAT_LOGIN_STAGE_COOKIE);
    expect(stageHeader).toContain(`${CHAT_LOGIN_STAGE_COOKIE}=;`);
    expect(stageHeader).toContain("Max-Age=0");
  });
});

describe("chat page redirects", () => {
  it("preserves stage=1 and popout=1 on 401 redirect to /chat/login in stable order", async () => {
    await expect(
      ChatPage({ searchParams: Promise.resolve({ room: "webinars", stage: "1" }) }),
    ).rejects.toThrow("redirect:/chat/login?room=webinars&stage=1");

    await expect(
      ChatPage({ searchParams: Promise.resolve({ room: "webinars", stage: "1", popout: "1" }) }),
    ).rejects.toThrow("redirect:/chat/login?room=webinars&popout=1&stage=1");
  });

  it.each([
    { stage: "2" },
    { stage: "true" },
    { stage: ["1", "1"] },
    { stage: ["1", "2"] },
    { stage: "" },
    { stage: undefined },
  ])("drops invalid or repeated stage on 401 redirect (%j)", async (extra) => {
    await expect(
      ChatPage({ searchParams: Promise.resolve({ room: "webinars", ...extra }) }),
    ).rejects.toThrow("redirect:/chat/login?room=webinars");
  });

  it("drops stage on no-access redirect to first allowed room while keeping popout and page", async () => {
    mock.chatAuth.mockResolvedValue({
      ok: true,
      user: { id: "user-1" },
      access: {
        longboard: false,
        shortscout: false,
        shortscoutLevel: null,
        boardroom: false,
        gainers: false,
        admin: false,
      },
      serverSession: false,
    });

    await expect(
      ChatPage({ searchParams: Promise.resolve({ room: "main", stage: "1" }) }),
    ).rejects.toThrow("redirect:/chat?room=social");

    await expect(
      ChatPage({ searchParams: Promise.resolve({ room: "main", popout: "1", stage: "1", page: "faq" }) }),
    ).rejects.toThrow("redirect:/chat?room=social&popout=1&page=faq");
  });
});

describe("chat login and connected pages", () => {
  it("keeps stage=1 and popout=1 on /chat/login links in stable order", async () => {
    const html = renderToStaticMarkup(
      await ChatLogin({ searchParams: Promise.resolve({ room: "webinars", stage: "1", popout: "1" }) }),
    );
    expect(html).toContain(
      `href="/login?next=${encodeURIComponent("/chat?room=webinars&popout=1&stage=1")}"`,
    );
    expect(html).toContain('href="/api/chat/login/start?room=webinars&amp;popout=1&amp;stage=1"');
  });

  it.each(["2", "true", ["1", "1"], ["1", "2"], "", undefined])(
    "drops non-exact stage on /chat/login (%j)",
    async (stage) => {
      const html = renderToStaticMarkup(
        await ChatLogin({
          searchParams: Promise.resolve({ room: "webinars", stage: stage as unknown as string }),
        }),
      );
      expect(html).toContain(`href="/login?next=${encodeURIComponent("/chat?room=webinars")}"`);
      expect(html).toContain('href="/api/chat/login/start?room=webinars"');
    },
  );

  it("preserves stage=1 on /login back link and drops invalid/repeated values", async () => {
    const both = renderToStaticMarkup(
      await LoginPage({ searchParams: Promise.resolve({ next: "/chat?room=webinars&stage=1&popout=1" }) }),
    );
    expect(both).toContain('data-back="/chat/login?room=webinars&amp;popout=1&amp;stage=1"');

    for (const bad of [
      "/chat?room=webinars&stage=2",
      "/chat?room=webinars&stage=true",
      "/chat?room=webinars&stage=1&stage=1",
      "/chat?room=webinars&stage=1&stage=2",
      "/chat?room=webinars&stage=",
      "/chat?room=webinars",
    ]) {
      const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ next: bad }) }));
      expect(html).toContain('data-back="/chat/login?room=webinars"');
    }
  });

  it("keeps stage=1 on /chat/login/connected when allowed and drops it on no-access fallback", async () => {
    mock.chatAuth.mockResolvedValue({
      ok: true,
      user: { id: "user-1" },
      access: {
        longboard: true,
        shortscout: false,
        shortscoutLevel: null,
        boardroom: false,
        gainers: false,
        admin: false,
      },
      serverSession: false,
      hasSeparateShortScoutProfile: false,
    });

    const allowedHtml = renderToStaticMarkup(
      await Connected({ searchParams: Promise.resolve({ room: "webinars", popout: "1", stage: "1" }) }),
    );
    expect(allowedHtml).toContain('href="/chat?room=webinars&amp;popout=1&amp;stage=1"');

    const deniedHtml = renderToStaticMarkup(
      await Connected({ searchParams: Promise.resolve({ room: "admins", popout: "1", stage: "1" }) }),
    );
    expect(deniedHtml).toContain('href="/chat?room=social&amp;popout=1"');
    expect(deniedHtml).not.toContain("stage=1");

    const invalidStageHtml = renderToStaticMarkup(
      await Connected({
        searchParams: Promise.resolve({ room: "webinars", stage: ["1", "1"] as unknown as string }),
      }),
    );
    expect(invalidStageHtml).toContain('href="/chat?room=webinars"');
  });
});
