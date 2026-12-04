import { describe, expect, it } from "vitest";
import { CHAT_USAGE_LINK, showChatUsageLink } from "@/lib/chatUsageLink";

describe("chat usage link (#602)", () => {
  it("opens /admin/usage in a new tab", () => {
    expect(CHAT_USAGE_LINK).toEqual({
      href: "/admin/usage",
      target: "_blank",
      rel: "noopener noreferrer",
    });
  });

  it("shows Chat usage to chat admins only", () => {
    expect(showChatUsageLink(true)).toBe(true);
    expect(showChatUsageLink(false)).toBe(false);
    expect(showChatUsageLink(undefined)).toBe(false);
  });
});
