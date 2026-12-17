"use client";

import { useEffect, useState } from "react";
import styles from "@/app/tv/tv.module.css";
import { TvFooter, TvHeader } from "@/components/tv/TvChrome";
import { TvSubscribeBand } from "@/components/tv/TvSubscribe";
import { TV_EPISODES, TV_SEASON, TV_SERIES, TV_SERIES_PICTURE } from "@/content/tv/financialTomfoolery";
import { readTvStatsResponse, tvViewsLabel, type TvStats } from "@/lib/tv/engagement";
import { TV_EPISODE_SLUGS, tvEpisodeBySlug, tvNewestEpisode } from "@/lib/tv/episodes";
import { isTvHost, tvHref } from "@/lib/tv/host";
import { tvThumbnailUrl } from "@/lib/tv/stream";

const pictureEpisode = tvEpisodeBySlug(TV_SERIES_PICTURE.slug) ?? tvNewestEpisode();
const pictureAt = (width: number) => tvThumbnailUrl(pictureEpisode.streamUid, TV_SERIES_PICTURE.time, width);

/** The Series page: what the show is, the season, and every episode (each links to its own page). */
export default function TvSeries() {
  const [onTvHost, setOnTvHost] = useState(false);
  const [stats, setStats] = useState<TvStats | null>(null);

  useEffect(() => {
    setOnTvHost(isTvHost(window.location.hostname));
    fetch("/api/tv/stats", { cache: "no-store", credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => setStats(json ? readTvStatsResponse(json, TV_EPISODE_SLUGS) : null))
      .catch(() => setStats(null));
  }, []);

  return (
    <div className={`${styles.tvPage} tv-page`}>
      <TvHeader onTvHost={onTvHost} current="series" />

      <main>
        <section className={`${styles.hero} ${styles.pageHero} ${styles.pad}`} aria-label="The series">
          <img
            src={pictureAt(1280)}
            srcSet={[640, 1280, 1920].map((w) => `${pictureAt(w)} ${w}w`).join(", ")}
            sizes="100vw"
            alt={`An old leather doctor’s bag on a desk, from Episode ${pictureEpisode.number}`}
            fetchPriority="high"
            data-tv-series-picture
          />
          <div className={styles.heroText}>
            <p className={styles.kicker}>A series by {TV_SERIES.host}</p>
            <h1 className={styles.h1}>{TV_SERIES.title}</h1>
            <p className={styles.heroDesc}>{TV_SERIES.tagline}</p>
          </div>
        </section>

        <div className={`${styles.seriesPage} ${styles.pad}`}>
          <section aria-label="About the series">
            <p className={styles.lede}>{TV_SERIES.description}</p>
          </section>

          <section aria-labelledby="tv-season-title">
            <h2 className={styles.h2} id="tv-season-title">
              Season {TV_SEASON.number}: {TV_SEASON.title}
            </h2>
            <p className={styles.soft}>{TV_SEASON.description}</p>
            <ol className={styles.epList}>
              {TV_EPISODES.map((e) => {
                const views = stats ? tvViewsLabel(stats.episodes[e.slug]?.views ?? 0) : null;
                return (
                  <li key={e.slug}>
                    <a href={tvHref(onTvHost, e.slug)} data-tv-series-episode={e.slug}>
                      <img
                        src={tvThumbnailUrl(e.streamUid, e.posterTime, 480)}
                        srcSet={[320, 480, 640].map((w) => `${tvThumbnailUrl(e.streamUid, e.posterTime, w)} ${w}w`).join(", ")}
                        sizes="(max-width: 760px) 120px, 240px"
                        width={480}
                        height={270}
                        alt=""
                        loading="lazy"
                        decoding="async"
                      />
                      <span>
                        <b>
                          {e.number}. {e.title}
                        </b>
                        <small>
                          {e.subject} · {e.setting} · {e.runtime}
                        </small>
                        {views ? <small data-tv-series-views={e.slug}>{views}</small> : null}
                        <span className={styles.epDesc}>{e.shortDescription}</span>
                      </span>
                    </a>
                  </li>
                );
              })}
            </ol>
          </section>
        </div>

        <TvSubscribeBand source="series" />
      </main>

      <TvFooter />
    </div>
  );
}
