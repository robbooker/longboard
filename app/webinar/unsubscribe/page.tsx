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
 * Where the unsubscribe link in a webinar follow-up lands. Opening the page does not write
 * anything by itself (link checkers in mail systems open links too): the page's script sends the
 * unsubscribe to /api/webinar/unsubscribe as soon as a person's browser shows it, and without
 * script a button does the same.
 */
export default async function WebinarUnsubscribePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const token = typeof params.t === "string" ? params.t : null;
  const valid = token !== null && verifyWebinarUnsubscribeToken(token) !== null;

  let view: UnsubscribeView = "invalid";
  if (params.done === "1") view = "done";
  else if (valid && params.failed === "unavailable") view = "error";
  else if (valid) view = "pending";

  return <UnsubscribeClient title={SECOND_PAYCHECK_WEBINAR.title} token={valid ? token : null} initialView={view} />;
}
