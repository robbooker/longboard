import styles from "./tv.module.css";

export default function TvNotFound() {
  return (
    <div className={`${styles.tvPage} tv-page`}>
      <main className={styles.gate}>
        <div>
          <p className={styles.kicker}>Rob Booker TV</p>
          <h1 className={styles.h1}>That page isn’t here.</h1>
          <p>It may have moved, or the address has a typo.</p>
          <a className={styles.b1} href="/tv">
            Go to Rob Booker TV
          </a>
        </div>
      </main>
    </div>
  );
}
