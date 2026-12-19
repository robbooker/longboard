import styles from "@/app/tv/tv.module.css";
import { TV_TRAINING } from "@/content/bscOfferCopy";

/** The Training Library band on the TV's home page. For now it says when the first videos go up. */
export function TvTrainingBand() {
  return (
    <section className={`${styles.training} ${styles.pad}`} id="training" aria-labelledby="tv-training-title" data-tv-training>
      <div className={styles.trainingText}>
        <p className={styles.trainingComing} data-tv-training-coming>
          {TV_TRAINING.coming}
        </p>
        <h2 className={styles.seriesTitle} id="tv-training-title">
          {TV_TRAINING.title}
        </h2>
        <p>{TV_TRAINING.description}</p>
        <p className={styles.soft}>{TV_TRAINING.when}</p>
      </div>
      <ul className={styles.trainingTopics} aria-label={TV_TRAINING.title}>
        {TV_TRAINING.topics.map((topic) => (
          <li key={topic}>{topic}</li>
        ))}
      </ul>
    </section>
  );
}
