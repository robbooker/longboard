import type { Metadata } from "next";
import TvSeries from "@/components/tv/TvSeries";
import { TV_SEASON, TV_SERIES, TV_SERIES_PICTURE } from "@/content/tv/financialTomfoolery";
import { tvEpisodeBySlug, tvNewestEpisode } from "@/lib/tv/episodes";
import { tvThumbnailUrl } from "@/lib/tv/stream";
import { tvPageAccess } from "../access";
import TvGate from "../TvGate";

const picture = tvEpisodeBySlug(TV_SERIES_PICTURE.slug) ?? tvNewestEpisode();
const title = `${TV_SERIES.title}: Season ${TV_SEASON.number}, ${TV_SEASON.title} | Rob Booker TV`;
const description = `${TV_SERIES.tagline} ${TV_SERIES.description}`;
const image = { url: tvThumbnailUrl(picture.streamUid, TV_SERIES_PICTURE.time, 1280), width: 1280, height: 720, alt: TV_SERIES.title };

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/series" },
  openGraph: {
    type: "video.tv_show",
    siteName: "Rob Booker TV",
    url: "/series",
    title,
    description,
    images: [image],
  },
  twitter: { card: "summary_large_image", title, description, images: [image.url] },
};

export default async function TvSeriesPage() {
  const access = await tvPageAccess();
  if (access !== "ok") return <TvGate signedIn={access === "not_member"} />;
  return <TvSeries />;
}
