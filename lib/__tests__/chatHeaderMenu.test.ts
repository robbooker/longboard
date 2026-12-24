import { describe, expect, it } from "vitest";
import { headerMenuSurface } from "@/lib/chatHeaderMenu";

describe("headerMenuSurface", () => {
  it("targets the current room when viewing an ordinary room", () => {
    expect(
      headerMenuSurface({
        inlineDm: false,
        openPageId: null,
        room: "public-webinar",
        roomLabel: "Public Webinar",
      }),
    ).toEqual({
      sectionLabel: "This room",
      pinTarget: { kind: "room", room: "public-webinar" },
      pinLabel: "Public Webinar",
      favoriteTarget: { kind: "room", room: "public-webinar" },
    });
  });

  it("replaces room Pin/Favorite with Gainers Table pin and labels section This page when Gainers Table is open", () => {
    expect(
      headerMenuSurface({
        inlineDm: false,
        openPageId: "gainers-table",
        room: "public-webinar",
        roomLabel: "Public Webinar",
      }),
    ).toEqual({
      sectionLabel: "This page",
      pinTarget: { kind: "page", page: "gainers-table" },
      pinLabel: "Gainers Table",
      favoriteTarget: null,
    });
  });

  it("targets Gainers Table when open over the Gainers room", () => {
    expect(
      headerMenuSurface({
        inlineDm: false,
        openPageId: "gainers-table",
        room: "gainers",
        roomLabel: "Gainers",
      }),
    ).toEqual({
      sectionLabel: "This page",
      pinTarget: { kind: "page", page: "gainers-table" },
      pinLabel: "Gainers Table",
      favoriteTarget: null,
    });
  });

  it.each(["faq", "news-feed", "crossword", "calendar", "games", "custom-page-uuid"])(
    "matches the exact room surface while non-pinnable page %s is open",
    (openPageId) => {
      const roomSurface = headerMenuSurface({
        inlineDm: false,
        openPageId: null,
        room: "public-webinar",
        roomLabel: "Public Webinar",
      });
      expect(
        headerMenuSurface({
          inlineDm: false,
          openPageId,
          room: "public-webinar",
          roomLabel: "Public Webinar",
        }),
      ).toEqual(roomSurface);
    },
  );

  it("uses conversation framing without room or page targets in an inline DM", () => {
    expect(
      headerMenuSurface({
        inlineDm: true,
        openPageId: "gainers-table",
        room: "gainers",
        roomLabel: "Gainers",
      }),
    ).toEqual({
      sectionLabel: "This conversation",
      pinTarget: null,
      pinLabel: "Gainers",
      favoriteTarget: null,
    });
  });
});
