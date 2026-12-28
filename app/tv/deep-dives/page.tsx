import type { Metadata } from "next";
import TvDeepDives from "@/components/tv/TvDeepDives";
import { DEEP_DIVES, DEEP_DIVES_TAGLINE as description } from "@/content/tv/deepDives";
import { tvThumbnailUrl } from "@/lib/tv/stream";
import { tvPageAccess } from "../access";
import TvGate from "../TvGate";

const title = "Deep Dives | Rob Booker TV";
const newest = DEEP_DIVES[0];
const image = tvThumbnailUrl(newest.streamUid, newest.posterTime, 1280);

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/deep-dives" },
  openGraph: {
    type: "website", siteName: "Rob Booker TV", url: "/deep-dives", title, description,
    images: [{ url: image, width: 1280, height: 720, alt: newest.title }],
  },
  twitter: { card: "summary_large_image", title, description, images: [image] },
};

export default async function DeepDivesPage() {
  const access = await tvPageAccess();
  if (access !== "ok") return <TvGate signedIn={access === "not_member"} />;
  return <TvDeepDives />;
}
