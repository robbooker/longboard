import Link from "next/link";
import { CLUB_JOURNAL_PATH } from "@/lib/club/stockClubJournalPath";
import styles from "./StockClubJournalLink.module.css";

/**
 * The "Journal" link at the top of the Booker Stock Club room: a button in a computer's room header,
 * a slim bar under a phone's. The header shows it only to a viewer whose rooms include the club;
 * the page and its charts check that again on the server (lib/club/stockClubJournalAccess.ts).
 */
export default function StockClubJournalLink({ shape }: { shape: "header" | "bar" }) {
  const link = (
    <Link href={CLUB_JOURNAL_PATH} className={shape === "header" ? styles.header : styles.barLink} data-club-journal-link={shape}>
      Journal
    </Link>
  );
  return shape === "header" ? link : <div className={styles.bar}>{link}</div>;
}
