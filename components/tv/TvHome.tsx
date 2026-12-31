"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import styles from "@/app/tv/tv.module.css";
import { CLOSING_BELL_SHOW, DEEP_DIVES_SHOW } from "@/content/tv/videoShows";
import { TV_EPISODES, TV_SEASON, TV_SERIES, TV_SERIES_PICTURE, type TvEpisode } from "@/content/tv/financialTomfoolery";
import { attachStream, preloadStreamPlayer, type StreamHandle } from "@/components/tv/attachStream";
import { TvFooter, TvHeader } from "@/components/tv/TvChrome";
import { TvSubscribeBand, TvSubscribeNotice } from "@/components/tv/TvSubscribe";
import { TvTrainingBand } from "@/components/tv/TvTraining";
import { ChevronIcon, InfoIcon, PauseIcon, PlayIcon, SpeakerIcon, ThumbIcon } from "@/components/tv/TvIcons";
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
import { tvHeroAction, tvHeroActionLabel, tvSeriesTrailerStill, TV_SERIES_TRAILER } from "@/lib/tv/hero";
import { isTvHost, tvHref, tvSeriesHref, tvVideoShowHref } from "@/lib/tv/host";
import {
  clearTvFinished,
  readTvFinished,
  readTvPositions,
  readTvViewedAt,
  saveTvFinished,
  saveTvPosition,
  saveTvViewedAt,
  tvContinueList,
  tvPlaceToSave,
  tvResumeAt,
  TV_RESUME_END_MARGIN,
  TV_RESUME_MIN_SECONDS,
} from "@/lib/tv/progress";
import { tvChapterStillTime, tvHlsUrl, tvThumbnailUrl } from "@/lib/tv/stream";
import { tvNextEpisode, tvUpNextAnnouncement, tvUpNextCountdown, tvUpNextSpokenSeconds, type TvUpNextCountdown } from "@/lib/tv/upNext";

const newest = tvNewestEpisode();
const seriesPictureEpisode = tvEpisodeBySlug(TV_SERIES_PICTURE.slug) ?? newest;

/**
 * Remember where the viewer is in an episode (see tvPlaceToSave): the spot, or back to 0 and the
 * finished mark at the end when they really watched it. `watched` is this sitting's real playing
 * plus the spot it resumed from.
 */
function keepPlace(slug: string, video: HTMLVideoElement, watched: number): void {
  const target = tvEpisodeBySlug(slug);
  if (!target) return;
  const { save, finished } = tvPlaceToSave(target.durationSeconds, video.currentTime, video.ended, watched);
  if (save !== null) saveTvPosition(slug, save);
  if (finished) saveTvFinished(slug);
}

const still = (episode: TvEpisode, seconds: number, width: number) => tvThumbnailUrl(episode.streamUid, seconds, width);
const stillSet = (episode: TvEpisode, seconds: number, widths: number[]) =>
  widths.map((w) => `${still(episode, seconds, w)} ${w}w`).join(", ");

type StartAt = number | "resume";
const watchedSoFar = (w: { played: number; resumedFrom: number }) => w.played + w.resumedFrom;
type Progress = { positions: Record<string, number>; last: string | null; finished: string[] };

const NO_PROGRESS: Progress = { positions: {}, last: null, finished: [] };
const readProgress = (): Progress => ({ ...readTvPositions(TV_EPISODES), finished: readTvFinished(TV_EPISODES) });

/** The video's real length once the player knows it, else the episode's listed length. */
const lengthOf = (video: HTMLVideoElement, target: TvEpisode) =>
  Number.isFinite(video.duration) && video.duration > 0 ? video.duration : target.durationSeconds;

/** A daily show would fill the page: its row holds the newest, and its own page has them all. */
const VIDEOS_IN_A_ROW = 12;

