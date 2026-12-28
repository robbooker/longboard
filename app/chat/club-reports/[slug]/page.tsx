import { notFound, redirect } from "next/navigation";
import { CLUB_JOURNAL_ACCESS_URL, CLUB_JOURNAL_LOGIN_URL } from "@/lib/club/stockClubJournalAccess";
import { reportAccess } from "@/lib/club/clubReport";
import { researchPageId } from "@/lib/club/reports";

export const dynamic = "force-dynamic";

/** A report's first address, already shared in the club room: it opens the report inside the chat. */
export default async function ReportLink({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const status = await reportAccess(slug);
  if (status === "signed_out") redirect(CLUB_JOURNAL_LOGIN_URL + "&page=" + encodeURIComponent(researchPageId(slug)));
  if (status === "no_access") redirect(CLUB_JOURNAL_ACCESS_URL);
  if (status !== "ok") notFound();
  redirect("/chat?page=" + researchPageId(slug));
}
