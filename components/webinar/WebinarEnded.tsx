import {
  BRIEFING_ENDED_MESSAGE,
  SECOND_PAYCHECK_WEBINAR,
  type WebinarConfig,
} from "@/lib/webinar/secondPaycheck";
import styles from "./WebinarWatch.module.css";

/**
 * Shown on the landing page and on every watch link once the briefing has closed: one calm line,
 * no sign-up form, no video.
 */
export default function WebinarEnded({
  config = SECOND_PAYCHECK_WEBINAR,
  fontClass = "",
}: {
  config?: WebinarConfig;
  fontClass?: string;
}) {
  return (
    <div className={`${styles.page} ${fontClass}`.trim()} data-testid="webinar-ended">
      <main className={styles.main}>
        <section className={`${styles.card} ${styles.centeredCard}`} aria-labelledby="webinar-ended-heading">
          <p className={styles.eyebrow}>{config.title}</p>
          <h1 id="webinar-ended-heading" className={styles.title}>
            This briefing has ended
          </h1>
          <p className={styles.cardLead} style={{ marginBottom: 0 }}>
            {BRIEFING_ENDED_MESSAGE}
          </p>
        </section>
      </main>
    </div>
  );
}
