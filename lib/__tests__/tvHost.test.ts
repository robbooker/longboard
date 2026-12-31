import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/supabase/middleware", () => ({
  updateSession: vi.fn(async () => ({ user: null, hasProfile: false, supabaseResponse: null })),
}));

import { isTvHost, tvHostRoute, tvHref, tvSeriesHref, tvVideoShowHref, TV_API_PATHS, TV_ROBOTS_TXT } from "@/lib/tv/host";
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
    expect(tvHostRoute("/series")).toEqual({ kind: "rewrite", pathname: "/tv/series" });
    expect(tvHostRoute("/series/")).toEqual({ kind: "rewrite", pathname: "/tv/series" });
    expect(tvHostRoute("/series/x")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/series/x" });
    expect(tvHostRoute("/e/jacob-little")).toEqual({ kind: "rewrite", pathname: "/tv/e/jacob-little" });
    expect(tvHostRoute("/e/jacob-little/")).toEqual({ kind: "rewrite", pathname: "/tv/e/jacob-little" });
    // Any well-formed slug goes to the episode page, which answers 404 for an unknown one.
    expect(tvHostRoute("/e/not-a-show")).toEqual({ kind: "rewrite", pathname: "/tv/e/not-a-show" });
    expect(tvHostRoute("/e/..%2Fchat")).toEqual({ kind: "not_found" });
    expect(tvHostRoute("/e/Jacob_Little")).toEqual({ kind: "not_found" });
  });

  it.each([["deep-dives", "power-solutions-vs-broadwind"], ["closing-bell", "2026-12-30"]] as const)("routes %s and preserves queries on both domains", (show, video) => {
    for (const slug of [undefined, video]) {
      const short = slug ? `/${show}/${slug}` : `/${show}`;
      const long = `/tv${short}`;
      expect(tvVideoShowHref(true, show, slug)).toBe(short);
      expect(tvVideoShowHref(false, show, slug)).toBe(long);
      expect(tvHostRoute(short + "/")).toEqual({ kind: "rewrite", pathname: long });
      expect(tvHostRoute(long, "?a=1")).toEqual({ kind: "redirect", location: short + "?a=1" });
      for (const path of [short, long]) {
        expect(tvHostRoute(path, "?a=1", "members")).toEqual({ kind: "redirect", location: `https://chat.robbooker.com${long}?a=1` });
      }
    }
    for (const bad of ["Bad_slug", "..%2Fchat", "a/b", "a".repeat(81)]) {
      for (const prefix of [`/${show}/`, `/tv/${show}/`]) {
        expect(tvHostRoute(prefix + bad)).toEqual({ kind: "not_found" });
        expect(tvHostRoute(prefix + bad, "", "members")).toEqual({ kind: "not_found" });
      }
    }
  });

  it("lets through only Next's files, the icon, the TV's API and CSP reports", () => {
    for (const path of ["/_next/static/chunks/a.js", "/_next/image", "/favicon.ico", "/icon.svg", "/api/tv/view", "/api/tv/stats", "/api/csp-report"])
      expect(tvHostRoute(path), path).toEqual({ kind: "pass" });
    for (const path of ["/api/chat", "/api/chat/opening", "/api/admin/members", "/api/auth/me", "/api", "/api/tvx"])
      expect(tvHostRoute(path), path).toEqual({ kind: "not_found" });
    expect(tvHostRoute("/robots.txt")).toEqual({ kind: "robots" });
    expect(TV_ROBOTS_TXT).toBe("User-agent: *\nAllow: /\n");
  });

  it("serves the subscribe API and the confirm and unsubscribe pages, each named, and no other /api/tv address", () => {
    expect([...TV_API_PATHS].sort()).toEqual(["/api/tv/reaction", "/api/tv/stats", "/api/tv/subscribe", "/api/tv/subscribe/confirm", "/api/tv/subscribe/unsubscribe", "/api/tv/view"]);
    for (const path of ["/api/tv/subscribe", "/api/tv/subscribe/", "/api/tv/subscribe/confirm", "/api/tv/subscribe/unsubscribe", "/api/tv/reaction"])
      expect(tvHostRoute(path), path).toEqual({ kind: "pass" });
    for (const path of ["/api/tv", "/api/tv/", "/api/tv/subscribers", "/api/tv/subscribe/list", "/api/tv/subscribe/confirm/x", "/api/tv/admin", "/api/tvsubscribe"])
      expect(tvHostRoute(path), path).toEqual({ kind: "not_found" });
    expect(tvHostRoute("/unsubscribe", "?t=x")).toEqual({ kind: "rewrite", pathname: "/tv/unsubscribe" });
    expect(tvHostRoute("/tv/unsubscribe", "?t=x")).toEqual({ kind: "redirect", location: "/unsubscribe?t=x" });
    expect(tvHostRoute("/unsubscribe/x")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/unsubscribe/x" });
    expect(tvHostRoute("/unsubscribe", "?t=x", "members")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/tv/unsubscribe?t=x" });
    expect(tvHostRoute("/confirm", "?t=x")).toEqual({ kind: "rewrite", pathname: "/tv/confirm" });
    expect(tvHostRoute("/tv/confirm", "?t=x")).toEqual({ kind: "redirect", location: "/confirm?t=x" });
    expect(tvHostRoute("/confirm", "?t=x", "members")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/tv/confirm?t=x" });
  });

  it("sends the long /tv addresses to the short ones, and everything else to the chat's domain", () => {
    expect(tvHostRoute("/tv", "?a=1")).toEqual({ kind: "redirect", location: "/?a=1" });
    expect(tvHostRoute("/tv/e/jesse-livermore")).toEqual({ kind: "redirect", location: "/e/jesse-livermore" });
    expect(tvHostRoute("/tv/series", "?a=1")).toEqual({ kind: "redirect", location: "/series?a=1" });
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
    expect(tvSeriesHref(true)).toBe("/series");
    expect(tvSeriesHref(false)).toBe("/tv/series");
  });
});

describe("middleware on tv.robbooker.com", () => {
  const req = (path: string, host = "tv.robbooker.com") =>
    new NextRequest(`https://${host}${path}`, { headers: { host } });

  it("rewrites, redirects and answers without touching the sign-in", async () => {
    vi.mocked(updateSession).mockClear();
    const home = await middleware(req("/"));
    expect(home.headers.get("x-middleware-rewrite")).toBe("https://tv.robbooker.com/tv");
    const series = await middleware(req("/series"));
    expect(series.headers.get("x-middleware-rewrite")).toBe("https://tv.robbooker.com/tv/series");
    const longSeries = await middleware(req("/tv/series"));
    expect(longSeries.status).toBe(307);
    expect(longSeries.headers.get("location")).toBe("https://tv.robbooker.com/series");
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
    const subscribe = await middleware(req("/api/tv/subscribe/confirm?t=abc"));
    expect(subscribe.headers.get("x-middleware-next")).toBe("1");
    const confirmPage = await middleware(req("/confirm?t=abc"));
    expect(confirmPage.headers.get("x-middleware-rewrite")).toBe("https://tv.robbooker.com/tv/confirm?t=abc");
    const unsubscribe = await middleware(req("/unsubscribe?t=abc"));
    expect(unsubscribe.headers.get("x-middleware-rewrite")).toBe("https://tv.robbooker.com/tv/unsubscribe?t=abc");
    const unknownApi = await middleware(req("/api/tv/subscribers"));
    expect(unknownApi.status).toBe(404);
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("members only (TV_AUDIENCE=members): every page goes to the same place on chat.robbooker.com/tv", async () => {
    expect(tvHostRoute("/", "?x=1", "members")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/tv?x=1" });
    expect(tvHostRoute("/e/jacob-little", "", "members")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/tv/e/jacob-little" });
    expect(tvHostRoute("/series", "", "members")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/tv/series" });
    expect(tvHostRoute("/tv/series", "", "members")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/tv/series" });
    expect(tvHostRoute("/tv/e/jacob-little", "", "members")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/tv/e/jacob-little" });
    expect(tvHostRoute("/chat", "", "members")).toEqual({ kind: "redirect", location: "https://chat.robbooker.com/chat" });
    expect(tvHostRoute("/_next/static/x.js", "", "members")).toEqual({ kind: "pass" });
    expect(tvHostRoute("/robots.txt", "", "members")).toEqual({ kind: "robots" });
    const before = process.env.TV_AUDIENCE;
    process.env.TV_AUDIENCE = "members";
    try {
      vi.mocked(updateSession).mockClear();
      const home = await middleware(req("/"));
      expect(home.status).toBe(307);
      expect(home.headers.get("location")).toBe("https://chat.robbooker.com/tv");
      const ep = await middleware(req("/e/jesse-livermore"));
      expect(ep.headers.get("location")).toBe("https://chat.robbooker.com/tv/e/jesse-livermore");
      const series = await middleware(req("/series?x=1"));
      expect(series.headers.get("location")).toBe("https://chat.robbooker.com/tv/series?x=1");
      expect(updateSession).not.toHaveBeenCalled();
    } finally {
      if (before === undefined) delete process.env.TV_AUDIENCE;
      else process.env.TV_AUDIENCE = before;
    }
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
