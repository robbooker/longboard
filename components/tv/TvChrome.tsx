import styles from "@/app/tv/tv.module.css";
import type { TvVideoShowPath } from "@/content/tv/videoShows";
import { tvHref, tvSeriesHref, tvVideoShowHref } from "@/lib/tv/host";

const PHONE = { "data-tv-nav-phone": "" };

/**
 * The TV's header: the RBTV logo (home), the main nav with the page the visitor is on marked, and
 * Subscribe (a jump to the page's email sign-up band). A phone has room for one link of the nav:
 * the show the visitor is in, else Deep Dives.
 */
export function TvHeader({ onTvHost, current }: { onTvHost: boolean; current: "home" | "series" | TvVideoShowPath }) {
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
        <a href={tvVideoShowHref(onTvHost, "deep-dives")} aria-current={current === "deep-dives" ? "page" : undefined} data-tv-nav-deep-dives {...(current !== "closing-bell" && PHONE)}>
          Deep Dives
        </a>
        <a href={tvVideoShowHref(onTvHost, "closing-bell")} aria-current={current === "closing-bell" ? "page" : undefined} data-tv-nav-closing-bell {...(current === "closing-bell" && PHONE)}>
          The Closing Bell
        </a>
      </nav>
      <a className={styles.subscribe} href="#tv-subscribe" data-tv-subscribe-link>
        Subscribe
      </a>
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
