"use client";

import { useEffect, useRef, useState } from "react";
import styles from "@/app/tv/tv.module.css";
import { CLOSING_BELL_SHOW, DEEP_DIVES_SHOW, type TvVideo, type TvVideoShowPath } from "@/content/tv/videoShows";
import { isTvHost, tvVideoShowHref } from "@/lib/tv/host";
import { tvHlsUrl, tvThumbnailUrl } from "@/lib/tv/stream";
import { attachStream, preloadStreamPlayer, type StreamHandle } from "./attachStream";
import { TvFooter, TvHeader } from "./TvChrome";
import { PlayIcon } from "./TvIcons";
import { TvSubscribeBand } from "./TvSubscribe";

/** A still with a Play button; the player and its video load only when it is pressed. */
function VideoPlayer({ video: shown }: { video: TvVideo }) {
  const ref = useRef<HTMLVideoElement>(null);
  const stream = useRef<StreamHandle | null>(null);
  const gone = useRef(false);
  const [state, setState] = useState<"still" | "playing" | "failed">("still");
  const still = (width: number) => tvThumbnailUrl(shown.streamUid, shown.posterTime, width);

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
    const handle = await attachStream(video, tvHlsUrl(shown.streamUid), { onFatal, reportUnopened: true });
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
          aria-label={shown.title}
          poster={state === "failed" ? still(1280) : undefined}
          // hls.js plays from a blob address and recovers by itself, or reports through onFatal.
          onError={(e) => {
            if (state === "playing" && !e.currentTarget.src.startsWith("blob:")) setState("failed");
          }}
        />
        {state === "still" && (
          <button type="button" className={styles.poster} onClick={play} aria-label={`Play ${shown.title}`}>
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

/** A show that is a plain list of videos: its list, or with a slug the page of that video. */
export default function TvVideoShow({ path, slug }: { path: TvVideoShowPath; slug?: string }) {
  const [onTvHost, setOnTvHost] = useState(false);
  useEffect(() => setOnTvHost(isTvHost(window.location.hostname)), []);
  const show = path === "closing-bell" ? CLOSING_BELL_SHOW : DEEP_DIVES_SHOW;
  const video = slug === undefined ? undefined : show.videos.find((v) => v.slug === slug);
  const newest = show.videos[0];

  return (
    <div className={`${styles.tvPage} tv-page`}>
      <TvHeader onTvHost={onTvHost} current={show.path} />
      <main>
        {video ? (
          <article className={`${styles.dive} ${styles.pad}`}>
            <a href={tvVideoShowHref(onTvHost, show.path)}>← {show.all}</a>
            <VideoPlayer key={video.slug} video={video} />
            <h1 className={styles.h1}>{video.title}</h1>
            <p className={styles.meta}>{video.date} · {video.runtime} · {video.tickers.join(" · ")}</p>
            <p className={styles.lede}>{video.description}</p>
            {video.report && (
              <div>
                <a className={styles.b1} href={video.report.href}>{video.report.label}</a>
                <p className={styles.soft}>{video.report.note}</p>
              </div>
            )}
            <p className={styles.soft}>{video.disclosure}</p>
          </article>
        ) : (
          <>
            <section className={`${styles.hero} ${styles.pageHero} ${styles.pad}`}>
              <img src={tvThumbnailUrl(newest.streamUid, newest.posterTime, 1280)} alt="" fetchPriority="high" />
              <div className={styles.heroText}>
                <h1 className={styles.h1}>{show.name}</h1>
                <p className={styles.heroDesc}>{show.tagline}</p>
              </div>
            </section>
            <div className={`${styles.seriesPage} ${styles.pad}`}>
              <ol className={styles.epList}>
                {show.videos.map((item) => (
                  <li key={item.slug}>
                    <a href={tvVideoShowHref(onTvHost, show.path, item.slug)}>
                      <img src={tvThumbnailUrl(item.streamUid, item.posterTime, 480)} alt="" loading="lazy" />
                      <span>
                        <b>{item.number ? `${item.number}. ` : ""}{item.title}</b>
                        <small>{show.path === "closing-bell" ? `${item.date} · ` : ""}{item.tickers.join(" · ")} · {item.runtime}</small>
                        <span className={styles.epDesc}>{item.shortDescription}</span>
                      </span>
                    </a>
                  </li>
                ))}
              </ol>
            </div>
          </>
        )}
        <TvSubscribeBand source={video ? "episode" : "series"} line="Get an email when a new episode of our series comes out." />
      </main>
      <TvFooter />
    </div>
  );
}
