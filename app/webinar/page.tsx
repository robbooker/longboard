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
  const isProd = process.env.NODE_ENV === "production";
  const tagId = isProd ? SECOND_PAYCHECK_WEBINAR.googleTagId : null;
  const pixelId = isProd ? SECOND_PAYCHECK_WEBINAR.metaPixelId : null;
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
      {pixelId && /^[0-9]+$/.test(pixelId) && (
        <Script id="webinar-meta-pixel" strategy="afterInteractive">
          {`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${pixelId}');fbq('track','PageView');`}
        </Script>
      )}
    </>
  );
}
