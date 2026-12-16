"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import styles from "@/app/tv/tv.module.css";
import { TV_EPISODES, TV_SEASON, TV_SERIES, TV_SERIES_PICTURE, type TvEpisode } from "@/content/tv/financialTomfoolery";
import { attachStream, preloadStreamPlayer, type StreamHandle } from "@/components/tv/attachStream";
import { ChevronIcon, InfoIcon, PauseIcon, PlayIcon, ThumbIcon } from "@/components/tv/TvIcons";
import {
  readTvStatsResponse,
  tvNextReaction,
  tvViewCounts,
  tvViewsLabel,
  TV_VIEW_AFTER_SECONDS,
  type TvReaction,
  type TvStats,
} from "@/lib/tv/engagement";
import { TV_EPISODE_SLUGS, tvChapterIndexAt, tvClock, tvEpisodeBySlug, tvNewestEpisode } from "@/lib/tv/episodes";
import { isTvHost, tvHref } from "@/lib/tv/host";
import {
  readTvPositions,
  readTvViewedAt,
  saveTvPosition,
  saveTvViewedAt,
  tvContinueList,
  tvResumeAt,
} from "@/lib/tv/progress";
import { tvChapterStillTime, tvHlsUrl, tvThumbnailUrl } from "@/lib/tv/stream";

const PREVIEW_SECONDS = 9;
const newest = tvNewestEpisode();
const seriesPictureEpisode = tvEpisodeBySlug(TV_SERIES_PICTURE.slug) ?? newest;

const still = (episode: TvEpisode, seconds: number, width: number) => tvThumbnailUrl(episode.streamUid, seconds, width);
const stillSet = (episode: TvEpisode, seconds: number, widths: number[]) =>
  widths.map((w) => `${still(episode, seconds, w)} ${w}w`).join(", ");

type StartAt = number | "resume";

