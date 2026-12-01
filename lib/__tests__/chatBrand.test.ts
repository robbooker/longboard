import { describe, expect, it } from "vitest";
import {
  CHAT_SUPPORT_EMAIL,
  isChatBrandHost,
  isChatBrandNext,
  requestHostFromHeaders,
  signInBrand,
} from "@/lib/chatBrand";

describe("#572: shared sign-in brand helper", () => {
  it("uses support@robbooker.com as the member support inbox", () => {
    expect(CHAT_SUPPORT_EMAIL).toBe("support@robbooker.com");
  });

  it("recognizes chat.robbooker.com and robbooker.com hosts (with or without port)", () => {
    expect(isChatBrandHost("chat.robbooker.com")).toBe(true);
    expect(isChatBrandHost("CHAT.ROBBOOKER.COM:443")).toBe(true);
    expect(isChatBrandHost("chat.robbooker.com, proxy.internal")).toBe(true);
    expect(isChatBrandHost("robbooker.com")).toBe(true);
    expect(isChatBrandHost("longboardai.com")).toBe(false);
    expect(isChatBrandHost("www.longboardai.com")).toBe(false);
    expect(isChatBrandHost("notrobbooker.com")).toBe(false);
    expect(isChatBrandHost("localhost:3000")).toBe(false);
    expect(isChatBrandHost(null)).toBe(false);
  });

  it("recognizes chat and sign-in door next destinations and rejects external URLs", () => {
    expect(isChatBrandNext("/chat")).toBe(true);
    expect(isChatBrandNext("/chat?room=main")).toBe(true);
    expect(isChatBrandNext("/chat/host-panel?room=main")).toBe(true);
    expect(isChatBrandNext("/join/club")).toBe(true);
    expect(isChatBrandNext("/join/webinar?stage=1")).toBe(true);
    expect(isChatBrandNext("/gainers/2026-11-30")).toBe(true);
    expect(isChatBrandNext("/runner-watch/abc")).toBe(true);
    expect(isChatBrandNext("/reader/book-1")).toBe(true);

    expect(isChatBrandNext("/command2")).toBe(false);
    expect(isChatBrandNext("/scanner")).toBe(false);
    expect(isChatBrandNext("//chat.robbooker.com/chat")).toBe(false);
    expect(isChatBrandNext("https://chat.robbooker.com/chat")).toBe(false);
    expect(isChatBrandNext("/chat\\evil")).toBe(false);
    expect(isChatBrandNext(undefined)).toBe(false);
  });

  it("shows Rob Booker on chat host or chat/join destination, and Longboard on longboardai.com trading site", () => {
    expect(signInBrand({ host: "chat.robbooker.com" })).toBe("robbooker");
    expect(signInBrand({ host: "chat.robbooker.com", next: "/command2" })).toBe("robbooker");
    expect(signInBrand({ host: "longboardai.com", next: "/chat?room=main" })).toBe("robbooker");
    expect(signInBrand({ host: "localhost:3000", next: "/join/club" })).toBe("robbooker");

    expect(signInBrand({ host: "longboardai.com" })).toBe("longboard");
    expect(signInBrand({ host: "www.longboardai.com", next: "/command2" })).toBe("longboard");
    expect(signInBrand({ host: "localhost:3000" })).toBe("longboard");
  });

  it("prefers x-forwarded-host over host when reading request headers", () => {
    expect(
      requestHostFromHeaders(new Headers({ host: "internal:3000", "x-forwarded-host": "chat.robbooker.com" })),
    ).toBe("chat.robbooker.com");
    expect(requestHostFromHeaders(new Headers({ host: "longboardai.com" }))).toBe("longboardai.com");
  });
});
