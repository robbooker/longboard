import type { Metadata } from "next";
import { notFound } from "next/navigation";
import TvHome from "@/components/tv/TvHome";
import { TV_EPISODES, TV_SERIES } from "@/content/tv/financialTomfoolery";
import { tvEpisodeBySlug } from "@/lib/tv/episodes";
import { tvThumbnailUrl } from "@/lib/tv/stream";
import { tvPageAccess } from "../../access";
import TvGate from "../../TvGate";

// One page per episode; any other slug is a 404.
export const dynamicParams = false;
export function generateStaticParams() {
  return TV_EPISODES.map((episode) => ({ slug: episode.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const episode = tvEpisodeBySlug((await params).slug);
  if (!episode) return {};
  const image = { url: tvThumbnailUrl(episode.streamUid, episode.posterTime, 1280), width: 1280, height: 720, alt: episode.title };
  return {
    title: episode.metaTitle,
    description: episode.metaDescription,
    keywords: episode.tags,
    alternates: { canonical: `/e/${episode.slug}` },
    openGraph: {
      type: "video.episode",
      siteName: "Rob Booker TV",
      url: `/e/${episode.slug}`,
      title: episode.metaTitle,
      description: episode.metaDescription,
      images: [image],
    },
    twitter: { card: "summary_large_image", title: episode.metaTitle, description: episode.metaDescription, images: [image.url] },
    other: { "video:series": TV_SERIES.title, "video:duration": String(episode.durationSeconds) },
  };
}

export default async function TvEpisodePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!tvEpisodeBySlug(slug)) notFound();
  const access = await tvPageAccess();
  if (access !== "ok") return <TvGate signedIn={access === "not_member"} />;
  return <TvHome initialSlug={slug} />;
}
