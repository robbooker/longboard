import type { Metadata } from "next";
import { bookerTitle } from "@/lib/bookerTitle";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";
import { verifyWebinarUnsubscribeToken } from "@/lib/webinar/unsubscribe";
import UnsubscribeClient, { type UnsubscribeView } from "./UnsubscribeClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Unsubscribe"),
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * Where the unsubscribe link in a webinar follow-up lands. Opening the page writes nothing (link
 * checkers in mail systems open links, some run scripts too): the person taps Unsubscribe, which
 * posts to /api/webinar/unsubscribe. Mail apps' one-click unsubscribe posts there directly.
 */
export default async function WebinarUnsubscribePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const token = typeof params.t === "string" ? params.t : null;
  const valid = token !== null && verifyWebinarUnsubscribeToken(token) !== null;

  let view: UnsubscribeView = "invalid";
  if (params.done === "1") view = "done";
  else if (valid && params.failed === "unavailable") view = "error";
  else if (params.failed === "invalid_link") view = "invalid";
  else if (valid) view = "ready";

  return <UnsubscribeClient title={SECOND_PAYCHECK_WEBINAR.title} token={valid ? token : null} initialView={view} />;
}
