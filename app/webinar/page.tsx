import type { Metadata } from "next";
import WebinarLanding from "@/components/webinar/WebinarLanding";
import WebinarTags from "@/components/webinar/WebinarTags";
import { bookerTitle } from "@/lib/bookerTitle";
import { gainersBody, gainersHead } from "@/lib/fonts/gainersFonts";
import { SECOND_PAYCHECK_WEBINAR, hasBriefingClosed } from "@/lib/webinar/secondPaycheck";

// Re-render at most once a minute, so the page switches to "This briefing has ended" on its own
// shortly after the close time without a new deploy.
export const revalidate = 60;

const PAGE_TITLE = bookerTitle(SECOND_PAYCHECK_WEBINAR.title);
const PAGE_DESCRIPTION =
  "How everyday traders are using small-cap momentum to build an income stream no HR department—or AI—can automate away.";

const METADATA: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  openGraph: {
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
    type: "website",
  },
  robots: {
    index: true,
    follow: true,
  },
};

/** Once the briefing has closed, search engines are asked to drop the page. */
export function generateMetadata(): Metadata {
  return hasBriefingClosed() ? { ...METADATA, robots: { index: false, follow: true } } : METADATA;
}

export default function WebinarPage() {
  return (
    <>
      <WebinarLanding
        config={SECOND_PAYCHECK_WEBINAR}
        fontClass={`${gainersHead.variable} ${gainersBody.variable}`}
      />
      <WebinarTags
        googleTagId={SECOND_PAYCHECK_WEBINAR.googleTagId}
        metaPixelId={SECOND_PAYCHECK_WEBINAR.metaPixelId}
      />
    </>
  );
}
