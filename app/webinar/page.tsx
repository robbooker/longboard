import type { Metadata } from "next";
import WebinarLanding from "@/components/webinar/WebinarLanding";
import WebinarTags from "@/components/webinar/WebinarTags";
import { bookerTitle } from "@/lib/bookerTitle";
import { gainersBody, gainersHead } from "@/lib/fonts/gainersFonts";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";

const PAGE_TITLE = bookerTitle(SECOND_PAYCHECK_WEBINAR.title);
const PAGE_DESCRIPTION =
  "How everyday traders are using small-cap momentum to build an income stream no HR department—or AI—can automate away.";

export const metadata: Metadata = {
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