function Row({ title, note, children, label, href }: { title: string; note?: string; label: string; href?: string; children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  const scroll = (dir: number) => strip.current?.scrollBy({ left: dir * strip.current.clientWidth * 0.8, behavior: "smooth" });
  return (
    <section className={`${styles.row} ${styles.pad}`} aria-label={label}>
      <div className={styles.rh}>
        <h2 className={styles.h2}>{href ? <a href={href}>{title} <span aria-hidden="true">›</span></a> : title}</h2>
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
  // Read from this browser after the first render, so the server's page (a new viewer's) matches.
  const [saved, setSaved] = useState<Progress>(NO_PROGRESS);
  const [slug, setSlug] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [chapter, setChapter] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [previewOn, setPreviewOn] = useState(true);
  const [previewReady, setPreviewReady] = useState(false);
  const [soundOn, setSoundOn] = useState(false);
  /** The trailer's caption showing now (only while the sound is on). */
  const [caption, setCaption] = useState("");
  const [reacting, setReacting] = useState(false);
  const [previewAvailable, setPreviewAvailable] = useState(true);
  /** This viewer's own likes (1) and dislikes (-1), from the stats and then from their taps. */
  const [mineMap, setMineMap] = useState<Record<string, 1 | -1>>({});
  /** "Up next": the countdown while the end credits roll (null before them). */
  const [upNext, setUpNext] = useState<TvUpNextCountdown | null>(null);
  /** The viewer pressed Cancel on the "Up next" card (until they go back before the credits, or change episode). */
  const [upNextOff, setUpNextOff] = useState(false);
  /** The seconds the screen reader was last told (see tvUpNextSpokenSeconds). */
  const [upNextSpoken, setUpNextSpoken] = useState<number | null>(null);
  /** The episode the countdown started but the browser would not play by itself: the card stays with its Play button. */
  const [upNextBlocked, setUpNextBlocked] = useState<string | null>(null);

  const detailsRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const heroVideoRef = useRef<HTMLVideoElement>(null);
  const stream = useRef<{ slug: string; handle: StreamHandle } | null>(null);
  /** The player being set up for a Play that is still waiting on it (a second Play waits on the same one). */
  const pending = useRef<{ slug: string; done: Promise<void> } | null>(null);
  /** Bumped whenever the player is torn down, so a setup that finishes afterwards is thrown away. */
  const attachToken = useRef(0);
  const slugRef = useRef<string | null>(null);
  const previewWanted = useRef(true);
  /** The hero is on screen (kept by an IntersectionObserver): the trailer only ever plays while it is. */
  const heroInView = useRef(false);
  /**
   * This sitting with the open episode: `played` is real playing time (views count from it), and
   * `resumedFrom` the saved spot it picked up at (credited toward finishing it, not toward a view).
   */
  const watch = useRef({ played: 0, resumedFrom: 0, lastTime: 0, lastSave: 0, viewSent: false, finished: false });

  const episode = slug ? tvEpisodeBySlug(slug) : null;
  const continueItems = useMemo(() => tvContinueList(TV_EPISODES, saved.positions, saved.last), [saved]);
  const heroAction = useMemo(() => tvHeroAction(TV_EPISODES, saved), [saved]);

  // ---- Hero preview: the series trailer behind the title, on a loop, muted unless the viewer turns the sound on. ----
  const playPreview = useCallback(() => {
    const video = heroVideoRef.current;
    if (!video || !previewWanted.current || !heroInView.current || detailsRef.current?.open || document.hidden) return;
    video.play().catch((error: unknown) => {
      // The browser would not play with sound (no tap yet): back to silent, still playing.
      if (video.muted || (error as { name?: string } | null)?.name !== "NotAllowedError") return;
      video.muted = true;
      setSoundOn(false);
      if (previewWanted.current) video.play().catch(() => {});
    });
  }, []);
  const pausePreview = useCallback(() => heroVideoRef.current?.pause(), []);

  useEffect(() => {
    setOnTvHost(isTvHost(window.location.hostname));
    setSaved(readProgress());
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
    // Reduced motion or a data saver: the still only, nothing plays or downloads.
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
    const ready = () => setPreviewReady(true);
    // The video loops itself; this is a backstop for a player that stops at the end anyway.
    const again = () => {
      video.currentTime = 0;
      playPreview();
    };
    // Start over at TV_SERIES_TRAILER.loopAt, before the trailer's own title card shows behind ours.
    const early = () => {
      if (video.currentTime >= TV_SERIES_TRAILER.loopAt) video.currentTime = 0;
    };
    video.addEventListener("playing", ready);
    video.addEventListener("ended", again);
    video.addEventListener("timeupdate", early);
    attachStream(video, tvHlsUrl(TV_SERIES_TRAILER.streamUid), { preview: true }).then((h) => {
      if (cancelled) return h.destroy();
      handle = h;
      playPreview();
    });
    // Off screen or in a hidden tab, the preview stops playing.
    const seen = new IntersectionObserver(([entry]) => {
      heroInView.current = !!entry?.isIntersecting;
      if (heroInView.current) playPreview();
      else pausePreview();
    });
    seen.observe(video);
    const onVisibility = () => (document.hidden ? pausePreview() : playPreview());
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      seen.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      video.removeEventListener("playing", ready);
      video.removeEventListener("ended", again);
      video.removeEventListener("timeupdate", early);
      handle?.destroy();
    };
  }, [playPreview, pausePreview]);

  // The trailer's English captions, shown while the sound is on (drawn by the page, clear of the title).
  useEffect(() => {
    const video = heroVideoRef.current;
    if (!video || !previewAvailable || !soundOn) return;
    const tracks = video.textTracks;
    let track: TextTrack | null = null;
    const show = () => {
      const cue = track?.activeCues?.[0] as (TextTrackCue & { text?: string }) | undefined;
      setCaption((cue?.text ?? "").replace(/<[^>]+>/g, "").trim());
    };
    const pick = () => {
      const all = Array.from(tracks).filter((t) => t.kind === "subtitles" || t.kind === "captions");
      const next = all.find((t) => t.language.startsWith("en")) ?? all[0] ?? null;
      if (!next || next === track) return;
      track?.removeEventListener("cuechange", show);
      track = next;
      // "hidden": the cues load and change, the browser draws nothing itself.
      track.mode = "hidden";
      track.addEventListener("cuechange", show);
      show();
    };
    pick();
    tracks.addEventListener("addtrack", pick);
    return () => {
      tracks.removeEventListener("addtrack", pick);
      track?.removeEventListener("cuechange", show);
      if (track) track.mode = "disabled";
      setCaption("");
    };
  }, [previewAvailable, soundOn]);

  const togglePreview = () => {
    previewWanted.current = !previewOn;
    setPreviewOn(!previewOn);
    if (previewOn) pausePreview();
    else playPreview();
  };

  /** Sound is off until the viewer turns it on (never autoplays with sound). Sound on also plays a paused preview. */
  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    const video = heroVideoRef.current;
    if (video) video.muted = !next;
    if (next && !previewWanted.current) {
      previewWanted.current = true;
      setPreviewOn(true);
    }
    if (next) playPreview();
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
      if (slugRef.current !== next) {
        if (slugRef.current) {
          const video = videoRef.current;
          if (video && stream.current) keepPlace(slugRef.current, video, watchedSoFar(watch.current));
        }
        stopStream();
        setProblem(null);
        setChapter(0);
        setUpNext(null);
        setUpNextOff(false);
        setUpNextSpoken(null);
        watch.current = { played: 0, resumedFrom: 0, lastTime: 0, lastSave: 0, viewSent: false, finished: false };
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

  /**
   * An explicit Play (or a chapter, or the next episode from "Up next"): opens the details box if
   * needed and plays. Resolves true when the browser refused to start it by itself (no tap).
   */
  const play = useCallback(
    async (next: string, at: StartAt): Promise<boolean> => {
      const target = tvEpisodeBySlug(next);
      const video = videoRef.current;
      if (!target || !video) return false;
      setUpNextBlocked(null);
      openDetails(next);
      const positions = readTvPositions(TV_EPISODES).positions;
      const time = at === "resume" ? tvResumeAt(target.durationSeconds, positions[next]) : at;
      // Resuming a saved spot: what they watched before counts toward finishing it this time.
      if (at === "resume" && time >= TV_RESUME_MIN_SECONDS) watch.current.resumedFrom = Math.max(watch.current.resumedFrom, time);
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
        if (stream.current?.slug !== next || slugRef.current !== next) return false;
        if (owner || at !== "resume") seekTo(time);
      } else if (at !== "resume" || video.ended) {
        video.currentTime = time;
        watch.current.lastTime = time;
      }
      setChapter(tvChapterIndexAt(target, time));
      // Blocked (no tap) or not loaded yet: the video's own controls still play it.
      return video.play().then(
        () => false,
        (error: unknown) => (error as { name?: string } | null)?.name === "NotAllowedError",
      );
    },
    [openDetails],
  );

  /** "Up next": the next episode from the start (the countdown ran out, or Play now). */
  const playNext = useCallback(
    async (next: string) => {
      const refused = await play(next, 0);
      if (refused && slugRef.current === next) setUpNextBlocked(next);
    },
    [play],
  );

  /** Cancel on the "Up next" card: no next episode this time; the keyboard goes back to the video. */
  const cancelUpNext = () => {
    setUpNextOff(true);
    setUpNextBlocked(null);
    videoRef.current?.focus();
  };

  /** The hero's main button: Episode 1 for a new viewer, otherwise whatever they need to catch up on. */
  const onHeroPlay = () => {
    // "Watch again": the series counts from Episode 1 again, so the next visit offers Episode 2 after it.
    if (heroAction.kind === "again") clearTvFinished(TV_EPISODES);
    play(heroAction.episode.slug, heroAction.kind === "resume" ? "resume" : 0);
  };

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
      keepPlace(current, video, watchedSoFar(watch.current));
    }
    stopStream();
    slugRef.current = null;
    setSlug(null);
    setUpNextBlocked(null);
    setSaved(readProgress());
    setUrl(null);
    playPreview();
  };

  /** Leaving for another page (the Series page): keep the spot in the episode playing now. */
  const savePlace = () => {
    const video = videoRef.current;
    if (video && slugRef.current && stream.current) keepPlace(slugRef.current, video, watchedSoFar(watch.current));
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
    // Played into the end credits counts as watched (for the home page's next episode); a jump there does not.
    if (Math.abs(t - w.lastSave) > 3 || (!w.finished && t >= target.durationSeconds - TV_RESUME_END_MARGIN)) {
      const { save, finished } = tvPlaceToSave(target.durationSeconds, t, false, watchedSoFar(w));
      if (save !== null) {
        w.lastSave = t;
        saveTvPosition(current, save);
      }
      if (finished && !w.finished) {
        w.finished = true;
        saveTvFinished(current);
      }
    }
    const index = tvChapterIndexAt(target, t);
    setChapter((c) => (c === index ? c : index));
    // "Up next" while the end credits roll (not after the last episode).
    const countdown = tvNextEpisode(TV_EPISODES, current) ? tvUpNextCountdown(target, lengthOf(video, target), t) : null;
    setUpNext((u) => (u && countdown && Math.abs(u.left - countdown.left) < 0.1 && u.total === countdown.total ? u : countdown));
    if (countdown) setUpNextSpoken((s) => tvUpNextSpokenSeconds(s, countdown.shown));
    else {
      // Back before the credits: a Cancel was for that viewing only.
      setUpNextSpoken(null);
      setUpNextOff(false);
    }
  };

  const onEnded = () => {
    const current = slugRef.current;
    const video = videoRef.current;
    if (!current || !video) return;
    keepPlace(current, video, watchedSoFar(watch.current));
    // The credits are over: on to the next episode unless the viewer cancelled.
    const next = tvNextEpisode(TV_EPISODES, current);
    if (next && !upNextOff) playNext(next.slug);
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

  // ---- "Up next" card (over the player while the end credits roll) ----
  const blockedEpisode = episode && upNextBlocked === episode.slug ? episode : null;
  const nextEpisode = episode && upNext && !upNextOff ? tvNextEpisode(TV_EPISODES, episode.slug) : null;
  const upNextTarget = blockedEpisode ?? nextEpisode;
  const upNextWords = blockedEpisode
    ? `Episode ${blockedEpisode.number} is ready. Press Play now to start it.`
    : nextEpisode && upNext
      ? tvUpNextAnnouncement(nextEpisode, upNextSpoken ?? upNext.shown)
      : "";
  const upNextCard = upNextTarget ? (
    <div className={styles.upNext} role="group" aria-labelledby="tv-up-next-kicker tv-up-next-title" data-tv-up-next={upNextTarget.slug}>
      <img
        className={styles.upNextThumb}
        src={still(upNextTarget, upNextTarget.posterTime, 320)}
        srcSet={stillSet(upNextTarget, upNextTarget.posterTime, [320, 480])}
        sizes="160px"
        width={320}
        height={180}
        alt=""
      />
      <div className={styles.upNextText}>
        <p className={styles.upNextKicker} id="tv-up-next-kicker">
          {blockedEpisode ? "Ready" : "Up next"} · Episode {upNextTarget.number}
        </p>
        <p className={styles.upNextTitle} id="tv-up-next-title">
          {upNextTarget.title}
        </p>
        <div className={styles.upNextBtns}>
          <button type="button" className={styles.upNextPlay} onClick={() => playNext(upNextTarget.slug)} data-tv-up-next-play>
            {upNext && !blockedEpisode ? (
              <span className={styles.ring} aria-hidden="true" data-tv-up-next-count={upNext.shown}>
                <svg viewBox="0 0 36 36">
                  <circle className={styles.ringTrack} cx="18" cy="18" r="16" />
                  <circle
                    className={styles.ringArc}
                    cx="18"
                    cy="18"
                    r="16"
                    pathLength={100}
                    strokeDasharray="100"
                    strokeDashoffset={upNext.total > 0 ? 100 * (1 - upNext.left / upNext.total) : 100}
                  />
                </svg>
                <b>{upNext.shown}</b>
              </span>
            ) : (
              <PlayIcon />
            )}
            Play now
          </button>
          <button type="button" className={styles.upNextCancel} onClick={cancelUpNext} data-tv-up-next-cancel>
            Cancel
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div className={`${styles.tvPage} tv-page`}>
      <TvHeader onTvHost={onTvHost} current="home" />

      <main>
        <section className={`${styles.hero} ${styles.seriesHero} ${styles.pad}`} aria-label="Featured series" data-tv-hero data-sound={soundOn ? "1" : "0"}>
          <img
            src={tvSeriesTrailerStill(1280)}
            srcSet={[640, 1280, 1920].map((w) => `${tvSeriesTrailerStill(w)} ${w}w`).join(", ")}
            sizes="100vw"
            alt=""
            fetchPriority="high"
          />
          <video
            ref={heroVideoRef}
            poster={tvSeriesTrailerStill(1280)}
            muted
            loop
            playsInline
            preload="none"
            aria-hidden="true"
            tabIndex={-1}
            crossOrigin="anonymous"
            data-ready={previewReady ? "1" : "0"}
            data-tv-preview
          />
          <div className={styles.heroText}>
            <p className={styles.kicker}>A series by {TV_SERIES.host}</p>
            <h1 className={styles.h1}>{TV_SERIES.title}</h1>
            <div className={styles.meta}>
              <span>
                Season {TV_SEASON.number}: {TV_SEASON.title}
              </span>
              <span>{TV_EPISODES.length === 1 ? "1 episode" : `${TV_EPISODES.length} episodes`}</span>
              <b>HD</b>
              <b>CC</b>
            </div>
            <p className={styles.heroTag}>{TV_SERIES.tagline}</p>
            <p className={styles.heroDesc}>{TV_SERIES.description}</p>
            <p className={styles.nextUp} data-tv-hero-next={heroAction.kind}>
              {heroAction.kind === "again" ? (
                "You’ve watched every episode."
              ) : (
                <>
                  <span>{heroAction.kind === "start" ? "Start with" : "Next up:"}</span> Episode {heroAction.episode.number} ·{" "}
                  {heroAction.episode.title}
                  {heroAction.kind === "resume" ? ` · ${tvClock(heroAction.episode.durationSeconds - heroAction.at)} left` : ""}
                </>
              )}
            </p>
            <div className={styles.btns}>
              <button
                type="button"
                className={styles.b1}
                onClick={onHeroPlay}
                data-tv-hero-play
                data-tv-hero-action={heroAction.kind}
                data-tv-hero-episode={heroAction.episode.slug}
              >
                <PlayIcon /> {tvHeroActionLabel(heroAction)}
              </button>
              <a className={styles.b2} href={tvSeriesHref(onTvHost)} data-tv-hero-series>
                <InfoIcon /> Series info
              </a>
            </div>
          </div>
          {previewAvailable && soundOn && caption ? (
            <p className={styles.heroCaption} aria-hidden="true" data-tv-hero-caption>
              {caption}
            </p>
          ) : null}
          {previewAvailable ? (
            <div className={styles.heroControls}>
              <button
                type="button"
                className={styles.previewToggle}
                onClick={toggleSound}
                aria-pressed={soundOn}
                aria-label="Sound"
                data-tv-sound
              >
                <SpeakerIcon off={!soundOn} />
              </button>
              <button
                type="button"
                className={styles.previewToggle}
                onClick={togglePreview}
                aria-label={previewOn ? "Pause preview" : "Play preview"}
                data-tv-preview-toggle
              >
                {previewOn ? <PauseIcon /> : <PlayIcon />}
              </button>
            </div>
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

        {[CLOSING_BELL_SHOW, DEEP_DIVES_SHOW].map((show) => (
          <Row key={show.path} title={show.name} note={show.tagline} label={show.name} href={tvVideoShowHref(onTvHost, show.path)}>
            {show.videos.slice(0, VIDEOS_IN_A_ROW).map((video) => (
              <a key={video.slug} className={styles.card} href={tvVideoShowHref(onTvHost, show.path, video.slug)}>
                <div className={styles.thumb}>
                  <img src={tvThumbnailUrl(video.streamUid, video.posterTime, 480)} width={480} height={270} alt="" loading="lazy" />
                  <span className={styles.badge}>{video.runtime}</span>
                </div>
                <h3>{video.title}</h3>
                <p>{show.path === "closing-bell" ? video.date : video.tickers.join(" · ")}</p>
              </a>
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

        <TvTrainingBand />

        <TvSubscribeBand source={initialSlug ? "episode" : "home"} />
      </main>

      <TvFooter />
      <TvSubscribeNotice />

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
            onPlay={() => {
              setPlaying(true);
              setUpNextBlocked(null);
            }}
            onPause={() => {
              setPlaying(false);
              if (slugRef.current && stream.current && videoRef.current) keepPlace(slugRef.current, videoRef.current, watchedSoFar(watch.current));
            }}
            onEnded={onEnded}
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
          {upNextCard}
          <p className={styles.srOnly} role="status" aria-live="polite" data-tv-up-next-live>
            {upNextWords}
          </p>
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
                <a className={styles.b2} href={tvSeriesHref(onTvHost)} onClick={savePlace} data-tv-series>
                  Series info
                </a>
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

    </div>
  );
}
