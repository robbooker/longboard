import type { Metadata } from "next";
import type { TvVideo, TvVideoShow } from "@/content/tv/videoShows";
import { tvVideoShowHref } from "./host";
import { tvThumbnailUrl } from "./stream";

/** Title, address and share picture of a show's list, or of one of its videos. */
export function tvVideoShowMetadata(show: TvVideoShow, video?: TvVideo): Metadata {
  const title = `${video ? `${video.title} | ` : ""}${show.name} | Rob Booker TV`;
  const description = video?.shortDescription ?? show.tagline;
  const url = tvVideoShowHref(true, show.path, video?.slug);
  const pictured = video ?? show.videos[0];
  const image = tvThumbnailUrl(pictured.streamUid, pictured.posterTime, 1280);
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: video ? "video.other" : "website", siteName: "Rob Booker TV", url, title, description,
      images: [{ url: image, width: 1280, height: 720, alt: pictured.title }],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}
