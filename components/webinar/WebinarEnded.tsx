import {
  BRIEFING_ENDED_MESSAGE,
  SECOND_PAYCHECK_WEBINAR,
  type WebinarConfig,
} from "@/lib/webinar/secondPaycheck";
import { YEARLY_RENEWAL_LINE, clubPricing } from "@/lib/members/clubPricing";
import styles from "./WebinarWatch.module.css";

/**
 * Shown on the landing page and on every watch link once the briefing has closed: no sign-up form,
 * no video. The $1 offer ended with it, so it says so and, with the yearly link, how to join now.
 */
export default function WebinarEnded({
  config = SECOND_PAYCHECK_WEBINAR,
  fontClass = "",
  now,
}: {
  config?: WebinarConfig;
  fontClass?: string;
  now?: Date;
}) {
  const { yearly, clubPrice, clubLink } = clubPricing(now);
  const join = yearly && clubLink;
  return (
    <div className={`${styles.page} ${fontClass}`.trim()} data-testid="webinar-ended">
      <main className={styles.main}>
        <section className={`${styles.card} ${styles.centeredCard}`} aria-labelledby="webinar-ended-heading">
          <p className={styles.eyebrow}>{config.title}</p>
          <h1 id="webinar-ended-heading" className={styles.title}>
            This briefing has ended
          </h1>
          <p className={styles.cardLead} style={join ? undefined : { marginBottom: 0 }}>
            {BRIEFING_ENDED_MESSAGE}
          </p>
          {join && (
            <>
              <p className={styles.cardLead}>
                The introductory $1 offer has ended too. You can still join the Booker Stock Club for {clubPrice}.
              </p>
              <a className={styles.primaryButton} href={clubLink}>
                Join for {clubPrice}
              </a>
              <p className={styles.cardLead} style={{ margin: "18px 0 0", fontSize: 15 }}>
                {YEARLY_RENEWAL_LINE}
              </p>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
