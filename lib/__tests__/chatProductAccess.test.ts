import { describe, expect, it } from "vitest";
import { allowedChatRooms, type ChatEntitlements } from "@/lib/chatAccess";
import {
  PRODUCT_ACCESS_CONTACT,
  contactForProduct,
  parseSoldProduct,
  resolveProductAccessRoute,
  soldProductInfo,
} from "@/lib/chatProductAccess";
import { SIDEBAR_SOLD_PRODUCT_FOLDS } from "@/lib/chatSidebarGroups";

const none: ChatEntitlements = { longboard: false, shortscout: false, admin: false };
const lbOnly: ChatEntitlements = { ...none, longboard: true, boardroom: true };
const ssOnly: ChatEntitlements = { ...none, shortscout: true };
const clubOnly: ChatEntitlements = { ...none, member: ["gainers", "club-room", "reader"] };
const publicGuest: ChatEntitlements = { ...none, member: ["public-webinar"] };

describe("#546 round 3 /chat/access product access routing and contact config", () => {
  it("parses only the six sold products and maps each to its product name and main room", () => {
    expect(SIDEBAR_SOLD_PRODUCT_FOLDS).toEqual(["lb", "ss", "ic", "club", "rockwell", "options"]);
    expect(SIDEBAR_SOLD_PRODUCT_FOLDS.map((fold) => soldProductInfo(fold))).toEqual([
      { fold: "lb", name: "LB Boardroom", mainRoom: "main" },
      { fold: "ss", name: "SS Mastermind", mainRoom: "shortscout" },
      { fold: "ic", name: "IC Short Sellers", mainRoom: "ic-chat" },
      { fold: "club", name: "Booker Stock Club", mainRoom: "club" },
      { fold: "rockwell", name: "Rockwell Team", mainRoom: "rockwell" },
      { fold: "options", name: "The Options Guy", mainRoom: "options-alerts" },
    ]);

    expect(parseSoldProduct("ss")).toBe("ss");
    expect(parseSoldProduct("gainers")).toBeNull();
    expect(parseSoldProduct("community")).toBeNull();
    expect(parseSoldProduct("free")).toBeNull();
    expect(parseSoldProduct("admin")).toBeNull();
    expect(parseSoldProduct("nope")).toBeNull();
    expect(parseSoldProduct("")).toBeNull();
    expect(parseSoldProduct(undefined)).toBeNull();
  });

  it("uses support@robbooker.com by default and supports optional phone, url, and per-product overrides", () => {
    expect(PRODUCT_ACCESS_CONTACT.email).toBe("support@robbooker.com");
    expect(contactForProduct("ss")).toEqual({
      name: "Rob Booker Support",
      email: "support@robbooker.com",
    });

    const custom = {
      name: "Sales Team",
      email: "sales@example.com",
      phone: "555-0100",
      byProduct: {
        ss: { name: "SS Specialist", email: "ss@example.com", url: "https://example.com/ss" },
      },
    };
    expect(contactForProduct("lb", custom)).toEqual({
      name: "Sales Team",
      email: "sales@example.com",
      phone: "555-0100",
    });
    expect(contactForProduct("ss", custom)).toEqual({
      name: "SS Specialist",
      email: "ss@example.com",
      phone: "555-0100",
      url: "https://example.com/ss",
    });
    expect(contactForProduct(null, custom)).toEqual({
      name: "Sales Team",
      email: "sales@example.com",
      phone: "555-0100",
    });
  });

  it("redirects signed-out visitors to /chat/login (with room when product is valid)", () => {
    expect(
      resolveProductAccessRoute({
        authenticated: false,
        allowedRooms: [],
        productParam: "ss",
      }),
    ).toEqual({ action: "redirect", to: "/chat/login?room=shortscout" });

    expect(
      resolveProductAccessRoute({
        authenticated: false,
        allowedRooms: [],
        productParam: "unknown",
      }),
    ).toEqual({ action: "redirect", to: "/chat/login" });

    expect(
      resolveProductAccessRoute({
        authenticated: false,
        allowedRooms: [],
        productParam: undefined,
      }),
    ).toEqual({ action: "redirect", to: "/chat/login" });
  });

  it("redirects signed-in viewers who already have the product straight to its main room", () => {
    expect(
      resolveProductAccessRoute({
        authenticated: true,
        allowedRooms: allowedChatRooms(clubOnly),
        productParam: "club",
      }),
    ).toEqual({ action: "redirect", to: "/chat?room=club" });

    expect(
      resolveProductAccessRoute({
        authenticated: true,
        allowedRooms: allowedChatRooms(lbOnly),
        productParam: "lb",
      }),
    ).toEqual({ action: "redirect", to: "/chat?room=main" });
  });

  it("renders the product-specific page when signed-in viewer lacks the product's main room (including partly owned LB Boardroom)", () => {
    expect(
      resolveProductAccessRoute({
        authenticated: true,
        allowedRooms: allowedChatRooms(clubOnly),
        productParam: "ss",
      }),
    ).toEqual({
      action: "render",
      product: "ss",
      productName: "SS Mastermind",
      heading: "Get access to SS Mastermind",
      contact: { name: "Rob Booker Support", email: "support@robbooker.com" },
    });

    // SS-only member can open lb-review & runner-watch, NOT main -> clicking locked main under
    // LB Boardroom lands on the LB Boardroom access page rather than redirecting back to /chat.
    expect(
      resolveProductAccessRoute({
        authenticated: true,
        allowedRooms: allowedChatRooms(ssOnly),
        productParam: "lb",
      }),
    ).toEqual({
      action: "render",
      product: "lb",
      productName: "LB Boardroom",
      heading: "Get access to LB Boardroom",
      contact: { name: "Rob Booker Support", email: "support@robbooker.com" },
    });
  });

  it("renders a general access page for unknown or missing product query", () => {
    for (const bad of [undefined, "", "nope", "gainers", "admin"]) {
      expect(
        resolveProductAccessRoute({
          authenticated: true,
          allowedRooms: allowedChatRooms(publicGuest),
          productParam: bad,
        }),
      ).toEqual({
        action: "render",
        product: null,
        productName: null,
        heading: "Get access to more rooms",
        contact: { name: "Rob Booker Support", email: "support@robbooker.com" },
      });
    }
  });
});
