import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/supabase/middleware", () => ({
  updateSession: vi.fn(async () => ({ user: null, hasProfile: false, supabaseResponse: null })),
}));

import { isTvHost, tvHostRoute, tvHref, TV_ROBOTS_TXT } from "@/lib/tv/host";
import { middleware, config } from "@/middleware";
import { updateSession } from "@/lib/supabase/middleware";

describe("Rob Booker TV host routing", () => {
  it("knows its own host, with or without a port, and nothing else", () => {
    for (const host of ["tv.robbooker.com", "TV.robbooker.com", "tv.robbooker.com:443", "tv.robbooker.com.", " tv.robbooker.com , proxy"])
      expect(isTvHost(host), host).toBe(true);
    for (const host of ["chat.robbooker.com", "robbooker.com", "tv.robbooker.com.evil.example", "xtv.robbooker.com", "", null, undefined])
      expect(isTvHost(host), String(host)).toBe(false);
  });

  it("turns the short addresses into the /tv pages", () => {
    expect(tvHostRoute("/")).toEqual({ kind: "rewrite", pathname: "/tv" });
    expect(tvHostRoute("/e/jacob-little")).toEqual({ kind: "rewrite", pathname: "/tv/e/jacob-little" });
    expect(tvHostRoute("/e/jacob-little/")).toEqual({ kind: "rewrite", pathname: "/tv/e/jacob-little" });
    // Any well-formed slug goes to the episode page, which answers 404 for an unknown one.
    expect(tvHostRoute("/e/not-a-show")).toEqual({ kind: "rewrite", pathname: "/tv/e/not-a-show" });
    expect(tvHostRoute("/e/..%2Fchat")).toEqual({ kind: "not_found" });
    expect(tvHostRoute("/e/Jacob_Little")).toEqual({ kind: "not_found" });
  });

  it("lets through only Next's files, the icon, the TV's API and CSP reports", () => {
    for (const path of ["/_next/static/chunks/a.js", "/_next/image", "/favicon.ico", "/icon.svg", "/api/tv/view", "/api/tv/stats", "/api/csp-report"])
      expect(tvHostRoute(path), path).toEqual({ kind: "pass" });
    for (const path of ["/api/chat", "/api/chat/opening", "/api/admin/members", "/api/auth/me", "/api", "/api/tvx"])
      expect(tvHostRoute(path), path).toEqual({ kind: "not_found" });
    expect(tvHostRoute("/robots.txt")).toEqual({ kind: "robots" });
    expect(TV_ROBOTS_TXT).toBe("User-agent: *\nAllow: /\n");
  });

  it("sends the long /tv addresses to the short ones, and everything else to the chat's domain", () => {
    expect(tvHostRoute("/tv", "?a=1")).toEqual({ kind: "redirect", location: "/?a=1" });
    expect(tvHostRoute("/tv/e/jesse-livermore")).toEqual({ kind: "redirect", location: "/e/jesse-livermore" });
    expect(tvHostRoute("/chat", "?room=main")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/chat?room=main" });
    expect(tvHostRoute("/chat/login")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/chat/login" });
    expect(tvHostRoute("/admin/members")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/admin/members" });
    expect(tvHostRoute("/login")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/login" });
  });

  it("writes the addresses the browser shows", () => {
    expect(tvHref(true)).toBe("/");
    expect(tvHref(true, "jacob-little")).toBe("/e/jacob-little");
    expect(tvHref(false)).toBe("/tv");
    expect(tvHref(false, "jacob-little")).toBe("/tv/e/jacob-little");
  });
});

describe("middleware on tv.robbooker.com", () => {
  const req = (path: string, host = "tv.robbooker.com") =>
    new NextRequest(`https://${host}${path}`, { headers: { host } });

  it("rewrites, redirects and answers without touching the sign-in", async () => {
    vi.mocked(updateSession).mockClear();
    const home = await middleware(req("/"));
    expect(home.headers.get("x-middleware-rewrite")).toBe("https://tv.robbooker.com/tv");
    const ep = await middleware(req("/e/jacob-little?t=1"));
    expect(ep.headers.get("x-middleware-rewrite")).toBe("https://tv.robbooker.com/tv/e/jacob-little?t=1");
    const chat = await middleware(req("/chat"));
    expect(chat.status).toBe(307);
    expect(chat.headers.get("location")).toBe("https://chat.robbooker.com/chat");
    const admin = await middleware(req("/admin/members"));
    expect(admin.headers.get("location")).toBe("https://chat.robbooker.com/admin/members");
    const api = await middleware(req("/api/admin/members"));
    expect(api.status).toBe(404);
    const robots = await middleware(req("/robots.txt"));
    expect(await robots.text()).toBe("User-agent: *\nAllow: /\n");
    const pass = await middleware(req("/api/tv/stats"));
    expect(pass.headers.get("x-middleware-next")).toBe("1");
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("leaves other hosts to the sign-in check as before", async () => {
    vi.mocked(updateSession).mockClear();
    const res = await middleware(req("/admin/members", "www.longboardai.com"));
    expect(updateSession).toHaveBeenCalledTimes(1);
    expect(res.headers.get("location")).toBe("https://www.longboardai.com/login");
  });

  it("runs on every tv.robbooker.com request except Next's built files, and only there", () => {
    const entry = config.matcher.find((m) => typeof m !== "string");
    expect(entry).toEqual({ source: "/((?!_next/static|_next/image).*)", has: [{ type: "host", value: "tv\\.robbooker\\.com" }] });
    expect(config.matcher.filter((m) => typeof m === "string")).toContain("/admin/:path*");
  });
});
