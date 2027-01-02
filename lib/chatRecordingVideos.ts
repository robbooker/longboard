import { roomPlaysRecordings, tokenizeChatMessage, type ChatRoom } from "./publicChat";

/**
 * #513: recordings posted in the two recordings rooms play inside chat. A player address is only
 * ever built here, from a checked video id on a fixed host; nothing else of the posted link is used.
 * #540: StreamYard recording links (streamyard.com/<id>) too.
 */
export type RecordingVideo = {
  kind: "youtube" | "loom" | "streamyard";
  id: string;
  /** Seconds into the video (YouTube links with t= or start=). */
  start: number;
  /** The player's address, loaded only after the member presses play. */
  embedUrl: string;
  /** "YouTube video" / "Loom video" / "StreamYard video". */
  label: string;
  /** The words in front of the link on its line ("11/25/26 | LONGBOARD WEBINAR"), when there are any. */
  title: string;
};

export const RECORDING_VIDEO_LIMIT = 3;

const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com"]);
const LOOM_HOSTS = new Set(["loom.com", "www.loom.com"]);
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const LOOM_ID = /^[0-9a-f]{32}$/;
// #540: a StreamYard recording's share link is streamyard.com/<id> and its player streamyard.com/e/<id>:
// StreamYard's own pages route exactly 12 or 16 characters to a recording (10 is a studio, never a
// recording). Its ids are lower-case letters and digits.
const STREAMYARD_HOSTS = new Set(["streamyard.com", "www.streamyard.com"]);
const STREAMYARD_ID = /^(?:[a-z0-9]{12}|[a-z0-9]{16})$/;
// StreamYard's own one-word pages that are 12 or 16 letters long, so shaped like an id: plain links,
// never a player. (Every other page of theirs, /pricing, /blog, /login, /e/..., fails the id check.)
const STREAMYARD_PAGES = new Set(["destinations", "integrations", "testimonials", "broadcasting", "subscription", "registration"]);

/** "90", "90s", "1m30s", "1h2m3s" -> seconds; anything else -> 0. */
function startSeconds(value: string | null) {
  const match = value?.match(/^(?:(\d{1,2})h)?(?:(\d{1,3})m)?(?:(\d{1,6})s?)?$/);
  if (!match || !match[0]) return 0;
  const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  return seconds > 0 && seconds < 360000 ? seconds : 0;
}

export function recordingVideoFromUrl(value: string): Omit<RecordingVideo, "title"> | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  const path = url.pathname.replace(/\/$/, "");
  if (host === "youtu.be" || YOUTUBE_HOSTS.has(host) || host === "www.youtube-nocookie.com") {
    const id =
      host === "youtu.be"
        ? path.slice(1)
        : path === "/watch"
          ? url.searchParams.get("v")
          : host === "www.youtube-nocookie.com"
            ? path.match(/^\/embed\/([^/]+)$/)?.[1]
            : path.match(/^\/(?:live|shorts|embed)\/([^/]+)$/)?.[1];
    // "videoseries" is YouTube's playlist player, which happens to be shaped like an id.
    if (!id || !YOUTUBE_ID.test(id) || id === "videoseries") return null;
    const start = startSeconds(url.searchParams.get("t")) || startSeconds(url.searchParams.get("start"));
    return {
      kind: "youtube",
      id,
      start,
      embedUrl: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0${start ? `&start=${start}` : ""}`,
      label: "YouTube video",
    };
  }
  if (LOOM_HOSTS.has(host)) {
    const id = path.match(/^\/(?:share|embed)\/([^/]+)$/)?.[1];
    if (!id || !LOOM_ID.test(id)) return null;
    return { kind: "loom", id, start: 0, embedUrl: `https://www.loom.com/embed/${id}?autoplay=1`, label: "Loom video" };
  }
  if (STREAMYARD_HOSTS.has(host)) {
    // Exactly one path part, the id: /e/<id>, /watch/<id>, /pricing and the rest stay plain links.
    const id = path.match(/^\/([^/]+)$/)?.[1];
    if (!id || !STREAMYARD_ID.test(id) || STREAMYARD_PAGES.has(id)) return null;
    // StreamYard's player has no "start playing" switch: it opens on its own still with a play button.
    return { kind: "streamyard", id, start: 0, embedUrl: `https://streamyard.com/e/${id}`, label: "StreamYard video" };
  }
  return null;
}

/** A cheap first look before a message is split into its links: could it hold a recording link at all? */
export const mayHoldRecordingLink = (body: string) => /youtu|loom|streamyard/i.test(body);

/**
 * The videos to offer under a message: none outside the recordings rooms (#541: and Rockwell's
 * announcement room, where its recordings are posted), one per video, three at most.
 */
export function recordingVideosFromText(room: ChatRoom, body: string): RecordingVideo[] {
  if (!roomPlaysRecordings(room) || !mayHoldRecordingLink(body)) return [];
  return videosFromText(body, false);
}

const NO_PREVIEW_ROOMS = new Set<ChatRoom>(["gainers", "short-selling-news", "options-alerts", "sol-alerts"]);

/** Ordinary messages and replies get only compact YouTube previews. */
export function youtubePreviewsFromText(room: ChatRoom, body: string): RecordingVideo[] {
  if (roomPlaysRecordings(room) || NO_PREVIEW_ROOMS.has(room) || !/youtu/i.test(body)) return [];
  return videosFromText(body, true);
}

function videosFromText(body: string, youtubeOnly: boolean): RecordingVideo[] {
  const limit = youtubeOnly ? 2 : RECORDING_VIDEO_LIMIT;
  const videos: RecordingVideo[] = [];
  let line = "";
  for (const part of tokenizeChatMessage(body)) {
    if (part.kind === "text") {
      const lines = part.value.split("\n");
      line = lines.length > 1 ? lines[lines.length - 1] : line + part.value;
      continue;
    }
    const video = recordingVideoFromUrl(part.href);
    if (video && (!youtubeOnly || video.kind === "youtube") && !videos.some((other) => other.kind === video.kind && other.id === video.id)) {
      const title = line.replace(/[\s:|–—-]+$/, "").trim().slice(0, 140);
      videos.push({ ...video, title });
      if (videos.length === limit) break;
    }
    line = "";
  }
  return videos;
}
