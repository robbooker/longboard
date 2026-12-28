import type { Metadata } from "next";
import Link from "next/link";
import { researchPageId, visibleReports } from "@/lib/club/reports";
import { redirect } from "next/navigation";
import StockClubJournal from "@/components/chat/StockClubJournal";
import { bookerTitle } from "@/lib/bookerTitle";
import { CLUB_JOURNAL_ACCESS_URL, CLUB_JOURNAL_LOGIN_URL, loadMemberClubJournal } from "@/lib/club/stockClubJournalAccess";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Journal"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * The Booker Stock Club journal for members: each day's picks, the time each was posted and its
 * chart. Only for whoever can open the Booker Stock Club room (loadMemberClubJournal asks the
 * chat's room rule before anything is read). Signed out: the chat sign-in. Signed in without the
 * room: the chat's "get access" page, as for the chat's other member pages.
 */
export default async function ClubJournalPage() {
  const journal = await loadMemberClubJournal();
  if (journal.status === "signed_out") redirect(CLUB_JOURNAL_LOGIN_URL);
  if (journal.status === "no_access") redirect(CLUB_JOURNAL_ACCESS_URL);
  const report = journal.status === "ok" ? visibleReports(journal.admin)[0] : undefined;
  return (
    <StockClubJournal
      crumbs={
        <>
          <Link href="/chat?room=club">Booker Stock Club</Link> / Journal
        </>
      }
      reportLink={report ? (
        <Link href={"/chat?page=" + researchPageId(report.slug)}>The Booker Report: {report.title}{!report.released && " (Not released)"}</Link>
      ) : null}
      title="Journal"
      sub="Each day's picks, the time each was posted and the chart."
      days={journal.status === "ok" ? journal.days : null}
      unavailable="The journal is temporarily unavailable. Please refresh to try again."
      empty="Nothing here yet."
    />
  );
}
