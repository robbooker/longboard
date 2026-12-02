"use client";

import Link from "next/link";
import CopyStocksButton from "@/app/chat/short-selling-news/CopyStocksButton";
import styles from "./ShortSellingReportLink.module.css";

export default function ShortSellingReportLink({
  href,
  tickers = [],
}: {
  href: string;
  tickers?: string[];
}) {
  const tickersText = tickers.join(", ");
  return (
    <div className={styles.wrap} data-ssn-report-header>
      <div className={styles.row} data-ssn-report-link>
        <Link href={href} className={styles.link}>
          Read this as a page →
        </Link>
      </div>
      {tickersText ? (
        <div className={styles.stocks} data-ssn-stocks>
          <span className={styles.stocksText}>
            <span className={styles.stocksLabel}>Stocks: </span>
            <span className={styles.stocksList} data-ssn-stocks-list>
              {tickersText}
            </span>
          </span>
          <CopyStocksButton text={tickersText} className={styles.copyButton} />
        </div>
      ) : null}
    </div>
  );
}
