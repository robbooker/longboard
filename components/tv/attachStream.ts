// Rob Booker TV: puts a Cloudflare Stream HLS video into a <video>. Safari (and every iPhone
// browser) plays HLS itself; elsewhere hls.js is fetched on first use (only the TV page ever loads
// it). The English captions come inside the manifest: Safari lists them itself, and hls.js adds
// them as the video's text tracks, so the browser's own CC button turns them on and off.

export type StreamHandle = { destroy(): void };

export type AttachOptions = {
  /** The hero preview: start at the smallest size and keep a short buffer. */
  preview?: boolean;
  /** Second to start loading and playing from (the hero preview's moments start part-way in). */
  startAt?: number;
  /** The video cannot be played (no HLS support, or a fatal error that a retry did not fix). */
  onFatal?: () => void;
};

const HLS_TYPE = "application/vnd.apple.mpegurl";

function nativeHls(video: HTMLVideoElement): boolean {
  // Chrome on some platforms also answers "maybe" now, but hls.js gives it the captions menu
  // reliably; Apple's own player is the one to prefer only on Apple's engine.
  return !!video.canPlayType(HLS_TYPE) && /Apple/.test(navigator.vendor || "");
}

/**
 * The handle that last took each video element. A superseded handle (a second Play while the first
 * was still loading) still shuts its own player down but leaves the element to the newer one.
 */
const owners = new WeakMap<HTMLVideoElement, object>();

function playNatively(video: HTMLVideoElement, url: string, startAt = 0): StreamHandle {
  const token = {};
  owners.set(video, token);
  if (startAt > 0) video.addEventListener("loadedmetadata", () => owners.get(video) === token && (video.currentTime = startAt), { once: true });
  video.src = url;
  return {
    destroy() {
      if (owners.get(video) !== token) return;
      owners.delete(video);
      video.removeAttribute("src");
      video.load();
    },
  };
}

let hlsModule: Promise<typeof import("hls.js")> | null = null;
const loadHls = () => {
  hlsModule ??= import("hls.js").catch((error) => {
    hlsModule = null;
    throw error;
  });
  return hlsModule;
};

/**
 * Start fetching hls.js before the viewer presses Play (when the details box opens), so the later
 * play() call follows the tap closely enough for the browser to allow sound.
 */
export function preloadStreamPlayer(video: HTMLVideoElement | null): void {
  if (!video || nativeHls(video)) return;
  loadHls().catch(() => {});
}

export async function attachStream(video: HTMLVideoElement, url: string, options: AttachOptions = {}): Promise<StreamHandle> {
  if (nativeHls(video)) return playNatively(video, url, options.startAt);
  let Hls: typeof import("hls.js").default;
  try {
    Hls = (await loadHls()).default;
  } catch {
    options.onFatal?.();
    return { destroy() {} };
  }
  if (!Hls.isSupported()) {
    if (video.canPlayType(HLS_TYPE)) return playNatively(video, url, options.startAt);
    options.onFatal?.();
    return { destroy() {} };
  }
  const hls = new Hls({
    capLevelToPlayerSize: true,
    ...(options.preview ? { startLevel: 0, maxBufferLength: 12, maxMaxBufferLength: 12 } : {}),
    ...(options.startAt && options.startAt > 0 ? { startPosition: options.startAt } : {}),
  });
  let networkRetries = 0;
  let mediaRetries = 0;
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (!data.fatal) return;
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries++ < 2) {
      hls.startLoad();
      return;
    }
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries++ < 1) {
      hls.recoverMediaError();
      return;
    }
    options.onFatal?.();
  });
  const token = {};
  owners.set(video, token);
  hls.loadSource(url);
  hls.attachMedia(video);
  return {
    destroy() {
      const current = owners.get(video) === token;
      if (current) owners.delete(video);
      // A superseded player: hls.js sees the element now plays another source and leaves it alone.
      hls.destroy();
      // hls.js leaves its media-source address on the element when the stream never opened.
      if (current && video.getAttribute("src")) {
        video.removeAttribute("src");
        video.load();
      }
    },
  };
}
