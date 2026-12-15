"use client";
import { formatCrosswordTime, formatPublishDate, type CrosswordSummary } from "@/lib/crossword";
import pageStyles from "../ChatPageView.module.css";
import styles from "./CrosswordApp.module.css";

type CrosswordArchiveProps = {
  puzzles: readonly CrosswordSummary[];
  latestPublishedId: string | null;
  onSelectPuzzle: (id: string) => void;
  onBackToLatest: () => void;
};

function statusCopy(puzzle: CrosswordSummary): { text: string; className: string } {
  if (puzzle.status === "solved") {
    return {
      text: `Solved in ${formatCrosswordTime(puzzle.seconds)}`,
      className: `${styles.archiveStatus} ${styles.archiveStatusSolved}`,
    };
  }
  if (puzzle.status === "started") {
    return {
      text: "In progress",
      className: `${styles.archiveStatus} ${styles.archiveStatusStarted}`,
    };
  }
  return { text: "Not started", className: styles.archiveStatus };
}

export default function CrosswordArchive({
  puzzles,
  latestPublishedId,
  onSelectPuzzle,
  onBackToLatest,
}: CrosswordArchiveProps) {
  return (
    <div className={styles.archive} data-crossword-archive="">
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <h2 className={styles.title}>Crossword Archive</h2>
          <p className={styles.subtitle}>Pick any Sunday puzzle to play.</p>
        </div>
        {latestPublishedId && (
          <div className={styles.headerControls}>
            <button type="button" className={pageStyles.primary} onClick={onBackToLatest}>
              This week&apos;s puzzle
            </button>
          </div>
        )}
      </div>

      {puzzles.length === 0 ? (
        <div className={styles.emptyState}>
          <p>The first crossword arrives on Sunday.</p>
        </div>
      ) : (
        <ul className={styles.archiveList}>
          {puzzles.map((puzzle) => {
            const status = statusCopy(puzzle);
            return (
              <li key={puzzle.id}>
                <button
                  type="button"
                  className={styles.archiveRow}
                  data-archive-puzzle={puzzle.id}
                  onClick={() => onSelectPuzzle(puzzle.id)}
                >
                  <span className={styles.archiveMain}>
                    <span className={styles.archiveDate}>
                      {formatPublishDate(puzzle.publishOn)}
                      {puzzle.upcoming && <span className={styles.upcomingTag}>Upcoming</span>}
                    </span>
                    <span className={styles.archiveTitle}>{puzzle.title}</span>
                  </span>
                  <span className={status.className} data-archive-status={puzzle.status}>
                    {status.text}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
