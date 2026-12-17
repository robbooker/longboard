import styles from "@/app/tv/tv.module.css";
import { tvHref, tvSeriesHref } from "@/lib/tv/host";

/** The TV's header: the RBTV logo (home) and the main nav, with the page the visitor is on marked. */
export function TvHeader({ onTvHost, current }: { onTvHost: boolean; current: "home" | "series" }) {
  return (
    <header className={`${styles.header} ${styles.pad}`}>
      <a className={styles.logo} href={tvHref(onTvHost)} aria-label="RBTV, Rob Booker TV home" data-tv-logo>
        RB<span>TV</span>
      </a>
      <nav className={styles.nav} aria-label="Main">
        <a href={tvHref(onTvHost)} aria-current={current === "home" ? "page" : undefined}>
          Home
        </a>
        <a href={tvSeriesHref(onTvHost)} aria-current={current === "series" ? "page" : undefined} data-tv-nav-series>
          Series
        </a>
      </nav>
    </header>
  );
}

export function TvFooter() {
  return (
    <footer className={`${styles.footer} ${styles.pad}`}>
      <span className={styles.logo}>
        Rob Booker <span>TV</span>
      </span>
      <span>For education only, not investment advice.</span>
    </footer>
  );
}
