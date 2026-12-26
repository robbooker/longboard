import type { Metadata } from "next";
import PromoUnsubscribe, { type PromoUnsubscribeView } from "@/components/members/PromoUnsubscribe";
import { bookerTitle } from "@/lib/bookerTitle";
import { verifyPromoUnsubscribeToken } from "@/lib/members/promoUnsubscribe";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Unsubscribe"),
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * Where "Unsubscribe from promotional emails" under the club welcome's P.S. lands (Liz, 12-18).
 * Opening the page writes nothing: the person taps Unsubscribe, which posts to
 * /api/members/unsubscribe. Mail apps' one-click unsubscribe posts there directly.
 */
export default async function MemberUnsubscribePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const token = typeof params.t === "string" ? params.t : null;
  const valid = token !== null && verifyPromoUnsubscribeToken(token) !== null;

  let view: PromoUnsubscribeView = "invalid";
  if (params.done === "1") view = "done";
  else if (valid && params.failed === "unavailable") view = "error";
  else if (params.failed === "invalid_link") view = "invalid";
  else if (valid) view = "ready";

  return <PromoUnsubscribe token={valid ? token : null} initialView={view} />;
}