function Row({ title, note, children, label }: { title: string; note?: string; label: string; children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  const scroll = (dir: number) => strip.current?.scrollBy({ left: dir * strip.current.clientWidth * 0.8, behavior: "smooth" });
  return (
    <section className={`${styles.row} ${styles.pad}`} aria-label={label}>
      <div className={styles.rh}>
        <h2 className={styles.h2}>{title}</h2>
        {note ? <small>{note}</small> : null}
        <div className={styles.arrows}>
          <button type="button" aria-label={`Scroll ${label} back`} onClick={() => scroll(-1)}>
            <ChevronIcon left />
          </button>
          <button type="button" aria-label={`Scroll ${label} on`} onClick={() => scroll(1)}>
            <ChevronIcon />
          </button>
        </div>
      </div>
      <div className={styles.strip} ref={strip}>
        {children}
      </div>
    </section>
  );
}

/**
 * A write to the TV's API. Views and likes need the viewer cookie that GET /api/tv/stats hands
 * out; when it is missing or unknown (401, e.g. the page loaded while the database was busy), get
 * one from the stats once and try again.
 */
async function postTv(path: string, body: unknown): Promise<Response> {
  const send = () =>
    fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const res = await send();
  if (res.status !== 401) return res;
  const fresh = await fetch("/api/tv/stats", { cache: "no-store", credentials: "same-origin" }).catch(() => null);
  return fresh?.ok ? send() : res;
}

export default function TvHome({ initialSlug = null }: { initialSlug?: string | null }) {
  const [onTvHost, setOnTvHost] = useState(false);
  const [stats, setStats] = useState<TvStats | null>(null);
  const [saved, setSaved] = useState<{ positions: Record<string, number>; last: string | null }>({ positions: {}, last: null });
  const [slug, setSlug] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [chapter, setChapter] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [previewOn, setPreviewOn] = useState(true);
  const [previewReady, setPreviewReady] = useState(false);
  const [reacting, setReacting] = useState(false);
  const [previewAvailable, setPreviewAvailable] = useState(true);
  /** This viewer's own likes (1) and dislikes (-1), from the stats and then from their taps. */
  const [mineMap, setMineMap] = useState<Record<string, 1 | -1>>({});

  const detailsRef = useRef<HTMLDialogElement>(null);
  const seriesRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const heroVideoRef = useRef<HTMLVideoElement>(null);
  const stream = useRef<{ slug: string; handle: StreamHandle } | null>(null);
  /** The player being set up for a Play that is still waiting on it (a second Play waits on the same one). */
  const pending = useRef<{ slug: string; done: Promise<void> } | null>(null);
  /** Bumped whenever the player is torn down, so a setup that finishes afterwards is thrown away. */
  const attachToken = useRef(0);
  const slugRef = useRef<string | null>(null);
  const previewWanted = useRef(true);
  const watch = useRef({ played: 0, lastTime: 0, lastSave: 0, viewSent: false });

  const episode = slug ? tvEpisodeBySlug(slug) : null;
  const continueItems = useMemo(() => tvContinueList(TV_EPISODES, saved.positions, saved.last), [saved]);

  // ---- Hero preview: the newest episode's first seconds, muted, on a loop. ----
  const playPreview = useCallback(() => {
    const video = heroVideoRef.current;
    if (video && previewWanted.current && !detailsRef.current?.open) video.play().catch(() => {});
  }, []);
  const pausePreview = useCallback(() => heroVideoRef.current?.pause(), []);

  useEffect(() => {
    setOnTvHost(isTvHost(window.location.hostname));
    setSaved(readTvPositions(TV_EPISODES));
    fetch("/api/tv/stats", { cache: "no-store", credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        const read = json ? readTvStatsResponse(json, TV_EPISODE_SLUGS) : null;
        setStats(read);
        if (read) setMineMap((m) => ({ ...read.mine, ...m }));
      })
      .catch(() => setStats(null));
  }, []);

  useEffect(() => {
    const video = heroVideoRef.current;
    if (!video) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    if (reduced || saveData) {
      previewWanted.current = false;
      setPreviewOn(false);
      setPreviewAvailable(false);
      return;
    }
    let handle: StreamHandle | null = null;
    let cancelled = false;
    const loop = () => {
      if (video.currentTime >= PREVIEW_SECONDS) video.currentTime = 0;
    };
    const ready = () => setPreviewReady(true);
    video.addEventListener("timeupdate", loop);
    video.addEventListener("playing", ready);
    attachStream(video, tvHlsUrl(newest.streamUid), { preview: true }).then((h) => {
      if (cancelled) return h.destroy();
      handle = h;
      playPreview();
    });
    // Off screen, the preview stops downloading and playing.
    const seen = new IntersectionObserver(([entry]) => (entry?.isIntersecting ? playPreview() : pausePreview()));
    seen.observe(video);
    return () => {
      cancelled = true;
      seen.disconnect();
      video.removeEventListener("timeupdate", loop);
      video.removeEventListener("playing", ready);
      handle?.destroy();
    };
  }, [playPreview, pausePreview]);

  const togglePreview = () => {
    previewWanted.current = !previewOn;
    setPreviewOn(!previewOn);
    if (previewOn) pausePreview();
    else playPreview();
  };

  // ---- Episode details (and player) ----
  const setUrl = useCallback(
    (target: string | null) => {
      try {
        window.history.replaceState(window.history.state, "", tvHref(onTvHost || isTvHost(window.location.hostname), target));
      } catch {
        // An address that cannot change is no reason to stop.
      }
    },
    [onTvHost],
  );

  const stopStream = useCallback(() => {
    attachToken.current++;
    pending.current = null;
    stream.current?.handle.destroy();
    stream.current = null;
    setStarted(false);
    setPlaying(false);
  }, []);

  /** Opens an episode's details box. Never starts playback. */
  const openDetails = useCallback(
    (next: string) => {
      if (seriesRef.current?.open) seriesRef.current.close();
      if (slugRef.current !== next) {
        if (slugRef.current) {
          const video = videoRef.current;
          if (video && stream.current) saveTvPosition(slugRef.current, video.currentTime);
        }
        stopStream();
        setProblem(null);
        setChapter(0);
        watch.current = { played: 0, lastTime: 0, lastSave: 0, viewSent: false };
      }
      slugRef.current = next;
      setSlug(next);
      pausePreview();
      // Fetch the player now, so a Play right after starts within the tap.
      preloadStreamPlayer(videoRef.current);
      const dialog = detailsRef.current;
      if (dialog && !dialog.open) dialog.showModal();
      setUrl(next);
    },
    [pausePreview, setUrl, stopStream],
  );

  /** An explicit Play (or a chapter): opens the details box if needed and plays. */
  const play = useCallback(
    async (next: string, at: StartAt) => {
      const target = tvEpisodeBySlug(next);
      const video = videoRef.current;
      if (!target || !video) return;
      openDetails(next);
      const positions = readTvPositions(TV_EPISODES).positions;
      const time = at === "resume" ? tvResumeAt(target.durationSeconds, positions[next]) : at;
      setStarted(true);
      setProblem(null);
      const seekTo = (to: number) => {
        watch.current.lastTime = to;
        if (to <= 0 && video.currentTime === 0) return;
        if (video.readyState >= 1) video.currentTime = to;
        else video.addEventListener("loadedmetadata", () => (video.currentTime = to), { once: true });
      };
      if (stream.current?.slug !== next) {
        // One player per episode: a second Play while the first is still loading waits on it.
        const owner = pending.current?.slug !== next;
        if (owner) {
          stream.current?.handle.destroy();
          stream.current = null;
          const token = ++attachToken.current;
          const fail = () => {
            if (token === attachToken.current) setProblem("This episode can’t play right now. Please try again in a minute.");
          };
          const done = attachStream(video, tvHlsUrl(target.streamUid), { onFatal: fail }).then((handle) => {
            if (token !== attachToken.current || slugRef.current !== next) return handle.destroy();
            stream.current = { slug: next, handle };
          });
          pending.current = { slug: next, done };
        }
        const waiting = pending.current!;
        await waiting.done;
        if (pending.current === waiting) pending.current = null;
        if (stream.current?.slug !== next || slugRef.current !== next) return;
        if (owner || at !== "resume") seekTo(time);
      } else if (at !== "resume" || video.ended) {
        video.currentTime = time;
        watch.current.lastTime = time;
      }
      setChapter(tvChapterIndexAt(target, time));
      video.play().catch(() => {
        // Blocked (no tap) or not loaded yet: the video's own controls still play it.
      });
    },
    [openDetails],
  );

  // Deep link (/tv/e/<slug>, or /e/<slug> on the TV's own domain): the details box, never autoplay.
  useEffect(() => {
    if (initialSlug && tvEpisodeBySlug(initialSlug)) openDetails(initialSlug);
    // Only on the first render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onDetailsClose = () => {
    const video = videoRef.current;
    const current = slugRef.current;
    if (video && current && stream.current) {
      video.pause();
      saveTvPosition(current, video.ended ? 0 : video.currentTime);
    }
    stopStream();
    slugRef.current = null;
    setSlug(null);
    setSaved(readTvPositions(TV_EPISODES));
    setUrl(null);
    playPreview();
  };

  const sendView = useCallback((viewed: string) => {
    if (!tvViewCounts(readTvViewedAt(viewed))) return;
    postTv("/api/tv/view", { slug: viewed })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { views?: unknown } | null) => {
        if (!json) return;
        saveTvViewedAt(viewed, Date.now());
        const views = json.views;
        if (typeof views === "number" && Number.isSafeInteger(views) && views >= 0)
          setStats((s) => (s ? { ...s, episodes: { ...s.episodes, [viewed]: { ...s.episodes[viewed], views } } } : s));
      })
      .catch(() => {});
  }, []);

  const onTimeUpdate = () => {
    const video = videoRef.current;
    const current = slugRef.current;
    const target = current ? tvEpisodeBySlug(current) : null;
    if (!video || !current || !target || !stream.current) return;
    const t = video.currentTime;
    const w = watch.current;
    const step = t - w.lastTime;
    // Only real playing time counts toward a view (not a jump along the timeline).
    if (!video.paused && step > 0 && step < 1.5) w.played += step;
    w.lastTime = t;
    if (!w.viewSent && w.played >= TV_VIEW_AFTER_SECONDS) {
      w.viewSent = true;
      sendView(current);
    }
    if (Math.abs(t - w.lastSave) > 3) {
      w.lastSave = t;
      saveTvPosition(current, t);
    }
    const index = tvChapterIndexAt(target, t);
    setChapter((c) => (c === index ? c : index));
  };

  // ---- Like / dislike ----
  const mine: TvReaction = (slug && mineMap[slug]) || 0;
  const react = async (tapped: 1 | -1) => {
    const target = slugRef.current;
    if (!target || reacting) return;
    const before = mineMap;
    const next = tvNextReaction(before[target] ?? 0, tapped);
    const own = { ...before };
    if (next === 0) delete own[target];
    else own[target] = next;
    setReacting(true);
    setMineMap(own);
    try {
      const res = await postTv("/api/tv/reaction", { slug: target, reaction: next });
      const json = res.ok ? ((await res.json()) as { likes?: unknown }) : null;
      if (!json) throw new Error("reaction_failed");
      const likes = json.likes;
      setStats((s) =>
        s && typeof likes === "number" && Number.isSafeInteger(likes) && likes >= 0
          ? { ...s, episodes: { ...s.episodes, [target]: { ...s.episodes[target], likes } } }
          : s,
      );
    } catch {
      setMineMap(before);
    } finally {
      setReacting(false);
    }
  };

  // ---- Pieces ----
  const viewsOf = (s: string) => (stats ? tvViewsLabel(stats.episodes[s]?.views ?? 0) : null);
  const episodeHref = (s: string) => tvHref(onTvHost, s);

  const episodeCard = (e: TvEpisode, extra: ReactNode, line: ReactNode, sub: ReactNode, key = e.slug) => (
    <a
      key={key}
      className={`${styles.card} ${styles.big}`}
      href={episodeHref(e.slug)}
      data-episode={e.slug}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        openDetails(e.slug);
      }}
    >
      <div className={styles.thumb}>
        <img
          src={still(e, e.posterTime, 640)}
          srcSet={stillSet(e, e.posterTime, [480, 640, 960])}
          sizes="(max-width: 760px) 80vw, 32vw"
          width={640}
          height={360}
          alt=""
          loading="lazy"
          decoding="async"
        />
        {extra}
      </div>
      <h3>{line}</h3>
      {sub}
    </a>
  );

  return (
    <div className={`${styles.tvPage} tv-page`}>
      <header className={`${styles.header} ${styles.pad}`}>
        <a className={styles.logo} href={tvHref(onTvHost)}>
          Rob Booker <span>TV</span>
        </a>
        <nav className={styles.nav} aria-label="Main">
          <a href={tvHref(onTvHost)} aria-current="page">
            Home
          </a>
          <button type="button" onClick={() => seriesRef.current?.showModal()}>
            Series
          </button>
        </nav>
      </header>

      <main>
        <section className={`${styles.hero} ${styles.pad}`} aria-label="Featured episode">
          <img
            src={still(newest, newest.heroTime, 1280)}
            srcSet={stillSet(newest, newest.heroTime, [640, 1280, 1920])}
            sizes="100vw"
            alt=""
            fetchPriority="high"
          />
          <video
            ref={heroVideoRef}
            poster={still(newest, newest.heroTime, 1280)}
            muted
            playsInline
            preload="none"
            aria-hidden="true"
            tabIndex={-1}
            crossOrigin="anonymous"
            data-ready={previewReady ? "1" : "0"}
            data-tv-preview
          />
          <div className={styles.heroText}>
            <p className={styles.kicker}>
              {TV_SERIES.title} · Season {TV_SEASON.number}, Episode {newest.number}
            </p>
            <h1 className={styles.h1}>{newest.title}</h1>
            <div className={styles.meta}>
              <span>New episode</span>
              <span>{newest.runtime}</span>
              <b>HD</b>
              <b>CC</b>
              <span>{newest.setting}</span>
            </div>
            <p className={styles.heroDesc}>{newest.shortDescription}</p>
            <div className={styles.btns}>
              <button type="button" className={styles.b1} onClick={() => play(newest.slug, "resume")} data-tv-hero-play>
                <PlayIcon /> Play
              </button>
              <button type="button" className={styles.b2} onClick={() => openDetails(newest.slug)} data-tv-hero-info>
                <InfoIcon /> Episode info
              </button>
              <button type="button" className={styles.b2} onClick={() => seriesRef.current?.showModal()} data-tv-hero-series>
                Series info
              </button>
            </div>
          </div>
          {previewAvailable ? (
            <button
              type="button"
              className={styles.previewToggle}
              onClick={togglePreview}
              aria-label={previewOn ? "Pause preview" : "Play preview"}
            >
              {previewOn ? <PauseIcon /> : <PlayIcon />}
            </button>
          ) : null}
        </section>

        {continueItems.length ? (
          <Row title="Continue watching" label="Continue watching">
            {continueItems.map(({ episode: e, at }) =>
              episodeCard(
                e,
                <>
                  <span className={styles.badge}>{tvClock(e.durationSeconds - at)} left</span>
                  <span className={styles.bar}>
                    <i style={{ width: `${Math.min(100, (at / e.durationSeconds) * 100)}%` }} />
                  </span>
                </>,
                e.title,
                <p>
                  Episode {e.number} · stopped at {tvClock(at)}
                </p>,
                `continue-${e.slug}`,
              ),
            )}
          </Row>
        ) : null}

        <Row title={TV_SERIES.title} note={`Season ${TV_SEASON.number}: ${TV_SEASON.title}`} label="Episodes">
          {TV_EPISODES.map((e) =>
            episodeCard(
              e,
              <span className={styles.badge}>{e.slug === newest.slug ? "New" : e.runtime}</span>,
              `${e.number}. ${e.title}`,
              <>
                <p>
                  {e.subject} · {e.setting} · {e.runtime}
                </p>
                {viewsOf(e.slug) ? <p data-tv-views={e.slug}>{viewsOf(e.slug)}</p> : null}
              </>,
            ),
          )}
        </Row>

        {TV_EPISODES.map((e) => (
          <Row key={e.slug} title={`Inside Episode ${e.number}`} note="Jump to any chapter" label={`Episode ${e.number} chapters`}>
            {e.chapters.map((c) => (
              <button
                key={c.start}
                type="button"
                className={styles.card}
                onClick={() => play(e.slug, c.start)}
                data-tv-chapter={`${e.slug}@${c.start}`}
              >
                <div className={styles.thumb}>
                  <img
                    src={still(e, tvChapterStillTime(c.start, e.durationSeconds), 480)}
                    width={480}
                    height={270}
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                  <span className={styles.badge}>{tvClock(c.start)}</span>
                </div>
                <h3>{c.title}</h3>
                <p>Episode {e.number}</p>
              </button>
            ))}
          </Row>
        ))}

        <section className={`${styles.series} ${styles.pad}`} id="series" aria-label="About the series">
          <img
            src={still(seriesPictureEpisode, TV_SERIES_PICTURE.time, 960)}
            srcSet={stillSet(seriesPictureEpisode, TV_SERIES_PICTURE.time, [640, 960, 1280])}
            sizes="(max-width: 760px) 92vw, 50vw"
            width={960}
            height={540}
            alt="An old leather doctor’s bag on a desk, from Episode 2"
            loading="lazy"
          />
          <div>
            <h2 className={styles.seriesTitle}>{TV_SERIES.tagline}</h2>
            <p>{TV_SERIES.description}</p>
            <p className={styles.soft}>
              Season {TV_SEASON.number}, {TV_SEASON.title}. {TV_SEASON.description}
            </p>
          </div>
        </section>
      </main>

      <footer className={`${styles.footer} ${styles.pad}`}>
        <span className={styles.logo}>
          Rob Booker <span>TV</span>
        </span>
        <span>For education only, not investment advice.</span>
      </footer>

      <dialog
        ref={detailsRef}
        className={styles.dialog}
        aria-labelledby="tv-episode-title"
        onClose={onDetailsClose}
        data-tv-details
        data-playing={playing ? "1" : "0"}
      >
        <div className={styles.screen}>
          <video
            ref={videoRef}
            controls={started}
            playsInline
            preload="none"
            crossOrigin="anonymous"
            onTimeUpdate={onTimeUpdate}
            onPlay={() => setPlaying(true)}
            onPause={() => {
              setPlaying(false);
              if (slugRef.current && stream.current && videoRef.current) saveTvPosition(slugRef.current, videoRef.current.currentTime);
            }}
            onEnded={() => slugRef.current && saveTvPosition(slugRef.current, 0)}
            aria-label={episode ? `Episode ${episode.number}: ${episode.title}` : "Episode"}
            data-tv-video
          />
          {episode && !started ? (
            <button
              type="button"
              className={styles.poster}
              onClick={() => play(episode.slug, "resume")}
              aria-label={`Play Episode ${episode.number}`}
            >
              <img src={still(episode, episode.posterTime, 1280)} srcSet={stillSet(episode, episode.posterTime, [640, 1280])} sizes="96vw" alt="" />
              <span>
                <PlayIcon />
              </span>
            </button>
          ) : null}
          {problem ? (
            <p className={styles.problem} role="status">
              {problem}
            </p>
          ) : null}
          <button type="button" className={styles.close} aria-label="Close" onClick={() => detailsRef.current?.close()}>
            ×
          </button>
        </div>
        {episode ? (
          <div className={styles.info}>
            <div>
              <p className={styles.kicker}>
                Season {TV_SEASON.number}, Episode {episode.number} · {episode.runtime}
              </p>
              <h2 className={styles.infoTitle} id="tv-episode-title">
                {episode.title}
              </h2>
              <div className={styles.stats}>
                {viewsOf(episode.slug) ? <span data-tv-player-views>{viewsOf(episode.slug)}</span> : null}
                <div className={styles.thumbs} role="group" aria-label="Rate this episode">
                  <button
                    type="button"
                    className={styles.thumbBtn}
                    aria-pressed={mine === 1}
                    aria-label="Like"
                    disabled={reacting}
                    onClick={() => react(1)}
                    data-tv-like
                  >
                    <ThumbIcon />
                    {stats ? <span data-tv-likes>{(stats.episodes[episode.slug]?.likes ?? 0).toLocaleString("en-US")}</span> : null}
                  </button>
                  <button
                    type="button"
                    className={styles.thumbBtn}
                    aria-pressed={mine === -1}
                    aria-label="Dislike"
                    disabled={reacting}
                    onClick={() => react(-1)}
                    data-tv-dislike
                  >
                    <ThumbIcon down />
                  </button>
                </div>
              </div>
              <p>{episode.description}</p>
              {episode.contentNote ? <p className={styles.note}>Content note: {episode.contentNote}</p> : null}
              <div className={styles.btns}>
                <button
                  type="button"
                  className={styles.b1}
                  onClick={() => (playing ? videoRef.current?.pause() : play(episode.slug, "resume"))}
                  data-tv-play
                >
                  {playing ? <PauseIcon /> : <PlayIcon />} {playing ? "Pause" : "Play"}
                </button>
                <button type="button" className={styles.b2} onClick={() => seriesRef.current?.showModal()} data-tv-series>
                  Series info
                </button>
              </div>
            </div>
            <div>
              <h3 className={styles.chsHead}>Chapters</h3>
              <ol className={styles.chs}>
                {episode.chapters.map((c, i) => (
                  <li key={c.start}>
                    <button
                      type="button"
                      aria-current={started && chapter === i ? "true" : undefined}
                      onClick={() => play(episode.slug, c.start)}
                    >
                      <time>{tvClock(c.start)}</time>
                      <span>{c.title}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        ) : null}
      </dialog>

      <dialog ref={seriesRef} className={`${styles.dialog} ${styles.narrow}`} aria-labelledby="tv-series-title" data-tv-series-box>
        <button type="button" className={`${styles.close} ${styles.dialogClose}`} aria-label="Close" onClick={() => seriesRef.current?.close()}>
          ×
        </button>
        <div className={styles.seriesBody}>
          <p className={styles.kicker}>A series by {TV_SERIES.host}</p>
          <h2 className={styles.infoTitle} id="tv-series-title">
            {TV_SERIES.title}
          </h2>
          <p className={styles.soft}>{TV_SERIES.tagline}</p>
          <p>{TV_SERIES.description}</p>
          <h3 className={styles.chsHead}>
            Season {TV_SEASON.number}: {TV_SEASON.title}
          </h3>
          <p className={styles.soft}>{TV_SEASON.description}</p>
          <ol className={styles.epList}>
            {TV_EPISODES.map((e) => (
              <li key={e.slug}>
                <button type="button" onClick={() => openDetails(e.slug)} data-tv-series-episode={e.slug}>
                  <img src={still(e, e.posterTime, 320)} width={320} height={180} alt="" loading="lazy" />
                  <span>
                    <b>
                      {e.number}. {e.title}
                    </b>
                    <small>
                      {e.subject} · {e.setting} · {e.runtime}
                      {viewsOf(e.slug) ? ` · ${viewsOf(e.slug)}` : ""}
                    </small>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      </dialog>
    </div>
  );
}
