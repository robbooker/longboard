import type { Metadata } from "next";
import { notFound } from "next/navigation";
import TvVideoShow from "@/components/tv/TvVideoShow";
import { CLOSING_BELL_SHOW } from "@/content/tv/videoShows";
import { tvVideoShowMetadata } from "@/lib/tv/videoShowMetadata";
import { tvPageAccess } from "../../access";
import TvGate from "../../TvGate";

export const dynamicParams = false;
export function generateStaticParams() {
  return CLOSING_BELL_SHOW.videos.map(({ slug }) => ({ slug }));
}

type Props = { params: Promise<{ slug: string }> };

async function findVideo({ params }: Props) {
  const { slug } = await params;
  return CLOSING_BELL_SHOW.videos.find((video) => video.slug === slug);
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const video = await findVideo(props);
  return video ? tvVideoShowMetadata(CLOSING_BELL_SHOW, video) : {};
}

export default async function ClosingBellDayPage(props: Props) {
  const video = await findVideo(props);
  if (!video) notFound();
  const access = await tvPageAccess();
  if (access !== "ok") return <TvGate signedIn={access === "not_member"} />;
  return <TvVideoShow path={CLOSING_BELL_SHOW.path} slug={video.slug} />;
}
