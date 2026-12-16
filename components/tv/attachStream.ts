// Rob Booker TV: puts a Cloudflare Stream HLS video into a <video>. Safari (and every iPhone
// browser) plays HLS itself; elsewhere hls.js is fetched on first use (only the TV page ever loads
// it). The English captions come inside the manifest: Safari lists them itself, and hls.js adds
// them as the video's text tracks, so the browser's own CC button turns them on and off.

export type StreamHandle = { destroy(): void };

export type AttachOptions = {
  /** The hero preview: start at the smallest size and keep a short buffer. */
  preview?: boolean;
  /** The video cannot be played (no HLS support, or a fatal error that a retry did not fix). */
  onFatal?: () => void;
};

const HLS_TYPE = "application/vnd.apple.mpegurl";

function nativeHls(video: HTMLVideoElement): boolean {
  // Chrome on some platforms also answers "maybe" now, but hls.js gives it the captions menu
  // reliably; Apple's own player is the one to prefer only on Apple's engine.
  return !!video.canPlayType(HLS_TYPE) && /Apple/.test(navigator.vendor || "");
}

function playNatively(video: HTMLVideoElement, url: string): StreamHandle {
  video.src = url;
  return {
    destroy() {
      video.removeAttribute("src");
      video.load();
    },
  };
}

export async function attachStream(video: HTMLVideoElement, url: string, options: AttachOptions = {}): Promise<StreamHandle> {
  if (nativeHls(video)) return playNatively(video, url);
  let Hls: typeof import("hls.js").default;
  try {
    Hls = (await import("hls.js")).default;
  } catch {
    options.onFatal?.();
    return { destroy() {} };
  }
  if (!Hls.isSupported()) {
    if (video.canPlayType(HLS_TYPE)) return playNatively(video, url);
    options.onFatal?.();
    return { destroy() {} };
  }
  const hls = new Hls({
    capLevelToPlayerSize: true,
    ...(options.preview ? { startLevel: 0, maxBufferLength: 12, maxMaxBufferLength: 12 } : {}),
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
  hls.loadSource(url);
  hls.attachMedia(video);
  return {
    destroy() {
      hls.destroy();
      // hls.js leaves its media-source address on the element when the stream never opened.
      if (video.getAttribute("src")) {
        video.removeAttribute("src");
        video.load();
      }
    },
  };
}
