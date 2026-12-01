import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatEntitlements } from "@/lib/chatAccess";

const mocks = vi.hoisted(() => ({
  requireChatUser: vi.fn(),
  loadReports: vi.fn(),
}));

vi.mock("@/lib/chatAuth", () => ({
  requireChatUser: mocks.requireChatUser,
}));

vi.mock("@/lib/shortSellingNews/load", () => ({
  loadShortSellingReports: mocks.loadReports,
}));

vi.mock("@/lib/fonts/shortSellingNewsFonts", () => ({
  ssnHead: { variable: "ssn-head-var" },
  ssnUi: { variable: "ssn-ui-var" },
}));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));

import ShortSellingNewsPage from "@/app/chat/short-selling-news/page";
import ShortSellingNewsReportPage from "@/app/chat/short-selling-news/[date]/page";
import { parseShortSellingReport } from "@/lib/shortSellingNews/parse";

const SAMPLE_REPORTS = [
  parseShortSellingReport(
    `📉 SHORT SELLING NEWS — Week of Nov 24 catch-up\nCatch-up headline\n🆕 NEW SHORT REPORTS\n• $NVDA (Nasdaq) — Muddy Waters Research: Sample claim. (https://x.com/test/status/1)`,
    "2026-12-01T12:20:00Z",
  ),
  parseShortSellingReport(
    `📉 SHORT SELLING NEWS — Mon Nov 30\nDaily headline\n🆕 NEW SHORT REPORTS\n• INDIGO (India) — GMT Research: Sample claim. (https://www.gmtresearch.com/sample)`,
    "2026-11-30T12:20:00Z",
  ),
];

const none: ChatEntitlements = { longboard: false, shortscout: false, admin: false };
const authWith = (access: ChatEntitlements) => ({
  ok: true as const,
  user: { id: "00000000-0000-4000-8000-000000000578", email: "member@example.test", role: access.admin ? "admin" : "user" },
  access,
  serverSession: false,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loadReports.mockResolvedValue(SAMPLE_REPORTS);
});

describe("Short Selling News page access control", () => {
  it("redirects signed-out visitors to /chat/login?room=short-selling-news without loading reports", async () => {
    mocks.requireChatUser.mockResolvedValue({ ok: false, status: 401, error: "unauthorized" });

    await expect(ShortSellingNewsPage({})).rejects.toThrow(
      "redirect:/chat/login?room=short-selling-news",
    );
    await expect(
      ShortSellingNewsReportPage({ params: Promise.resolve({ date: "2026-12-01" }) }),
    ).rejects.toThrow("redirect:/chat/login?room=short-selling-news");

    expect(mocks.loadReports).not.toHaveBeenCalled();
  });

  it("redirects signed-in accounts without short-selling-news access to /chat/access?product=ic without loading reports", async () => {
    const disallowed: ChatEntitlements[] = [
      { ...none, longboard: true, boardroom: true },
      { ...none, longboard: true, boardroom: false },
      { ...none, shortscoutMember: true },
      { ...none, member: ["gainers", "club-room"] },
      { ...none, member: ["rockwell"] },
      { ...none, member: ["public-webinar"] },
    ];

    for (const access of disallowed) {
      mocks.requireChatUser.mockResolvedValue(authWith(access));
      await expect(ShortSellingNewsPage({})).rejects.toThrow(
        "redirect:/chat/access?product=ic",
      );
      await expect(
        ShortSellingNewsReportPage({ params: Promise.resolve({ date: "2026-11-30" }) }),
      ).rejects.toThrow("redirect:/chat/access?product=ic");
    }

    expect(mocks.loadReports).not.toHaveBeenCalled();
  });

  it("allows IC Short Sellers members, ShortScout Mastermind members, and admins to view both pages", async () => {
    const allowed: Array<[string, ChatEntitlements]> = [
      ["IC Short Sellers member", { ...none, member: ["ic"] }],
      ["ShortScout Mastermind member", { ...none, shortscout: true }],
      ["Admin", { ...none, longboard: true, admin: true }],
    ];

    for (const [, access] of allowed) {
      mocks.requireChatUser.mockResolvedValue(authWith(access));

      const frontHtml = renderToStaticMarkup(await ShortSellingNewsPage({}));
      expect(frontHtml).toContain("Short Selling News");
      expect(frontHtml).toContain("Catch-up headline");
      expect(frontHtml).toContain("Daily headline");
      expect(frontHtml).toContain('href="/chat?room=short-selling-news"');
      expect(frontHtml).toContain('href="/chat/short-selling-news/2026-11-30"');

      const singleHtml = renderToStaticMarkup(
        await ShortSellingNewsReportPage({ params: Promise.resolve({ date: "2026-11-30" }) }),
      );
      expect(singleHtml).toContain("Daily headline");
      expect(singleHtml).toContain("Newer report, December 1");
      expect(singleHtml).toContain("Back to all reports");
    }
  });

  it("returns notFound() for invalid dates or dates with no report", async () => {
    mocks.requireChatUser.mockResolvedValue(authWith({ ...none, member: ["ic"] }));

    await expect(
      ShortSellingNewsReportPage({ params: Promise.resolve({ date: "not-a-date" }) }),
    ).rejects.toThrow("notFound");
    await expect(
      ShortSellingNewsReportPage({ params: Promise.resolve({ date: "2026-12-1" }) }),
    ).rejects.toThrow("notFound");
    await expect(
      ShortSellingNewsReportPage({ params: Promise.resolve({ date: "2026-10-15" }) }),
    ).rejects.toThrow("notFound");
  });

  it("paginates earlier reports 30 per page with an Older reports link", async () => {
    mocks.requireChatUser.mockResolvedValue(authWith({ ...none, member: ["ic"] }));
    const many = Array.from({ length: 35 }, (_, i) => {
      const day = 35 - i;
      const month = day > 30 ? "12" : "11";
      const dd = String(day > 30 ? day - 30 : day).padStart(2, "0");
      return parseShortSellingReport(
        `📉 SHORT SELLING NEWS — Day ${day}\nReport number ${day}\n🆕 NEW SHORT REPORTS\n• $T${day} — Firm: Claim ${day}.`,
        `2026-${month}-${dd}T12:20:00Z`,
      );
    });
    mocks.loadReports.mockResolvedValue(many);

    const page1 = renderToStaticMarkup(await ShortSellingNewsPage({ searchParams: Promise.resolve({}) }));
    expect(page1).toContain("Report number 35");
    expect(page1).toContain('href="/chat/short-selling-news?page=2"');
    expect(page1).toContain("Older reports");
    expect(page1).not.toContain("Report number 1<");

    const page2 = renderToStaticMarkup(
      await ShortSellingNewsPage({ searchParams: Promise.resolve({ page: "2" }) }),
    );
    expect(page2).toContain("Report number 1");
    expect(page2).toContain("Newer reports");
    expect(page2).not.toContain("Older reports");
  });
});
