import type { Metadata } from "next";
import Script from "next/script";
import WebinarLanding from "@/components/webinar/WebinarLanding";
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
  const tagId = process.env.NODE_ENV === "production" ? SECOND_PAYCHECK_WEBINAR.googleTagId : null;
  return (
    <>
      <WebinarLanding
        config={SECOND_PAYCHECK_WEBINAR}
        fontClass={`${gainersHead.variable} ${gainersBody.variable}`}
      />
      {tagId && /^G-[A-Z0-9]+$/.test(tagId) && (
        <>
          <Script src={`https://www.googletagmanager.com/gtag/js?id=${tagId}`} strategy="afterInteractive" />
          <Script id="webinar-gtag" strategy="afterInteractive">
            {`window.dataLayer = window.dataLayer || [];function gtag(){dataLayer.push(arguments);}gtag('js', new Date());gtag('config', '${tagId}');`}
          </Script>
        </>
      )}
    </>
  );
}
