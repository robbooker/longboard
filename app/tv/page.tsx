import type { Metadata } from "next";
import TvHome from "@/components/tv/TvHome";
import { TV_SEASON, TV_SERIES } from "@/content/tv/financialTomfoolery";
import { tvSeriesHeroStill } from "@/lib/tv/hero";
import { tvThumbnailUrl } from "@/lib/tv/stream";
import { tvPageAccess } from "./access";
import TvGate from "./TvGate";

// The home page features the series, so its share picture is the hero's still (Episode 1's hero frame).
const heroStill = tvSeriesHeroStill();

export const metadata: Metadata = {
  title: `Rob Booker TV · ${TV_SERIES.title}`,
  description: `${TV_SERIES.tagline} ${TV_SERIES.description}`,
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    siteName: "Rob Booker TV",
    url: "/",
    title: `${TV_SERIES.title} | Rob Booker TV`,
    description: `Season ${TV_SEASON.number}, ${TV_SEASON.title}. ${TV_SEASON.description}`,
    images: [{ url: tvThumbnailUrl(heroStill.episode.streamUid, heroStill.time, 1280), width: 1280, height: 720 }],
  },
  twitter: { card: "summary_large_image" },
};

export default async function TvPage() {
  const access = await tvPageAccess();
  if (access !== "ok") return <TvGate signedIn={access === "not_member"} />;
  return <TvHome />;
}
