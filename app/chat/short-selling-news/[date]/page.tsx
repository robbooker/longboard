import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { bookerTitle } from "@/lib/bookerTitle";
import { ssnHead, ssnUi } from "@/lib/fonts/shortSellingNewsFonts";
import { requireShortSellingNewsAccess } from "@/lib/shortSellingNews/access";
import { loadShortSellingReports } from "@/lib/shortSellingNews/load";
import ReportArticle, { splitDateLabel } from "../ReportArticle";
import ChatUsageBeacon from "@/components/chat/ChatUsageBeacon";
import styles from "../shortSellingNews.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Short Selling News"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export default async function ShortSellingNewsReportPage({
  params,
}: {
  params: Promise<{ date: string }>;
}) {
  await requireShortSellingNewsAccess();

  const { date } = await params;
  if (!DATE_KEY_RE.test(date)) {
    notFound();
  }

  const reports = await loadShortSellingReports();
  const index = reports.findIndex((report) => report.dateKey === date);
  if (index < 0) {
    notFound();
  }

  const report = reports[index];
  const newer = index > 0 ? reports[index - 1] : null;
  const older = index < reports.length - 1 ? reports[index + 1] : null;

  return (
    <div className={`${styles.root} ${ssnHead.variable} ${ssnUi.variable}`}>
      <ChatUsageBeacon feature="short-selling-news-pages" />
      <div className={styles.container}>
        <header className={styles.header}>
          <div className={styles.topStrip}>
            <Link href="/chat?room=short-selling-news" className={styles.topBackLink}>
              Rob Booker Chat
            </Link>
            <span className={styles.topSchedule}>Every trading morning, 6:20 AM Central</span>
          </div>
          <div className={styles.compactBar}>
            <Link href="/chat/short-selling-news" className={styles.compactBrand}>
              Short Selling News
            </Link>
            <Link href="/chat/short-selling-news" className={styles.compactAllLink}>
              All reports, newest first
            </Link>
          </div>
        </header>

        <main>
          <ReportArticle report={report} headingLevel="h1" />

          <nav aria-label="Other reports" className={styles.otherNav}>
            {newer ? (
              <Link
                href={`/chat/short-selling-news/${newer.dateKey}`}
                className={styles.neighborCard}
              >
                <span className={styles.neighborKicker}>
                  Newer report, {splitDateLabel(newer.dateLabel).monthDay}
                </span>
                <span className={styles.neighborHeadline}>{newer.headline}</span>
              </Link>
            ) : null}

            {older ? (
              <Link
                href={`/chat/short-selling-news/${older.dateKey}`}
                className={styles.neighborCard}
              >
                <span className={styles.neighborKicker}>
                  Older report, {splitDateLabel(older.dateLabel).monthDay}
                </span>
                <span className={styles.neighborHeadline}>{older.headline}</span>
              </Link>
            ) : null}

            <Link href="/chat/short-selling-news" className={styles.backAllLink}>
              Back to all reports
            </Link>
          </nav>
        </main>

        <footer className={`${styles.footer} ${styles.footerSingle}`}>
          <p className={styles.footerCopy}>{report.disclaimer}</p>
        </footer>
      </div>
    </div>
  );
}
