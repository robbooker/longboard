import type { ChatRoom } from "./publicChat";
import {
  SIDEBAR_PRODUCT_GROUPS,
  isSoldProductFold,
  type SidebarSoldProductFold,
} from "./chatSidebarGroups";

export type ProductAccessContactEntry = {
  name: string;
  email: string;
  phone?: string;
  url?: string;
};

export type ProductAccessContactConfig = ProductAccessContactEntry & {
  /** Optional per-product contact overrides (merged over the default contact). */
  byProduct?: Partial<Record<SidebarSoldProductFold, Partial<ProductAccessContactEntry>>>;
};

/**
 * #546 round 3: contact details shown on /chat/access for locked products.
 * Kept in one small object so updating the salesperson's details is a one-line change.
 */
export const PRODUCT_ACCESS_CONTACT: ProductAccessContactConfig = {
  name: "Rob Booker Support",
  email: "support@robbooker.com",
};

export type SoldProductInfo = {
  fold: SidebarSoldProductFold;
  name: string;
  mainRoom: ChatRoom;
};

const SOLD_PRODUCTS = new Map<SidebarSoldProductFold, SoldProductInfo>(
  SIDEBAR_PRODUCT_GROUPS.filter((group): group is typeof group & { fold: SidebarSoldProductFold } =>
    isSoldProductFold(group.fold),
  ).map((group) => [
    group.fold,
    {
      fold: group.fold,
      name: group.label,
      mainRoom: group.slugs[0],
    },
  ]),
);

/** Strict allow-list parser for `?product=` on `/chat/access`. */
export function parseSoldProduct(value: unknown): SidebarSoldProductFold | null {
  return isSoldProductFold(value) ? value : null;
}

export function soldProductInfo(product: SidebarSoldProductFold): SoldProductInfo {
  return SOLD_PRODUCTS.get(product)!;
}

/** Resolve the contact entry for a product (or default when general/unspecified). */
export function contactForProduct(
  product: SidebarSoldProductFold | null,
  config: ProductAccessContactConfig = PRODUCT_ACCESS_CONTACT,
): ProductAccessContactEntry {
  const override = product ? config.byProduct?.[product] : undefined;
  return {
    name: override?.name ?? config.name,
    email: override?.email ?? config.email,
    ...(override?.phone ?? config.phone ? { phone: override?.phone ?? config.phone } : {}),
    ...(override?.url ?? config.url ? { url: override?.url ?? config.url } : {}),
  };
}

export type ProductAccessRouteResolution =
  | { action: "redirect"; to: string }
  | {
      action: "render";
      product: SidebarSoldProductFold | null;
      productName: string | null;
      heading: string;
      contact: ProductAccessContactEntry;
    };

/**
 * Routing rules for `/chat/access?product=<fold>`:
 *  - Signed-out visitors go to the normal chat sign-in (`/chat/login`, carrying `room` when valid).
 *  - Signed-in viewers who already have access to the product's main room go straight to that room.
 *  - Otherwise render the access page (product-specific when known, general when unknown/missing).
 */
export function resolveProductAccessRoute(input: {
  authenticated: boolean;
  allowedRooms: readonly ChatRoom[];
  productParam: unknown;
  contactConfig?: ProductAccessContactConfig;
}): ProductAccessRouteResolution {
  const product = parseSoldProduct(input.productParam);
  const info = product ? soldProductInfo(product) : null;

  if (!input.authenticated) {
    return {
      action: "redirect",
      to: info ? `/chat/login?room=${info.mainRoom}` : "/chat/login",
    };
  }

  if (info && input.allowedRooms.includes(info.mainRoom)) {
    return {
      action: "redirect",
      to: `/chat?room=${info.mainRoom}`,
    };
  }

  return {
    action: "render",
    product,
    productName: info?.name ?? null,
    heading: info ? `Get access to ${info.name}` : "Get access to more rooms",
    contact: contactForProduct(product, input.contactConfig),
  };
}
