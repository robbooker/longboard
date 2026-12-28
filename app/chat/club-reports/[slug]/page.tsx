import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { bookerTitle } from "@/lib/bookerTitle";
import { CLUB_JOURNAL_ACCESS_URL, CLUB_JOURNAL_LOGIN_URL } from "@/lib/club/stockClubJournalAccess";
import { loadReport } from "@/lib/club/clubReport";
import { parseReport } from "../parseReport";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: bookerTitle("The Booker Report"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function ReportPage({ params }: { params: Promise<{ slug: string }> }) {
  const result = await loadReport((await params).slug);
  if (result.status === "signed_out") redirect(CLUB_JOURNAL_LOGIN_URL);
  if (result.status === "no_access") redirect(CLUB_JOURNAL_ACCESS_URL);
  if (result.status !== "ok") notFound();
  return parseReport(result.markdown, result.charts);
}
