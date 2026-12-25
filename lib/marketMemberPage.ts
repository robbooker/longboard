import { redirect } from "next/navigation";
import { requireMarketMember } from "@/lib/marketMember";

// The page side of lib/marketMember.ts. Each members-only market page calls
// requireMarketMemberPage first, before it reads or fetches anything.

type SearchParams = Record<string, string | string[] | undefined>;

const PAGE_BASES = ["/charts", "/scanner", "/scanner2", "/scanner3", "/command2", "/lab/chart", "/lab/chart2"];
const RETURN_PATH = /^\/[A-Za-z0-9._\-/]*(\?[A-Za-z0-9._~\-%&=+]*)?$/;

/**
 * A members-only market page's own address (with its settings), or null for anything else. Used
 * for the way back after sign-in, so it accepts only a plain path on this site under one of the
 * pages above: no host, no "//", no backslash, nothing that could leave the site.
 */
export function parseMarketReturnPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 300 || !RETURN_PATH.test(value) || value.includes("//") || value.includes("..")) return null;
  const pathname = value.split("?")[0];
  return PAGE_BASES.some((base) => pathname === base || pathname.startsWith(`${base}/`)) ? value : null;
}

function pageAddress(pathname: string, searchParams?: SearchParams): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    for (const item of Array.isArray(value) ? value : [value]) if (typeof item === "string") query.append(key, item);
  }
  const text = query.toString();
  return text ? `${pathname}?${text}` : pathname;
}

/**
 * Where a signed-out visitor to a market page goes: the chat's sign-in page, the one page that
 * offers every kind of member their sign-in. It carries the page they asked for when that is safe.
 */
export function marketSignInHref(pathname: string, searchParams?: SearchParams): string {
  const from = parseMarketReturnPath(pageAddress(pathname, searchParams)) ?? parseMarketReturnPath(pathname);
  return from ? `/chat/login?from=${encodeURIComponent(from)}` : "/chat/login";
}

/** Lets any signed-in member through; sends everyone else to sign in. */
export async function requireMarketMemberPage(pathname: string, searchParams?: SearchParams): Promise<void> {
  const auth = await requireMarketMember();
  if (auth.ok) return;
  if (auth.status === 503) throw new Error("member_check_unavailable");
  redirect(marketSignInHref(pathname, searchParams));
}
