"use client";

import { useEffect, useRef, useState } from "react";
import styles from "@/app/tv/tv.module.css";
import { DEEP_DIVES, DEEP_DIVES_TAGLINE, type DeepDive } from "@/content/tv/deepDives";
import { isTvHost, tvDeepDivesHref } from "@/lib/tv/host";
import { tvHlsUrl, tvThumbnailUrl } from "@/lib/tv/stream";
import { attachStream, preloadStreamPlayer, type StreamHandle } from "./attachStream";
import { TvFooter, TvHeader } from "./TvChrome";
import { PlayIcon } from "./TvIcons";
import { TvSubscribeBand } from "./TvSubscribe";

/** A still with a Play button; the player and its video load only when it is pressed. */
function DivePlayer({ dive }: { dive: DeepDive }) {
  const ref = useRef<HTMLVideoElement>(null);
  const stream = useRef<StreamHandle | null>(null);
  const gone = useRef(false);
  const [state, setState] = useState<"still" | "playing" | "failed">("still");
  const still = (width: number) => tvThumbnailUrl(dive.streamUid, dive.posterTime, width);

  useEffect(() => {
    gone.current = false;
    preloadStreamPlayer(ref.current);
    return () => {
      gone.current = true;
      stream.current?.destroy();
      stream.current = null;
    };
  }, []);

  const play = async () => {
    const video = ref.current;
    if (!video) return;
    stream.current?.destroy();
    stream.current = null;
    setState("playing");
    const onFatal = () => {
      if (!gone.current) setState("failed");
    };
    const handle = await attachStream(video, tvHlsUrl(dive.streamUid), { onFatal, reportUnopened: true });
    if (gone.current) return handle.destroy();
    stream.current = handle;
    // Blocked by the browser: the video's own controls still play it.
    await video.play().catch(() => {});
  };

  return (
    <>
      <div className={styles.screen}>
        <video
          ref={ref}
          controls={state === "playing"}
          playsInline
          preload="none"
          crossOrigin="anonymous"
          aria-label={dive.title}
          poster={state === "failed" ? still(1280) : undefined}
          // hls.js plays from a blob address and recovers by itself, or reports through onFatal.
          onError={(e) => {
            if (state === "playing" && !e.currentTarget.src.startsWith("blob:")) setState("failed");
          }}
        />
        {state === "still" && (
          <button type="button" className={styles.poster} onClick={play} aria-label={`Play ${dive.title}`}>
            <img src={still(1280)} srcSet={`${still(640)} 640w, ${still(1280)} 1280w`} sizes="(max-width: 1120px) 96vw, 1120px" alt="" />
            <span>
              <PlayIcon />
            </span>
          </button>
        )}
      </div>
      {state === "failed" && (
        <div role="alert">
          <p>We couldn’t play this video.</p>
          <button className={styles.b1} type="button" onClick={play}>Try again</button>
        </div>
      )}
    </>
  );
}

export default function TvDeepDives({ dive }: { dive?: DeepDive }) {
  const [onTvHost, setOnTvHost] = useState(false);
  useEffect(() => setOnTvHost(isTvHost(window.location.hostname)), []);
  const newest = DEEP_DIVES[0];

  return (
    <div className={`${styles.tvPage} tv-page`}>
      <TvHeader onTvHost={onTvHost} current="deep-dives" />
      <main>
        {dive ? (
          <article className={`${styles.dive} ${styles.pad}`}>
            <a href={tvDeepDivesHref(onTvHost)}>← All Deep Dives</a>
            <DivePlayer key={dive.slug} dive={dive} />
            <h1 className={styles.h1}>{dive.title}</h1>
            <p className={styles.meta}>{dive.date} · {dive.runtime} · {dive.tickers.join(" · ")}</p>
            <p className={styles.lede}>{dive.description}</p>
            {dive.report && (
              <div>
                <a className={styles.b1} href={dive.report.href}>{dive.report.label}</a>
                <p className={styles.soft}>{dive.report.note}</p>
              </div>
            )}
            <p className={styles.soft}>{dive.disclosure}</p>
          </article>
        ) : (
          <>
            <section className={`${styles.hero} ${styles.pageHero} ${styles.pad}`}>
              <img src={tvThumbnailUrl(newest.streamUid, newest.posterTime, 1280)} alt="" fetchPriority="high" />
              <div className={styles.heroText}>
                <h1 className={styles.h1}>Deep Dives</h1>
                <p className={styles.heroDesc}>{DEEP_DIVES_TAGLINE}</p>
              </div>
            </section>
            <div className={`${styles.seriesPage} ${styles.pad}`}>
              <ol className={styles.epList}>
                {DEEP_DIVES.map((item) => (
                  <li key={item.slug}>
                    <a href={tvDeepDivesHref(onTvHost, item.slug)}>
                      <img src={tvThumbnailUrl(item.streamUid, item.posterTime, 480)} alt="" loading="lazy" />
                      <span>
                        <b>{item.number}. {item.title}</b>
                        <small>{item.tickers.join(" · ")} · {item.runtime}</small>
                        <span className={styles.epDesc}>{item.shortDescription}</span>
                      </span>
                    </a>
                  </li>
                ))}
              </ol>
            </div>
          </>
        )}
        <TvSubscribeBand source={dive ? "episode" : "series"} />
      </main>
      <TvFooter />
    </div>
  );
}
