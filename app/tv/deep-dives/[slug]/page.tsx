import type { Metadata } from "next";
import { notFound } from "next/navigation";
import TvDeepDives from "@/components/tv/TvDeepDives";
import { DEEP_DIVES } from "@/content/tv/deepDives";
import { tvDeepDivesHref } from "@/lib/tv/host";
import { tvThumbnailUrl } from "@/lib/tv/stream";
import { tvPageAccess } from "../../access";
import TvGate from "../../TvGate";

export const dynamicParams = false;
export function generateStaticParams() {
  return DEEP_DIVES.map(({ slug }) => ({ slug }));
}

type Props = { params: Promise<{ slug: string }> };

async function findDive({ params }: Props) {
  const { slug } = await params;
  return DEEP_DIVES.find((dive) => dive.slug === slug);
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const dive = await findDive(props);
  if (!dive) return {};
  const title = `${dive.title} | Deep Dives | Rob Booker TV`;
  const description = dive.shortDescription;
  const url = tvDeepDivesHref(true, dive.slug);
  const image = tvThumbnailUrl(dive.streamUid, dive.posterTime, 1280);
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "video.other", siteName: "Rob Booker TV", url, title, description,
      images: [{ url: image, width: 1280, height: 720, alt: dive.title }],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

export default async function DeepDivePage(props: Props) {
  const dive = await findDive(props);
  if (!dive) notFound();
  const access = await tvPageAccess();
  if (access !== "ok") return <TvGate signedIn={access === "not_member"} />;
  return <TvDeepDives dive={dive} />;
}
