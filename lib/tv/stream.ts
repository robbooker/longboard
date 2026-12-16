// Rob Booker TV: Cloudflare Stream addresses. Public playback (signed URLs are off), so every
// address here is safe to put in a page. English captions are attached on Stream and arrive as a
// subtitles track inside the HLS manifest.

export const TV_STREAM_HOST = "customer-sviw2kuatq9gzfo3.cloudflarestream.com";
export const TV_STREAM_ORIGIN = `https://${TV_STREAM_HOST}`;

const UID_RE = /^[0-9a-f]{32}$/;

function uidOf(uid: string): string {
  if (!UID_RE.test(uid)) throw new Error("invalid_stream_uid");
  return uid;
}

/** The HLS manifest (all sizes, audio and the English captions). */
export function tvHlsUrl(uid: string): string {
  return `${TV_STREAM_ORIGIN}/${uidOf(uid)}/manifest/video.m3u8`;
}

/** A still from the video at `seconds`, `width` pixels wide. */
export function tvThumbnailUrl(uid: string, seconds: number, width: number): string {
  const time = Math.max(0, Math.floor(seconds));
  const w = Math.max(16, Math.min(1920, Math.round(width)));
  return `${TV_STREAM_ORIGIN}/${uidOf(uid)}/thumbnails/thumbnail.jpg?time=${time}s&width=${w}`;
}

/**
 * The still for a chapter card: three seconds in, because a chapter's first frame is often a
 * fade from black (Episode 1 and 2 start on a black frame).
 */
export function tvChapterStillTime(start: number, durationSeconds: number): number {
  return Math.min(Math.max(0, durationSeconds - 1), start + 3);
}
