// Rob Booker TV: the silent series preview behind the home page's title (like browsing Netflix).
// It plays a list of short clips (moments from the episodes, or one trailer) on a loop with two
// <video> elements: while one shows, the other loads the next clip, starting at that clip's second,
// and fades in over it once it can play, so there is no black frame between clips. Muted until the
// viewer turns the sound on. Each element's data-state is "front" (showing), "back" (the clip just
// left, still under the new one while it fades in) or "off".
import { attachStream, type StreamHandle } from "@/components/tv/attachStream";
import type { TvPreviewClip } from "@/lib/tv/hero";
import { tvHlsUrl } from "@/lib/tv/stream";

/** Matches the fade in app/tv/tv.module.css (.heroVideo). */
const FADE_MS = 600;

export type SeriesPreview = {
  /** Play (or keep playing); the first clip starts as soon as it can. */
  play(): void;
  pause(): void;
  setMuted(muted: boolean): void;
  destroy(): void;
};

export type SeriesPreviewOptions = {
  /** The browser refused to play with sound (no tap yet on this element): the preview went back to silent. */
  onSoundBlocked?: () => void;
};

type Slot = { video: HTMLVideoElement; handle: StreamHandle | null; clip: number; ready: boolean; token: number };

export function startSeriesPreview(videos: readonly HTMLVideoElement[], clips: readonly TvPreviewClip[], options: SeriesPreviewOptions = {}): SeriesPreview {
  const slots: Slot[] = videos.slice(0, clips.length > 1 ? 2 : 1).map((video) => ({ video, handle: null, clip: -1, ready: false, token: 0 }));
  let front: Slot | null = null;
  let wanted = false;
  let muted = true;
  let destroyed = false;
  let fadeTimer: ReturnType<typeof setTimeout> | undefined;
  const cleanups: (() => void)[] = [];

  const setState = (slot: Slot, state: "front" | "back" | "off") => {
    slot.video.dataset.state = state;
  };
  const clipOf = (slot: Slot) => clips[slot.clip];
  const endOf = (slot: Slot) => clipOf(slot).start + clipOf(slot).seconds;
  const other = (slot: Slot) => slots.find((s) => s !== slot) ?? null;
  const nextClip = (slot: Slot) => (slot.clip + 1) % clips.length;

  const load = (slot: Slot, index: number) => {
    slot.handle?.destroy();
    slot.handle = null;
    slot.ready = false;
    slot.clip = index;
    const token = ++slot.token;
    const clip = clips[index];
    slot.video.muted = muted;
    slot.video.preload = "auto";
    attachStream(slot.video, tvHlsUrl(clip.streamUid), { preview: true, startAt: clip.start }).then((handle) => {
      if (destroyed || token !== slot.token) return handle.destroy();
      slot.handle = handle;
    });
  };

  const start = (video: HTMLVideoElement) => {
    video.play().catch((error: unknown) => {
      // Paused again before it started (AbortError) or not loaded yet: nothing to do.
      if (destroyed || video.muted || (error as { name?: string } | null)?.name !== "NotAllowedError") return;
      muted = true;
      for (const s of slots) s.video.muted = true;
      options.onSoundBlocked?.();
      if (wanted && front?.video === video) video.play().catch(() => {});
    });
  };

  const show = (slot: Slot) => {
    const previous = front;
    front = slot;
    slot.video.muted = muted;
    start(slot.video);
    setState(slot, "front");
    if (previous && previous !== slot) {
      // The old clip stays under the new one until the fade is done; its sound stops at once.
      previous.video.muted = true;
      setState(previous, "back");
      clearTimeout(fadeTimer);
      fadeTimer = setTimeout(() => {
        if (destroyed) return;
        previous.video.pause();
        setState(previous, "off");
        load(previous, nextClip(slot));
      }, FADE_MS + 100);
    } else {
      const spare = other(slot);
      if (spare && spare.clip < 0) load(spare, nextClip(slot));
    }
  };

  const overdue = (slot: Slot) => slot.video.currentTime >= endOf(slot) - FADE_MS / 1000;

  for (const slot of slots) {
    const { video } = slot;
    setState(slot, "off");
    const onReady = () => {
      if (slot.ready || slot.clip < 0 || slot === front || video.readyState < 3) return;
      const t = video.currentTime;
      if (t < clipOf(slot).start - 1 || t >= endOf(slot)) return;
      slot.ready = true;
      if (!wanted) return;
      if (!front || overdue(front)) show(slot);
    };
    const onTime = () => {
      if (slot !== front || !wanted || !overdue(slot)) return;
      const spare = other(slot);
      if (spare) {
        if (spare.ready) show(spare);
        // Not ready yet: this clip plays on a little, and the next shows the moment it can.
      } else if (video.currentTime >= endOf(slot)) {
        video.currentTime = clipOf(slot).start;
      }
    };
    const onEnded = () => {
      if (slot !== front || destroyed) return;
      video.currentTime = clipOf(slot).start;
      if (wanted) start(video);
    };
    for (const name of ["canplay", "canplaythrough", "seeked"]) video.addEventListener(name, onReady);
    video.addEventListener("timeupdate", onTime);
    video.addEventListener("ended", onEnded);
    cleanups.push(() => {
      for (const name of ["canplay", "canplaythrough", "seeked"]) video.removeEventListener(name, onReady);
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("ended", onEnded);
    });
  }
  if (slots[0] && clips.length) load(slots[0], 0);

  return {
    play() {
      if (destroyed) return;
      wanted = true;
      if (front) {
        front.video.muted = muted;
        start(front.video);
        return;
      }
      const ready = slots.find((s) => s.ready);
      if (ready) show(ready);
    },
    pause() {
      wanted = false;
      for (const s of slots) s.video.pause();
    },
    setMuted(next: boolean) {
      muted = next;
      for (const s of slots) if (s === front || s.video.dataset.state === "off") s.video.muted = next;
    },
    destroy() {
      destroyed = true;
      clearTimeout(fadeTimer);
      for (const cleanup of cleanups) cleanup();
      for (const s of slots) {
        s.token++;
        s.video.pause();
        s.handle?.destroy();
        s.handle = null;
        delete s.video.dataset.state;
      }
    },
  };
}
