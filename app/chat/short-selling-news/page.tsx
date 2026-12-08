import type { Metadata } from "next";
import Link from "next/link";
import { bookerTitle } from "@/lib/bookerTitle";
import { ssnHead, ssnUi } from "@/lib/fonts/shortSellingNewsFonts";
import { requireShortSellingNewsAccess } from "@/lib/shortSellingNews/access";
import { loadShortSellingReports } from "@/lib/shortSellingNews/load";
import { REPORT_DISCLAIMER } from "@/lib/shortSellingNews/parse";
import ReportArticle, { cardCountsLine, splitDateLabel } from "./ReportArticle";
import ChatUsageBeacon from "@/components/chat/ChatUsageBeacon";
import styles from "./shortSellingNews.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Short Selling News"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

const EARLIER_PER_PAGE = 30;

function parsePageParam(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !/^\d+$/.test(value)) return 1;
  const parsed = Number.parseInt(value, 10);
  return parsed >= 1 ? parsed : 1;
}

export default async function ShortSellingNewsPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string | string[] }>;
}) {
  await requireShortSellingNewsAccess();

  const params = searchParams ? await searchParams : {};
  const page = parsePageParam(params.page);
  const reports = await loadShortSellingReports();
  const latest = reports[0] ?? null;
  const allEarlier = reports.slice(1);
  const start = (page - 1) * EARLIER_PER_PAGE;
  const earlierSlice = allEarlier.slice(start, start + EARLIER_PER_PAGE);
  const hasOlder = start + EARLIER_PER_PAGE < allEarlier.length;
  const oldest = reports[reports.length - 1] ?? null;
  const oldestDate = oldest ? splitDateLabel(oldest.dateLabel).monthDayYear : null;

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
          <div className={styles.masthead}>
            <h1 className={styles.mastheadTitle}>Short Selling News</h1>
            <p className={styles.mastheadDeck}>
              New short reports, follow-ups, rule changes and executive exits. Written in plain
              words, newest first.
            </p>
          </div>
        </header>

        <main>
          {!latest ? (
            <section className={styles.emptyState}>
              <h2 className={styles.emptyHeading}>No reports yet</h2>
              <p className={styles.emptyCopy}>
                Morning reports posted in the Short Selling News room will appear here automatically.
              </p>
            </section>
          ) : (
            <>
              {page === 1 ? <ReportArticle report={latest} isLatest headingLevel="h2" /> : null}

              {earlierSlice.length > 0 || page > 1 ? (
                <section
                  className={page === 1 ? styles.earlierSection : styles.earlierSectionPaged}
                >
                  <div className={styles.earlierRule}>
                    <h2 className={styles.earlierHeading}>Earlier reports</h2>
                  </div>

                  {earlierSlice.length > 0 ? (
                    <div className={styles.earlierList}>
                      {earlierSlice.map((report) => {
                        const date = splitDateLabel(report.dateLabel);
                        const counts = cardCountsLine(report);
                        return (
                          <Link
                            key={report.dateKey}
                            href={`/chat/short-selling-news/${report.dateKey}`}
                            className={styles.earlierCard}
                          >
                            <div className={styles.cardDateCol}>
                              <div className={styles.cardWeekday}>{date.weekday}</div>
                              <div className={styles.cardMonthDay}>{date.monthDayYear}</div>
                            </div>
                            <span className={styles.cardPhoneDate}>{report.dateLabel}</span>
                            <div className={styles.cardBodyCol}>
                              <h3 className={styles.cardHeadline}>{report.headline}</h3>
                              {report.summary ? (
                                <p className={styles.cardSummary}>{report.summary}</p>
                              ) : null}
                              {counts ? <div className={styles.cardCounts}>{counts}</div> : null}
                              <div className={styles.cardReadMore}>Read the full report</div>
                            </div>
                          </Link>
                        );
                      })}
                    </div>
                  ) : (
                    <p className={styles.archiveNote}>No older reports on this page.</p>
                  )}

                  {page > 1 || hasOlder ? (
                    <nav aria-label="Earlier reports pages" className={styles.pager}>
                      {page > 1 ? (
                        <Link
                          href={
                            page === 2
                              ? "/chat/short-selling-news"
                              : `/chat/short-selling-news?page=${page - 1}`
                          }
                          className={styles.pagerLink}
                        >
                          Newer reports
                        </Link>
                      ) : (
                        <span />
                      )}
                      {hasOlder ? (
                        <Link
                          href={`/chat/short-selling-news?page=${page + 1}`}
                          className={styles.pagerLink}
                        >
                          Older reports
                        </Link>
                      ) : null}
                    </nav>
                  ) : null}

                  {oldestDate ? (
                    <p className={styles.archiveNote}>
                      Reports begin {oldestDate}. Each new one is added at the top.
                    </p>
                  ) : null}
                </section>
              ) : oldestDate ? (
                <p className={styles.archiveNote}>
                  Reports begin {oldestDate}. Each new one is added at the top.
                </p>
              ) : null}
            </>
          )}
        </main>

        <footer className={styles.footer}>
          <p className={styles.footerCopy}>{latest?.disclaimer ?? REPORT_DISCLAIMER}</p>
          <p className={styles.footerTag}>Posted first in Rob Booker Chat</p>
        </footer>
      </div>
    </div>
  );
}
