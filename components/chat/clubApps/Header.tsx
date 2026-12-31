import styles from "./ClubAppPage.module.css";

/** The top of a club app's page: the small line, the title and what it is. */
export default function Header({ kicker, title, lede, coming = false }: { kicker: string; title: string; lede: string; coming?: boolean }) {
  return (
    <header className={styles.header}>
      <p className={coming ? `${styles.kicker} ${styles.coming}` : styles.kicker} data-club-app-kicker>
        {kicker}
      </p>
      <h1 className={styles.title}>{title}</h1>
      <p className={styles.lede}>{lede}</p>
    </header>
  );
}
