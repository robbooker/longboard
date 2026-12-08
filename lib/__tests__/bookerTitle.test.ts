import { describe, expect, it } from "vitest";
import { bookerTitle } from "@/lib/bookerTitle";

describe("#611 bookerTitle", () => {
  it("returns BOOKER when name is missing, empty, or whitespace", () => {
    expect(bookerTitle()).toBe("BOOKER");
    expect(bookerTitle(undefined)).toBe("BOOKER");
    expect(bookerTitle(null)).toBe("BOOKER");
    expect(bookerTitle("")).toBe("BOOKER");
    expect(bookerTitle("   ")).toBe("BOOKER");
  });

  it("prefixes non-empty names with BOOKER · and trims surrounding whitespace", () => {
    expect(bookerTitle("Quad View")).toBe("BOOKER · Quad View");
    expect(bookerTitle("Gainers")).toBe("BOOKER · Gainers");
    expect(bookerTitle("Sign in")).toBe("BOOKER · Sign in");
    expect(bookerTitle("  News Feed  ")).toBe("BOOKER · News Feed");
  });
});
